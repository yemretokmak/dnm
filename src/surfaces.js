// Yüzeyler: TIN (üçgenlenmiş düzensiz ağ), yüzey ağı (3B görsel), yardımcılar
import * as THREE from 'three';
import Delaunator from 'delaunator';

export function pointInPolygon(x, y, verts) {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const a = verts[i], b = verts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// Noktanın bir doğru parçasına uzaklığı ve parça üzerindeki konumu (t)
export function segProject(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / L)) : 0;
  return { d: Math.hypot(px - a.x - t * dx, py - a.y - t * dy), t };
}

/**
 * TIN yüzeyi. points: [{x,y,z}], seçenekler:
 *  boundary: [{x,y}] — yalnız ağırlık merkezi sınır içinde kalan üçgenler tutulur
 *  maxEdge: bu uzunluktan uzun kenarlı üçgenler atılır (dış bükey zarf uçlarını temizler)
 */
export class TinSurface {
  constructor(points, { boundary = null, maxEdge = Infinity, name = 'TIN' } = {}) {
    // Aynı XY'li tekrarları ayıkla
    const seen = new Map();
    for (const p of points) {
      if (!(p.z === p.z)) continue;
      seen.set(`${p.x.toFixed(4)},${p.y.toFixed(4)}`, p);
    }
    const pts = [...seen.values()];
    if (pts.length < 3) throw new Error('TIN için en az 3 farklı nokta gerekir.');
    const del = Delaunator.from(pts, (p) => p.x, (p) => p.y);
    const tri = [];
    for (let t = 0; t < del.triangles.length; t += 3) {
      const a = pts[del.triangles[t]], b = pts[del.triangles[t + 1]], c = pts[del.triangles[t + 2]];
      if (maxEdge < Infinity && Math.max(Math.hypot(a.x - b.x, a.y - b.y), Math.hypot(b.x - c.x, b.y - c.y), Math.hypot(c.x - a.x, c.y - a.y)) > maxEdge) continue;
      if (boundary && !pointInPolygon((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, boundary)) continue;
      tri.push(del.triangles[t], del.triangles[t + 1], del.triangles[t + 2]);
    }
    if (!tri.length) throw new Error('TIN üçgeni oluşmadı (sınırı veya noktaları kontrol edin).');
    this.name = name;
    this.pts = pts;
    this.tri = Uint32Array.from(tri);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    this.bounds = { minX, maxX, minY, maxY };
    this.minZ = minZ; this.maxZ = maxZ;
    this._index();
  }
  get triangleCount() { return this.tri.length / 3; }

  // Hızlı arama için üçgenleri ızgara hücrelerine dağıt
  _index() {
    const b = this.bounds, n = this.triangleCount;
    const area = Math.max((b.maxX - b.minX) * (b.maxY - b.minY), 1e-6);
    const cs = Math.max(Math.sqrt(area / n) * 2, 1e-3);
    const gw = Math.max(1, Math.ceil((b.maxX - b.minX) / cs) + 1), gh = Math.max(1, Math.ceil((b.maxY - b.minY) / cs) + 1);
    const cells = Array.from({ length: gw * gh }, () => []);
    const P = this.pts, T = this.tri;
    for (let t = 0; t < n; t++) {
      const a = P[T[t * 3]], c1 = P[T[t * 3 + 1]], c2 = P[T[t * 3 + 2]];
      const i0 = Math.floor((Math.min(a.x, c1.x, c2.x) - b.minX) / cs), i1 = Math.floor((Math.max(a.x, c1.x, c2.x) - b.minX) / cs);
      const j0 = Math.floor((Math.min(a.y, c1.y, c2.y) - b.minY) / cs), j1 = Math.floor((Math.max(a.y, c1.y, c2.y) - b.minY) / cs);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) cells[j * gw + i].push(t);
    }
    this.grid = { cs, gw, gh, cells };
  }

  sample(x, y) {
    const b = this.bounds, g = this.grid;
    if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return NaN;
    const i = Math.floor((x - b.minX) / g.cs), j = Math.floor((y - b.minY) / g.cs);
    const list = g.cells[j * g.gw + i];
    if (!list) return NaN;
    const P = this.pts, T = this.tri;
    for (const t of list) {
      const A = P[T[t * 3]], B = P[T[t * 3 + 1]], C = P[T[t * 3 + 2]];
      const det = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
      if (Math.abs(det) < 1e-14) continue;
      const l1 = ((B.y - C.y) * (x - C.x) + (C.x - B.x) * (y - C.y)) / det;
      const l2 = ((C.y - A.y) * (x - C.x) + (A.x - C.x) * (y - C.y)) / det;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * A.z + l2 * B.z + l3 * C.z;
    }
    return NaN;
  }

  // LandXML / DXF için nokta ve yüz listesi
  toMesh() {
    return { pts: this.pts.map((p) => [p.x, p.y, p.z]), faces: Array.from({ length: this.triangleCount }, (_, t) => [this.tri[t * 3], this.tri[t * 3 + 1], this.tri[t * 3 + 2]]) };
  }
}

// Izgara (DEM benzeri) yüzeyi TIN ağına çevir (dışa aktarma için), en fazla ~maxCells hücre
export function gridToMesh(g, maxCells = 250000) {
  const s = Math.max(1, Math.ceil(Math.sqrt((g.width * g.height) / maxCells)));
  const cols = [], rows = [];
  for (let i = 0; i < g.width; i += s) cols.push(i);
  for (let j = 0; j < g.height; j += s) rows.push(j);
  const idx = new Int32Array(cols.length * rows.length).fill(-1);
  const pts = [], faces = [];
  rows.forEach((j, r) => cols.forEach((i, c) => {
    const z = g.get(i, j);
    if (z === z) { idx[r * cols.length + c] = pts.length; pts.push([g.cellX(i), g.cellY(j), z]); }
  }));
  const W = cols.length;
  for (let r = 0; r < rows.length - 1; r++) for (let c = 0; c < W - 1; c++) {
    const a = idx[r * W + c], b = idx[r * W + c + 1], d = idx[(r + 1) * W + c], e = idx[(r + 1) * W + c + 1];
    if (a >= 0 && d >= 0 && b >= 0) faces.push([a, d, b]);
    if (b >= 0 && d >= 0 && e >= 0) faces.push([b, d, e]);
  }
  return { pts, faces };
}

/**
 * Bir yüzeyin 3B görseli (yarı saydam renkli ağ). Sahne konumları terrain orijinine göre,
 * Y ekseni kot - zBase (dikey abartı üst grupta uygulanır).
 */
export function buildSurfaceMesh(surface, terrain, { color = '#ff9800', opacity = 0.55, wire = false } = {}) {
  let pts, faces;
  if (surface instanceof TinSurface) ({ pts, faces } = surface.toMesh());
  else ({ pts, faces } = gridToMesh(surface, 160000));
  const pos = new Float32Array(pts.length * 3);
  pts.forEach(([x, y, z], k) => {
    pos[k * 3] = x - terrain.ox; pos[k * 3 + 1] = z - terrain.zBase; pos[k * 3 + 2] = -(y - terrain.oy);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const flat = faces.flat();
  geo.setIndex(pts.length > 65535 ? new THREE.Uint32BufferAttribute(flat, 1) : new THREE.Uint16BufferAttribute(flat, 1));
  geo.computeVertexNormals();
  const group = new THREE.Group();
  const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
    color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.renderOrder = 5;
  group.add(mesh);
  if (wire) {
    const w = new THREE.LineSegments(new THREE.WireframeGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
    w.renderOrder = 6;
    group.add(w);
  }
  return group;
}
