// 3B arazi: DEM'den ağ (mesh) üretir, ortofotoyu doku olarak giydirir, ışın-arazi kesişimi yapar.
import * as THREE from 'three';

const RAMP = [
  [0.0, [38, 115, 77]], [0.25, [120, 170, 90]], [0.5, [230, 220, 140]],
  [0.75, [180, 120, 70]], [1.0, [245, 245, 245]],
];
function rampColor(t) {
  t = Math.min(1, Math.max(0, t));
  for (let k = 1; k < RAMP.length; k++) {
    if (t <= RAMP[k][0]) {
      const [t0, c0] = RAMP[k - 1], [t1, c1] = RAMP[k];
      const f = (t - t0) / (t1 - t0);
      return c0.map((c, i) => (c + (c1[i] - c) * f) / 255);
    }
  }
  return RAMP[RAMP.length - 1][1].map((c) => c / 255);
}

export class Terrain {
  constructor(dem, ortho, { maxSide = 1024, renderer } = {}) {
    this.dem = dem;
    this.ortho = ortho;
    const b = dem.bounds;
    // Sahne orijini: DEM merkezi (büyük UTM sayılarında float hassasiyeti için)
    this.ox = (b.minX + b.maxX) / 2;
    this.oy = (b.minY + b.maxY) / 2;
    this.zBase = dem.minZ;
    this.exag = 1;
    this.group = new THREE.Group();
    this._buildGrid(maxSide);
    this._buildMesh(renderer);
  }

  // ---- koordinat dönüşümleri: model (X doğu, Y kuzey, Z kot) <-> sahne (x, y yukarı, z güney)
  toScene(x, y, z, out = new THREE.Vector3()) {
    return out.set(x - this.ox, (z - this.zBase) * this.exag, -(y - this.oy));
  }
  fromScene(v) {
    return { x: v.x + this.ox, y: this.oy - v.z, z: v.y / this.exag + this.zBase };
  }

  setExaggeration(e) {
    this.exag = e;
    this.mesh.scale.y = e;
  }

  // Görsel ağ için seyreltilmiş ızgara
  _buildGrid(maxSide) {
    const dem = this.dem;
    const step = Math.max(1, Math.ceil(Math.max(dem.width, dem.height) / maxSide));
    const cols = [], rows = [];
    for (let i = 0; i < dem.width; i += step) cols.push(i);
    if (cols[cols.length - 1] !== dem.width - 1) cols.push(dem.width - 1);
    for (let j = 0; j < dem.height; j += step) rows.push(j);
    if (rows[rows.length - 1] !== dem.height - 1) rows.push(dem.height - 1);
    const gw = cols.length, gh = rows.length;
    const z = new Float32Array(gw * gh);
    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        // Bloğun ortalaması yerine merkez örneği: yeterli ve hızlı
        z[r * gw + c] = dem.get(cols[c], rows[r]);
      }
    }
    this.grid = { cols, rows, gw, gh, z, step };
  }

  _buildMesh(renderer) {
    const dem = this.dem, { cols, rows, gw, gh, z } = this.grid;
    const n = gw * gh;
    const pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const uv1 = new Float32Array(n * 2); // DEM kapsamına göre (harita katmanları için)
    const db = dem.bounds;
    const col = new Float32Array(n * 3);
    const ob = this.ortho?.bounds;
    const zr = dem.maxZ - dem.minZ || 1;
    for (let r = 0; r < gh; r++) {
      const my = dem.cellY(rows[r]);
      for (let c = 0; c < gw; c++) {
        const k = r * gw + c;
        const mx = dem.cellX(cols[c]);
        const h = z[k];
        const hz = h === h ? h : dem.minZ;
        pos[k * 3] = mx - this.ox;
        pos[k * 3 + 1] = hz - this.zBase;
        pos[k * 3 + 2] = -(my - this.oy);
        uv1[k * 2] = (mx - db.minX) / (db.maxX - db.minX);
        uv1[k * 2 + 1] = (db.maxY - my) / (db.maxY - db.minY);
        if (ob) {
          uv[k * 2] = (mx - ob.minX) / (ob.maxX - ob.minX);
          uv[k * 2 + 1] = (ob.maxY - my) / (ob.maxY - ob.minY);
        }
        const rgb = rampColor((hz - dem.minZ) / zr);
        col.set(rgb, k * 3);
      }
    }
    if (ob) this._wallUVs(uv);
    const idx = [];
    for (let r = 0; r < gh - 1; r++) {
      for (let c = 0; c < gw - 1; c++) {
        const a = r * gw + c, b = a + 1, d = a + gw, e = d + 1;
        const va = z[a] === z[a], vb = z[b] === z[b], vd = z[d] === z[d], ve = z[e] === z[e];
        if (va && vd && vb) idx.push(a, d, b);
        if (vb && vd && ve) idx.push(b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    if (this.ortho) {
      const o = this.ortho;
      const tex = new THREE.DataTexture(o.rgba, o.width, o.height, THREE.RGBAFormat);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 4;
      tex.needsUpdate = true;
      this.texture = tex;
    }
    // Yakınlaştırmada görünen bölgenin özgün çözünürlüklü dokusu (ayrıntı katmanı)
    this.detailUniforms = {
      detailMap: { value: null },
      detailRect: { value: new THREE.Vector4(0, 0, 0, 0) }, // ortofoto uv'sinde u0, v0, u1, v1
      detailOn: { value: 0 },
    };
    const common = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide };
    // Ortofoto kapsamı dışı ve saydam (NoData) pikseller nötr gri gösterilir
    const clipOrtho = (m) => {
      m.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, this.detailUniforms);
        sh.fragmentShader = 'uniform sampler2D detailMap;\nuniform vec4 detailRect;\nuniform float detailOn;\n' + sh.fragmentShader;
        sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
          #ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
            if ( detailOn > 0.5 && vMapUv.x >= detailRect.x && vMapUv.x <= detailRect.z && vMapUv.y >= detailRect.y && vMapUv.y <= detailRect.w ) {
              vec2 duv = ( vMapUv - detailRect.xy ) / ( detailRect.zw - detailRect.xy );
              vec4 dc = texture2D( detailMap, duv );
              if ( dc.a >= 0.5 ) sampledDiffuseColor = dc;
            }
            if ( vMapUv.x < 0.0 || vMapUv.x > 1.0 || vMapUv.y < 0.0 || vMapUv.y > 1.0 || sampledDiffuseColor.a < 0.5 )
              sampledDiffuseColor = vec4( 0.2, 0.22, 0.25, 1.0 );
            diffuseColor *= vec4( sampledDiffuseColor.rgb, 1.0 );
          #endif`);
      };
      return m;
    };
    this.materials = {
      orthoFlat: this.texture ? clipOrtho(new THREE.MeshBasicMaterial({ map: this.texture, ...common })) : null,
      orthoLit: this.texture ? clipOrtho(new THREE.MeshLambertMaterial({ map: this.texture, ...common })) : null,
      hypso: new THREE.MeshLambertMaterial({ vertexColors: true, ...common }),
      gray: new THREE.MeshLambertMaterial({ color: 0xbdbdbd, ...common }),
    };
    this.mesh = new THREE.Mesh(geo, this.materials.orthoFlat || this.materials.hypso);
    this.mesh.name = 'terrain';
    this.group.add(this.mesh);
    this.wire = new THREE.LineSegments(
      new THREE.WireframeGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.15 })
    );
    this.wire.visible = false;
    this.mesh.add(this.wire);
  }

  /**
   * Dik duvar / ani yükselme düzeltmesi: ortofoto tepeden çekildiği için duvarın üst kenarı
   * (çatı, şev üstü) görüntüde duvarın bulunduğu yerdedir. Duvar üçgenleri alt köşelerin
   * zemin piksellerini yukarı doğru esnetmesin diye, dik bir yükselmenin dibindeki köşeler
   * doku koordinatını yükselmenin tepesinden alır: doku yukarıdan aşağıya esner.
   */
  _wallUVs(uv) {
    const dem = this.dem, { gw, gh, z, step } = this.grid;
    const cell = step * dem.res;
    const minRise = Math.max(0.3, cell * 1.2); // ~50°'den dik ve en az 30 cm
    const src = uv.slice();
    const nb = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
    let changed = 0;
    for (let r = 0; r < gh; r++) {
      for (let c = 0; c < gw; c++) {
        let k = r * gw + c, cr = r, cc = c;
        if (z[k] !== z[k]) continue;
        // En dik yukarı komşuyu, eğim dik olduğu sürece izle (çok basamaklı duvarlar)
        let top = -1;
        for (let hop = 0; hop < 6; hop++) {
          let best = -1, bestRise = 0;
          for (const [dc, dr] of nb) {
            const c2 = cc + dc, r2 = cr + dr;
            if (c2 < 0 || r2 < 0 || c2 >= gw || r2 >= gh) continue;
            const k2 = r2 * gw + c2, z2 = z[k2];
            if (z2 !== z2) continue;
            const rise = (z2 - z[cr * gw + cc]) / (dc && dr ? Math.SQRT2 : 1);
            if (rise > bestRise) { bestRise = rise; best = k2; }
          }
          if (best < 0 || bestRise < minRise) break;
          top = best; cr = Math.floor(best / gw); cc = best % gw;
        }
        if (top >= 0) { uv[k * 2] = src[top * 2]; uv[k * 2 + 1] = src[top * 2 + 1]; changed++; }
      }
    }
    this.wallVertices = changed;
  }

  // Ayrıntı dokusunu ayarla: d = { rgba, width, height, bounds } (model koordinatları) veya null
  setDetail(d, renderer) {
    const u = this.detailUniforms;
    if (!u) return;
    u.detailMap.value?.dispose();
    u.detailMap.value = null;
    u.detailOn.value = 0;
    if (!d || !this.ortho) return;
    const ob = this.ortho.bounds;
    const tex = new THREE.DataTexture(d.rgba, d.width, d.height, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 4;
    tex.needsUpdate = true;
    const W = ob.maxX - ob.minX, H = ob.maxY - ob.minY;
    u.detailRect.value.set(
      (d.bounds.minX - ob.minX) / W, (ob.maxY - d.bounds.maxY) / H,
      (d.bounds.maxX - ob.minX) / W, (ob.maxY - d.bounds.minY) / H,
    );
    u.detailMap.value = tex;
    u.detailOn.value = 1;
    this.detail = d;
  }

  setStyle(mode, lit) {
    const m = this.materials;
    if (mode === 'ortho' && m.orthoFlat) this.mesh.material = lit ? m.orthoLit : m.orthoFlat;
    else if (mode === 'gray') this.mesh.material = m.gray;
    else this.mesh.material = m.hypso;
  }

  // Görsel ağ yüzeyinin yüksekliği (çizgileri ağın üzerine oturtmak için)
  meshHeight(x, y) {
    const dem = this.dem, g = this.grid;
    const fi = (x - dem.originX) / dem.resX - 0.5;
    const fj = (dem.originY - y) / dem.resY - 0.5;
    const c = this._locate(g.cols, fi), r = this._locate(g.rows, fj);
    if (c < 0 || r < 0) return dem.sample(x, y);
    const tx = (fi - g.cols[c]) / (g.cols[c + 1] - g.cols[c]);
    const ty = (fj - g.rows[r]) / (g.rows[r + 1] - g.rows[r]);
    const z = g.z, w = g.gw, k = r * w + c;
    const a = z[k], b = z[k + 1], d = z[k + w], e = z[k + w + 1];
    if (!(a === a && b === b && d === d && e === e)) return dem.sample(x, y);
    // Ağın üçgen bölünmesiyle aynı enterpolasyon (a,d,b) / (b,d,e)
    if (tx + ty <= 1) return a + (b - a) * tx + (d - a) * ty;
    return e + (d - e) * (1 - tx) + (b - e) * (1 - ty);
  }
  _locate(arr, f) {
    if (f < arr[0] || f > arr[arr.length - 1]) return -1;
    let lo = 0, hi = arr.length - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arr[mid] <= f) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  // Işın - yükseklik alanı kesişimi (tam çözünürlüklü DEM ile, ray-march + ikiye bölme)
  // ray: THREE.Ray (sahne koordinatlarında). Dönen: {x,y,z} model veya null
  intersect(ray) {
    const box = this.mesh.geometry.boundingBox.clone();
    box.min.y = (this.dem.minZ - this.zBase) * this.exag - 1;
    box.max.y = (this.dem.maxZ - this.zBase) * this.exag + 1;
    const p0 = new THREE.Vector3();
    if (!ray.intersectBox(box, p0)) return null;
    const o = ray.origin, d = ray.direction;
    const tStart = box.containsPoint(o) ? 0 : Math.max(0, p0.clone().sub(o).dot(d));
    const far = new THREE.Vector3();
    // Kutudan çıkış noktası: ters yönden giriş
    const back = new THREE.Ray(o.clone().addScaledVector(d, 1e7), d.clone().negate());
    const tEnd = back.intersectBox(box, far) ? far.sub(o).dot(d) : tStart + 1e5;
    const hlen = Math.hypot(d.x, d.z);
    let dt = (0.5 * this.dem.res) / Math.max(hlen, Math.abs(d.y) / Math.max(this.exag, 1e-3), 1e-6);
    const maxSteps = 30000;
    if ((tEnd - tStart) / dt > maxSteps) dt = (tEnd - tStart) / maxSteps;
    const f = (t) => {
      const x = o.x + d.x * t + this.ox, y = this.oy - (o.z + d.z * t);
      const h = this.dem.sample(x, y);
      if (h !== h) return NaN;
      return o.y + d.y * t - (h - this.zBase) * this.exag;
    };
    let tPrev = tStart, fPrev = f(tStart);
    for (let t = tStart + dt; t <= tEnd + dt; t += dt) {
      const fv = f(t);
      if (fv === fv && fPrev === fPrev && fPrev > 0 && fv <= 0) {
        let a = tPrev, b = t, fa = fPrev;
        for (let k = 0; k < 30; k++) {
          const m = (a + b) / 2, fm = f(m);
          if (fm !== fm) break;
          if ((fm > 0) === (fa > 0)) { a = m; fa = fm; } else b = m;
        }
        const tt = (a + b) / 2;
        const x = o.x + d.x * tt + this.ox, y = this.oy - (o.z + d.z * tt);
        return { x, y, z: this.dem.sample(x, y) };
      }
      if (fv !== fv && fPrev === fPrev && fPrev <= 0) return null;
      tPrev = t; fPrev = fv;
    }
    return null;
  }

  // Arazi üzerine renkli raster katmanı (kazı/dolgu, eğim, kot haritası). rgba: DEM kapsamında, satır 0 = kuzey
  setOverlay(rgba, width, height, opacity = 0.75) {
    this.clearOverlay();
    const tex = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.channel = 1;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    const mat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    this.overlay = new THREE.Mesh(this.mesh.geometry, mat);
    this.overlay.renderOrder = 2;
    this.mesh.add(this.overlay);
  }
  clearOverlay() {
    if (!this.overlay) return;
    this.overlay.removeFromParent();
    this.overlay.material.map.dispose();
    this.overlay.material.dispose();
    this.overlay = null;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.wire.geometry.dispose();
    Object.values(this.materials).forEach((m) => m && m.dispose());
    this.texture?.dispose();
    this.detailUniforms?.detailMap.value?.dispose();
    this.clearOverlay();
  }
}
