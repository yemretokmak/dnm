// Arazi üzerine giydirilen tematik haritalar ve lejant bilgileri
import { maskRings } from './contours.js';

// DEM kapsamında en fazla maxSide piksellik çıktı ızgarası
function outGrid(dem, maxSide = 2048) {
  const s = Math.max(1, Math.ceil(Math.max(dem.width, dem.height) / maxSide));
  const w = Math.ceil(dem.width / s), h = Math.ceil(dem.height / s);
  const b = dem.bounds;
  const px = (b.maxX - b.minX) / w, py = (b.maxY - b.minY) / h;
  return { w, h, px, py, x: (i) => b.minX + (i + 0.5) * px, y: (j) => b.maxY - (j + 0.5) * py };
}

const lerpColor = (stops, t) => {
  t = Math.min(1, Math.max(0, t));
  for (let k = 1; k < stops.length; k++) {
    if (t <= stops[k][0]) {
      const [t0, c0] = stops[k - 1], [t1, c1] = stops[k];
      const f = (t - t0) / (t1 - t0 || 1);
      return c0.map((c, i) => c + (c1[i] - c) * f);
    }
  }
  return stops[stops.length - 1][1];
};

const CUT = [[0, [255, 235, 170]], [0.5, [255, 140, 60]], [1, [200, 30, 30]]];
const FILL = [[0, [190, 230, 255]], [0.5, [70, 150, 240]], [1, [20, 40, 170]]];
const SLOPE = [[0, [40, 160, 70]], [0.25, [170, 220, 80]], [0.5, [250, 220, 60]], [0.75, [245, 130, 40]], [1, [200, 30, 30]]];
const ELEV = [[0, [40, 60, 160]], [0.25, [40, 170, 200]], [0.5, [90, 200, 90]], [0.75, [240, 210, 70]], [1, [200, 60, 40]]];

/**
 * Kazı / dolgu haritası: fark = arazi (DEM) - karşılaştırma yüzeyi
 * Pozitif → kazı (arazi yüzeyin üstünde), negatif → dolgu.
 */
export function cutFillMap(dem, other, tolerance = 0.05, maxAbs = null) {
  const g = outGrid(dem);
  const diff = new Float32Array(g.w * g.h);
  let mn = 0, mx = 0;
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
    const x = g.x(i), y = g.y(j);
    const a = dem.sample(x, y), b = other.sample(x, y);
    const d = a === a && b === b ? a - b : NaN;
    diff[j * g.w + i] = d;
    if (d === d) { mn = Math.min(mn, d); mx = Math.max(mx, d); }
  }
  const lim = maxAbs || Math.max(Math.abs(mn), Math.abs(mx), tolerance * 2);
  const rgba = new Uint8Array(g.w * g.h * 4);
  for (let k = 0; k < diff.length; k++) {
    const d = diff[k];
    if (d !== d || Math.abs(d) < tolerance) continue;
    const c = d > 0 ? lerpColor(CUT, d / lim) : lerpColor(FILL, -d / lim);
    rgba.set([c[0], c[1], c[2], 235], k * 4);
  }
  return {
    rgba, width: g.w, height: g.h, grid: g, diff, min: mn, max: mx,
    legend: { title: 'Kazı / dolgu (m)', stops: [[-lim, FILL[2][1]], [-lim / 2, FILL[1][1]], [-tolerance, FILL[0][1]], [tolerance, CUT[0][1]], [lim / 2, CUT[1][1]], [lim, CUT[2][1]]] },
  };
}

// Eğim haritası (derece)
export function slopeMap(dem, maxDeg = 45) {
  const g = outGrid(dem);
  const rgba = new Uint8Array(g.w * g.h * 4);
  const e = Math.max(g.px, dem.res);
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
    const x = g.x(i), y = g.y(j);
    const l = dem.sample(x - e, y), r = dem.sample(x + e, y), u = dem.sample(x, y + e), d = dem.sample(x, y - e);
    if ([l, r, u, d].some((v) => v !== v)) continue;
    const s = (Math.atan(Math.hypot((r - l) / (2 * e), (u - d) / (2 * e))) * 180) / Math.PI;
    const c = lerpColor(SLOPE, s / maxDeg);
    rgba.set([c[0], c[1], c[2], 230], (j * g.w + i) * 4);
  }
  return { rgba, width: g.w, height: g.h, legend: { title: 'Eğim (°)', stops: SLOPE.map(([t, c]) => [t * maxDeg, c]) } };
}

// Kot renk haritası (hipsometrik)
export function elevationMap(dem) {
  const g = outGrid(dem);
  const rgba = new Uint8Array(g.w * g.h * 4);
  const zr = dem.maxZ - dem.minZ || 1;
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
    const z = dem.sample(g.x(i), g.y(j));
    if (z !== z) continue;
    const c = lerpColor(ELEV, (z - dem.minZ) / zr);
    rgba.set([c[0], c[1], c[2], 220], (j * g.w + i) * 4);
  }
  return { rgba, width: g.w, height: g.h, legend: { title: 'Kot (m)', stops: ELEV.map(([t, c]) => [dem.minZ + t * zr, c]) } };
}

// Kazı/dolgu haritasından alanları kapalı poligon olarak çıkar
export function extractCutFillAreas(map, tolerance, minArea = 1) {
  const { grid: g, diff } = map;
  const cellA = g.px * g.py;
  const res = {};
  for (const kind of ['cut', 'fill']) {
    const mask = new Uint8Array(diff.length);
    for (let k = 0; k < diff.length; k++) {
      const d = diff[k];
      if (d === d && (kind === 'cut' ? d > tolerance : d < -tolerance)) mask[k] = 1;
    }
    res[kind] = maskRings(mask, g.w, g.h, g.x, g.y, Math.max(4, minArea / cellA), Math.max(g.px, g.py) * 0.75);
  }
  return res;
}
