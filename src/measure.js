// Ölçüm hesapları: uzunluk, alan, yüzey alanı, hacim (kazı/dolgu), profil.
// Tüm koordinatlar model (metre) birimindedir. vert = {x, y, z}
import * as THREE from 'three';

const hyp2 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const hyp3 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

function ring(verts, closed) {
  return closed && verts.length > 2 ? [...verts, verts[0]] : verts;
}

// Kenarları DEM çözünürlüğünde sıklaştırarak arazi üzerindeki noktaları üret
export function densify(verts, dem, closed = false, step = null, maxPts = 20000) {
  const pts = ring(verts, closed);
  if (pts.length < 2) return pts.map((p, i) => ({ ...p, d: 0 }));
  let total = 0;
  for (let k = 1; k < pts.length; k++) total += hyp2(pts[k - 1], pts[k]);
  step = step || Math.max(dem.res, total / maxPts);
  const out = [];
  let dist = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k];
    const L = hyp2(a, b);
    const n = Math.max(1, Math.ceil(L / step));
    for (let s = k === 1 ? 0 : 1; s <= n; s++) {
      const t = s / n;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      out.push({ x, y, z: dem.sample(x, y), d: dist + L * t, vertex: s === 0 || s === n });
    }
    dist += L;
  }
  return out;
}

export function polylineStats(verts, dem, closed = false) {
  const pts = ring(verts, closed);
  let len2d = 0, len3d = 0;
  for (let k = 1; k < pts.length; k++) { len2d += hyp2(pts[k - 1], pts[k]); len3d += hyp3(pts[k - 1], pts[k]); }
  const dense = densify(verts, dem, closed);
  let surf = 0, gain = 0, loss = 0, zmin = Infinity, zmax = -Infinity, maxSlope = 0;
  for (let k = 0; k < dense.length; k++) {
    const p = dense[k];
    if (p.z === p.z) { zmin = Math.min(zmin, p.z); zmax = Math.max(zmax, p.z); }
    if (k === 0) continue;
    const q = dense[k - 1];
    if (p.z === p.z && q.z === q.z) {
      const dz = p.z - q.z, dd = p.d - q.d;
      surf += Math.hypot(dd, dz);
      if (dz > 0) gain += dz; else loss -= dz;
      if (dd > 1e-9) maxSlope = Math.max(maxSlope, Math.abs(dz / dd));
    } else surf += p.d - q.d;
  }
  const first = pts[0], last = pts[pts.length - 1];
  return {
    len2d, len3d, surf, gain, loss,
    zmin: isFinite(zmin) ? zmin : NaN, zmax: isFinite(zmax) ? zmax : NaN,
    dz: last && first ? last.z - first.z : 0,
    avgSlope: len2d > 0 && !closed ? ((last.z - first.z) / len2d) * 100 : NaN,
    maxSlope: maxSlope * 100,
    count: verts.length,
  };
}

export function area2d(verts) {
  let s = 0;
  for (let k = 0; k < verts.length; k++) {
    const a = verts[k], b = verts[(k + 1) % verts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export function centroid(verts) {
  let a = 0, cx = 0, cy = 0;
  for (let k = 0; k < verts.length; k++) {
    const p = verts[k], q = verts[(k + 1) % verts.length];
    const f = p.x * q.y - q.x * p.y;
    a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-12) {
    const n = verts.length || 1;
    return { x: verts.reduce((s, p) => s + p.x, 0) / n, y: verts.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

// Poligon içindeki DEM hücrelerini satır taramasıyla dolaş: cb(i, j, x, y)
export function forEachCellInPolygon(verts, dem, cb) {
  let minY = Infinity, maxY = -Infinity;
  for (const p of verts) { minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const j0 = Math.max(0, Math.floor((dem.originY - maxY) / dem.resY - 0.5));
  const j1 = Math.min(dem.height - 1, Math.ceil((dem.originY - minY) / dem.resY - 0.5));
  const xs = [];
  const n = verts.length;
  for (let j = j0; j <= j1; j++) {
    const y = dem.cellY(j);
    xs.length = 0;
    for (let k = 0; k < n; k++) {
      const a = verts[k], b = verts[(k + 1) % n];
      if ((a.y > y) !== (b.y > y)) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    xs.sort((p, q) => p - q);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const i0 = Math.max(0, Math.ceil((xs[s] - dem.originX) / dem.resX - 0.5));
      const i1 = Math.min(dem.width - 1, Math.floor((xs[s + 1] - dem.originX) / dem.resX - 0.5));
      for (let i = i0; i <= i1; i++) cb(i, j, dem.cellX(i), y);
    }
  }
}

export function polygonStats(verts, dem) {
  const per = polylineStats(verts, dem, true);
  const a2 = area2d(verts);
  // 3B yüzey alanı: her hücrenin eğimine göre gerçek alan
  let surfA = 0, cells = 0, nodata = 0, zsum = 0, zmin = Infinity, zmax = -Infinity;
  const ca = dem.cellArea;
  const g = (i, j) => dem.get(i, j);
  forEachCellInPolygon(verts, dem, (i, j) => {
    const z = g(i, j);
    if (z !== z) { nodata++; return; }
    cells++; zsum += z; zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
    const l = g(i - 1, j), r = g(i + 1, j), u = g(i, j - 1), d = g(i, j + 1);
    const dzdx = r === r && l === l ? (r - l) / (2 * dem.resX) : r === r ? (r - z) / dem.resX : l === l ? (z - l) / dem.resX : 0;
    const dzdy = u === u && d === d ? (u - d) / (2 * dem.resY) : u === u ? (u - z) / dem.resY : d === d ? (z - d) / dem.resY : 0;
    surfA += ca * Math.sqrt(1 + dzdx * dzdx + dzdy * dzdy);
  });
  const c = centroid(verts);
  return {
    area2d: a2,
    // Hücre örneklemesinin kenar hatasını gerçek 2B alana göre düzelt
    surfArea: cells + nodata > 0 ? surfA * (a2 / ((cells + nodata) * ca)) : 0,
    perimeter2d: per.len2d,
    perimeter3d: per.len3d,
    perimeterSurf: per.surf,
    zmin: cells ? zmin : NaN, zmax: cells ? zmax : NaN, zmean: cells ? zsum / cells : NaN,
    cells, nodata, centroid: c, count: verts.length,
  };
}

/**
 * Hacim hesabı
 * base.mode: 'lowest' (sınırın en düşük noktası), 'highest', 'mean' (sınır ortalaması),
 *            'tin' (sınır köşelerinden üçgenlenmiş yüzey), 'fixed' (sabit kot: base.z)
 * Kazı (cut): arazi tabanın üstünde; Dolgu (fill): arazi tabanın altında.
 */
export function computeVolume(verts, dem, base) {
  const boundary = densify(verts, dem, true).filter((p) => p.z === p.z);
  let baseZ = NaN, baseFn;
  if (base.mode === 'fixed') baseZ = Number(base.z);
  else if (base.mode === 'lowest') baseZ = Math.min(...boundary.map((p) => p.z));
  else if (base.mode === 'highest') baseZ = Math.max(...boundary.map((p) => p.z));
  else if (base.mode === 'mean') baseZ = boundary.reduce((s, p) => s + p.z, 0) / (boundary.length || 1);
  if (base.mode === 'tin') baseFn = tinBase(verts, dem);
  else if (base.mode === 'surface') {
    if (!base.sampler) throw new Error('Taban yüzeyi bulunamadı.');
    baseFn = (i, j, x, y) => base.sampler(x, y);
  } else baseFn = () => baseZ;

  let cut = 0, fill = 0, cells = 0, nodata = 0;
  const ca = dem.cellArea;
  forEachCellInPolygon(verts, dem, (i, j, x, y) => {
    const z = dem.get(i, j);
    if (z !== z) { nodata++; return; }
    const b = baseFn(i, j, x, y);
    if (b !== b) return;
    cells++;
    const dz = z - b;
    if (dz > 0) cut += dz * ca; else fill -= dz * ca;
  });
  const density = Number(base.density) || 0;
  return {
    cut, fill, net: cut - fill, cells, nodata, area: cells * ca, baseZ, mode: base.mode,
    surfaceName: base.surfaceName || null, density,
    tonnage: density > 0 ? { cut: cut * density, fill: fill * density, net: (cut - fill) * density } : null,
  };
}

// Sınır köşelerinden üçgenlenmiş taban yüzeyi -> hücre bazında taban kotu tamponu
function tinBase(verts, dem) {
  const contour = verts.map((p) => new THREE.Vector2(p.x, p.y));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of verts) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
  const i0 = Math.max(0, Math.floor((minX - dem.originX) / dem.resX - 1));
  const i1 = Math.min(dem.width - 1, Math.ceil((maxX - dem.originX) / dem.resX + 1));
  const j0 = Math.max(0, Math.floor((dem.originY - maxY) / dem.resY - 1));
  const j1 = Math.min(dem.height - 1, Math.ceil((dem.originY - minY) / dem.resY + 1));
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1;
  const buf = new Float32Array(bw * bh).fill(NaN);
  for (const [ia, ib, ic] of tris) {
    const A = verts[ia], B = verts[ib], C = verts[ic];
    const det = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
    if (Math.abs(det) < 1e-12) continue;
    const tminX = Math.min(A.x, B.x, C.x), tmaxX = Math.max(A.x, B.x, C.x);
    const tminY = Math.min(A.y, B.y, C.y), tmaxY = Math.max(A.y, B.y, C.y);
    const ci0 = Math.max(i0, Math.floor((tminX - dem.originX) / dem.resX - 0.5));
    const ci1 = Math.min(i1, Math.ceil((tmaxX - dem.originX) / dem.resX - 0.5));
    const cj0 = Math.max(j0, Math.floor((dem.originY - tmaxY) / dem.resY - 0.5));
    const cj1 = Math.min(j1, Math.ceil((dem.originY - tminY) / dem.resY - 0.5));
    for (let j = cj0; j <= cj1; j++) {
      const y = dem.cellY(j);
      for (let i = ci0; i <= ci1; i++) {
        const x = dem.cellX(i);
        const l1 = ((B.y - C.y) * (x - C.x) + (C.x - B.x) * (y - C.y)) / det;
        const l2 = ((C.y - A.y) * (x - C.x) + (A.x - C.x) * (y - C.y)) / det;
        const l3 = 1 - l1 - l2;
        const eps = -1e-9;
        if (l1 >= eps && l2 >= eps && l3 >= eps) buf[(j - j0) * bw + (i - i0)] = l1 * A.z + l2 * B.z + l3 * C.z;
      }
    }
  }
  // Kenarda kaçan hücreler için en yakın köşe kotu
  return (i, j, x, y) => {
    const v = buf[(j - j0) * bw + (i - i0)];
    if (v === v) return v;
    let best = Infinity, bz = NaN;
    for (const p of verts) { const d = (p.x - x) ** 2 + (p.y - y) ** 2; if (d < best) { best = d; bz = p.z; } }
    return bz;
  };
}

// Profil: mesafe-kot dizisi
export function profile(verts, dem, closed = false, maxPts = 3000) {
  return densify(verts, dem, closed, null, maxPts);
}
