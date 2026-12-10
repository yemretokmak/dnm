// Profil / enkesit grafiği: mesafe - kot, birden çok yüzey serisi
export class ProfileChart {
  constructor(canvas, onHover) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.series = null;
    this.hover = null;
    this.onHover = onHover;
    this.opts = {};
    canvas.addEventListener('mousemove', (e) => this._move(e));
    canvas.addEventListener('mouseleave', () => { this.hover = null; this.draw(); this.onHover?.(null); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  // Tek seri (geri uyumluluk)
  setData(pts, color = '#ff3b30', title = '') {
    this.setSeries(pts && pts.length > 1 ? [{ name: 'Arazi', color, pts }] : null, title);
  }
  /** series: [{name, color, pts:[{d,z,x,y,vertex?}]}]; opts.centerLine: 0 noktasında dikey çizgi */
  setSeries(series, title = '', opts = {}) {
    this.series = series && series.length && series[0].pts.length > 1 ? series : null;
    this.title = title;
    this.opts = opts;
    this.hover = null;
    this.draw();
  }
  _layout() {
    const c = this.canvas, dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h, l: 62, r: 14, t: 22, b: 26 };
  }
  _range() {
    let zmin = Infinity, zmax = -Infinity, dmin = Infinity, dmax = -Infinity;
    for (const s of this.series) for (const p of s.pts) {
      dmin = Math.min(dmin, p.d); dmax = Math.max(dmax, p.d);
      if (p.z === p.z) { zmin = Math.min(zmin, p.z); zmax = Math.max(zmax, p.z); }
    }
    if (!isFinite(zmin)) { zmin = 0; zmax = 1; }
    let pad = Math.max((zmax - zmin) * 0.08, 0.5);
    if (this.opts.equalScale) {
      // Enkesitte yatay/düşey oranı en fazla 1:5'e kadar abartılır
      const { w, h, l, r, t, b } = this._layout();
      const mPerPx = (dmax - dmin) / (w - l - r);
      const need = (mPerPx * (h - t - b)) / 5;
      if (zmax - zmin + 2 * pad < need) pad = (need - (zmax - zmin)) / 2;
    }
    return { dmin, dmax: dmax > dmin ? dmax : dmin + 1, zmin: zmin - pad, zmax: zmax + pad };
  }
  draw() {
    const { w, h, l, r, t, b } = this._layout();
    const g = this.ctx;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#9aa4b2';
    g.font = '12px system-ui, sans-serif';
    if (!this.series) {
      g.fillText('Profil görmek için bir çoklu çizgi veya alan seçin.', 16, h / 2);
      return;
    }
    const { dmin, dmax, zmin, zmax } = this._range();
    const X = (d) => l + ((d - dmin) / (dmax - dmin)) * (w - l - r);
    const Y = (z) => t + (1 - (z - zmin) / (zmax - zmin)) * (h - t - b);
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 1;
    const zt = niceTicks(zmin, zmax, 5), dt = niceTicks(dmin, dmax, 8);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const z of zt) { g.beginPath(); g.moveTo(l, Y(z)); g.lineTo(w - r, Y(z)); g.stroke(); g.fillText(z.toFixed(1), l - 6, Y(z)); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const d of dt) { g.beginPath(); g.moveTo(X(d), t); g.lineTo(X(d), h - b); g.stroke(); g.fillText(d.toFixed(0) + ' m', X(d), h - b + 6); }
    if (this.opts.centerLine) {
      g.strokeStyle = 'rgba(255,255,255,0.35)'; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(X(0), t); g.lineTo(X(0), h - b); g.stroke(); g.setLineDash([]);
    }
    // Kazı/dolgu dolgusu: ilk iki seri arasında (arazi - tasarım/karşılaştırma)
    if (this.series.length > 1 && this.opts.fillBetween !== false) {
      const A = this.series[0].pts, B = this.series[1].pts;
      if (A.length === B.length) {
        for (let k = 1; k < A.length; k++) {
          const a0 = A[k - 1], a1 = A[k], b0 = B[k - 1], b1 = B[k];
          if ([a0.z, a1.z, b0.z, b1.z].some((z) => z !== z)) continue;
          g.fillStyle = (a0.z + a1.z) / 2 > (b0.z + b1.z) / 2 ? 'rgba(255,99,71,0.35)' : 'rgba(79,195,247,0.35)';
          g.beginPath(); g.moveTo(X(a0.d), Y(a0.z)); g.lineTo(X(a1.d), Y(a1.z)); g.lineTo(X(b1.d), Y(b1.z)); g.lineTo(X(b0.d), Y(b0.z)); g.closePath(); g.fill();
        }
      }
    }
    this.series.forEach((s, si) => {
      g.beginPath();
      let started = false;
      for (const p of s.pts) {
        if (p.z !== p.z) { started = false; continue; }
        if (!started) { g.moveTo(X(p.d), Y(p.z)); started = true; } else g.lineTo(X(p.d), Y(p.z));
      }
      g.strokeStyle = s.color; g.lineWidth = si === 0 ? 2 : 1.8; g.stroke();
      if (si === 0 && this.series.length === 1) {
        g.lineTo(X(s.pts[s.pts.length - 1].d), h - b); g.lineTo(X(s.pts[0].d), h - b); g.closePath();
        g.globalAlpha = 0.15; g.fillStyle = s.color; g.fill(); g.globalAlpha = 1;
      }
    });
    g.fillStyle = '#fff';
    for (const p of this.series[0].pts) if (p.vertex && p.z === p.z) { g.beginPath(); g.arc(X(p.d), Y(p.z), 3, 0, 7); g.fill(); }
    // başlık + lejant
    g.textAlign = 'left'; g.textBaseline = 'top'; g.fillStyle = '#cfd6e0';
    g.fillText(this.title, l, 4);
    let lx = l + g.measureText(this.title).width + 18;
    if (this.series.length > 1) for (const s of this.series) {
      g.fillStyle = s.color; g.fillRect(lx, 9, 14, 3);
      g.fillStyle = '#cfd6e0'; g.fillText(s.name, lx + 18, 4);
      lx += 26 + g.measureText(s.name).width;
    }
    if (this.hover) {
      const d = this.hover.d;
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.beginPath(); g.moveTo(X(d), t); g.lineTo(X(d), h - b); g.stroke();
      const parts = [`d=${d.toFixed(2)} m`];
      this.series.forEach((s) => {
        const p = s.pts[this.hover.k];
        if (p && p.z === p.z) {
          g.fillStyle = s.color; g.beginPath(); g.arc(X(p.d), Y(p.z), 4, 0, 7); g.fill();
          parts.push(`${this.series.length > 1 ? s.name + ' ' : 'Z='}${p.z.toFixed(2)}`);
        }
      });
      if (this.series.length > 1) {
        const a = this.series[0].pts[this.hover.k]?.z, c = this.series[1].pts[this.hover.k]?.z;
        if (a === a && c === c) parts.push(`Δ=${(a - c).toFixed(2)}`);
      }
      const txt = parts.join('   ');
      g.fillStyle = '#fff';
      g.textAlign = X(d) > w / 2 ? 'right' : 'left';
      g.fillText(txt, X(d) + (X(d) > w / 2 ? -8 : 8), t + 2);
    }
  }
  _move(e) {
    if (!this.series) return;
    const { w, l, r } = this._layout();
    const rect = this.canvas.getBoundingClientRect();
    const { dmin, dmax } = this._range();
    const d = dmin + ((e.clientX - rect.left - l) / (w - l - r)) * (dmax - dmin);
    const pts = this.series[0].pts;
    let k = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].d - d) < Math.abs(pts[k].d - d)) k = i;
    this.hover = { d: pts[k].d, k };
    this.draw();
    this.onHover?.(pts[k]);
  }
}

function niceTicks(a, b, n) {
  const span = b - a || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || mag * 10;
  const out = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}
