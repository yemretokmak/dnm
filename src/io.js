// Dışa / içe aktarma: GeoJSON, CSV, DXF (R12, 3B)
// Claude artifact görüntüleyicisinde çalışıyorsa platformun indirme yeteneğini kullan
let platformDownloads = null;
try { window.claude?.use?.('downloads').then((d) => { platformDownloads = d; }).catch(() => {}); } catch { /* yok */ }
const ALLOWED = /\.(json|csv|txt|html)$/i;

export async function download(name, text, mime = 'text/plain') {
  if (window.desktop) {
    const saved = await window.desktop.saveFile(name, text);
    return saved ? 'saved' : 'declined';
  }
  if (platformDownloads) {
    const fname = ALLOWED.test(name) ? name : name.replace(/\.geojson$/i, '.json').replace(/\.dxf$/i, '.dxf.txt').replace(/\.xml$/i, '.xml.txt');
    try { await platformDownloads.save({ filename: fname, data: text }); return 'saved'; }
    catch (e) { return e?.code || 'error'; }
  }
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return 'saved';
}

export function toGeoJSON(features, crs) {
  const fc = { type: 'FeatureCollection', features: features.map((f) => f.toJSON(crs)) };
  if (crs.epsg) fc.crs = { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${crs.epsg}` } };
  return JSON.stringify(fc, null, 2);
}

export function toCSV(features, crs) {
  const rows = ['ad;tip;kod;sira;X;Y;Z'];
  for (const f of features) {
    f.verts.forEach((p, k) => {
      const [x, y] = crs.toWorld(p.x, p.y);
      rows.push([f.name, f.type, f.code || '', k + 1, x.toFixed(crs.geographic ? 8 : 3), y.toFixed(crs.geographic ? 8 : 3), p.z === p.z ? p.z.toFixed(3) : ''].join(';'));
    });
  }
  return rows.join('\r\n');
}

export function toDXF(features, crs) {
  const out = [];
  const w = (code, val) => out.push(String(code), String(val));
  const layers = { point: 'NOKTA', polyline: 'CIZGI', polygon: 'ALAN' };
  const aci = (hex) => {
    const c = hex.toLowerCase();
    return { '#ff3b30': 1, '#ffcc00': 2, '#34c759': 3, '#00c7ff': 4, '#af52de': 6, '#ffffff': 7, '#ff9500': 30, '#ff2d92': 210 }[c] || 7;
  };
  w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$ACADVER'); w(1, 'AC1009'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'TABLES'); w(0, 'TABLE'); w(2, 'LAYER'); w(70, 3);
  for (const [name, col] of [['NOKTA', 1], ['CIZGI', 3], ['ALAN', 5]]) { w(0, 'LAYER'); w(2, name); w(70, 0); w(62, col); w(6, 'CONTINUOUS'); }
  w(0, 'ENDTAB'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'ENTITIES');
  for (const f of features) {
    const L = layers[f.type];
    const P = f.verts.map((p) => { const [x, y] = crs.toWorld(p.x, p.y); return [x, y, p.z === p.z ? p.z : 0]; });
    if (f.type === 'point') {
      const [x, y, z] = P[0];
      w(0, 'POINT'); w(8, L); w(62, aci(f.color)); w(10, x); w(20, y); w(30, z);
      w(0, 'TEXT'); w(8, L); w(10, x + 0.5); w(20, y + 0.5); w(30, z); w(40, 1); w(1, f.name);
    } else {
      w(0, 'POLYLINE'); w(8, L); w(62, aci(f.color)); w(66, 1); w(10, 0); w(20, 0); w(30, 0); w(70, f.type === 'polygon' ? 9 : 8);
      for (const [x, y, z] of P) { w(0, 'VERTEX'); w(8, L); w(10, x); w(20, y); w(30, z); w(70, 32); }
      w(0, 'SEQEND'); w(8, L);
    }
  }
  w(0, 'ENDSEC'); w(0, 'EOF');
  return out.join('\r\n');
}

// Dönen: [{type, name, coords:[[x,y,z?]...], color?}] — dünya koordinatlarında
export function parseGeoJSON(text) {
  const gj = JSON.parse(text);
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ geometry: gj, properties: {} }];
  const out = [];
  for (const f of feats) {
    const g = f.geometry, p = f.properties || {};
    if (!g) continue;
    const base = { name: p.name, color: p.color, code: p.code };
    const add = (type, coords) => out.push({ ...base, type, coords });
    switch (g.type) {
      case 'Point': add('point', [g.coordinates]); break;
      case 'MultiPoint': g.coordinates.forEach((c) => add('point', [c])); break;
      case 'LineString': add('polyline', g.coordinates); break;
      case 'MultiLineString': g.coordinates.forEach((c) => add('polyline', c)); break;
      case 'Polygon': add('polygon', g.coordinates[0].slice(0, -1)); break;
      case 'MultiPolygon': g.coordinates.forEach((c) => add('polygon', c[0].slice(0, -1))); break;
    }
  }
  return out;
}

// CSV/TXT nokta listesi: "ad,X,Y[,Z]" veya "X,Y[,Z]" (ayraç: , ; boşluk sekme)
export function parsePointsCSV(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/[;,\t ]+/).filter(Boolean);
    const nums = parts.map((s) => Number(s.replace(',', '.')));
    let name, x, y, z;
    if (parts.length >= 3 && isNaN(nums[0]) && !isNaN(nums[1])) [name, x, y, z] = [parts[0], nums[1], nums[2], nums[3]];
    else if (parts.length >= 4 && !isNaN(nums[1]) && !isNaN(nums[2]) && Math.abs(nums[0]) < 1e5 && Math.abs(nums[1]) > 1e3) [name, x, y, z] = [parts[0], nums[1], nums[2], nums[3]];
    else if (!isNaN(nums[0]) && !isNaN(nums[1])) [x, y, z] = [nums[0], nums[1], nums[2]];
    else continue; // başlık satırı
    out.push({ type: 'point', name, coords: [[x, y, z]] });
  }
  return out;
}

// ---------------------------------------------------------------- LandXML 1.2
const xmlEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/**
 * surfaces: [{ name, pts: [[x,y,z]] (model), faces: [[a,b,c]] }]
 * points: Feature (point) listesi, lines: Feature (polyline/polygon) listesi
 * LandXML koordinat sırası: Kuzey (Y) Doğu (X) Kot
 */
export function toLandXML({ surfaces = [], points = [], lines = [] }, crs, projectName = 'DNM Arazi 3B') {
  const f3 = (v) => (crs.geographic ? v.toFixed(8) : v.toFixed(4));
  const P = (x, y, z) => { const [wx, wy] = crs.toWorld(x, y); return `${f3(wy)} ${f3(wx)} ${(z === z && z != null ? z : 0).toFixed(4)}`; };
  const now = new Date();
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="${now.toISOString().slice(0, 10)}" time="${now.toTimeString().slice(0, 8)}">`);
  out.push('  <Units><Metric areaUnit="squareMeter" linearUnit="meter" volumeUnit="cubicMeter" temperatureUnit="celsius" pressureUnit="milliBars" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>');
  if (crs.epsg) out.push(`  <CoordinateSystem epsgCode="${crs.epsg}" name="EPSG:${crs.epsg}"/>`);
  out.push(`  <Project name="${xmlEsc(projectName)}"/>`);
  out.push('  <Application name="DNM Arazi 3B" manufacturer="DNM" version="1.0"/>');
  if (points.length) {
    out.push('  <CgPoints>');
    points.forEach((f, k) => { const p = f.verts[0]; out.push(`    <CgPoint name="${xmlEsc(f.name || k + 1)}" code="${xmlEsc(f.code)}">${P(p.x, p.y, p.z)}</CgPoint>`); });
    out.push('  </CgPoints>');
  }
  if (surfaces.length) {
    out.push('  <Surfaces>');
    for (const s of surfaces) {
      out.push(`    <Surface name="${xmlEsc(s.name)}">`);
      out.push('      <Definition surfType="TIN">');
      out.push('        <Pnts>');
      s.pts.forEach(([x, y, z], k) => out.push(`          <P id="${k + 1}">${P(x, y, z)}</P>`));
      out.push('        </Pnts>');
      out.push('        <Faces>');
      for (const [a, b, c] of s.faces) out.push(`          <F>${a + 1} ${b + 1} ${c + 1}</F>`);
      out.push('        </Faces>');
      out.push('      </Definition>');
      out.push('    </Surface>');
    }
    out.push('  </Surfaces>');
  }
  if (lines.length) {
    out.push('  <PlanFeatures name="Cizimler">');
    for (const f of lines) {
      const pts = f.type === 'polygon' ? [...f.verts, f.verts[0]] : f.verts;
      out.push(`    <PlanFeature name="${xmlEsc(f.name)}" desc="${xmlEsc(f.code)}">`);
      out.push(`      <CoordGeom><IrregularLine><PntList3D>${pts.map((p) => P(p.x, p.y, p.z)).join(' ')}</PntList3D></IrregularLine></CoordGeom>`);
      out.push('    </PlanFeature>');
    }
    out.push('  </PlanFeatures>');
  }
  out.push('</LandXML>');
  return out.join('\n');
}

// ---------------------------------------------------------------- Eş yükselti DXF
// lines: [{ z, pts: [[x,y]], major: bool }]
export function contoursToDXF(lines, crs) {
  const out = [];
  const w = (c, v) => out.push(String(c), String(v));
  w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$ACADVER'); w(1, 'AC1009'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'TABLES'); w(0, 'TABLE'); w(2, 'LAYER'); w(70, 2);
  for (const [n, c] of [['ESYUKSELTI_ANA', 1], ['ESYUKSELTI_ARA', 8]]) { w(0, 'LAYER'); w(2, n); w(70, 0); w(62, c); w(6, 'CONTINUOUS'); }
  w(0, 'ENDTAB'); w(0, 'ENDSEC');
  w(0, 'SECTION'); w(2, 'ENTITIES');
  for (const l of lines) {
    const L = l.major ? 'ESYUKSELTI_ANA' : 'ESYUKSELTI_ARA';
    w(0, 'POLYLINE'); w(8, L); w(66, 1); w(10, 0); w(20, 0); w(30, l.z); w(70, 8);
    for (const [x, y] of l.pts) { const [wx, wy] = crs.toWorld(x, y); w(0, 'VERTEX'); w(8, L); w(10, wx); w(20, wy); w(30, l.z); w(70, 32); }
    w(0, 'SEQEND'); w(8, L);
  }
  w(0, 'ENDSEC'); w(0, 'EOF');
  return out.join('\r\n');
}

// ---------------------------------------------------------------- Enkesit CSV
export function sectionsToCSV(sections, stationText) {
  const rows = ['istasyon;yuzey;ofset;X;Y;Z'];
  for (const s of sections) for (const ser of s.series) for (const p of ser.pts) {
    rows.push([stationText(s.station), ser.name, p.d.toFixed(3), p.x.toFixed(3), p.y.toFixed(3), p.z === p.z ? p.z.toFixed(3) : ''].join(';'));
  }
  return rows.join('\r\n');
}
