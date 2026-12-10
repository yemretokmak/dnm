import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { fromBlob } from 'geotiff';
import { loadDEM, loadOrtho, createDemoData } from './raster.js';
import { Terrain } from './terrain.js';
import { Feature, TYPE_LABEL, makeLine, makePoints, disposeObject3D, setLineResolution, fmt, fmtLen, fmtArea, fmtVol } from './objects.js';
import { computeVolume, profile } from './measure.js';
import { ProfileChart } from './profile.js';
import * as io from './io.js';
import { contourSegments, joinSegments, levelsFor, autoInterval } from './contours.js';
import { TinSurface, buildSurfaceMesh, gridToMesh } from './surfaces.js';
import { gradeDesign, applyGrade } from './design.js';
import { crossSections, multiProfile, stationText } from './sections.js';
import { cutFillMap, slopeMap, elevationMap, extractCutFillAreas } from './maps.js';
import { buildReport } from './report.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  dem: null, ortho: null, terrain: null,
  features: [], selected: null,
  tool: 'nav', drawing: null,
  showLabels: true, style: 'ortho', detail: 1024, exag: 1,
  drag: null, hoverPoint: null,
  // Masaüstü: yüklü veri dosyalarının yolları ve proje durumu
  demSource: null, orthoSource: null, projectPath: null, dirty: false,
  // Analiz
  surfaces: [], contours: { on: false, interval: null, lines: null, obj: null },
  map: { mode: '', data: null }, sections: null, snap: true, snapHit: null,
};

// ------------------------------------------------------------------ Sahne
const viewport = $('viewport');
const canvas = $('canvas3d');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
} catch (e) {
  $('welcome').innerHTML = '<h1>3B grafik başlatılamadı</h1><p>Bu bilgisayarda WebGL kullanılamıyor. Ekran kartı sürücüsünü güncelleyin; uzak masaüstü veya sanal makinedeyseniz donanım hızlandırmayı açın.</p>';
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const labelRenderer = new CSS2DRenderer({ element: $('labels') });

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b222c);
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100000);
camera.position.set(0, 300, 400);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.zoomToCursor = true;
controls.screenSpacePanning = true;
controls.maxPolarAngle = Math.PI * 0.495;
controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

scene.add(new THREE.HemisphereLight(0xffffff, 0x50606f, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(-1, 1.2, -0.6);
scene.add(sun);

const terrainRoot = new THREE.Group();
const featureRoot = new THREE.Group();
const tempRoot = new THREE.Group();
// Yüzey ağları ve eş yükselti eğrileri: Y = kot - zBase, dikey abartı grup ölçeğiyle
const surfRoot = new THREE.Group();
scene.add(terrainRoot, surfRoot, featureRoot, tempRoot);

const cursorMarker = makePoints([0, 0, 0], 0xffffff, 9);
cursorMarker.visible = false;
tempRoot.add(cursorMarker);
const profileMarker = makePoints([0, 0, 0], 0xffee58, 13);
profileMarker.visible = false;
tempRoot.add(profileMarker);
let previewObj = null;

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  labelRenderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  setLineResolution(w, h);
}
new ResizeObserver(resize).observe(viewport);

function updateClipping() {
  const d = camera.position.distanceTo(controls.target);
  const size = state.terrain ? state.terrain.size : 1000;
  camera.near = Math.max(0.02, d * 0.002);
  camera.far = d * 20 + size * 6;
  camera.updateProjectionMatrix();
}

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  updateClipping();
  renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  $('compass').firstElementChild.style.transform = `rotate(${controls.getAzimuthalAngle()}rad)`;
}
resize();
animate();

// ------------------------------------------------------------------ Ortofoto ayrıntı dokusu
// Ana doku büyük ortofotolarda küçültülür; yakınlaştıkça görünen bölge özgün çözünürlükte okunur.
const DETAIL_PX = Math.min(4096, renderer.capabilities.maxTextureSize);
let detailTimer = 0, detailSeq = 0, detailBusy = false;
function scheduleDetail() { clearTimeout(detailTimer); detailTimer = setTimeout(updateDetail, 300); }
controls.addEventListener('change', scheduleDetail);
function setDetailStatus(txt) { const el = $('stDetail'); if (el) el.textContent = txt; }
async function updateDetail() {
  const t = state.terrain, o = state.ortho;
  if (!t || !o?.bounds) { setDetailStatus(''); return; }
  const ob = o.bounds;
  const baseRes = (ob.maxX - ob.minX) / o.width;
  const fullRes = (ob.maxX - ob.minX) / (o.fullWidth || o.width);
  const cm = (m) => (m < 1 ? `${(m * 100).toFixed(m < 0.1 ? 1 : 0)} cm` : `${m.toFixed(2)} m`);
  if (!o.readRegion) { setDetailStatus(`Ortofoto: ${cm(baseRes)}/px`); return; }
  if (detailBusy) { scheduleDetail(); return; }
  const dist = camera.position.distanceTo(controls.target);
  const vh = viewport.clientHeight || 800;
  const pix = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / vh; // hedefte 1 ekran pikselinin yer boyu
  if (pix >= baseRes * 0.9) {
    if (t.detail) t.setDetail(null);
    t.detail = null;
    setDetailStatus(`Ortofoto: ${cm(baseRes)}/px`);
    return;
  }
  const need = Math.max(pix, fullRes);
  const half = (DETAIL_PX / 2) * need;
  const tgt = t.fromScene(controls.target);
  // Görünen ayak izi: ekran noktalarının hedef yüksekliğindeki yatay düzlemle kesişimi
  const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -controls.target.y);
  const rc = new THREE.Raycaster(), hit = new THREE.Vector3();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const fx of [-1, 0, 1]) for (const fy of [-1, 0, 1]) {
    rc.setFromCamera({ x: fx, y: fy }, camera);
    if (!rc.ray.intersectPlane(plane, hit)) continue;
    const m = t.fromScene(hit);
    x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y);
  }
  if (!(x1 > x0)) { x0 = tgt.x - half; x1 = tgt.x + half; y0 = tgt.y - half; y1 = tgt.y + half; }
  // Biraz pay bırak (küçük kaydırmalarda yeniden okumamak için), çözünürlük sınırına göre kırp
  const padX = (x1 - x0) * 0.15, padY = (y1 - y0) * 0.15;
  const region = {
    minX: Math.max(ob.minX, x0 - padX, tgt.x - half), maxX: Math.min(ob.maxX, x1 + padX, tgt.x + half),
    minY: Math.max(ob.minY, y0 - padY, tgt.y - half), maxY: Math.min(ob.maxY, y1 + padY, tgt.y + half),
  };
  if (!(region.maxX > region.minX && region.maxY > region.minY)) { t.setDetail(null); t.detail = null; return; }
  const cur = t.detail;
  if (cur) {
    const cb = cur.bounds, curRes = (cb.maxX - cb.minX) / cur.width;
    const inside = (x, y) => x >= cb.minX && x <= cb.maxX && y >= cb.minY && y <= cb.maxY;
    // Görünen alanın çekirdeği mevcut ayrıntıda ve çözünürlük yeterliyse yeniden okuma
    const core = { minX: Math.max(region.minX, x0), maxX: Math.min(region.maxX, x1), minY: Math.max(region.minY, y0), maxY: Math.min(region.maxY, y1) };
    if (inside(core.minX, core.minY) && inside(core.maxX, core.maxY) && curRes <= need * 1.6 && curRes >= need * 0.4) return;
  }
  const seq = ++detailSeq;
  detailBusy = true;
  try {
    const d = await o.readRegion(region, DETAIL_PX);
    if (seq === detailSeq && state.terrain === t && state.ortho === o) {
      t.setDetail(d, renderer);
      if (d) setDetailStatus(`Ortofoto: ${cm((d.bounds.maxX - d.bounds.minX) / d.width)}/px (özgün ${cm(fullRes)})`);
    }
  } catch (e) { console.warn('Ayrıntı dokusu okunamadı', e); }
  detailBusy = false;
}

// ------------------------------------------------------------------ Yükleme
function setLoading(text) {
  $('loading').hidden = !text;
  if (text) $('loadingText').textContent = text;
}
function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
}
function confirmDialog(msg) {
  return new Promise((resolve) => {
    const d = $('dialog');
    $('dialogText').textContent = msg;
    d.hidden = false;
    const done = (v) => { d.hidden = true; $('dlgOk').onclick = $('dlgCancel').onclick = null; resolve(v); };
    $('dlgOk').onclick = () => done(true);
    $('dlgCancel').onclick = () => done(false);
  });
}
function showError(e) {
  console.error(e);
  setLoading(null);
  toast('Hata: ' + (e?.message || e), 'error');
}

const filePath = (f) => window.desktop?.pathForFile(f) || f.path || null;

async function loadDemFile(file, { refit = true } = {}) {
  try {
    setLoading(`DEM okunuyor: ${file.name}`);
    const dem = await loadDEM(file);
    const keepOrtho = state.ortho && state.dem && state.dem.crs.label === dem.crs.label ? state.ortho : null;
    if (!keepOrtho) state.orthoSource = null;
    state.demSource = { name: file.name, path: filePath(file) };
    applyData(dem, keepOrtho, refit);
    markDirty();
  } catch (e) { showError(e); }
  setLoading(null);
}

async function loadOrthoFiles(fileList) {
  const files = Array.from(fileList); // FileList, input temizlenince boşalır
  if (!state.dem) { toast('Önce bir DEM yükleyin.', 'error'); return; }
  try {
    setLoading('Ortofoto okunuyor…');
    const maxTex = Math.min(renderer.capabilities.maxTextureSize, 8192);
    const ortho = await loadOrtho(files, state.dem.crs, maxTex);
    if (!ortho.bounds) ortho.bounds = { ...state.dem.bounds }; // georef yoksa DEM kapsamına ger
    const b = state.dem.bounds, o = ortho.bounds;
    const overlap = Math.min(b.maxX, o.maxX) > Math.max(b.minX, o.minX) && Math.min(b.maxY, o.maxY) > Math.max(b.minY, o.minY);
    if (!overlap) {
      setLoading(null);
      if (!(await confirmDialog('Ortofoto ile DEM kapsamları çakışmıyor (farklı koordinat sistemi olabilir). Ortofoto DEM kapsamına gerilsin mi?'))) return;
    }
    if (!overlap) ortho.bounds = { ...b };
    state.orthoSource = { name: ortho.name, paths: files.map(filePath).filter(Boolean) };
    applyData(state.dem, ortho, false);
    $('style').value = 'ortho';
    setStyle('ortho');
    markDirty();
  } catch (e) { showError(e); }
  setLoading(null);
}

let resolveDemo = null;
function loadDemo() {
  setLoading('Demo verisi oluşturuluyor…');
  setTimeout(() => {
    try {
      const { dem, ortho } = createDemoData();
      state.demSource = { name: dem.name, demo: true };
      state.orthoSource = { name: ortho.name, demo: true };
      applyData(dem, ortho, true);
      markDirty();
    } catch (e) { showError(e); }
    setLoading(null);
    resolveDemo?.();
    resolveDemo = null;
  }, 30);
}

function applyData(dem, ortho, refit) {
  const prev = state.terrain;
  if (prev) { terrainRoot.remove(prev.group); prev.dispose(); }
  state.dem = dem;
  state.ortho = ortho;
  const t = new Terrain(dem, ortho, { maxSide: state.detail, renderer });
  const b = dem.bounds;
  t.size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  t.setExaggeration(state.exag);
  state.terrain = t;
  terrainRoot.add(t.group);
  setStyle(ortho ? $('style').value : 'hypso');
  t.wire.visible = $('chkWire').checked;
  // Var olan nesnelerin kotlarını yeni DEM'den güncelle
  for (const f of state.features) {
    if (!f.manualZ) for (const p of f.verts) { const z = dem.sample(p.x, p.y); if (z === z) p.z = z; }
    f.volume = null;
    f.computeStats(dem);
  }
  surfRoot.scale.y = state.exag;
  rebuildAll();
  rebuildSurfaceObjs();
  t.detail = null;
  scheduleDetail();
  updateContours();
  reapplyMap();
  $('welcome').hidden = true;
  $('stCrs').textContent = `KKS: ${dem.crs.label}`;
  updateLayerInfo();
  if (refit || !prev) fitView();
  renderProps();
}

function updateLayerInfo() {
  const d = state.dem, o = state.ortho;
  if (!d) return;
  const b = d.bounds;
  const [x0, y0] = d.crs.toWorld(b.minX, b.minY), [x1, y1] = d.crs.toWorld(b.maxX, b.maxY);
  const dig = d.crs.geographic ? 6 : 2;
  $('layerInfo').innerHTML = `
    <div class="layer"><b title="${esc(d.name)}">⛰ ${esc(d.name)}</b>
      <div class="small muted">${d.width} × ${d.height} hücre, ${fmt(d.resX, 3)} m<br>
      Kot: ${fmt(d.minZ)} – ${fmt(d.maxZ)} m<br>
      X: ${x0.toFixed(dig)} – ${x1.toFixed(dig)}<br>Y: ${y0.toFixed(dig)} – ${y1.toFixed(dig)}<br>
      Görsel ağ adımı: ${state.terrain.grid.step} hücre</div></div>
    ${o ? `<div class="layer"><b title="${esc(o.name)}">🖼 ${esc(o.name)}</b>
      <div class="small muted">Doku: ${o.width} × ${o.height} px</div></div>` : '<div class="small muted">Ortofoto yok</div>'}
  `;
}

// ------------------------------------------------------------------ Kamera
function fitView(bounds) {
  const t = state.terrain;
  if (!t) return;
  const b = bounds || t.dem.bounds;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  const size = Math.max(b.maxX - b.minX, b.maxY - b.minY, 10);
  const z = t.dem.sample(cx, cy);
  const target = t.toScene(cx, cy, z === z ? z : (t.dem.minZ + t.dem.maxZ) / 2);
  controls.target.copy(target);
  camera.position.set(target.x, target.y + size * 0.75, target.z + size * 0.85);
  controls.update();
}
function topView() {
  const t = state.terrain;
  if (!t) return;
  const d = camera.position.distanceTo(controls.target);
  camera.position.set(controls.target.x, controls.target.y + d, controls.target.z + d * 0.001);
  controls.update();
}

// ------------------------------------------------------------------ Seçim / Ölçüm yardımcıları
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function pick(clientX, clientY) {
  if (!state.terrain) return null;
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const p = state.terrain.intersect(raycaster.ray);
  return p && p.z === p.z ? p : null;
}
function toScreen(p) {
  const v = state.terrain.toScene(p.x, p.y, p.z === p.z ? p.z : state.terrain.dem.minZ).project(camera);
  const r = canvas.getBoundingClientRect();
  return { x: (v.x + 1) / 2 * r.width, y: (1 - v.y) / 2 * r.height, behind: v.z > 1 };
}
function coordText(p) {
  const crs = state.dem.crs;
  const [x, y] = crs.toWorld(p.x, p.y);
  const d = crs.geographic ? 7 : 3;
  return { x: x.toFixed(d), y: y.toFixed(d), z: p.z === p.z ? p.z.toFixed(3) : '-' };
}

// ------------------------------------------------------------------ Araçlar
const HINTS = {
  nav: 'Sol sürükle: döndür · Sağ sürükle: kaydır · Tekerlek: yakınlaş · Tıkla: nesne seç · Seçili nesnenin köşelerini sürükleyerek düzenle',
  point: 'Arazi üzerine tıklayarak nokta okuyun. Esc: çık',
  polyline: 'Tıkla: köşe ekle · Çift tık / Enter / sağ tık: bitir · Geri al: Backspace · Esc: iptal',
  polygon: 'Tıkla: köşe ekle · Çift tık / Enter / sağ tık: alanı kapat · Geri al: Backspace · Esc: iptal',
};
function setTool(tool) {
  if (state.drawing) finishDrawing();
  state.tool = tool;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  viewport.classList.toggle('drawing', tool !== 'nav');
  $('hint').textContent = state.terrain ? HINTS[tool] : '';
  $('stTool').textContent = `Araç: ${{ nav: 'Gezin', point: 'Nokta', polyline: 'Çoklu çizgi', polygon: 'Alan' }[tool]}`;
}

function addVertex(p) {
  if (!state.drawing) state.drawing = { type: state.tool, verts: [] };
  const v = state.drawing.verts;
  const last = v[v.length - 1];
  if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1e-6) return;
  v.push({ x: p.x, y: p.y, z: p.z });
  updatePreview();
  markDirty();
}
function undoVertex() {
  if (!state.drawing) return;
  state.drawing.verts.pop();
  if (!state.drawing.verts.length) cancelDrawing(); else updatePreview();
}
function cancelDrawing() {
  state.drawing = null;
  updatePreview();
}
function finishDrawing() {
  const d = state.drawing;
  state.drawing = null;
  updatePreview();
  if (!d) return;
  const need = d.type === 'polygon' ? 3 : 2;
  if (d.verts.length < need) return;
  const f = new Feature(d.type, d.verts);
  addFeature(f);
  select(f);
}

function updatePreview() {
  $('drawBar').hidden = !state.drawing;
  disposeObject3D(previewObj);
  previewObj = null;
  const d = state.drawing, t = state.terrain;
  if (!d || !t) { $('hint').textContent = t ? HINTS[state.tool] : ''; return; }
  const pts = [...d.verts];
  if (state.hoverPoint) pts.push(state.hoverPoint);
  if (d.type === 'polygon' && pts.length > 2) pts.push(pts[0]);
  const g = new THREE.Group();
  const v = new THREE.Vector3();
  if (pts.length >= 2) {
    const pos = [];
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1], b = pts[k];
      const n = Math.min(400, Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (t.dem.res * t.grid.step))));
      for (let s = k === 1 ? 0 : 1; s <= n; s++) {
        const x = a.x + (b.x - a.x) * s / n, y = a.y + (b.y - a.y) * s / n;
        let z = t.meshHeight(x, y); if (z !== z) z = a.z;
        pos.push(...t.toScene(x, y, z + 0.05, v).toArray());
      }
    }
    g.add(makeLine(pos, 0xffeb3b, 2.5, true));
  }
  const vp = [];
  for (const p of d.verts) vp.push(...t.toScene(p.x, p.y, p.z, v).toArray());
  if (vp.length) g.add(makePoints(vp, 0xffeb3b, 9));
  tempRoot.add(g);
  previewObj = g;
  // canlı ölçüm ipucu
  let len = 0;
  for (let k = 1; k < pts.length; k++) len += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
  let txt = `${d.verts.length} köşe · ${d.type === 'polygon' ? 'Çevre' : 'Uzunluk'}: ${fmtLen(len)}`;
  if (d.type === 'polygon' && pts.length > 3) {
    let s = 0; const q = pts.slice(0, -1);
    for (let k = 0; k < q.length; k++) { const a = q[k], b = q[(k + 1) % q.length]; s += a.x * b.y - b.x * a.y; }
    txt += ` · Alan: ${fmtArea(Math.abs(s) / 2)}`;
  }
  const hp = state.hoverPoint;
  if (hp?.snapped) txt += ' · ⌖ köşeye yakalandı';
  if (hp?.angle !== undefined) txt += ` · ∠ ${hp.angle.toFixed(0)}°`;
  $('hint').textContent = txt + '  —  Enter/çift tık: bitir, Shift: 45° kılavuz, Esc: iptal';
}

// ------------------------------------------------------------------ Nesne yönetimi
function addFeature(f) {
  markDirty();
  state.features.push(f);
  f.computeStats(state.dem);
  rebuildFeature(f);
  renderList();
}
function removeFeature(f) {
  markDirty();
  if (f.design) { const sf = surfaceById(f.design.surfaceId); if (sf) removeSurface(sf); }
  if (state.sections?.f === f) closeSections();
  disposeObject3D(f.object3d);
  state.features = state.features.filter((x) => x !== f);
  if (state.selected === f) select(null);
  renderList();
}
function rebuildFeature(f) {
  if (!state.terrain) return;
  disposeObject3D(f.object3d);
  featureRoot.add(f.rebuild(state.terrain, { selected: f === state.selected, showLabels: state.showLabels }));
}
function rebuildAll() {
  for (const f of state.features) rebuildFeature(f);
  updatePreview();
  drawSectionLine();
}
function select(f) {
  const prev = state.selected;
  state.selected = f;
  if (prev && prev !== f && state.features.includes(prev)) rebuildFeature(prev);
  if (f) rebuildFeature(f);
  renderList();
  renderProps();
  showProfile(f);
}

function renderList() {
  const ul = $('objList');
  $('objCount').textContent = state.features.length;
  ul.innerHTML = '';
  for (const f of state.features) {
    const li = document.createElement('li');
    li.className = f === state.selected ? 'sel' : '';
    li.innerHTML = `<input type="checkbox" ${f.visible ? 'checked' : ''} title="Görünür"/>
      <span class="sw" style="background:${f.color}"></span>
      <span class="nm">${esc(f.name)}</span><span class="ty">${TYPE_LABEL[f.type]}</span>`;
    li.querySelector('input').addEventListener('click', (e) => {
      e.stopPropagation();
      f.visible = e.target.checked;
      rebuildFeature(f);
    });
    li.addEventListener('click', () => select(f));
    li.addEventListener('dblclick', () => zoomTo(f));
    ul.appendChild(li);
  }
}

function zoomTo(f) {
  if (!f.verts.length) return;
  const xs = f.verts.map((p) => p.x), ys = f.verts.map((p) => p.y);
  const pad = 15;
  fitView({ minX: Math.min(...xs) - pad, maxX: Math.max(...xs) + pad, minY: Math.min(...ys) - pad, maxY: Math.max(...ys) + pad });
}

const kv = (rows) => `<dl class="kv">${rows.filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;

function surfOptions(sel) {
  return state.surfaces.map((sf) => `<option value="surface:${sf.id}" ${sel === `surface:${sf.id}` ? 'selected' : ''}>Yüzey: ${esc(sf.name)}</option>`).join('');
}
const num = (v, d = 2) => (v === v && v !== undefined && v !== null ? Number(v).toFixed(d) : '');

function renderProps() {
  const f = state.selected, el = $('props');
  if (!f || !state.dem) { el.innerHTML = '<span class="muted">Bir nesne seçin veya çizin.</span>'; el.className = ''; return; }
  el.className = '';
  const s = f.stats;
  let body = `
    <div class="field"><label>Ad</label><input type="text" id="pName" value="${esc(f.name)}"/></div>
    <div class="field"><label>Kod</label><input type="text" id="pCode" value="${esc(f.code)}" placeholder="ör. BINA, YOL"/></div>
    <div class="field"><label>Renk</label><input type="color" id="pColor" value="${f.color}"/></div>
    <div class="muted small">${TYPE_LABEL[f.type]} · ${f.verts.length} köşe${f.manualZ ? ' · kotlar elle girildi' : ''}</div>`;
  if (f.type === 'point') {
    const c = coordText(f.verts[0]);
    body += kv([['X (Doğu)', c.x], ['Y (Kuzey)', c.y], ['Z (Kot)', c.z + ' m'],
      ...state.surfaces.map((sf) => { const z = sf.surface.sample(f.verts[0].x, f.verts[0].y); return [esc(sf.name), z === z ? `${z.toFixed(3)} m (Δ ${(f.verts[0].z - z).toFixed(3)})` : '-']; })]);
    body += `<div class="row"><button id="pCopy">Koordinatı kopyala</button></div>`;
  } else if (f.type === 'polyline' && s) {
    body += kv([
      ['2B uzunluk', fmtLen(s.len2d)], ['3B uzunluk (köşeler)', fmtLen(s.len3d)], ['Yüzey uzunluğu', fmtLen(s.surf)],
      ['Başlangıç Z', fmt(f.verts[0].z, 3)], ['Bitiş Z', fmt(f.verts[f.verts.length - 1].z, 3)], ['ΔZ', fmt(s.dz, 3) + ' m'],
      ['Ortalama eğim', fmt(s.avgSlope) + ' %'], ['Maks. eğim', fmt(s.maxSlope) + ' %'],
      ['En düşük / yüksek', `${fmt(s.zmin)} / ${fmt(s.zmax)} m`], ['Toplam çıkış / iniş', `${fmt(s.gain)} / ${fmt(s.loss)} m`],
    ]);
    const sec = f.secParams || (f.secParams = { interval: 20, half: 25 });
    body += `<details class="box" open><summary>Enkesitler</summary>
      <div class="field"><label>Aralık (m)</label><input type="number" id="secInt" min="0.5" step="0.5" value="${sec.interval}"/></div>
      <div class="field"><label>Yarı gen. (m)</label><input type="number" id="secHalf" min="1" step="1" value="${sec.half}"/></div>
      <div class="row"><button id="secShow" class="primary">Enkesitleri göster</button><button id="secCsv">CSV</button></div></details>`;
    const dp = f.designParams?.kind === 'corridor' ? f.designParams : { kind: 'corridor', width: 6, cutSlope: 1, fillSlope: 1.5 };
    body += `<details class="box"><summary>Yol / kanal tasarımı</summary>
      <div class="muted small">Merkez hattı kotları köşe kotlarından alınır. Boyuna eğim vermek için:</div>
      <div class="field"><label>Başl. kotu</label><input type="number" id="grStart" step="0.01" value="${num(f.verts[0].z)}"/></div>
      <div class="field"><label>Eğim (%)</label><input type="number" id="grPct" step="0.1" value="${num(s.avgSlope, 2)}"/></div>
      <div class="row"><button id="grApply">Eğimi uygula</button><button id="grReset">Kotları araziden al</button></div>
      <div class="field"><label>Genişlik (m)</label><input type="number" id="dWidth" min="0" step="0.5" value="${dp.width}"/></div>
      ${slopeFields(dp)}
      <div class="row"><button id="dRun" class="primary">Tasarla</button>${f.design ? '<button id="dMap">Kazı/dolgu haritası</button><button id="dDel" class="danger">Tasarımı sil</button>' : ''}</div>
      ${designResult(f)}</details>`;
    body += `<details class="box"><summary>Aralıklı nokta</summary>
      <div class="field"><label>Aralık (m)</label><input type="number" id="ipInt" min="0.1" step="0.5" value="${f.ipInt || 10}"/></div>
      <div class="row"><button id="ipRun">Çizgi boyunca nokta üret</button></div></details>`;
  } else if (f.type === 'polygon' && s) {
    body += kv([
      ['2B alan', fmtArea(s.area2d)], ['3B yüzey alanı', fmtArea(s.surfArea)],
      ['2B çevre', fmtLen(s.perimeter2d)], ['3B çevre', fmtLen(s.perimeter3d)],
      ['Z en düşük', fmt(s.zmin, 3) + ' m'], ['Z ortalama', fmt(s.zmean, 3) + ' m'], ['Z en yüksek', fmt(s.zmax, 3) + ' m'],
      s.nodata ? ['NoData hücre', s.nodata] : null,
    ]);
    const vb = f.volumeBase, v = f.volume;
    const modeVal = vb.mode === 'surface' ? `surface:${vb.surfaceId}` : vb.mode;
    body += `<div class="box"><h4>Hacim / stok (kazı / dolgu)</h4>
      <div class="field"><label>Taban</label><select id="vMode">
        <option value="tin">Sınırdan üçgenlenmiş yüzey</option>
        <option value="lowest">Sınırın en düşük noktası</option>
        <option value="highest">Sınırın en yüksek noktası</option>
        <option value="mean">Sınır ortalama kotu</option>
        <option value="fixed">Sabit kot</option>
        ${surfOptions(modeVal)}
      </select></div>
      <div class="field" id="vFixedRow" ${vb.mode === 'fixed' ? '' : 'hidden'}><label>Kot (m)</label><input type="number" step="0.01" id="vZ" value="${vb.z || fmtPlain(s.zmin)}"/></div>
      <div class="field"><label>Yoğunluk</label><input type="number" step="0.01" min="0" id="vDens" value="${vb.density || ''}" placeholder="t/m³ (tonaj için)"/></div>
      <div class="row"><button id="vCalc" class="primary">Hacim hesapla</button></div>
      ${v ? kv([
        ['Taban', v.mode === 'tin' ? 'Üçgenlenmiş sınır' : v.mode === 'surface' ? `Yüzey: ${esc(v.surfaceName)}` : fmt(v.baseZ, 3) + ' m'],
        ['<span class="cut">Kazı (taban üstü)</span>', `<span class="cut">${fmtVol(v.cut)}</span>`],
        ['<span class="fill">Dolgu (taban altı)</span>', `<span class="fill">${fmtVol(v.fill)}</span>`],
        ['Net (kazı − dolgu)', fmtVol(v.net)],
        v.tonnage ? ['Tonaj (net)', `${fmt(v.tonnage.net)} t`] : null,
        v.tonnage ? ['Tonaj kazı / dolgu', `${fmt(v.tonnage.cut)} / ${fmt(v.tonnage.fill)} t`] : null,
        ['Hesaplanan alan', fmtArea(v.area)], ['Hücre sayısı', v.cells.toLocaleString('tr-TR')],
      ]) : '<div class="muted small" style="margin-top:6px">Stok yığını için “Sınırdan üçgenlenmiş yüzey”, kazı çukuru için “Sabit kot”, iki tarih arası için karşılaştırma yüzeyi seçin.</div>'}
    </div>`;
    const dp = f.designParams?.kind === 'pad' ? f.designParams : { kind: 'pad', zMode: 'flat', padZ: +fmtPlain(s.zmean), cutSlope: 1, fillSlope: 1.5 };
    body += `<details class="box"><summary>Platform / gölet tasarımı (şevli)</summary>
      <div class="field"><label>Taban</label><select id="dZMode"><option value="flat" ${dp.zMode !== 'vertex' ? 'selected' : ''}>Sabit kot</option><option value="vertex" ${dp.zMode === 'vertex' ? 'selected' : ''}>Köşe kotlarından eğimli</option></select></div>
      <div class="field" id="dPadRow" ${dp.zMode === 'vertex' ? 'hidden' : ''}><label>Kot (m)</label><input type="number" id="dPadZ" step="0.01" value="${num(dp.padZ)}"/></div>
      ${slopeFields(dp)}
      <div class="row"><button id="dRun" class="primary">Tasarla</button>${f.design ? '<button id="dMap">Kazı/dolgu haritası</button><button id="dDel" class="danger">Tasarımı sil</button>' : ''}</div>
      ${designResult(f)}</details>`;
    body += `<details class="box"><summary>Arazi örnekleme → TIN</summary>
      <div class="muted small">Alan içinde düzenli aralıklarla DEM'den nokta alıp sınırlı bir TIN yüzeyi üretir.</div>
      <div class="field"><label>Aralık (m)</label><input type="number" id="smpInt" min="0.1" step="0.5" value="${num(Math.max(state.dem.res, Math.sqrt(s.area2d / 3000)), 1)}"/></div>
      <div class="row"><button id="smpRun">Örnekle ve TIN oluştur</button></div></details>`;
  }
  if (f.type !== 'point') {
    body += `<details class="box"><summary>Köşe koordinatları (Z düzenlenebilir)</summary><table class="small vtable">
      ${f.verts.slice(0, 300).map((p, k) => { const c = coordText(p); return `<tr><td class="muted">${k + 1}</td><td>${c.x}</td><td>${c.y}</td><td><input type="number" step="0.001" data-vz="${k}" value="${p.z === p.z ? p.z.toFixed(3) : ''}"/></td></tr>`; }).join('')}
      </table></details>`;
  }
  body += `<div class="row"><button id="pZoom">Yakınlaş</button><button id="pDel" class="danger">Sil</button></div>`;
  el.innerHTML = body;

  el.querySelectorAll('input, select').forEach((i) => i.addEventListener('input', markDirty));
  $('pName').addEventListener('input', (e) => { f.name = e.target.value; renderListDebounced(); rebuildFeatureDebounced(f); });
  $('pCode').addEventListener('input', (e) => { f.code = e.target.value; });
  $('pColor').addEventListener('input', (e) => { f.color = e.target.value; rebuildFeature(f); renderList(); showProfile(f); });
  $('pZoom').addEventListener('click', () => zoomTo(f));
  $('pDel').addEventListener('click', () => removeFeature(f));
  $('pCopy')?.addEventListener('click', () => {
    const c = coordText(f.verts[0]);
    navigator.clipboard?.writeText(`${f.name}\t${c.x}\t${c.y}\t${c.z}`).catch(() => {});
    toast('Koordinat kopyalandı.');
  });
  el.querySelectorAll('[data-vz]').forEach((inp) => inp.addEventListener('change', () => {
    const k = +inp.dataset.vz, z = parseFloat(inp.value);
    if (!isFinite(z)) return;
    f.verts[k].z = z; f.manualZ = true; afterGeometryChange(f);
  }));

  if (f.type === 'polygon') {
    $('vMode').value = modeValOf(f.volumeBase);
    $('vMode').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v.startsWith('surface:')) { f.volumeBase.mode = 'surface'; f.volumeBase.surfaceId = +v.split(':')[1]; }
      else f.volumeBase.mode = v;
      $('vFixedRow').hidden = v !== 'fixed';
    });
    $('vCalc').addEventListener('click', () => {
      if (f.volumeBase.mode === 'fixed') f.volumeBase.z = parseFloat($('vZ').value);
      f.volumeBase.density = parseFloat($('vDens').value) || 0;
      setLoading('Hacim hesaplanıyor…');
      setTimeout(() => {
        try { featureVolume(f); markDirty(); } catch (e) { showError(e); }
        setLoading(null);
        renderProps();
      }, 20);
    });
    $('dZMode').addEventListener('change', (e) => { $('dPadRow').hidden = e.target.value === 'vertex'; });
    $('smpRun').addEventListener('click', () => sampleToTin(f, parseFloat($('smpInt').value)));
  }
  if (f.type === 'polyline') {
    $('secShow').addEventListener('click', () => { readSecParams(f); openSections(f); });
    $('secCsv').addEventListener('click', () => { readSecParams(f); exportSectionsCSV(f); });
    $('grApply').addEventListener('click', () => {
      f.verts = applyGrade(f.verts, parseFloat($('grStart').value), parseFloat($('grPct').value));
      f.manualZ = true; afterGeometryChange(f);
    });
    $('grReset').addEventListener('click', () => {
      for (const p of f.verts) { const z = state.dem.sample(p.x, p.y); if (z === z) p.z = z; }
      f.manualZ = false; afterGeometryChange(f);
    });
    $('ipRun').addEventListener('click', () => { f.ipInt = parseFloat($('ipInt').value); intervalPoints(f, f.ipInt); });
  }
  if (f.type !== 'point') {
    $('dRun').addEventListener('click', () => runDesign(f, readDesignParams(f)));
    $('dMap')?.addEventListener('click', () => { const id = `cutfill:${f.design.surfaceId}`; $('mapMode').value = id; setMap(id); });
    $('dDel')?.addEventListener('click', () => { const sf = surfaceById(f.design.surfaceId); if (sf) removeSurface(sf); f.design = null; renderProps(); });
  }
}
const modeValOf = (vb) => (vb.mode === 'surface' ? `surface:${vb.surfaceId}` : vb.mode);
const slopeFields = (dp) => `
  <div class="field"><label>Kazı şevi</label><input type="number" id="dCut" min="0.05" step="0.1" value="${dp.cutSlope}" title="Yatay:Düşey (ör. 1 → 1/1)"/></div>
  <div class="field"><label>Dolgu şevi</label><input type="number" id="dFill" min="0.05" step="0.1" value="${dp.fillSlope}" title="Yatay:Düşey (ör. 1.5 → 3/2)"/></div>
  <div class="muted small">Şevler Y:D (yatay/düşey) — 1.5 = 3/2 şev.</div>`;
function designResult(f) {
  const d = f.design;
  if (!d) return '';
  return `${d.stale ? '<div class="small" style="color:#ffb74d;margin-top:6px">Nesne değişti — yeniden tasarlayın.</div>' : ''}` + kv([
    ['<span class="cut">Kazı</span>', `<span class="cut">${fmtVol(d.cut)}</span>`],
    ['<span class="fill">Dolgu</span>', `<span class="fill">${fmtVol(d.fill)}</span>`],
    ['Net (kazı − dolgu)', fmtVol(d.net)],
    ['Etki alanı (şevler dahil)', fmtArea(d.area)],
    [d.kind === 'pad' ? 'Platform alanı' : 'Yol yüzeyi alanı', fmtArea(d.core)],
    d.step > 1 ? ['Hesap ızgarası', `${d.step}× DEM hücresi`] : null,
  ]);
}
function readDesignParams(f) {
  const p = { kind: f.type === 'polygon' ? 'pad' : 'corridor', cutSlope: parseFloat($('dCut').value), fillSlope: parseFloat($('dFill').value) };
  if (p.kind === 'pad') { p.zMode = $('dZMode').value; p.padZ = parseFloat($('dPadZ').value); }
  else p.width = parseFloat($('dWidth').value);
  return p;
}
function readSecParams(f) {
  f.secParams = { interval: Math.max(0.5, parseFloat($('secInt').value) || 20), half: Math.max(1, parseFloat($('secHalf').value) || 25) };
}
function afterGeometryChange(f) {
  f.volume = null;
  if (f.design) f.design.stale = true;
  f.computeStats(state.dem);
  rebuildFeature(f);
  renderProps();
  showProfile(f);
  markDirty();
}
const fmtPlain = (v) => (v === v ? v.toFixed(2) : '0');
let tList, tFeat;
const renderListDebounced = () => { clearTimeout(tList); tList = setTimeout(renderList, 200); };
const rebuildFeatureDebounced = (f) => { clearTimeout(tFeat); tFeat = setTimeout(() => rebuildFeature(f), 200); };

// ------------------------------------------------------------------ Profil
const chart = new ProfileChart($('profileCanvas'), (p) => {
  if (!p || p.z !== p.z || !state.terrain) { profileMarker.visible = false; return; }
  const pos = profileMarker.geometry.attributes.position;
  state.terrain.toScene(p.x, p.y, p.z).toArray(pos.array);
  pos.needsUpdate = true;
  profileMarker.visible = true;
});
function showProfile(f) {
  if (state.sections && state.sections.f !== f) closeSections(false);
  if (state.sections) { renderSection(); return; }
  const has = f && f.type !== 'point' && f.verts.length >= 2 && state.dem;
  document.body.classList.toggle('has-profile', !!has);
  $('secNav').hidden = true;
  profileMarker.visible = false;
  if (!has) { chart.setData(null); return; }
  const samplers = surfaceSamplers(f.color);
  if (samplers.length === 1) chart.setData(profile(f.verts, state.dem, f.type === 'polygon'), f.color, `Boyuna profil — ${f.name}`);
  else chart.setSeries(multiProfile(f.verts, state.dem, samplers, f.type === 'polygon'), `Boyuna profil — ${f.name}`);
}

// ------------------------------------------------------------------ Ekran-uzayı nesne seçimi
function featureAt(sx, sy, tol = 10) {
  let best = null, bestD = tol;
  for (const f of state.features) {
    if (!f.visible) continue;
    const sp = f.verts.map(toScreen);
    sp.forEach((p) => { if (!p.behind) { const d = Math.hypot(p.x - sx, p.y - sy); if (d < bestD) { bestD = d; best = f; } } });
    const n = f.type === 'polygon' ? sp.length : sp.length - 1;
    for (let k = 0; k < n; k++) {
      const a = sp[k], b = sp[(k + 1) % sp.length];
      if (a.behind || b.behind) continue;
      const d = segDist(sx, sy, a, b);
      if (d < bestD) { bestD = d; best = f; }
    }
  }
  return best;
}
function segDist(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / L)) : 0;
  return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
}
function handleAt(f, sx, sy, tol = 9) {
  if (!f) return -1;
  let idx = -1, bestD = tol;
  f.verts.forEach((p, k) => { const s = toScreen(p); const d = Math.hypot(s.x - sx, s.y - sy); if (!s.behind && d < bestD) { bestD = d; idx = k; } });
  return idx;
}

// ------------------------------------------------------------------ Fare olayları
let down = null;
canvas.addEventListener('pointerdown', (e) => {
  down = { x: e.clientX, y: e.clientY, button: e.button, t: performance.now() };
  if (state.tool === 'nav' && e.button === 0 && state.selected) {
    const r = canvas.getBoundingClientRect();
    const k = handleAt(state.selected, e.clientX - r.left, e.clientY - r.top);
    if (k >= 0) {
      state.drag = { f: state.selected, k };
      controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
    }
  }
});

let moveQueued = null;
canvas.addEventListener('pointermove', (e) => {
  if (moveQueued) { moveQueued = e; return; }
  moveQueued = e;
  requestAnimationFrame(() => { const ev = moveQueued; moveQueued = null; onMove(ev); });
});
function onMove(e) {
  if (!state.terrain) return;
  const p = guidedPick(e);
  state.hoverPoint = p;
  cursorMarker.material.color.set(state.snapHit ? 0x00e5ff : 0xffffff);
  if (p) {
    const c = coordText(p);
    $('stCoord').textContent = `X: ${c.x}   Y: ${c.y}   Z: ${c.z} m`;
    const pos = cursorMarker.geometry.attributes.position;
    state.terrain.toScene(p.x, p.y, p.z).toArray(pos.array);
    pos.needsUpdate = true;
    cursorMarker.visible = state.tool !== 'nav' || !!state.drag;
  } else {
    $('stCoord').textContent = 'X: -   Y: -   Z: -';
    cursorMarker.visible = false;
  }
  if (state.drag && p) {
    const { f, k } = state.drag;
    f.verts[k] = { x: p.x, y: p.y, z: f.manualZ ? f.verts[k].z : p.z };
    f.volume = null;
    if (f.design) f.design.stale = true;
    f.computeStats(state.dem);
    rebuildFeature(f);
  } else if (state.drawing) updatePreview();
}

canvas.addEventListener('pointerup', (e) => {
  if (state.drag) {
    const f = state.drag.f;
    state.drag = null;
    markDirty();
    controls.enabled = true;
    canvas.releasePointerCapture?.(e.pointerId);
    renderProps(); showProfile(f); renderList();
    down = null;
    return;
  }
  if (!down) return;
  const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
  const btn = down.button;
  down = null;
  if (moved > 5 || !state.terrain) return;
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;

  if (btn === 2) {
    if (state.drawing) { finishDrawing(); return; }
    // Sağ tık seçili nesnenin köşesine: köşeyi sil
    const f = state.selected, k = handleAt(f, sx, sy);
    if (f && k >= 0 && f.verts.length > (f.type === 'polygon' ? 3 : f.type === 'polyline' ? 2 : 1)) {
      f.verts.splice(k, 1); f.volume = null; markDirty(); f.computeStats(state.dem); rebuildFeature(f); renderProps(); showProfile(f);
    }
    return;
  }
  if (btn !== 0) return;
  if (state.tool === 'nav') {
    select(featureAt(sx, sy));
    return;
  }
  const p = guidedPick(e);
  if (!p) return;
  // Alan çizerken ilk köşeye yakalanınca alanı kapat
  if (state.tool === 'polygon' && p.snapFirst && state.drawing?.verts.length >= 3) { finishDrawing(); return; }
  if (state.tool === 'point') {
    const f = new Feature('point', [p]);
    addFeature(f);
    select(f);
  } else {
    // Çift tıklamada aynı yere ikinci köşe eklenmesin
    const v = state.drawing?.verts;
    const last = v && v[v.length - 1];
    if (last && !p.snapped) { const s = toScreen(last); if (Math.hypot(s.x - sx, s.y - sy) < 5) return; }
    addVertex(p);
  }
});
canvas.addEventListener('dblclick', (e) => {
  if (state.drawing) { finishDrawing(); return; }
  if (state.tool === 'nav') {
    // Çift tık: o noktayı dönme merkezi yap
    const p = pick(e.clientX, e.clientY);
    if (p) { const v = state.terrain.toScene(p.x, p.y, p.z); const d = v.clone().sub(controls.target); controls.target.add(d); camera.position.add(d); }
  }
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerleave', () => { cursorMarker.visible = false; state.hoverPoint = null; if (state.drawing) updatePreview(); });

// ------------------------------------------------------------------ Klavye
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { if (state.drawing) cancelDrawing(); else if (state.tool !== 'nav') setTool('nav'); else select(null); }
  else if (k === 'enter') finishDrawing();
  else if (k === 'backspace' || (k === 'z' && (e.ctrlKey || e.metaKey))) { if (state.drawing) { e.preventDefault(); undoVertex(); } }
  else if (k === 'delete' && state.selected) removeFeature(state.selected);
  else if (e.ctrlKey || e.metaKey || e.altKey) return;
  else if (k === 'v') setTool('nav');
  else if (k === 'p') setTool('point');
  else if (k === 'l') setTool('polyline');
  else if (k === 'a') setTool('polygon');
  else if (k === 'f') fitView();
  else if (k === 't') topView();
  else if (k === 'c') { $('chkContours').checked = !$('chkContours').checked; $('chkContours').dispatchEvent(new Event('change')); }
  else if (k === 's') { $('chkSnap').checked = !$('chkSnap').checked; state.snap = $('chkSnap').checked; }
});

// ------------------------------------------------------------------ Araç çubuğu
document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
$('btnOpenDem').onclick = $('wOpenDem').onclick = () => $('fileDem').click();
$('btnOpenOrtho').onclick = () => $('fileOrtho').click();
$('btnDemo').onclick = $('wDemo').onclick = loadDemo;
$('btnImport').onclick = () => $('fileImport').click();
$('fileDem').onchange = (e) => { if (e.target.files[0]) loadDemFile(e.target.files[0]); e.target.value = ''; };
$('fileOrtho').onchange = (e) => { if (e.target.files.length) loadOrthoFiles(e.target.files); e.target.value = ''; };
$('fileImport').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); };
$('btnFit').onclick = () => fitView();
$('btnTop').onclick = topView;
$('exag').addEventListener('input', (e) => {
  state.exag = parseFloat(e.target.value);
  $('exagVal').textContent = state.exag.toFixed(1) + '×';
  if (!state.terrain) return;
  // Kamera hedefini yeni ölçeğe taşı
  const tz = controls.target.y / state.terrain.exag;
  state.terrain.setExaggeration(state.exag);
  const dy = tz * state.exag - controls.target.y;
  controls.target.y += dy; camera.position.y += dy;
  surfRoot.scale.y = state.exag;
  rebuildAllDebounced();
});
let tAll;
const rebuildAllDebounced = () => { clearTimeout(tAll); tAll = setTimeout(rebuildAll, 120); };

function setStyle(v) {
  state.style = v;
  if (!state.terrain) return;
  if (v === 'ortho' || v === 'orthoLit') state.terrain.setStyle(state.ortho ? 'ortho' : 'hypso', v === 'orthoLit');
  else state.terrain.setStyle(v, true);
}
$('style').addEventListener('change', (e) => setStyle(e.target.value));
$('detail').addEventListener('change', (e) => {
  state.detail = parseInt(e.target.value, 10);
  if (state.dem) { setLoading('Ağ yeniden oluşturuluyor…'); setTimeout(() => { applyData(state.dem, state.ortho, false); setLoading(null); }, 20); }
});
$('chkLabels').addEventListener('change', (e) => { state.showLabels = e.target.checked; rebuildAll(); });
$('chkWire').addEventListener('change', (e) => { if (state.terrain) state.terrain.wire.visible = e.target.checked; });

document.querySelectorAll('[data-export]').forEach((b) => b.addEventListener('click', async () => {
  document.activeElement?.blur();
  const kind = b.dataset.export;
  if (!state.dem) { toast('Önce bir DEM yükleyin.', 'error'); return; }
  if (['landxml', 'contours', 'report'].includes(kind)) { exportExtra(kind); return; }
  if (!state.features.length) { toast('Dışa aktarılacak nesne yok.', 'error'); return; }
  const crs = state.dem.crs;
  let r;
  if (kind === 'geojson') r = await io.download('olcumler.geojson', io.toGeoJSON(state.features, crs), 'application/geo+json');
  if (kind === 'csv') r = await io.download('koordinatlar.csv', io.toCSV(state.features, crs), 'text/csv');
  if (kind === 'dxf') r = await io.download('olcumler.dxf', io.toDXF(state.features, crs), 'application/dxf');
  if (r && r !== 'saved' && r !== 'declined') toast('Dosya kaydedilemedi: ' + r, 'error');
}));

async function importFile(file) {
  if (!state.dem) { toast('Önce bir DEM yükleyin.', 'error'); return; }
  try {
    const text = await file.text();
    const items = /\.(geo)?json$/i.test(file.name) ? io.parseGeoJSON(text) : io.parsePointsCSV(text);
    const crs = state.dem.crs;
    let last = null, n = 0;
    for (const it of items) {
      const verts = it.coords.map(([x, y, z]) => {
        const [mx, my] = crs.toModel(x, y);
        const dz = state.dem.sample(mx, my);
        return { x: mx, y: my, z: z !== undefined && z !== null && !isNaN(z) ? z : dz };
      });
      if (verts.length < (it.type === 'polygon' ? 3 : it.type === 'polyline' ? 2 : 1)) continue;
      const f = new Feature(it.type, verts, { name: it.name, color: it.color, code: it.code });
      addFeature(f); last = f; n++;
    }
    if (last) select(last);
    toast(`${n} nesne içe aktarıldı.`);
  } catch (e) { showError(e); }
}

// ------------------------------------------------------------------ Yüzeyler (karşılaştırma DEM, TIN, tasarım)
let surfSeq = 1;
const SURF_COLORS = { dem: '#29b6f6', tin: '#ce93d8', design: '#ff9800' };
const SURF_KIND = { dem: 'Karşılaştırma', tin: 'TIN', design: 'Tasarım' };
const surfaceById = (id) => state.surfaces.find((x) => x.id === id);

const SURF_PALETTE = ['#ff9800', '#e040fb', '#00e5ff', '#76ff03', '#ff4081', '#ffd740', '#40c4ff', '#b388ff'];
function nextSurfColor(kind) {
  const used = new Set(state.surfaces.map((x) => x.color));
  return [SURF_COLORS[kind], ...SURF_PALETTE].find((c) => c && !used.has(c)) || SURF_PALETTE[state.surfaces.length % SURF_PALETTE.length];
}
function addSurface({ name, kind, surface, color, showMesh, source = null, path = null, boundary = null }) {
  const sf = { id: surfSeq++, name, kind, surface, color: color || nextSurfColor(kind), showMesh: showMesh ?? kind !== 'dem', source, path, boundary, obj: null };
  state.surfaces.push(sf);
  buildSurfaceObj(sf);
  renderSurfaces();
  markDirty();
  return sf;
}
function removeSurface(sf) {
  disposeObject3D(sf.obj);
  state.surfaces = state.surfaces.filter((x) => x !== sf);
  if (sf.source?.design?.surfaceId === sf.id) sf.source.design = null;
  for (const f of state.features) if (f.volumeBase.mode === 'surface' && f.volumeBase.surfaceId === sf.id) f.volumeBase.mode = 'tin';
  if (state.map.mode === `cutfill:${sf.id}`) setMap('');
  renderSurfaces();
  renderProps();
  if (state.selected) showProfile(state.selected);
  markDirty();
}
function buildSurfaceObj(sf) {
  disposeObject3D(sf.obj);
  sf.obj = null;
  if (!state.terrain || !sf.showMesh) return;
  sf.obj = buildSurfaceMesh(sf.surface, state.terrain, { color: sf.color, opacity: sf.kind === 'design' ? 0.6 : 0.45, wire: sf.kind === 'tin' });
  surfRoot.add(sf.obj);
}
function rebuildSurfaceObjs() { for (const sf of state.surfaces) buildSurfaceObj(sf); }
function surfaceSamplers(terrainColor = '#9ccc65') {
  return [
    { name: 'Arazi', color: terrainColor, sample: (x, y) => state.dem.sample(x, y) },
    ...state.surfaces.map((sf) => ({ name: sf.name, color: sf.color, sample: (x, y) => sf.surface.sample(x, y) })),
  ];
}
function renderSurfaces() {
  const ul = $('surfList');
  $('surfCount').textContent = state.surfaces.length;
  ul.innerHTML = state.surfaces.length ? '' : '<li class="muted small">Karşılaştırma DEM\'i, TIN veya tasarım ekleyin.</li>';
  for (const sf of state.surfaces) {
    const li = document.createElement('li');
    li.innerHTML = `<input type="checkbox" ${sf.showMesh ? 'checked' : ''} title="3B'de göster"/>
      <span class="sw" style="background:${sf.color}"></span>
      <span class="nm" title="${esc(sf.name)}">${esc(sf.name)}</span><span class="ty">${SURF_KIND[sf.kind]}</span>
      <button class="mini" title="Kazı/dolgu haritası">±</button><button class="mini danger" title="Sil">✕</button>`;
    const [chk] = li.querySelectorAll('input');
    const [bMap, bDel] = li.querySelectorAll('button');
    chk.addEventListener('change', () => { sf.showMesh = chk.checked; buildSurfaceObj(sf); });
    bMap.addEventListener('click', () => { const id = `cutfill:${sf.id}`; $('mapMode').value = id; setMap(id); });
    bDel.addEventListener('click', () => removeSurface(sf));
    ul.appendChild(li);
  }
  // Harita seçicisini güncelle
  const sel = $('mapMode'), cur = sel.value;
  sel.innerHTML = `<option value="">Yok</option><option value="elev">Kot renkleri</option><option value="slope">Eğim (°)</option>`
    + state.surfaces.map((sf) => `<option value="cutfill:${sf.id}">Kazı/dolgu: arazi − ${esc(sf.name)}</option>`).join('');
  sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
}

async function loadCompareDem(file) {
  if (!state.dem) { toast('Önce ana DEM\'i yükleyin.', 'error'); return null; }
  try {
    setLoading(`Karşılaştırma DEM'i okunuyor: ${file.name}`);
    const d = await loadDEM(file);
    if (d.crs.label !== state.dem.crs.label) toast(`Uyarı: koordinat sistemleri farklı görünüyor (${d.crs.label} / ${state.dem.crs.label}).`, 'error');
    // Ana DEM ile aynı model koordinatlarına getir (coğrafi veride orijin farkı)
    if (d.crs.geographic) {
      const [wx, wy] = d.crs.toWorld(d.originX, d.originY);
      [d.originX, d.originY] = state.dem.crs.toModel(wx, wy);
      d.crs = state.dem.crs;
    }
    const sf = addSurface({ name: file.name, kind: 'dem', surface: d, path: filePath(file) });
    toast(`Karşılaştırma yüzeyi eklendi: ${file.name}`);
    setLoading(null);
    return sf;
  } catch (e) { showError(e); }
  setLoading(null);
  return null;
}

// ------------------------------------------------------------------ Eş yükselti eğrileri
function updateContours() {
  const c = state.contours;
  disposeObject3D(c.obj);
  c.obj = null; c.lines = null;
  if (!c.on || !state.terrain) { $('ctInfo').textContent = ''; return; }
  const t = state.terrain, dem = state.dem, g = t.grid;
  const interval = c.interval || autoInterval(dem.minZ, dem.maxZ);
  const levels = levelsFor(dem.minZ, dem.maxZ, interval);
  const grid = { w: g.gw, h: g.gh, z: g.z, x: (i) => dem.cellX(g.cols[i]), y: (j) => dem.cellY(g.rows[j]) };
  const segs = contourSegments(grid, levels);
  const major = interval * 5;
  const isMajor = (L) => Math.abs(L / major - Math.round(L / major)) < 1e-6;
  const lift = Math.max(0.03, t.size * 0.0004);
  const posMaj = [], posMin = [];
  for (const [L, arr] of segs) {
    const out = isMajor(L) ? posMaj : posMin;
    for (let k = 0; k < arr.length; k += 2) out.push(arr[k] - t.ox, L - t.zBase + lift, -(arr[k + 1] - t.oy));
  }
  const grp = new THREE.Group();
  for (const [pos, color, op] of [[posMin, 0xffffff, 0.45], [posMaj, 0xffd54f, 0.95]]) {
    if (!pos.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const ls = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op }));
    ls.renderOrder = 3;
    grp.add(ls);
  }
  surfRoot.add(grp);
  c.obj = grp;
  c.segs = segs; c.isMajor = isMajor; c.used = interval;
  $('ctInfo').textContent = `${levels.length} eğri · ${interval} m aralık (ana: ${+major.toFixed(3)} m)`;
}
function contourLinesForExport() {
  const c = state.contours;
  if (!c.segs) return [];
  const out = [];
  for (const [L, arr] of c.segs) for (const pts of joinSegments(arr)) out.push({ z: L, pts, major: c.isMajor(L) });
  return out;
}

// ------------------------------------------------------------------ Tematik haritalar
function setMap(mode) {
  state.map.mode = mode;
  state.map.data = null;
  $('mapTolRow').hidden = !mode.startsWith('cutfill:');
  $('btnExtract').hidden = !mode.startsWith('cutfill:');
  if (!state.terrain || !mode) { state.terrain?.clearOverlay(); renderLegend(null); return; }
  setLoading('Harita hesaplanıyor…');
  setTimeout(() => {
    try {
      let m;
      if (mode === 'elev') m = elevationMap(state.dem);
      else if (mode === 'slope') m = slopeMap(state.dem);
      else {
        const sf = surfaceById(+mode.split(':')[1]);
        if (!sf) throw new Error('Yüzey bulunamadı.');
        m = cutFillMap(state.dem, sf.surface, Math.max(0, parseFloat($('mapTol').value) || 0));
        // toplamlar
        const g = m.grid, ca = g.px * g.py, tol = parseFloat($('mapTol').value) || 0;
        let cut = 0, fill = 0;
        for (const d of m.diff) { if (d !== d || Math.abs(d) < tol) continue; if (d > 0) cut += d * ca; else fill -= d * ca; }
        m.totals = { cut, fill, name: sf.name };
      }
      state.map.data = m;
      state.terrain.setOverlay(m.rgba, m.width, m.height, mode.startsWith('cutfill:') ? 0.85 : 0.7);
      renderLegend(m);
    } catch (e) { showError(e); }
    setLoading(null);
  }, 20);
}
function reapplyMap() { if (state.map.mode) setMap(state.map.mode); }
function renderLegend(m) {
  const el = $('legend');
  if (!m) { el.hidden = true; return; }
  const st = m.legend.stops;
  const lo = st[0][0], hi = st[st.length - 1][0];
  const grad = st.map(([v, c]) => `rgb(${c.map(Math.round).join(',')}) ${(((v - lo) / (hi - lo || 1)) * 100).toFixed(1)}%`).join(',');
  el.innerHTML = `<b>${m.legend.title}</b><div class="bar" style="background:linear-gradient(90deg,${grad})"></div>
    <div class="ends"><span>${fmt(lo, 1)}</span><span>${fmt(hi, 1)}</span></div>
    ${m.totals ? `<div class="small">Arazi − ${esc(m.totals.name)}<br><span class="cut">Kazı ${fmtVol(m.totals.cut)}</span><br><span class="fill">Dolgu ${fmtVol(m.totals.fill)}</span><br>Net ${fmtVol(m.totals.cut - m.totals.fill)}</div>` : ''}`;
  el.hidden = false;
}
function featureVolume(f) {
  const base = { ...f.volumeBase };
  if (base.mode === 'surface') {
    const sf = surfaceById(base.surfaceId);
    if (!sf) throw new Error('Seçilen yüzey artık yok.');
    base.sampler = (x, y) => sf.surface.sample(x, y);
    base.surfaceName = sf.name;
  }
  f.volume = computeVolume(f.verts, state.dem, base);
  return f.volume;
}

function extractAreas() {
  const m = state.map.data;
  if (!m?.diff) return;
  const sfId = +state.map.mode.split(':')[1];
  const tol = parseFloat($('mapTol').value) || 0;
  const rings = extractCutFillAreas(m, tol, Math.max(1, state.dem.cellArea * 16));
  let n = 0;
  for (const [kind, list] of Object.entries(rings)) {
    list.forEach((ring, k) => {
      const verts = ring.map(([x, y]) => ({ x, y, z: state.dem.sample(x, y) }));
      if (verts.length < 3) return;
      const f = new Feature('polygon', verts, {
        name: `${kind === 'cut' ? 'Kazı' : 'Dolgu'} alanı ${k + 1}`, color: kind === 'cut' ? '#ff5722' : '#2196f3',
        code: kind === 'cut' ? 'KAZI' : 'DOLGU', volumeBase: { mode: 'surface', surfaceId: sfId },
      });
      try { featureVolume(f); } catch { /* hacim sonradan hesaplanabilir */ }
      addFeature(f); n++;
    });
  }
  toast(`${n} kazı/dolgu alanı oluşturuldu (iç boşluklar dahil edilmez).`);
}

// ------------------------------------------------------------------ Çizim kılavuzları (yakalama, açı)
function snapAt(sx, sy, tol = 10) {
  let best = null, bd = tol;
  const consider = (p, extra) => {
    const s = toScreen(p);
    if (s.behind) return;
    const d = Math.hypot(s.x - sx, s.y - sy);
    if (d < bd) { bd = d; best = { x: p.x, y: p.y, z: p.z, snapped: true, ...extra }; }
  };
  for (const f of state.features) {
    if (!f.visible) continue;
    f.verts.forEach((p, k) => { if (!(state.drag && state.drag.f === f && state.drag.k === k)) consider(p); });
  }
  const dv = state.drawing?.verts;
  if (dv) dv.forEach((p, k) => consider(p, k === 0 && state.drawing.type === 'polygon' ? { snapFirst: true } : {}));
  return best;
}
function guidedPick(e) {
  const r = canvas.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  state.snapHit = null;
  if (state.snap && (state.tool !== 'nav' || state.drag)) {
    const s = snapAt(sx, sy);
    if (s) { state.snapHit = s; return s; }
  }
  let p = pick(e.clientX, e.clientY);
  const v = state.drawing?.verts;
  if (p && e.shiftKey && v?.length) {
    const last = v[v.length - 1];
    const ref = v.length >= 2 ? Math.atan2(last.y - v[v.length - 2].y, last.x - v[v.length - 2].x) : 0;
    const th = Math.atan2(p.y - last.y, p.x - last.x);
    const stepA = Math.PI / 4;
    const a = ref + Math.round((th - ref) / stepA) * stepA;
    const len = (p.x - last.x) * Math.cos(a) + (p.y - last.y) * Math.sin(a);
    const x = last.x + len * Math.cos(a), y = last.y + len * Math.sin(a);
    const z = state.dem.sample(x, y);
    let rel = ((a - ref) * 180) / Math.PI; rel = ((rel % 360) + 540) % 360 - 180;
    p = { x, y, z, angle: v.length >= 2 ? Math.abs(rel) : ((a * 180) / Math.PI + 360) % 360 };
    if (z !== z) return null;
  }
  return p;
}

// ------------------------------------------------------------------ Tasarım
function runDesign(f, params) {
  setLoading('Tasarım hesaplanıyor…');
  setTimeout(() => {
    try {
      const p = { ...params, verts: f.verts, name: `${f.name} tasarımı` };
      const r = gradeDesign(state.dem, p);
      if (f.design) { const old = surfaceById(f.design.surfaceId); if (old) removeSurface(old); }
      const sf = addSurface({ name: `${f.name} tasarımı`, kind: 'design', surface: r.surface, source: f });
      f.designParams = params;
      f.design = { surfaceId: sf.id, kind: params.kind, cut: r.cut, fill: r.fill, net: r.net, area: r.area, core: r.core, step: r.step, cutSlope: params.cutSlope, fillSlope: params.fillSlope, stale: false };
      toast(`Tasarım tamamlandı: kazı ${fmtVol(r.cut)}, dolgu ${fmtVol(r.fill)}`);
      renderProps();
      showProfile(f);
    } catch (e) { showError(e); }
    setLoading(null);
  }, 20);
}

// ------------------------------------------------------------------ TIN
let tinCount = 0;
function createTinFromFeatures() {
  if (!state.dem) { toast('Önce bir DEM yükleyin.', 'error'); return; }
  const pts = [];
  const boundaryF = state.selected?.type === 'polygon' ? state.selected : null;
  const spacing = state.dem.res * 2;
  for (const f of state.features) {
    if (!f.visible) continue;
    if (f.type === 'point') pts.push({ ...f.verts[0] });
    else {
      // Kırık hat: köşe kotları arasında doğrusal, sık noktalarla
      const ring = f.type === 'polygon' ? [...f.verts, f.verts[0]] : f.verts;
      for (let k = 1; k < ring.length; k++) {
        const a = ring[k - 1], b = ring[k], L = Math.hypot(b.x - a.x, b.y - a.y);
        const n = Math.min(500, Math.max(1, Math.ceil(L / Math.max(spacing, L / 500))));
        for (let s = 0; s <= n; s++) { const t = s / n; pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }); }
      }
    }
  }
  if (pts.length < 3) { toast('TIN için görünür nokta / çizgi / alan nesneleri gerekir (en az 3 nokta).', 'error'); return; }
  try {
    const tin = new TinSurface(pts, { boundary: boundaryF?.verts || null });
    addSurface({ name: `TIN ${++tinCount}`, kind: 'tin', surface: tin, boundary: boundaryF?.verts || null });
    toast(`TIN oluşturuldu: ${tin.pts.length} nokta, ${tin.triangleCount} üçgen${boundaryF ? ` (sınır: ${boundaryF.name})` : ''}.`);
  } catch (e) { showError(e); }
}
function sampleToTin(f, spacing) {
  if (!(spacing > 0)) return;
  const b = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const p of f.verts) { b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x); b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y); }
  const count = ((b.maxX - b.minX) / spacing) * ((b.maxY - b.minY) / spacing);
  if (count > 400000) { toast(`Aralık çok küçük (~${Math.round(count).toLocaleString('tr-TR')} nokta). Daha büyük aralık girin.`, 'error'); return; }
  const pts = f.verts.map((p) => ({ x: p.x, y: p.y, z: state.dem.sample(p.x, p.y) }));
  for (let y = b.minY + spacing / 2; y < b.maxY; y += spacing) for (let x = b.minX + spacing / 2; x < b.maxX; x += spacing) {
    if (!pointInPoly(x, y, f.verts)) continue;
    const z = state.dem.sample(x, y);
    if (z === z) pts.push({ x, y, z });
  }
  try {
    const tin = new TinSurface(pts, { boundary: f.verts });
    addSurface({ name: `${f.name} örnek TIN`, kind: 'tin', surface: tin, boundary: f.verts.map((p) => ({ ...p })) });
    toast(`Örnekleme: ${tin.pts.length} nokta, ${tin.triangleCount} üçgen.`);
  } catch (e) { showError(e); }
}
function pointInPoly(x, y, verts) {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const a = verts[i], b = verts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// ------------------------------------------------------------------ Aralıklı nokta / koordinatla nokta
function intervalPoints(f, step) {
  if (!(step > 0)) return;
  let total = 0;
  for (let k = 1; k < f.verts.length; k++) total += Math.hypot(f.verts[k].x - f.verts[k - 1].x, f.verts[k].y - f.verts[k - 1].y);
  const n = Math.floor(total / step) + 1;
  if (n > 2000) { toast(`${n} nokta çok fazla; aralığı büyütün.`, 'error'); return; }
  let made = 0, acc = 0, next = 0;
  for (let k = 1; k < f.verts.length && made < n; k++) {
    const a = f.verts[k - 1], b = f.verts[k], L = Math.hypot(b.x - a.x, b.y - a.y);
    while (next <= acc + L + 1e-9 && made < n) {
      const t = L ? (next - acc) / L : 0;
      const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
      const z = f.manualZ ? a.z + (b.z - a.z) * t : state.dem.sample(x, y);
      const pf = new Feature('point', [{ x, y, z }], { name: `${f.name} ${stationText(next)}`, color: f.color, code: f.code });
      state.features.push(pf); pf.computeStats(state.dem); rebuildFeature(pf);
      made++; next += step;
    }
    acc += L;
  }
  renderList(); markDirty();
  toast(`${made} nokta oluşturuldu.`);
}
function addPointByXY() {
  if (!state.dem) { toast('Önce bir DEM yükleyin.', 'error'); return; }
  const x = parseFloat($('xyX').value), y = parseFloat($('xyY').value);
  if (!isFinite(x) || !isFinite(y)) { toast('Geçerli X ve Y girin.', 'error'); return; }
  const [mx, my] = state.dem.crs.toModel(x, y);
  const z = state.dem.sample(mx, my);
  if (z !== z) toast('Nokta DEM kapsamı dışında veya NoData; Z boş kalacak.', 'error');
  const f = new Feature('point', [{ x: mx, y: my, z }], { name: $('xyName').value || undefined });
  addFeature(f); select(f);
}

// ------------------------------------------------------------------ Enkesitler
let sectionObj = null;
function openSections(f) {
  const sp = f.secParams || { interval: 20, half: 25 };
  const list = crossSections(f.verts, surfaceSamplers(f.color), sp.interval, sp.half, state.dem.res);
  if (!list.length) return;
  state.sections = { f, list, idx: 0 };
  $('secSlider').max = list.length - 1;
  $('secSlider').value = 0;
  renderSection();
}
function closeSections(redraw = true) {
  state.sections = null;
  $('secNav').hidden = true;
  drawSectionLine();
  if (redraw && state.selected) showProfile(state.selected);
}
function renderSection() {
  const S = state.sections;
  if (!S) return;
  document.body.classList.add('has-profile');
  $('secNav').hidden = false;
  const sec = S.list[S.idx];
  $('secLabel').textContent = `${S.idx + 1}/${S.list.length} · ${stationText(sec.station)}`;
  chart.setSeries(sec.series, `Enkesit ${stationText(sec.station)} — ${S.f.name}`, { centerLine: true, equalScale: true });
  drawSectionLine();
}
function drawSectionLine() {
  disposeObject3D(sectionObj);
  sectionObj = null;
  const S = state.sections, t = state.terrain;
  if (!S || !t) return;
  const sec = S.list[S.idx];
  const pos = [], v = new THREE.Vector3();
  for (const p of sec.series[0].pts) {
    let z = t.meshHeight(p.x, p.y); if (z !== z) continue;
    pos.push(...t.toScene(p.x, p.y, z + 0.05, v).toArray());
  }
  if (pos.length < 6) return;
  sectionObj = makeLine(pos, 0xffffff, 2.5, true);
  tempRoot.add(sectionObj);
}
async function exportSectionsCSV(f) {
  const sp = f.secParams;
  const list = crossSections(f.verts, surfaceSamplers(f.color), sp.interval, sp.half, state.dem.res);
  const crs = state.dem.crs;
  // Dünya koordinatına çevir
  for (const s of list) for (const ser of s.series) for (const p of ser.pts) [p.x, p.y] = crs.toWorld(p.x, p.y);
  await io.download(`${f.name}_enkesitler.csv`, io.sectionsToCSV(list, stationText), 'text/csv');
}

// ------------------------------------------------------------------ Ek dışa aktarmalar
async function exportExtra(kind) {
  const crs = state.dem.crs;
  let r;
  if (kind === 'landxml') {
    const surfaces = state.surfaces.map((sf) => {
      const m = sf.kind === 'tin' ? sf.surface.toMesh() : gridToMesh(sf.surface);
      return { name: sf.name, ...m };
    });
    if (!surfaces.length && !state.features.length) { toast('Dışa aktarılacak yüzey veya nesne yok. TIN/tasarım oluşturun.', 'error'); return; }
    const xml = io.toLandXML({
      surfaces,
      points: state.features.filter((f) => f.type === 'point'),
      lines: state.features.filter((f) => f.type !== 'point'),
    }, crs, state.projectPath?.split(/[\\/]/).pop() || 'DNM Arazi 3B');
    r = await io.download('arazi.xml', xml, 'application/xml');
  } else if (kind === 'contours') {
    if (!state.contours.on) { $('chkContours').checked = true; state.contours.on = true; updateContours(); }
    const lines = contourLinesForExport();
    if (!lines.length) { toast('Eş yükselti eğrisi yok.', 'error'); return; }
    r = await io.download(`esyukselti_${state.contours.used}m.dxf`, io.contoursToDXF(lines, crs), 'application/dxf');
  } else if (kind === 'report') {
    const html = buildReport({ dem: state.dem, ortho: state.ortho, features: state.features, surfaces: state.surfaces, projectName: state.projectPath?.split(/[\\/]/).pop() || 'Adsız proje' });
    r = await io.download('olcum_raporu.html', html, 'text/html');
  }
  if (r && r !== 'saved' && r !== 'declined') toast('Dosya kaydedilemedi: ' + r, 'error');
}

// ------------------------------------------------------------------ Proje: yüzeyleri geri yükle
async function restoreSurfaces(project, crs) {
  const toModel = ([x, y, z]) => { const [mx, my] = crs.toModel(x, y); return { x: mx, y: my, z: z ?? NaN }; };
  for (const it of project.surfaces || []) {
    try {
      if (it.kind === 'dem') {
        if (window.desktop && it.path) {
          const r = await window.desktop.readFile(it.path);
          const sf = await loadCompareDem(new File([r.data], r.name));
          if (sf) { sf.path = it.path; sf.name = it.name; sf.color = it.color; sf.showMesh = !!it.showMesh; buildSurfaceObj(sf); }
        } else toast(`Karşılaştırma DEM'i yeniden açılmalı: ${it.name}`, 'error');
      } else if (it.kind === 'tin') {
        const boundary = it.boundary ? it.boundary.map(toModel) : null;
        const tin = new TinSurface(it.points.map(toModel), { boundary });
        const sf = addSurface({ name: it.name, kind: 'tin', surface: tin, color: it.color, showMesh: it.showMesh, boundary });
        tinCount++;
        void sf;
      } else if (it.kind === 'design') {
        const f = state.features[it.featureIndex];
        if (f?.designParams) {
          const r = gradeDesign(state.dem, { ...f.designParams, verts: f.verts, name: it.name });
          const sf = addSurface({ name: it.name, kind: 'design', surface: r.surface, source: f, color: it.color, showMesh: it.showMesh });
          f.design = { surfaceId: sf.id, kind: f.designParams.kind, cut: r.cut, fill: r.fill, net: r.net, area: r.area, core: r.core, step: r.step, cutSlope: f.designParams.cutSlope, fillSlope: f.designParams.fillSlope };
        }
      }
    } catch (e) { console.error(e); toast(`Yüzey yüklenemedi: ${it.name} (${e.message})`, 'error'); }
  }
}

// ------------------------------------------------------------------ Analiz paneli bağlantıları
$('chkContours').addEventListener('change', (e) => { state.contours.on = e.target.checked; updateContours(); markDirty(); });
$('ctInterval').addEventListener('change', (e) => { const v = parseFloat(e.target.value); state.contours.interval = v > 0 ? v : null; updateContours(); markDirty(); });
$('btnContourDxf').onclick = () => state.dem ? exportExtra('contours') : toast('Önce bir DEM yükleyin.', 'error');
$('mapMode').addEventListener('change', (e) => setMap(e.target.value));
$('mapTol').addEventListener('change', () => reapplyMap());
$('btnExtract').onclick = extractAreas;
$('btnCompare').onclick = () => (state.dem ? $('fileCompare').click() : toast('Önce ana DEM\'i yükleyin.', 'error'));
$('fileCompare').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadCompareDem(f); };
$('btnTin').onclick = createTinFromFeatures;
$('btnReport').onclick = () => (state.dem ? exportExtra('report') : toast('Önce bir DEM yükleyin.', 'error'));
$('chkSnap').addEventListener('change', (e) => { state.snap = e.target.checked; });
$('btnAddXY').onclick = () => { $('xyForm').hidden = !$('xyForm').hidden; };
$('xyAdd').onclick = addPointByXY;
$('secPrev').onclick = () => { const S = state.sections; if (S && S.idx > 0) { S.idx--; $('secSlider').value = S.idx; renderSection(); } };
$('secNext').onclick = () => { const S = state.sections; if (S && S.idx < S.list.length - 1) { S.idx++; $('secSlider').value = S.idx; renderSection(); } };
$('secSlider').addEventListener('input', (e) => { const S = state.sections; if (S) { S.idx = +e.target.value; renderSection(); } });
$('secBack').onclick = () => closeSections();
renderSurfaces();

// ------------------------------------------------------------------ Proje (.dnm)
function markDirty() {
  if (!state.dirty) { state.dirty = true; updateTitle(); }
}
function updateTitle() {
  const name = state.projectPath ? state.projectPath.split(/[\\/]/).pop() : 'Adsız proje';
  const t = `${state.dirty ? '• ' : ''}${name} — DNM Arazi 3B`;
  document.title = t;
  window.desktop?.setTitle(t);
}
window.addEventListener('beforeunload', (e) => {
  if (state.dirty && state.features.length) { e.preventDefault(); e.returnValue = ''; }
});

function projectData() {
  const crs = state.dem?.crs;
  const w = (p) => { const [x, y] = crs ? crs.toWorld(p.x, p.y) : [p.x, p.y]; return [x, y, p.z === p.z ? p.z : null]; };
  const t = controls.target, c = camera.position, tr = state.terrain;
  return {
    format: 'dnm-arazi3b', version: 1, savedAt: new Date().toISOString(),
    crs: crs?.label || null,
    dem: state.demSource,
    ortho: state.orthoSource,
    view: {
      exag: state.exag, style: $('style').value, detail: state.detail, labels: state.showLabels,
      target: tr ? tr.fromScene(t) : null, camera: tr ? tr.fromScene(c) : null,
    },
    contours: { on: state.contours.on, interval: state.contours.interval },
    map: state.map.mode ? {
      mode: state.map.mode.startsWith('cutfill:') ? 'cutfill' : state.map.mode,
      surface: state.map.mode.startsWith('cutfill:') ? state.surfaces.findIndex((x) => x.id === +state.map.mode.split(':')[1]) : -1,
      tol: parseFloat($('mapTol').value) || 0,
    } : null,
    features: state.features.map((f) => ({
      type: f.type, name: f.name, color: f.color, code: f.code, visible: f.visible,
      volumeBase: { ...f.volumeBase, sampler: undefined }, volume: f.volume, verts: f.verts.map(w),
      manualZ: !!f.manualZ, designParams: f.designParams || null,
    })),
    surfaces: state.surfaces.map((sf) => ({
      kind: sf.kind, name: sf.name, color: sf.color, showMesh: sf.showMesh,
      path: sf.path || null,
      points: sf.kind === 'tin' ? sf.surface.pts.map(w) : undefined,
      boundary: sf.kind === 'tin' && sf.boundary ? sf.boundary.map(w) : undefined,
      featureIndex: sf.kind === 'design' ? state.features.indexOf(sf.source) : undefined,
    })),
  };
}

async function saveProject(saveAs = false) {
  if (!state.dem) { toast('Kaydedilecek veri yok.', 'error'); return; }
  const data = projectData();
  if (window.desktop) {
    const p = await window.desktop.saveProject(data, saveAs ? null : state.projectPath);
    if (!p) return;
    state.projectPath = p;
  } else {
    const r = await io.download('proje.dnm', JSON.stringify(data, null, 1), 'application/json');
    if (r !== 'saved') return;
  }
  state.dirty = false;
  updateTitle();
  toast('Proje kaydedildi.');
}

async function openProjectFromDesktop(path) {
  if (!window.desktop) return;
  if (!path) path = await window.desktop.openProjectDialog();
  if (!path) return;
  if (state.dirty && state.features.length && !(await confirmDialog('Kaydedilmemiş değişiklikler kaybolacak. Devam edilsin mi?'))) return;
  try {
    setLoading('Proje açılıyor…');
    const { project, missing } = await window.desktop.loadProject(path);
    const toFile = async (p) => { const r = await window.desktop.readFile(p); return new File([r.data], r.name); };
    await restoreProject(project, async (src) => {
      if (src?.demo) return 'demo';
      return src?.path ? toFile(src.path) : null;
    }, async (src) => (src?.paths?.length ? Promise.all(src.paths.map(toFile)) : null));
    // Dosyalardan okunan yolları koru
    if (project.dem?.path) state.demSource = { name: project.dem.name, path: project.dem.path };
    if (project.ortho?.paths?.length) state.orthoSource = { name: project.ortho.name, paths: project.ortho.paths };
    state.projectPath = path;
    state.dirty = false;
    updateTitle();
    if (missing.length) toast('Bulunamayan dosyalar: ' + missing.join(', ') + ' — DEM / ortofotoyu yeniden açın.', 'error');
  } catch (e) { showError(e); }
  setLoading(null);
}

async function openProjectFromText(text) {
  try {
    const project = JSON.parse(text);
    await restoreProject(project, async (src) => (src?.demo ? 'demo' : null), async () => null);
    state.dirty = false;
    updateTitle();
    if (!project.dem?.demo && !state.dem) toast('Projedeki nesneleri görmek için önce DEM\'i açın, sonra projeyi yeniden yükleyin.', 'error');
  } catch (e) { showError(e); }
}

async function restoreProject(project, getDem, getOrtho) {
  if (project.format !== 'dnm-arazi3b') throw new Error('Geçerli bir DNM proje dosyası değil.');
  // Mevcut nesneleri ve yüzeyleri temizle
  for (const f of state.features) disposeObject3D(f.object3d);
  state.features = [];
  for (const sf of [...state.surfaces]) removeSurface(sf);
  setMap('');
  select(null);
  const v = project.view || {};
  if (v.detail) { state.detail = v.detail; $('detail').value = String(v.detail); }
  if (v.exag) { state.exag = v.exag; $('exag').value = v.exag; $('exagVal').textContent = v.exag.toFixed(1) + '×'; }
  if (typeof v.labels === 'boolean') { state.showLabels = v.labels; $('chkLabels').checked = v.labels; }
  const dem = await getDem(project.dem);
  if (dem === 'demo') await new Promise((res) => { resolveDemo = res; loadDemo(); });
  else if (dem) await loadDemFile(dem, { refit: true });
  const orthoFiles = project.dem?.demo ? null : await getOrtho(project.ortho);
  if (orthoFiles) await loadOrthoFiles(orthoFiles);
  if (v.style) { $('style').value = v.style; setStyle(v.style); }
  if (!state.dem) return;
  const crs = state.dem.crs;
  for (const it of project.features || []) {
    const verts = it.verts.map(([x, y, z]) => {
      const [mx, my] = crs.toModel(x, y);
      return { x: mx, y: my, z: z ?? state.dem.sample(mx, my) };
    });
    const f = new Feature(it.type, verts, { name: it.name, color: it.color, code: it.code, volumeBase: it.volumeBase });
    f.visible = it.visible !== false;
    f.volume = it.volume || null;
    f.manualZ = !!it.manualZ;
    f.designParams = it.designParams || null;
    addFeature(f);
  }
  await restoreSurfaces(project, crs);
  if (project.contours) {
    state.contours.interval = project.contours.interval || null;
    $('ctInterval').value = state.contours.interval || '';
    $('chkContours').checked = !!project.contours.on;
    state.contours.on = !!project.contours.on;
    updateContours();
  }
  if (project.map?.mode) {
    const pm = project.map;
    const mode = pm.mode === 'cutfill' ? (state.surfaces[pm.surface] ? `cutfill:${state.surfaces[pm.surface].id}` : '') : pm.mode;
    if (pm.tol !== undefined) $('mapTol').value = pm.tol;
    if (mode) { $('mapMode').value = mode; setMap(mode); }
  }
  const tr = state.terrain;
  if (tr && v.target && v.camera) {
    tr.toScene(v.target.x, v.target.y, v.target.z, controls.target);
    tr.toScene(v.camera.x, v.camera.y, v.camera.z, camera.position);
    controls.update();
  }
  renderList();
}

$('btnSaveProject').onclick = () => saveProject(false);
$('btnOpenProject').onclick = () => (window.desktop ? openProjectFromDesktop() : $('fileProject').click());
$('fileProject').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openProjectFromText(await f.text()); };

// Masaüstü menü komutları
window.desktop?.onMenu((cmd, arg) => {
  switch (cmd) {
    case 'open-project': openProjectFromDesktop(); break;
    case 'open-project-path': openProjectFromDesktop(arg); break;
    case 'save-project': saveProject(false); break;
    case 'save-project-as': saveProject(true); break;
    case 'open-dem': $('fileDem').click(); break;
    case 'open-ortho': $('fileOrtho').click(); break;
    case 'demo': loadDemo(); break;
    case 'import': $('fileImport').click(); break;
    case 'export': document.querySelector(`[data-export=${arg}]`)?.click(); break;
    case 'tool': setTool(arg); break;
    case 'fit': fitView(); break;
    case 'top': topView(); break;
    case 'contours': $('chkContours').checked = !$('chkContours').checked; $('chkContours').dispatchEvent(new Event('change')); break;
    case 'snap': $('chkSnap').checked = !$('chkSnap').checked; state.snap = $('chkSnap').checked; break;
    case 'tin': createTinFromFeatures(); break;
    case 'compare': $('fileCompare').click(); break;
    case 'map': $('mapMode').value = arg; setMap(arg); break;
  }
});
window.addEventListener('keydown', (e) => {
  if (!window.desktop && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(e.shiftKey); }
});

// ------------------------------------------------------------------ Sürükle-bırak
viewport.addEventListener('dragover', (e) => { e.preventDefault(); viewport.classList.add('dragover'); });
viewport.addEventListener('dragleave', () => viewport.classList.remove('dragover'));
viewport.addEventListener('drop', async (e) => {
  e.preventDefault();
  viewport.classList.remove('dragover');
  const files = Array.from(e.dataTransfer.files);
  const dems = [], orthos = [], imports = [];
  setLoading('Dosyalar inceleniyor…');
  for (const f of files) {
    if (/\.tiff?$/i.test(f.name)) {
      try {
        const img = await (await fromBlob(f)).getImage();
        const spp = img.getSamplesPerPixel();
        const fmtv = img.getSampleFormat ? img.getSampleFormat(0) : 1;
        const bits = img.getBitsPerSample(0);
        if (spp === 1 && (fmtv === 3 || bits >= 16)) dems.push(f); else orthos.push(f);
      } catch { orthos.push(f); }
    } else if (/\.dnm$/i.test(f.name)) {
      setLoading(null);
      const p = filePath(f);
      if (window.desktop && p) await openProjectFromDesktop(p); else await openProjectFromText(await f.text());
      return;
    } else if (/\.(geo)?json$|\.csv$|\.txt$/i.test(f.name)) imports.push(f);
    else orthos.push(f);
  }
  setLoading(null);
  if (dems.length) await loadDemFile(dems[0]);
  if (orthos.length) await loadOrthoFiles(orthos);
  for (const f of imports) await importFile(f);
});

$('dbUndo').onclick = undoVertex;
$('dbFinish').onclick = finishDrawing;
$('dbCancel').onclick = cancelDrawing;

setTool('nav');
updateTitle();
if (window.desktop) document.body.classList.add('desktop');
// Geliştirme/test için
window.__app = { state, saveProject, setMap, createTinFromFeatures, runDesign, openSections, updateContours, addSurface, surfaceById, projectData, loadDemo, setTool, camera, controls, pick, finishDrawing, addVertex, select, computeVolume };
