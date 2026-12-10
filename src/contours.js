// Eş yükselti eğrileri (marching squares), çizgi birleştirme ve sadeleştirme
//
// grid: { w, h, z: Float32Array (NaN = boş), x(i), y(j) } — değerler düğüm noktalarında

// DEM'den (gerekirse seyreltilmiş) düğüm ızgarası
export function demGrid(dem, maxSide = 1500) {
  const s = Math.max(1, Math.ceil(Math.max(dem.width, dem.height) / maxSide));
  const w = Math.ceil(dem.width / s), h = Math.ceil(dem.height / s);
  const z = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) z[j * w + i] = dem.get(Math.min(i * s, dem.width - 1), Math.min(j * s, dem.height - 1));
  return {
    w, h, z, step: s,
    x: (i) => dem.cellX(Math.min(i * s, dem.width - 1)),
    y: (j) => dem.cellY(Math.min(j * s, dem.height - 1)),
  };
}

// Bir aralık için kot seviyeleri
export function levelsFor(zmin, zmax, interval, max = 600) {
  const out = [];
  if (!(interval > 0)) return out;
  for (let L = Math.ceil(zmin / interval) * interval; L <= zmax && out.length < max; L += interval) out.push(+L.toFixed(6));
  return out;
}

// Otomatik aralık: ~25 eğri hedefle, "güzel" sayıya yuvarla
export function autoInterval(zmin, zmax) {
  const raw = (zmax - zmin) / 25 || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10].map((m) => m * mag * (mag < 1 ? 1 : 1)).find((v) => v >= raw) || mag * 10;
}

/**
 * Segmentleri üretir. Dönen: Map<level, Float64Array-like number[] (x1,y1,x2,y2,...)>
 */
export function contourSegments(grid, levels) {
  const { w, h, z } = grid;
  const out = new Map(levels.map((L) => [L, []]));
  if (!levels.length) return out;
  const xs = new Float64Array(w), ys = new Float64Array(h);
  for (let i = 0; i < w; i++) xs[i] = grid.x(i);
  for (let j = 0; j < h; j++) ys[j] = grid.y(j);
  const L0 = levels[0], dL = levels.length > 1 ? levels[1] - levels[0] : 1;
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = z[j * w + i], b = z[j * w + i + 1], c = z[(j + 1) * w + i + 1], d = z[(j + 1) * w + i];
      if (a !== a || b !== b || c !== c || d !== d) continue;
      const mn = Math.min(a, b, c, d), mx = Math.max(a, b, c, d);
      if (mn === mx) continue;
      let k0 = Math.max(0, Math.ceil((mn - L0) / dL - 1e-9));
      for (let k = k0; k < levels.length; k++) {
        const L = levels[k];
        if (L > mx) break;
        if (L < mn) continue;
        cellSegments(xs[i], xs[i + 1], ys[j], ys[j + 1], a, b, c, d, L, out.get(L));
      }
    }
  }
  return out;
}

// Kenar enterpolasyonu her zaman aynı yönde (sol→sağ, üst→alt): komşu hücreler aynı noktayı üretir
const lerp = (p1, p2, v1, v2, L) => (v1 === v2 ? p1 : p1 + ((L - v1) / (v2 - v1)) * (p2 - p1));

function cellSegments(x0, x1, y0, y1, a, b, c, d, L, arr) {
  // a: (x0,y0) sol-üst, b: (x1,y0) sağ-üst, c: (x1,y1) sağ-alt, d: (x0,y1) sol-alt
  const idx = (a > L ? 8 : 0) | (b > L ? 4 : 0) | (c > L ? 2 : 0) | (d > L ? 1 : 0);
  if (idx === 0 || idx === 15) return;
  const T = () => [lerp(x0, x1, a, b, L), y0];
  const R = () => [x1, lerp(y0, y1, b, c, L)];
  const B = () => [lerp(x0, x1, d, c, L), y1];
  const Lf = () => [x0, lerp(y0, y1, a, d, L)];
  const seg = (p, q) => arr.push(p[0], p[1], q[0], q[1]);
  switch (idx) {
    case 1: case 14: seg(Lf(), B()); break;
    case 2: case 13: seg(B(), R()); break;
    case 3: case 12: seg(Lf(), R()); break;
    case 4: case 11: seg(T(), R()); break;
    case 6: case 9: seg(T(), B()); break;
    case 7: case 8: seg(Lf(), T()); break;
    case 5: case 10: {
      const center = (a + b + c + d) / 4;
      if ((idx === 5) === (center > L)) { seg(Lf(), T()); seg(B(), R()); }
      else { seg(Lf(), B()); seg(T(), R()); }
      break;
    }
  }
}

// Segmentleri sürekli çizgilere birleştir. Dönen: [[x,y], ...] dizileri
export function joinSegments(segs) {
  const n = segs.length / 4;
  const key = (x, y) => x + ',' + y;
  const ends = new Map();
  const add = (k, s) => { const l = ends.get(k); if (l) l.push(s); else ends.set(k, [s]); };
  for (let s = 0; s < n; s++) {
    add(key(segs[s * 4], segs[s * 4 + 1]), s);
    add(key(segs[s * 4 + 2], segs[s * 4 + 3]), s);
  }
  const used = new Uint8Array(n);
  const other = (s, k) => {
    const k1 = key(segs[s * 4], segs[s * 4 + 1]);
    return k1 === k ? [segs[s * 4 + 2], segs[s * 4 + 3]] : [segs[s * 4], segs[s * 4 + 1]];
  };
  const next = (k) => (ends.get(k) || []).find((s) => !used[s]);
  const lines = [];
  for (let s = 0; s < n; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const line = [[segs[s * 4], segs[s * 4 + 1]], [segs[s * 4 + 2], segs[s * 4 + 3]]];
    for (let dir = 0; dir < 2; dir++) {
      for (;;) {
        const end = dir === 0 ? line[line.length - 1] : line[0];
        const k = key(end[0], end[1]);
        const t = next(k);
        if (t === undefined) break;
        used[t] = 1;
        const p = other(t, k);
        if (dir === 0) line.push(p); else line.unshift(p);
      }
    }
    lines.push(line);
  }
  return lines;
}

// Douglas-Peucker sadeleştirme
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    let best = -1, bd = tol;
    for (let k = a + 1; k < b; k++) {
      // Kapalı halkada (ilk = son) uç noktalar çakışır: noktaya uzaklık kullan
      const d = L > 1e-12 ? Math.abs((pts[k][0] - ax) * dy - (pts[k][1] - ay) * dx) / L : Math.hypot(pts[k][0] - ax, pts[k][1] - ay);
      if (d > bd) { bd = d; best = k; }
    }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/**
 * Bir maske ızgarasının (1/0) sınırlarını kapalı halkalar olarak çıkarır.
 * Dönen: [[x,y], ...] halkalar (ilk = son değil)
 */
export function maskRings(mask, w, h, x, y, minCells = 4, simplifyTol = 0) {
  // Kenarlarda kapanması için 1 hücre sıfır dolgu
  const W = w + 2, H = h + 2;
  const z = new Float32Array(W * H);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) z[(j + 1) * W + i + 1] = mask[j * w + i];
  const dx = x(1) - x(0), dy = y(1) - y(0);
  const grid = { w: W, h: H, z, x: (i) => x(0) + (i - 1) * dx, y: (j) => y(0) + (j - 1) * dy };
  const segs = contourSegments(grid, [0.5]).get(0.5);
  const cellA = Math.abs(dx * dy);
  const rings = [];
  for (let line of joinSegments(segs)) {
    if (line.length < 4) continue;
    const f = line[0], l = line[line.length - 1];
    if (f[0] === l[0] && f[1] === l[1]) line = line.slice(0, -1);
    let a = 0;
    for (let k = 0; k < line.length; k++) { const p = line[k], q = line[(k + 1) % line.length]; a += p[0] * q[1] - q[0] * p[1]; }
    if (Math.abs(a) / 2 < minCells * cellA) continue;
    rings.push(simplifyTol > 0 ? simplify([...line, line[0]], simplifyTol).slice(0, -1) : line);
  }
  return rings;
}
