// Yazdırılabilir HTML ölçüm / hacim raporu
import { fmt, fmtLen, fmtArea, fmtVol, TYPE_LABEL } from './objects.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function buildReport({ dem, ortho, features, surfaces, projectName = 'Adsız proje' }) {
  const crs = dem.crs;
  const w = (p) => { const [x, y] = crs.toWorld(p.x, p.y); const d = crs.geographic ? 7 : 3; return [x.toFixed(d), y.toFixed(d), p.z === p.z ? p.z.toFixed(3) : '-']; };
  const now = new Date();
  const date = `${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()} ${now.toTimeString().slice(0, 5)}`;
  const pts = features.filter((f) => f.type === 'point');
  const lines = features.filter((f) => f.type === 'polyline');
  const polys = features.filter((f) => f.type === 'polygon');
  const baseText = (v) => (v.mode === 'tin' ? 'Sınırdan üçgenlenmiş' : v.mode === 'surface' ? `Yüzey: ${esc(v.surfaceName)}` : `${{ lowest: 'En düşük', highest: 'En yüksek', mean: 'Ortalama', fixed: 'Sabit' }[v.mode] || ''} ${fmt(v.baseZ, 3)} m`);

  const section = (title, head, rows) => (rows.length ? `<h2>${title}</h2><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '');

  return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>Ölçüm Raporu — ${esc(projectName)}</title>
<style>
body{font:13px/1.5 system-ui,'Segoe UI',sans-serif;color:#1b2430;margin:32px;max-width:1100px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px;border-bottom:2px solid #1b2430;padding-bottom:3px}
.meta{color:#5b6676;margin-bottom:12px}table{border-collapse:collapse;width:100%}
th,td{border-bottom:1px solid #d7dde5;padding:4px 8px;text-align:right;white-space:nowrap}
th:first-child,td:first-child,th:nth-child(2),td:nth-child(2){text-align:left}th{background:#f1f4f8;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px 24px}
.cut{color:#c0392b}.fill{color:#1f63c6}@media print{body{margin:12mm}h2{break-after:avoid}tr{break-inside:avoid}}
</style></head><body>
<h1>Ölçüm Raporu</h1>
<div class="meta">${esc(projectName)} · ${date} · DNM Arazi 3B</div>
<h2>Veri</h2>
<div class="grid">
<div><b>DEM:</b> ${esc(dem.name)}</div><div><b>Koordinat sistemi:</b> ${esc(crs.label)}</div>
<div><b>Çözünürlük:</b> ${fmt(dem.resX, 3)} m</div><div><b>Boyut:</b> ${dem.width} × ${dem.height} hücre</div>
<div><b>Kot aralığı:</b> ${fmt(dem.minZ)} – ${fmt(dem.maxZ)} m</div><div><b>Ortofoto:</b> ${esc(ortho?.name || '—')}</div>
</div>
${section('Noktalar', ['Ad', 'Kod', 'X', 'Y', 'Z'], pts.map((f) => [esc(f.name), esc(f.code), ...w(f.verts[0])]))}
${section('Çizgiler', ['Ad', 'Kod', '2B uzunluk', '3B uzunluk', 'Yüzey uzunluğu', 'ΔZ (m)', 'Ort. eğim (%)'], lines.filter((f) => f.stats).map((f) => [esc(f.name), esc(f.code), fmtLen(f.stats.len2d), fmtLen(f.stats.len3d), fmtLen(f.stats.surf), fmt(f.stats.dz, 3), fmt(f.stats.avgSlope)]))}
${section('Alanlar', ['Ad', 'Kod', '2B alan', '3B yüzey alanı', '2B çevre', 'Z min / ort / maks (m)'], polys.filter((f) => f.stats).map((f) => [esc(f.name), esc(f.code), fmtArea(f.stats.area2d), fmtArea(f.stats.surfArea), fmtLen(f.stats.perimeter2d), `${fmt(f.stats.zmin)} / ${fmt(f.stats.zmean)} / ${fmt(f.stats.zmax)}`]))}
${section('Hacimler', ['Alan', 'Taban', 'Kazı', 'Dolgu', 'Net', 'Tonaj (net)'], polys.filter((f) => f.volume).map((f) => { const v = f.volume; return [esc(f.name), baseText(v), `<span class="cut">${fmtVol(v.cut)}</span>`, `<span class="fill">${fmtVol(v.fill)}</span>`, fmtVol(v.net), v.tonnage ? `${fmt(v.tonnage.net)} t (${fmt(v.density, 3)} t/m³)` : '—']; }))}
${section('Tasarımlar', ['Nesne', 'Tür', 'Kazı', 'Dolgu', 'Net', 'Etki alanı', 'Şev kazı / dolgu (Y:D)'], features.filter((f) => f.design).map((f) => { const d = f.design; return [esc(f.name), d.kind === 'pad' ? 'Platform / gölet' : 'Yol / kanal', `<span class="cut">${fmtVol(d.cut)}</span>`, `<span class="fill">${fmtVol(d.fill)}</span>`, fmtVol(d.net), fmtArea(d.area), `${fmt(d.cutSlope)} / ${fmt(d.fillSlope)}`]; }))}
${section('Yüzeyler', ['Ad', 'Tür', 'Kot aralığı (m)'], surfaces.map((s) => [esc(s.name), { dem: 'Karşılaştırma DEM', tin: 'TIN', design: 'Tasarım' }[s.kind], `${fmt(s.surface.minZ)} – ${fmt(s.surface.maxZ)}`]))}
<p class="meta" style="margin-top:28px">Hacimler tam çözünürlüklü DEM hücreleri üzerinden hesaplanmıştır. Kazı: arazinin taban/tasarım yüzeyinin üstünde kalan kısmı; dolgu: altında kalan kısmı.</p>
</body></html>`;
}

export { TYPE_LABEL };
