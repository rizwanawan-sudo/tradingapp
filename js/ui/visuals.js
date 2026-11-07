/**
 * Canvas rendering: the bar grid the drummer is about to play, and a
 * scrolling trace of what it is hearing.
 *
 * Both draw from live state each frame rather than being pushed updates, so
 * a dropped frame never leaves the display inconsistent with the audio.
 */

const VOICE_ROWS = [
  { key: 'cymbal', label: 'Cym', color: '#f0c674' },
  { key: 'hat',    label: 'Hat', color: '#8abeb7' },
  { key: 'tom',    label: 'Tom', color: '#b294bb' },
  { key: 'snare',  label: 'Snr', color: '#de935f' },
  { key: 'kick',   label: 'Kck', color: '#cc6666' },
];

const INSTRUMENT_VOICE = {
  kick: 'kick', snare: 'snare', ghost: 'snare', rim: 'snare',
  hat: 'hat', hatOpen: 'hat', hatPedal: 'hat',
  ride: 'cymbal', rideBell: 'cymbal', crash: 'cymbal',
  tom1: 'tom', tom2: 'tom', tom3: 'tom',
};

export class GridView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
  }

  /**
   * @param {object} plan       events for the bar being played
   * @param {number} step       current sixteenth within the bar
   * @param {number} stepsPerBar
   * @param {Array}  recent     recently fired hits, for the flash highlight
   * @param {number} now        audio context time
   */
  draw(plan, step, stepsPerBar, recent, now) {
    const g = this.ctx;
    if (!this.w) this.resize();
    const { w, h } = this;
    g.clearRect(0, 0, w, h);

    const labelW = 34;
    const gridX = labelW;
    const gridW = w - labelW - 4;
    const rowH = h / VOICE_ROWS.length;
    const cellW = gridW / stepsPerBar;

    // Beat shading — makes the bar readable at a glance.
    for (let s = 0; s < stepsPerBar; s++) {
      if (s % 4 === 0) {
        g.fillStyle = s === 0 ? 'rgba(255,255,255,0.075)' : 'rgba(255,255,255,0.035)';
        g.fillRect(gridX + s * cellW, 0, cellW * 4, h);
      }
    }

    // Playhead.
    if (step >= 0) {
      g.fillStyle = 'rgba(120,200,255,0.16)';
      g.fillRect(gridX + step * cellW, 0, cellW, h);
    }

    g.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    g.textBaseline = 'middle';

    for (let r = 0; r < VOICE_ROWS.length; r++) {
      const row = VOICE_ROWS[r];
      const y = r * rowH;

      g.fillStyle = 'rgba(255,255,255,0.35)';
      g.fillText(row.label, 4, y + rowH / 2);

      g.strokeStyle = 'rgba(255,255,255,0.06)';
      g.beginPath();
      g.moveTo(gridX, y + rowH);
      g.lineTo(w, y + rowH);
      g.stroke();

      if (!plan) continue;
      for (const ev of plan.events) {
        if ((INSTRUMENT_VOICE[ev.i] || 'kick') !== row.key) continue;
        const x = gridX + ev.step * cellW;
        const pad = Math.min(3, cellW * 0.18);
        const hh = (rowH - 6) * Math.min(1, 0.35 + ev.vel * 0.65);
        const played = ev.step < step;

        g.globalAlpha = played ? 0.35 : 0.9;
        g.fillStyle = row.color;
        roundRect(g, x + pad, y + (rowH - hh) / 2, Math.max(2, cellW - pad * 2), hh, 2);
        g.fill();
        g.globalAlpha = 1;
      }
    }

    // Flash the last few milliseconds of real hits over the top.
    for (const hit of recent) {
      const age = now - hit.t;
      if (age < 0 || age > 0.18) continue;
      const r = VOICE_ROWS.findIndex((v) => v.key === hit.voice);
      if (r < 0) continue;
      g.globalAlpha = (1 - age / 0.18) * 0.8;
      g.fillStyle = '#fff';
      g.fillRect(gridX, r * rowH + 1, gridW, 2);
      g.globalAlpha = 1;
    }
  }
}

export class TraceView {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.energy = [];
    this.onsets = [];
    this.max = 260;
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
  }

  push(rms, flux, isOnset) {
    this.energy.push({ rms, flux, onset: isOnset });
    if (this.energy.length > this.max) this.energy.shift();
    // Track a decaying peak so the trace scales itself. A fixed multiplier
    // reads as a flat band on anything louder than a quiet fingerpick.
    this.peak = Math.max(rms, (this.peak || 0) * 0.999);
  }

  /** Height of the envelope at index i, normalised to the recent peak. */
  norm(rms) {
    const ref = Math.max(0.01, this.peak || 0.01);
    return Math.min(1, rms / (ref * 1.15));
  }

  draw(state) {
    const g = this.ctx;
    if (!this.w) this.resize();
    const { w, h } = this;
    g.clearRect(0, 0, w, h);

    const n = this.energy.length;
    if (n < 2) return;
    const dx = w / this.max;

    // Energy envelope.
    g.beginPath();
    g.moveTo(0, h);
    for (let i = 0; i < n; i++) {
      const x = i * dx;
      const y = h - this.norm(this.energy[i].rms) * h * 0.85;
      g.lineTo(x, y);
    }
    g.lineTo((n - 1) * dx, h);
    g.closePath();
    g.fillStyle = 'rgba(120,200,255,0.16)';
    g.fill();

    g.beginPath();
    for (let i = 0; i < n; i++) {
      const x = i * dx;
      const y = h - this.norm(this.energy[i].rms) * h * 0.85;
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    }
    g.strokeStyle = 'rgba(140,210,255,0.75)';
    g.lineWidth = 1.25;
    g.stroke();

    // Detected onsets.
    g.strokeStyle = 'rgba(255,220,120,0.7)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      if (!this.energy[i].onset) continue;
      const x = i * dx;
      g.moveTo(x, h);
      g.lineTo(x, h * 0.25);
    }
    g.stroke();

    // Section-change probability as a bar along the top.
    if (state) {
      const p = state.sectionChangeProb || 0;
      g.fillStyle = p > 0.6 ? 'rgba(255,120,120,0.85)' : 'rgba(255,255,255,0.28)';
      g.fillRect(0, 0, w * p, 3);
    }
  }
}

function roundRect(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}
