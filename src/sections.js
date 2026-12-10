// Enkesitler ve çok yüzeyli profiller
import { densify } from './measure.js';

/**
 * Çizgi boyunca belirli aralıklarla dik enkesitler.
 * surfaces: [{ name, color, sample(x,y) }] — ilki ana arazi
 * Dönen: [{ station, x, y, series: [{ name, color, pts: [{d, z, x, y}] }] }]
 */
export function crossSections(verts, surfaces, interval = 20, halfWidth = 25, step = null) {
  const segs = [];
  let total = 0;
  for (let k = 1; k < verts.length; k++) {
    const a = verts[k - 1], b = verts[k], L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L > 0) segs.push({ a, b, L, s0: total });
    total += L;
  }
  if (!segs.length) return [];
  const stations = [];
  for (let s = 0; s < total - 1e-6; s += interval) stations.push(s);
  stations.push(total);
  const n = Math.min(801, Math.max(21, Math.round((2 * halfWidth) / (step || halfWidth / 100)) + 1));
  return stations.map((st) => {
    const seg = segs.find((g) => st <= g.s0 + g.L + 1e-9) || segs[segs.length - 1];
    const t = (st - seg.s0) / seg.L;
    const cx = seg.a.x + (seg.b.x - seg.a.x) * t, cy = seg.a.y + (seg.b.y - seg.a.y) * t;
    const ux = (seg.b.x - seg.a.x) / seg.L, uy = (seg.b.y - seg.a.y) / seg.L;
    const nx = uy, ny = -ux; // sağ taraf pozitif
    const series = surfaces.map((sf) => ({
      name: sf.name, color: sf.color,
      pts: Array.from({ length: n }, (_, k) => {
        const d = -halfWidth + (2 * halfWidth * k) / (n - 1);
        const x = cx + nx * d, y = cy + ny * d;
        return { d, x, y, z: sf.sample(x, y) };
      }),
    }));
    return { station: st, x: cx, y: cy, nx, ny, halfWidth, series };
  });
}

// Boyuna profil: ana arazi + diğer yüzeyler
export function multiProfile(verts, dem, surfaces, closed = false) {
  const base = densify(verts, dem, closed, null, 3000);
  return surfaces.map((sf, k) => ({
    name: sf.name, color: sf.color,
    pts: k === 0 ? base : base.map((p) => ({ ...p, z: sf.sample(p.x, p.y), vertex: false })),
  }));
}

// İstasyon gösterimi: 0+120.00
export const stationText = (s) => `${Math.floor(s / 1000)}+${(s % 1000).toFixed(2).padStart(6, '0')}`;
