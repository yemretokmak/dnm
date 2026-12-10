// Topoğrafik tasarım: şevli platform / gölet (kapalı alandan) ve yol / kanal (çizgiden)
// Şevler Y:D (yatay:düşey) olarak verilir; ör. 1.5 → 1 m yükselmek için 1.5 m yatay.
import { DEM } from './raster.js';
import { pointInPolygon, segProject, TinSurface } from './surfaces.js';

const MAX_CELLS = 4_000_000;

/**
 * p: {
 *   kind: 'pad' | 'corridor',
 *   verts: [{x,y,z}],
 *   padZ (pad, sabit kot), zMode: 'flat' | 'vertex' (köşe kotlarından eğimli yüzey),
 *   width (corridor, toplam genişlik),
 *   cutSlope, fillSlope (Y:D), name
 * }
 * Dönen: { surface: DEM (tasarım yüzeyi), cut, fill, net, area, footprint, step }
 */
export function gradeDesign(dem, p) {
  const cutH = Math.max(1e-3, Number(p.cutSlope) || 1);
  const fillH = Math.max(1e-3, Number(p.fillSlope) || 1.5);
  const half = p.kind === 'corridor' ? Math.max(0, Number(p.width) || 0) / 2 : 0;
  const verts = p.verts;
  if (p.kind === 'pad' && verts.length < 3) throw new Error('Platform için kapalı alan gerekir.');
  if (p.kind === 'corridor' && verts.length < 2) throw new Error('Yol için en az 2 köşeli çizgi gerekir.');

  // Merkez/çekirdek kotu
  let coreZ;
  if (p.kind === 'pad' && p.zMode === 'vertex') {
    const tin = new TinSurface(verts);
    coreZ = (x, y) => tin.sample(x, y);
  }

  // Etki alanı: şevin arazi ile buluşabileceği en uzak mesafe
  const zs = verts.map((v) => (p.kind === 'pad' && p.zMode !== 'vertex' ? Number(p.padZ) : v.z));
  const relief = Math.max(dem.maxZ - Math.min(...zs), Math.max(...zs) - dem.minZ, 1);
  const reach = half + relief * Math.max(cutH, fillH) + dem.res * 2;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const v of verts) { minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); }
  const b = dem.bounds;
  minX = Math.max(b.minX, minX - reach); maxX = Math.min(b.maxX, maxX + reach);
  minY = Math.max(b.minY, minY - reach); maxY = Math.min(b.maxY, maxY + reach);
  if (minX >= maxX || minY >= maxY) throw new Error('Tasarım DEM kapsamı dışında.');

  // Hücre sayısı çok büyükse tasarım ızgarasını seyrelt
  const nx0 = Math.ceil((maxX - minX) / dem.resX), ny0 = Math.ceil((maxY - minY) / dem.resY);
  const step = Math.max(1, Math.ceil(Math.sqrt((nx0 * ny0) / MAX_CELLS)));
  const rx = dem.resX * step, ry = dem.resY * step;
  // DEM hücre kenarlarına hizala
  const i0 = Math.floor((minX - dem.originX) / dem.resX), j0 = Math.floor((dem.originY - maxY) / dem.resY);
  const ox = dem.originX + i0 * dem.resX, oy = dem.originY - j0 * dem.resY;
  const W = Math.max(1, Math.ceil((maxX - ox) / rx)), H = Math.max(1, Math.ceil((oy - minY) / ry));
  const data = new Float32Array(W * H).fill(NaN);

  let cut = 0, fill = 0, n = 0, core = 0;
  const ca = rx * ry;
  for (let j = 0; j < H; j++) {
    const y = oy - (j + 0.5) * ry;
    for (let i = 0; i < W; i++) {
      const x = ox + (i + 0.5) * rx;
      const t = dem.sample(x, y);
      if (t !== t) continue;
      let d, zc, inside;
      if (p.kind === 'pad') {
        inside = pointInPolygon(x, y, verts);
        let best = Infinity, bz = 0;
        if (!inside || coreZ) {
          for (let k = 0; k < verts.length; k++) {
            const a = verts[k], c = verts[(k + 1) % verts.length];
            const r = segProject(x, y, a, c);
            if (r.d < best) { best = r.d; bz = a.z + (c.z - a.z) * r.t; }
          }
        }
        d = inside ? 0 : best;
        zc = p.zMode === 'vertex' ? (inside ? coreZ(x, y) : bz) : Number(p.padZ);
        if (zc !== zc) zc = bz;
      } else {
        let best = Infinity, bz = 0;
        for (let k = 0; k + 1 < verts.length; k++) {
          const a = verts[k], c = verts[k + 1];
          const r = segProject(x, y, a, c);
          if (r.d < best) { best = r.d; bz = a.z + (c.z - a.z) * r.t; }
        }
        d = best; zc = bz; inside = d <= half;
      }
      let z;
      if (inside) { z = zc; core++; }
      else {
        const e = d - half;
        if (e > reach) continue;
        if (t >= zc) { const up = zc + e / cutH; if (up >= t) continue; z = up; }
        else { const dn = zc - e / fillH; if (dn <= t) continue; z = dn; }
      }
      data[j * W + i] = z;
      n++;
      const dz = t - z;
      if (dz > 0) cut += dz * ca; else fill -= dz * ca;
    }
  }
  if (!n) throw new Error('Tasarım yüzeyi oluşmadı.');
  const surface = new DEM({ width: W, height: H, data, originX: ox, originY: oy, resX: rx, resY: ry, crs: dem.crs, name: p.name || 'Tasarım' });
  return { surface, cut, fill, net: cut - fill, area: n * ca, core: core * ca, step };
}

// Çizgi köşelerine başlangıç kotu + sabit boyuna eğim (%) uygula
export function applyGrade(verts, startZ, gradePct) {
  let s = 0;
  return verts.map((v, k) => {
    if (k > 0) s += Math.hypot(v.x - verts[k - 1].x, v.y - verts[k - 1].y);
    return { ...v, z: Number(startZ) + (s * Number(gradePct)) / 100 };
  });
}
