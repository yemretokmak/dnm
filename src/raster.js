// Raster okuma: DEM (yükseklik modeli) ve ortofoto.
// Tüm iç hesaplar "model" koordinatlarında (metre) yapılır. Projeksiyonlu verilerde
// model = dünya koordinatı; coğrafi (derece) verilerde yaklaşık yerel metre dönüşümü uygulanır.
import { fromBlob } from 'geotiff';

// ---------------------------------------------------------------- KKS / CRS
export class CRS {
  constructor({ geographic = false, epsg = null, lon0 = 0, lat0 = 0 } = {}) {
    this.geographic = geographic;
    this.epsg = epsg;
    this.lon0 = lon0;
    this.lat0 = lat0;
    this.kx = geographic ? 111320 * Math.cos((lat0 * Math.PI) / 180) : 1;
    this.ky = geographic ? 110574 : 1;
  }
  toModel(x, y) {
    return this.geographic ? [(x - this.lon0) * this.kx, (y - this.lat0) * this.ky] : [x, y];
  }
  toWorld(mx, my) {
    return this.geographic ? [mx / this.kx + this.lon0, my / this.ky + this.lat0] : [mx, my];
  }
  get label() {
    if (this.epsg) return `EPSG:${this.epsg}`;
    return this.geographic ? 'Coğrafi (derece)' : 'Projeksiyonlu (bilinmiyor)';
  }
}

function detectCRS(image) {
  const keys = image.getGeoKeys() || {};
  const projected = keys.ProjectedCSTypeGeoKey;
  const geographicKey = keys.GeographicTypeGeoKey;
  const bbox = image.getBoundingBox();
  const looksGeographic =
    bbox[0] >= -180 && bbox[2] <= 180 && bbox[1] >= -90 && bbox[3] <= 90 &&
    Math.abs(image.getResolution()[0]) < 0.01;
  const isGeographic = keys.GTModelTypeGeoKey === 2 || (!projected && (geographicKey || looksGeographic));
  const epsg = projected && projected !== 32767 ? projected : isGeographic && geographicKey && geographicKey !== 32767 ? geographicKey : null;
  if (isGeographic) {
    return new CRS({ geographic: true, epsg, lon0: (bbox[0] + bbox[2]) / 2, lat0: (bbox[1] + bbox[3]) / 2 });
  }
  return new CRS({ geographic: false, epsg });
}

// ---------------------------------------------------------------- DEM
export class DEM {
  /**
   * data: Float32Array (satır satır, kuzeyden güneye), NoData = NaN
   * originX/originY: sol-üst köşe (model koord.), resX/resY > 0 (metre)
   */
  constructor({ width, height, data, originX, originY, resX, resY, crs, name = 'DEM' }) {
    Object.assign(this, { width, height, data, originX, originY, resX, resY, crs, name });
    let min = Infinity, max = -Infinity, valid = 0;
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (v === v) { if (v < min) min = v; if (v > max) max = v; valid++; }
    }
    if (!valid) throw new Error('DEM içinde geçerli yükseklik değeri yok.');
    this.minZ = min;
    this.maxZ = max;
    this.validCount = valid;
  }
  get bounds() {
    return {
      minX: this.originX,
      maxX: this.originX + this.width * this.resX,
      maxY: this.originY,
      minY: this.originY - this.height * this.resY,
    };
  }
  get cellArea() { return this.resX * this.resY; }
  get res() { return Math.min(this.resX, this.resY); }
  // hücre merkezinin model koordinatı
  cellX(i) { return this.originX + (i + 0.5) * this.resX; }
  cellY(j) { return this.originY - (j + 0.5) * this.resY; }
  get(i, j) {
    if (i < 0 || j < 0 || i >= this.width || j >= this.height) return NaN;
    return this.data[j * this.width + i];
  }
  // Çift doğrusal (bilinear) örnekleme; NoData komşularda geçerli olanların ağırlıklı ortalaması
  sample(x, y) {
    const fx = (x - this.originX) / this.resX - 0.5;
    const fy = (this.originY - y) / this.resY - 0.5;
    if (fx < -0.5 || fy < -0.5 || fx > this.width - 0.5 || fy > this.height - 0.5) return NaN;
    const i0 = Math.floor(fx), j0 = Math.floor(fy);
    const tx = fx - i0, ty = fy - j0;
    let sum = 0, wsum = 0;
    const acc = (i, j, w) => {
      const ii = Math.min(Math.max(i, 0), this.width - 1);
      const jj = Math.min(Math.max(j, 0), this.height - 1);
      const v = this.data[jj * this.width + ii];
      if (v === v && w > 0) { sum += v * w; wsum += w; }
    };
    acc(i0, j0, (1 - tx) * (1 - ty));
    acc(i0 + 1, j0, tx * (1 - ty));
    acc(i0, j0 + 1, (1 - tx) * ty);
    acc(i0 + 1, j0 + 1, tx * ty);
    return wsum > 1e-9 ? sum / wsum : NaN;
  }
}

const MAX_DEM_CELLS = 16_000_000;

export async function loadDEM(file) {
  const tiff = await fromBlob(file);
  const image = await tiff.getImage();
  const W = image.getWidth(), H = image.getHeight();
  const crs = detectCRS(image);
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  let tw = W, th = H;
  const f = Math.sqrt((W * H) / MAX_DEM_CELLS);
  if (f > 1) { tw = Math.max(2, Math.round(W / f)); th = Math.max(2, Math.round(H / f)); }
  const raster = await image.readRasters({ samples: [0], width: tw, height: th, interleave: true });
  const nodata = image.getGDALNoData();
  const data = new Float32Array(tw * th);
  for (let k = 0; k < data.length; k++) {
    const v = raster[k];
    data[k] = (nodata !== null && v === nodata) || !isFinite(v) || v < -1e20 || v > 1e20 || v === -32767 || v === -9999 ? NaN : v;
  }
  // Ters (güneyden kuzeye) dizilmiş raster
  let topY = oy;
  if (ry > 0) {
    flipRows(data, tw, th, 1);
    topY = oy + H * ry;
  }
  const [mx, my] = crs.toModel(ox, topY);
  const [mx2, my2] = crs.toModel(ox + W * Math.abs(rx), topY - H * Math.abs(ry));
  return new DEM({
    width: tw, height: th, data,
    originX: mx, originY: my,
    resX: Math.abs(mx2 - mx) / tw,
    resY: Math.abs(my - my2) / th,
    crs, name: file.name,
  });
}

function flipRows(arr, w, h, channels) {
  const row = w * channels;
  const tmp = arr.slice(0, row);
  for (let j = 0; j < h >> 1; j++) {
    const a = j * row, b = (h - 1 - j) * row;
    tmp.set(arr.subarray(a, a + row));
    arr.copyWithin(a, b, b + row);
    arr.set(tmp, b);
  }
}

// ---------------------------------------------------------------- Ortofoto
// Dönen nesne: { rgba: Uint8Array, width, height, bounds:{minX,maxX,minY,maxY} (model), name }
export async function loadOrtho(files, crs, maxTex = 8192) {
  const list = Array.from(files);
  const tif = list.find((f) => /\.tiff?$/i.test(f.name));
  if (tif) return loadOrthoTiff(tif, crs, maxTex);
  const img = list.find((f) => /\.(jpe?g|png|webp|bmp)$/i.test(f.name));
  if (!img) throw new Error('Desteklenen ortofoto bulunamadı (GeoTIFF, JPG/PNG + world dosyası).');
  const world = list.find((f) => /\.(jgw|pgw|tfw|wld|jpgw|pngw|j2w)$/i.test(f.name));
  return loadOrthoImage(img, world, crs, maxTex);
}

// Bir GeoTIFF görüntüsünden (isteğe bağlı pencere ile) RGBA okur
async function readTiffRGBA(image, { window, width, height, nodata, scaleRef }) {
  const spp = image.getSamplesPerPixel();
  const fd = image.fileDirectory;
  const pi = fd.getValue ? fd.getValue('PhotometricInterpretation') : fd.PhotometricInterpretation;
  let raster, bands;
  if (spp >= 3 && pi !== 6 && pi !== 3) {
    const samples = spp >= 4 ? [0, 1, 2, 3] : [0, 1, 2];
    raster = await image.readRasters({ samples, window, width, height, interleave: true });
    bands = samples.length;
  } else {
    raster = await image.readRGB({ window, width, height, interleave: true, enableAlpha: true });
    bands = Math.round(raster.length / (width * height));
  }
  // 16-bit / float ortofotolar için ölçekleme (ilk okumada belirlenir, sonra aynı ölçek kullanılır)
  if (scaleRef.scale === undefined) {
    let scale = 1;
    if (!(raster instanceof Uint8Array || raster instanceof Uint8ClampedArray)) {
      let mx = 0;
      for (let k = 0; k < raster.length; k += 7) if (raster[k] > mx && isFinite(raster[k])) mx = raster[k];
      scale = mx > 255 ? 255 / mx : mx <= 1.0001 ? 255 : 1;
    }
    scaleRef.scale = scale;
  }
  const scale = scaleRef.scale;
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  for (let p = 0; p < n; p++) {
    const r = raster[p * bands], g = raster[p * bands + 1], b = raster[p * bands + 2];
    rgba[p * 4] = r * scale;
    rgba[p * 4 + 1] = g * scale;
    rgba[p * 4 + 2] = b * scale;
    let a = bands >= 4 && spp >= 4 ? raster[p * bands + 3] * (scale === 1 ? 1 : scale) : 255;
    if (nodata !== null && r === nodata && g === nodata && b === nodata) a = 0;
    rgba[p * 4 + 3] = a;
  }
  return rgba;
}

async function loadOrthoTiff(file, crs, maxTex) {
  const tiff = await fromBlob(file);
  const base = await tiff.getImage();
  const W = base.getWidth(), H = base.getHeight();
  const [ox, oy] = base.getOrigin();
  const [rx, ry] = base.getResolution();
  let tw = W, th = H;
  const s = Math.max(W / maxTex, H / maxTex, Math.sqrt((W * H) / 32_000_000)); // en fazla ~32 MP doku
  if (s > 1) { tw = Math.round(W / s); th = Math.round(H / s); }

  // Önizleme (overview) seviyeleri: maske olmayan görüntüler, büyükten küçüğe
  const levels = [base];
  const count = await tiff.getImageCount();
  for (let k = 1; k < count; k++) {
    const im = await tiff.getImage(k);
    const subType = im.fileDirectory.getValue ? im.fileDirectory.getValue('NewSubfileType') : im.fileDirectory.NewSubfileType;
    if (subType & 4) continue; // maske
    levels.push(im);
  }
  levels.sort((a, b) => b.getWidth() - a.getWidth());
  // istenen genişlikten büyük/eşit en küçük seviye
  const pick = (need) => { let im = levels[0]; for (const l of levels) if (l.getWidth() >= need) im = l; return im; };

  const nodata = base.getGDALNoData();
  const scaleRef = {};
  const flip = ry > 0; // nadir: güneyden kuzeye satırlar
  const rgba = await readTiffRGBA(pick(tw), { width: tw, height: th, nodata, scaleRef });
  let topY = oy;
  if (flip) { flipRows(rgba, tw, th, 4); topY = oy + H * ry; }
  const [minX, maxY] = crs.toModel(ox, topY);
  const [maxX, minY] = crs.toModel(ox + W * Math.abs(rx), topY - H * Math.abs(ry));
  const bounds = { minX, maxX, minY, maxY };

  // Görünen bölgeyi özgün çözünürlükte okur (yakınlaştırmada ayrıntı dokusu için)
  const readRegion = async (rb, maxPx) => {
    const fx = (x) => ((x - minX) / (maxX - minX)) * W, fy = (y) => ((maxY - y) / (maxY - minY)) * H;
    let x0 = Math.max(0, Math.floor(fx(rb.minX))), x1 = Math.min(W, Math.ceil(fx(rb.maxX)));
    let y0 = Math.max(0, Math.floor(fy(rb.maxY))), y1 = Math.min(H, Math.ceil(fy(rb.minY)));
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;
    const ds = Math.max(1, (x1 - x0) / maxPx, (y1 - y0) / maxPx);
    const ow = Math.max(1, Math.round((x1 - x0) / ds)), oh = Math.max(1, Math.round((y1 - y0) / ds));
    const im = pick(Math.ceil(W / ds));
    const k = im.getWidth() / W, kh = im.getHeight() / H;
    // Dosya satırları güneyden başlıyorsa pencere satırlarını çevir
    const wy0 = flip ? H - y1 : y0, wy1 = flip ? H - y0 : y1;
    const win = [Math.floor(x0 * k), Math.floor(wy0 * kh), Math.max(Math.floor(x0 * k) + 1, Math.ceil(x1 * k)), Math.max(Math.floor(wy0 * kh) + 1, Math.ceil(wy1 * kh))];
    const out = await readTiffRGBA(im, { window: win, width: ow, height: oh, nodata, scaleRef });
    if (flip) flipRows(out, ow, oh, 4);
    // Pencerenin gerçek model sınırları (tam piksel kenarları)
    const px0 = win[0] / k, px1 = win[2] / k;
    const py0 = flip ? H - win[3] / kh : win[1] / kh, py1 = flip ? H - win[1] / kh : win[3] / kh;
    const bx = (p) => minX + (p / W) * (maxX - minX), by = (p) => maxY - (p / H) * (maxY - minY);
    return { rgba: out, width: ow, height: oh, bounds: { minX: bx(px0), maxX: bx(px1), maxY: by(py0), minY: by(py1) } };
  };
  return { rgba, width: tw, height: th, bounds, name: file.name, fullWidth: W, fullHeight: H, readRegion };
}

async function loadOrthoImage(file, worldFile, crs, maxTex) {
  const bmp = await createImageBitmap(file);
  let W = bmp.width, H = bmp.height;
  let bounds = null;
  if (worldFile) {
    const nums = (await worldFile.text()).trim().split(/\s+/).map(Number);
    const [A, , , E, C, F] = nums; // A: piksel x boyu, E: piksel y boyu (negatif), C/F: sol-üst piksel merkezi
    const left = C - A / 2, top = F - E / 2;
    const [minX, maxY] = crs ? crs.toModel(left, top) : [left, top];
    const [maxX, minY] = crs ? crs.toModel(left + A * W, top + E * H) : [left + A * W, top + E * H];
    bounds = { minX, maxX, minY, maxY };
  }
  const s = Math.max(1, W / maxTex, H / maxTex);
  const tw = Math.round(W / s), th = Math.round(H / s);
  const canvas = new OffscreenCanvas(tw, th);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, tw, th);
  const rgba = new Uint8Array(ctx.getImageData(0, 0, tw, th).data.buffer);
  const out = { rgba, width: tw, height: th, bounds, name: file.name, fullWidth: W, fullHeight: H };
  // Görüntü küçültüldüyse: görünen bölgeyi özgün çözünürlükte kırp (ayrıntı dokusu)
  if (s > 1) {
    out.readRegion = async (rb, maxPx) => {
      const b = out.bounds;
      if (!b) return null;
      const fx = (x) => ((x - b.minX) / (b.maxX - b.minX)) * W, fy = (y) => ((b.maxY - y) / (b.maxY - b.minY)) * H;
      const x0 = Math.max(0, Math.floor(fx(rb.minX))), x1 = Math.min(W, Math.ceil(fx(rb.maxX)));
      const y0 = Math.max(0, Math.floor(fy(rb.maxY))), y1 = Math.min(H, Math.ceil(fy(rb.minY)));
      if (x1 - x0 < 2 || y1 - y0 < 2) return null;
      const ds = Math.max(1, (x1 - x0) / maxPx, (y1 - y0) / maxPx);
      const ow = Math.max(1, Math.round((x1 - x0) / ds)), oh = Math.max(1, Math.round((y1 - y0) / ds));
      const cv = new OffscreenCanvas(ow, oh);
      const c2 = cv.getContext('2d');
      c2.drawImage(bmp, x0, y0, x1 - x0, y1 - y0, 0, 0, ow, oh);
      const bx = (p) => b.minX + (p / W) * (b.maxX - b.minX), by = (p) => b.maxY - (p / H) * (b.maxY - b.minY);
      return { rgba: new Uint8Array(c2.getImageData(0, 0, ow, oh).data.buffer), width: ow, height: oh, bounds: { minX: bx(x0), maxX: bx(x1), maxY: by(y0), minY: by(y1) } };
    };
  } else bmp.close?.();
  return out;
}

// ---------------------------------------------------------------- Demo veri
// Sentetik arazi: tepeler, bir stok yığını, bir çukur, yol ve yapılar.
export function createDemoData() {
  const W = 700, H = 560, res = 0.5;
  const originX = 500000, originY = 4500000; // UTM benzeri
  const crs = new CRS({ geographic: false, epsg: null });
  const data = new Float32Array(W * H);
  const hash = (x, y) => {
    const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const noise = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x, y) => {
    let s = 0, amp = 1, f = 1;
    for (let o = 0; o < 5; o++) { s += amp * noise(x * f, y * f); amp *= 0.5; f *= 2; }
    return s;
  };
  const pile = { x: 120, y: 160, r: 32, h: 14 };
  const pit = { x: 260, y: 90, r: 28, d: 8 };
  const roadY = (x) => 230 + 35 * Math.sin(x / 60);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = i * res, y = j * res; // y: kuzeyden güneye metre
      let z = 850 + 18 * fbm(x / 90, y / 90) + 0.04 * x - 0.03 * y;
      z += 22 * Math.exp(-((x - 290) ** 2 + (y - 210) ** 2) / (2 * 45 ** 2));
      const dp = Math.hypot(x - pile.x, y - pile.y);
      if (dp < pile.r) z += pile.h * (1 - dp / pile.r) ** 1.2;
      const dq = Math.hypot(x - pit.x, y - pit.y);
      if (dq < pit.r) z -= pit.d * (1 - (dq / pit.r) ** 2);
      const dr = Math.abs(y - roadY(x));
      if (dr < 5) z -= 0.4 * (1 - dr / 5);
      data[j * W + i] = z;
    }
  }
  // Köşede NoData alanı
  for (let j = H - 40; j < H; j++) for (let i = 0; i < 40 - (H - j); i++) if (i >= 0) data[j * W + i] = NaN;

  const dem = new DEM({ width: W, height: H, data, originX, originY, resX: res, resY: res, crs, name: 'demo_dem.tif' });

  // Ortofoto (2x çözünürlük)
  const OW = W * 2, OH = H * 2, ores = res / 2;
  const rgba = new Uint8Array(OW * OH * 4);
  for (let j = 0; j < OH; j++) {
    for (let i = 0; i < OW; i++) {
      const x = i * ores, y = j * ores;
      const z = dem.sample(originX + x, originY - y);
      const n = fbm(x / 6, y / 6), n2 = fbm(x / 1.5 + 9, y / 1.5);
      let r = 90 + 40 * n, g = 120 + 50 * n, b = 60 + 20 * n; // çim
      const t = (z - 845) / 60;
      if (t > 0.55) { r += 40; g += 10; b += 10; }
      const dr = Math.abs(y - roadY(x));
      if (dr < 3.5) { r = g = b = 105 + 25 * n2; } else if (dr < 4.2) { r = g = b = 220; }
      const dp = Math.hypot(x - pile.x, y - pile.y);
      if (dp < pile.r) { r = 160 + 40 * n2; g = 130 + 30 * n2; b = 95 + 20 * n2; }
      const dq = Math.hypot(x - pit.x, y - pit.y);
      if (dq < pit.r) { r = 125 + 30 * n2; g = 100 + 20 * n2; b = 75 + 20 * n2; }
      for (const [bx, by, bw, bh] of [[200, 30, 24, 16], [320, 40, 18, 18], [60, 60, 20, 12]]) {
        if (x > bx && x < bx + bw && y > by && y < by + bh) {
          const edge = x - bx < 0.6 || bx + bw - x < 0.6 || y - by < 0.6 || by + bh - y < 0.6;
          r = edge ? 70 : 175 + 15 * n2; g = edge ? 70 : 85 + 10 * n2; b = edge ? 70 : 70;
        }
      }
      if (z !== z) { r = g = b = 0; }
      const k = (j * OW + i) * 4;
      rgba[k] = Math.max(0, Math.min(255, r));
      rgba[k + 1] = Math.max(0, Math.min(255, g));
      rgba[k + 2] = Math.max(0, Math.min(255, b));
      rgba[k + 3] = z !== z ? 0 : 255;
    }
  }
  const b = dem.bounds;
  const ortho = { rgba, width: OW, height: OH, bounds: { ...b }, name: 'demo_ortho.tif' };
  return { dem, ortho };
}
