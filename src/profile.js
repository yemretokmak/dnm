// Kesit (profil) grafiği: mesafe - kot
export class ProfileChart {
  constructor(canvas, onHover) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.data = null;
    this.hover = null;
    this.onHover = onHover;
    canvas.addEventListener('mousemove', (e) => this._move(e));
    canvas.addEventListener('mouseleave', () => { this.hover = null; this.draw(); this.onHover?.(null); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  setData(pts, color = '#ff3b30', title = '') {
    this.data = pts && pts.length > 1 ? pts : null;
    this.color = color;
    this.title = title;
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
    const pts = this.data.filter((p) => p.z === p.z);
    let zmin = Math.min(...pts.map((p) => p.z)), zmax = Math.max(...pts.map((p) => p.z));
    const pad = Math.max((zmax - zmin) * 0.08, 0.5);
    return { dmax: this.data[this.data.length - 1].d || 1, zmin: zmin - pad, zmax: zmax + pad };
  }
  draw() {
    const { w, h, l, r, t, b } = this._layout();
    const g = this.ctx;
    g.clearRect(0, 0, w, h);
    g.fillStyle = '#9aa4b2';
    g.font = '12px system-ui, sans-serif';
    if (!this.data) {
      g.fillText('Profil görmek için bir çoklu çizgi veya alan seçin.', 16, h / 2);
      return;
    }
    const { dmax, zmin, zmax } = this._range();
    const X = (d) => l + (d / dmax) * (w - l - r);
    const Y = (z) => t + (1 - (z - zmin) / (zmax - zmin)) * (h - t - b);
    // ızgara
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 1;
    const zt = niceTicks(zmin, zmax, 5), dt = niceTicks(0, dmax, 8);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (const z of zt) { g.beginPath(); g.moveTo(l, Y(z)); g.lineTo(w - r, Y(z)); g.stroke(); g.fillText(z.toFixed(1), l - 6, Y(z)); }
    g.textAlign = 'center'; g.textBaseline = 'top';
    for (const d of dt) { g.beginPath(); g.moveTo(X(d), t); g.lineTo(X(d), h - b); g.stroke(); g.fillText(d.toFixed(0) + ' m', X(d), h - b + 6); }
    // dolgu + çizgi
    g.beginPath();
    let started = false;
    for (const p of this.data) {
      if (p.z !== p.z) { started = false; continue; }
      if (!started) { g.moveTo(X(p.d), Y(p.z)); started = true; } else g.lineTo(X(p.d), Y(p.z));
    }
    g.strokeStyle = this.color; g.lineWidth = 2; g.stroke();
    g.lineTo(X(dmax), h - b); g.lineTo(X(0), h - b); g.closePath();
    g.globalAlpha = 0.15; g.fillStyle = this.color; g.fill(); g.globalAlpha = 1;
    // köşe işaretleri
    g.fillStyle = '#fff';
    for (const p of this.data) if (p.vertex && p.z === p.z) { g.beginPath(); g.arc(X(p.d), Y(p.z), 3, 0, 7); g.fill(); }
    g.textAlign = 'left'; g.fillStyle = '#cfd6e0';
    g.fillText(this.title, l, 4);
    if (this.hover) {
      const p = this.hover;
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.beginPath(); g.moveTo(X(p.d), t); g.lineTo(X(p.d), h - b); g.stroke();
      if (p.z === p.z) {
        g.fillStyle = '#fff'; g.beginPath(); g.arc(X(p.d), Y(p.z), 4, 0, 7); g.fill();
        const txt = `d=${p.d.toFixed(2)} m   Z=${p.z.toFixed(2)} m`;
        g.textAlign = X(p.d) > w / 2 ? 'right' : 'left';
        g.fillText(txt, X(p.d) + (X(p.d) > w / 2 ? -8 : 8), t + 4);
      }
    }
  }
  _move(e) {
    if (!this.data) return;
    const { w, l, r } = this._layout();
    const rect = this.canvas.getBoundingClientRect();
    const { dmax } = this._range();
    const d = ((e.clientX - rect.left - l) / (w - l - r)) * dmax;
    let best = this.data[0];
    for (const p of this.data) if (Math.abs(p.d - d) < Math.abs(best.d - d)) best = p;
    this.hover = best;
    this.draw();
    this.onHover?.(best);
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
