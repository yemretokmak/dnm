// Çizim nesneleri (nokta, çoklu çizgi, kapalı alan) ve 3B görselleri.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { densify, polylineStats, polygonStats, centroid } from './measure.js';

let nextId = 1;
export const TYPE_LABEL = { point: 'Nokta', polyline: 'Çoklu çizgi', polygon: 'Alan' };
const PALETTE = ['#ff3b30', '#ffcc00', '#34c759', '#00c7ff', '#af52de', '#ff9500', '#ff2d92', '#ffffff'];
const counters = { point: 0, polyline: 0, polygon: 0 };

const lineMaterials = new Set();
const currentRes = new THREE.Vector2(window.innerWidth, window.innerHeight);
export function setLineResolution(w, h) {
  currentRes.set(w, h);
  for (const m of lineMaterials) m.resolution.set(w, h);
}

let dotTexture = null;
function getDotTexture() {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2);
  g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 8; g.strokeStyle = '#000'; g.stroke();
  dotTexture = new THREE.CanvasTexture(c);
  dotTexture.colorSpace = THREE.SRGBColorSpace;
  return dotTexture;
}

export function makePoints(positions, color, size = 11) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color, size, sizeAttenuation: false, map: getDotTexture(), transparent: true,
    alphaTest: 0.3, depthTest: false, depthWrite: false,
  });
  const p = new THREE.Points(geo, mat);
  p.renderOrder = 20;
  return p;
}

// İki geçişli çizgi: görünür kısım kalın, arazinin arkasında kalan kısım soluk
export function makeLine(positions, color, width = 3, dashed = false) {
  const group = new THREE.Group();
  const geo = new LineGeometry();
  geo.setPositions(positions);
  const front = new LineMaterial({
    color, linewidth: width, worldUnits: false, dashed, dashSize: 6, gapSize: 4,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
  });
  const back = new LineMaterial({ color, linewidth: Math.max(1, width - 1.5), transparent: true, opacity: 0.3, depthTest: false, depthWrite: false });
  lineMaterials.add(front); lineMaterials.add(back);
  front.resolution.copy(currentRes); back.resolution.copy(currentRes);
  const l1 = new Line2(geo, front); l1.computeLineDistances(); l1.renderOrder = 10;
  const l2 = new Line2(geo, back); l2.renderOrder = 9;
  group.add(l2, l1);
  group.userData.dispose = () => {
    geo.dispose(); front.dispose(); back.dispose();
    lineMaterials.delete(front); lineMaterials.delete(back);
  };
  return group;
}

export function disposeObject3D(o) {
  if (!o) return;
  o.traverse((c) => {
    if (c.userData.dispose) c.userData.dispose();
    else { c.geometry?.dispose?.(); if (c.material && !c.isLine2) c.material.dispose?.(); }
    if (c.isCSS2DObject) c.element.remove();
  });
  o.removeFromParent();
}

export class Feature {
  constructor(type, verts = [], props = {}) {
    this.id = nextId++;
    this.type = type;
    counters[type]++;
    this.name = props.name || `${TYPE_LABEL[type]} ${counters[type]}`;
    this.color = props.color || PALETTE[(this.id - 1) % PALETTE.length];
    this.verts = verts;
    this.visible = true;
    this.volumeBase = props.volumeBase || { mode: 'tin', z: 0 };
    this.volume = null;
    this.code = props.code || '';
    this.object3d = null;
    this.stats = null;
  }

  computeStats(dem) {
    if (this.type === 'polyline' && this.verts.length >= 2) this.stats = polylineStats(this.verts, dem);
    else if (this.type === 'polygon' && this.verts.length >= 3) this.stats = polygonStats(this.verts, dem);
    else this.stats = null;
    return this.stats;
  }

  // 3B görseli yeniden oluştur
  rebuild(terrain, { selected = false, showLabels = true } = {}) {
    disposeObject3D(this.object3d);
    const g = new THREE.Group();
    g.userData.featureId = this.id;
    this.object3d = g;
    if (!this.visible || !this.verts.length) return g;
    const color = new THREE.Color(this.color);
    const lift = 0.05;
    const v = new THREE.Vector3();
    const toS = (p, z) => terrain.toScene(p.x, p.y, z, v).toArray();

    if (this.type !== 'point' && this.verts.length >= 2) {
      // Çizgiyi arazi ağına göre sıklaştırıp ört (drape)
      const step = terrain.dem.res * terrain.grid.step;
      const dense = densify(this.verts, terrain.dem, this.type === 'polygon', step, 8000);
      const pos = [];
      for (const p of dense) {
        let z = terrain.meshHeight(p.x, p.y);
        if (z !== z) z = p.z === p.z ? p.z : terrain.dem.minZ;
        pos.push(...toS(p, z + lift / Math.max(terrain.exag, 0.1)));
      }
      g.add(makeLine(pos, color, selected ? 5 : 3));
    }
    // Köşe noktaları
    const vpos = [];
    for (const p of this.verts) vpos.push(...toS(p, (p.z === p.z ? p.z : terrain.meshHeight(p.x, p.y))));
    const pts = makePoints(vpos, this.type === 'point' ? color : selected ? 0xffffff : color, this.type === 'point' ? 14 : selected ? 11 : 7);
    pts.userData.handles = true;
    g.add(pts);

    if (showLabels) {
      const label = this.labelText();
      if (label) {
        const div = document.createElement('div');
        div.className = 'label3d' + (selected ? ' selected' : '');
        div.style.borderColor = this.color;
        div.textContent = label;
        const obj = new CSS2DObject(div);
        let at;
        if (this.type === 'point') at = this.verts[0];
        else if (this.type === 'polygon') { const c = centroid(this.verts); at = { x: c.x, y: c.y, z: terrain.meshHeight(c.x, c.y) }; }
        else at = this.verts[this.verts.length - 1];
        const z = at.z === at.z ? at.z : terrain.dem.minZ;
        terrain.toScene(at.x, at.y, z, obj.position);
        obj.center.set(this.type === 'point' ? -0.1 : 0.5, this.type === 'point' ? 0.5 : 1.3);
        g.add(obj);
      }
    }
    return g;
  }

  labelText() {
    const s = this.stats;
    if (this.type === 'point') {
      const z = this.verts[0]?.z;
      return `${this.name}  Z=${z === z ? z.toFixed(2) : '-'}`;
    }
    if (this.type === 'polyline' && s) return `${this.name}: ${fmtLen(s.len2d)}`;
    if (this.type === 'polygon' && s) return `${this.name}: ${fmtArea(s.area2d)}`;
    return this.name;
  }

  toJSON(crs) {
    const conv = (p) => { const [x, y] = crs.toWorld(p.x, p.y); return [x, y, p.z]; };
    let geometry;
    if (this.type === 'point') geometry = { type: 'Point', coordinates: conv(this.verts[0]) };
    else if (this.type === 'polyline') geometry = { type: 'LineString', coordinates: this.verts.map(conv) };
    else { const c = this.verts.map(conv); geometry = { type: 'Polygon', coordinates: [[...c, c[0]]] }; }
    const properties = { name: this.name, kind: this.type, color: this.color, code: this.code };
    const s = this.stats;
    if (s && this.type === 'polyline') Object.assign(properties, { length_2d: r3(s.len2d), length_3d: r3(s.len3d), length_surface: r3(s.surf) });
    if (s && this.type === 'polygon') Object.assign(properties, { area_2d: r3(s.area2d), area_surface: r3(s.surfArea), perimeter_2d: r3(s.perimeter2d) });
    if (this.volume) Object.assign(properties, { volume_cut: r3(this.volume.cut), volume_fill: r3(this.volume.fill), volume_net: r3(this.volume.net), volume_base: this.volume.mode, volume_base_z: r3(this.volume.baseZ) });
    return { type: 'Feature', geometry, properties };
  }
}

const r3 = (v) => (v === v && v !== undefined ? Math.round(v * 1000) / 1000 : null);
export const fmt = (v, d = 2) => (v === v && v !== undefined && v !== null ? v.toLocaleString('tr-TR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '-');
export const fmtLen = (m) => (m >= 10000 ? `${fmt(m / 1000, 3)} km` : `${fmt(m)} m`);
export const fmtArea = (a) => (a >= 1e6 ? `${fmt(a / 1e6, 4)} km²` : a >= 1e4 ? `${fmt(a)} m² (${fmt(a / 1e4, 3)} ha)` : `${fmt(a)} m²`);
export const fmtVol = (v) => `${fmt(v)} m³`;
