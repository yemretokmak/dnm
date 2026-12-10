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
scene.add(terrainRoot, featureRoot, tempRoot);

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
    for (const p of f.verts) { const z = dem.sample(p.x, p.y); if (z === z) p.z = z; }
    f.volume = null;
    f.computeStats(dem);
  }
  rebuildAll();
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
  $('hint').textContent = txt + '  —  Enter/çift tık: bitir, Esc: iptal';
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

function renderProps() {
  const f = state.selected, el = $('props');
  if (!f || !state.dem) { el.innerHTML = '<span class="muted">Bir nesne seçin veya çizin.</span>'; el.className = ''; return; }
  el.className = '';
  const s = f.stats;
  let body = `
    <div class="field"><label>Ad</label><input type="text" id="pName" value="${esc(f.name)}"/></div>
    <div class="field"><label>Kod</label><input type="text" id="pCode" value="${esc(f.code)}" placeholder="ör. BINA, YOL"/></div>
    <div class="field"><label>Renk</label><input type="color" id="pColor" value="${f.color}"/></div>
    <div class="muted small">${TYPE_LABEL[f.type]} · ${f.verts.length} köşe</div>`;
  if (f.type === 'point') {
    const c = coordText(f.verts[0]);
    body += kv([['X (Doğu)', c.x], ['Y (Kuzey)', c.y], ['Z (Kot)', c.z + ' m']]);
    body += `<div class="row"><button id="pCopy">Koordinatı kopyala</button></div>`;
  } else if (f.type === 'polyline' && s) {
    body += kv([
      ['2B uzunluk', fmtLen(s.len2d)], ['3B uzunluk (köşeler)', fmtLen(s.len3d)], ['Yüzey uzunluğu', fmtLen(s.surf)],
      ['Başlangıç Z', fmt(f.verts[0].z, 3)], ['Bitiş Z', fmt(f.verts[f.verts.length - 1].z, 3)], ['ΔZ', fmt(s.dz, 3) + ' m'],
      ['Ortalama eğim', fmt(s.avgSlope) + ' %'], ['Maks. eğim', fmt(s.maxSlope) + ' %'],
      ['En düşük / yüksek', `${fmt(s.zmin)} / ${fmt(s.zmax)} m`], ['Toplam çıkış / iniş', `${fmt(s.gain)} / ${fmt(s.loss)} m`],
    ]);
  } else if (f.type === 'polygon' && s) {
    body += kv([
      ['2B alan', fmtArea(s.area2d)], ['3B yüzey alanı', fmtArea(s.surfArea)],
      ['2B çevre', fmtLen(s.perimeter2d)], ['3B çevre', fmtLen(s.perimeter3d)],
      ['Z en düşük', fmt(s.zmin, 3) + ' m'], ['Z ortalama', fmt(s.zmean, 3) + ' m'], ['Z en yüksek', fmt(s.zmax, 3) + ' m'],
      s.nodata ? ['NoData hücre', s.nodata] : null,
    ]);
    const vb = f.volumeBase, v = f.volume;
    body += `<div class="box"><h4>Hacim (kazı / dolgu)</h4>
      <div class="field"><label>Taban</label><select id="vMode">
        <option value="tin">Sınırdan üçgenlenmiş yüzey</option>
        <option value="lowest">Sınırın en düşük noktası</option>
        <option value="highest">Sınırın en yüksek noktası</option>
        <option value="mean">Sınır ortalama kotu</option>
        <option value="fixed">Sabit kot</option>
      </select></div>
      <div class="field" id="vFixedRow" ${vb.mode === 'fixed' ? '' : 'hidden'}><label>Kot (m)</label><input type="number" step="0.01" id="vZ" value="${vb.z || fmtPlain(s.zmin)}"/></div>
      <div class="row"><button id="vCalc" class="primary">Hacim hesapla</button></div>
      ${v ? kv([
        ['Taban kotu', v.mode === 'tin' ? 'Üçgenlenmiş' : fmt(v.baseZ, 3) + ' m'],
        ['<span class="cut">Kazı (taban üstü)</span>', `<span class="cut">${fmtVol(v.cut)}</span>`],
        ['<span class="fill">Dolgu (taban altı)</span>', `<span class="fill">${fmtVol(v.fill)}</span>`],
        ['Net (kazı − dolgu)', fmtVol(v.net)], ['Hesaplanan alan', fmtArea(v.area)], ['Hücre sayısı', v.cells.toLocaleString('tr-TR')],
      ]) : '<div class="muted small" style="margin-top:6px">Stok yığını için “Sınırdan üçgenlenmiş yüzey”, kazı çukuru için “Sabit kot” önerilir.</div>'}
    </div>`;
  }
  if (f.type !== 'point') {
    body += `<details class="box"><summary>Köşe koordinatları</summary><table class="small" style="width:100%;margin-top:6px">
      ${f.verts.slice(0, 300).map((p, k) => { const c = coordText(p); return `<tr><td class="muted">${k + 1}</td><td>${c.x}</td><td>${c.y}</td><td>${c.z}</td></tr>`; }).join('')}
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
    navigator.clipboard?.writeText(`${f.name}\t${c.x}\t${c.y}\t${c.z}`);
  });
  if (f.type === 'polygon') {
    $('vMode').value = f.volumeBase.mode;
    $('vMode').addEventListener('change', (e) => { f.volumeBase.mode = e.target.value; $('vFixedRow').hidden = e.target.value !== 'fixed'; });
    $('vCalc').addEventListener('click', () => {
      if (f.volumeBase.mode === 'fixed') f.volumeBase.z = parseFloat($('vZ').value);
      setLoading('Hacim hesaplanıyor…');
      setTimeout(() => {
        try { f.volume = computeVolume(f.verts, state.dem, f.volumeBase); } catch (e) { showError(e); }
        setLoading(null);
        renderProps();
      }, 20);
    });
  }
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
  const has = f && f.type !== 'point' && f.verts.length >= 2 && state.dem;
  document.body.classList.toggle('has-profile', !!has);
  profileMarker.visible = false;
  if (has) chart.setData(profile(f.verts, state.dem, f.type === 'polygon'), f.color, `Profil — ${f.name}`);
  else chart.setData(null);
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
  const p = pick(e.clientX, e.clientY);
  state.hoverPoint = p;
  if (p) {
    const c = coordText(p);
    $('stCoord').textContent = `X: ${c.x}   Y: ${c.y}   Z: ${c.z} m`;
    const pos = cursorMarker.geometry.attributes.position;
    state.terrain.toScene(p.x, p.y, p.z).toArray(pos.array);
    pos.needsUpdate = true;
    cursorMarker.visible = state.tool !== 'nav';
  } else {
    $('stCoord').textContent = 'X: -   Y: -   Z: -';
    cursorMarker.visible = false;
  }
  if (state.drag && p) {
    const { f, k } = state.drag;
    f.verts[k] = { x: p.x, y: p.y, z: p.z };
    f.volume = null;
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
  const p = pick(e.clientX, e.clientY);
  if (!p) return;
  if (state.tool === 'point') {
    const f = new Feature('point', [p]);
    addFeature(f);
    select(f);
  } else {
    // Çift tıklamada aynı yere ikinci köşe eklenmesin
    const v = state.drawing?.verts;
    const last = v && v[v.length - 1];
    if (last) { const s = toScreen(last); if (Math.hypot(s.x - sx, s.y - sy) < 5) return; }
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
  if (!state.features.length || !state.dem) { toast('Dışa aktarılacak nesne yok.', 'error'); return; }
  const crs = state.dem.crs, kind = b.dataset.export;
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
    features: state.features.map((f) => ({
      type: f.type, name: f.name, color: f.color, code: f.code, visible: f.visible,
      volumeBase: f.volumeBase, volume: f.volume, verts: f.verts.map(w),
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
  // Mevcut nesneleri temizle
  for (const f of state.features) disposeObject3D(f.object3d);
  state.features = [];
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
    addFeature(f);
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
window.__app = { state, saveProject, projectData, loadDemo, setTool, camera, controls, pick, finishDrawing, addVertex, select, computeVolume };
