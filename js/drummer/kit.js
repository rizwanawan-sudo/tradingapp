/**
 * Synthesised drum kit.
 *
 * Everything is generated with oscillators and filtered noise — no samples to
 * ship or wait on, and velocity can shape timbre continuously rather than
 * crossfading between a handful of recorded layers, which is most of what
 * makes programmed drums sound programmed.
 */

export const VOICES = ['kick', 'snare', 'hat', 'tom', 'cymbal'];

export class DrumKit {
  constructor(ctx, destination) {
    this.ctx = ctx;
    this.noise = makeNoiseBuffer(ctx, 2);

    this.out = ctx.createGain();
    this.out.gain.value = 1;

    // Light bus compression for glue — a real kit in a real room.
    this.bus = ctx.createDynamicsCompressor();
    this.bus.threshold.value = -18;
    this.bus.knee.value = 12;
    this.bus.ratio.value = 3;
    this.bus.attack.value = 0.004;
    this.bus.release.value = 0.18;

    this.out.connect(this.bus);
    this.bus.connect(destination);

    // Room send.
    this.room = ctx.createConvolver();
    this.room.buffer = makeRoomImpulse(ctx, 1.1, 2.2);
    this.roomSend = ctx.createGain();
    this.roomSend.gain.value = 0.16;
    this.roomReturn = ctx.createGain();
    this.roomReturn.gain.value = 0.9;
    this.roomSend.connect(this.room);
    this.room.connect(this.roomReturn);
    this.roomReturn.connect(this.bus);

    // Per-voice mixer channels.
    this.channels = {};
    for (const v of VOICES) {
      const g = ctx.createGain();
      g.gain.value = 1;
      g.connect(this.out);
      g.connect(this.roomSend);
      this.channels[v] = g;
    }
    this.channels.kick.gain.value = 1.0;
    this.channels.snare.gain.value = 0.9;
    this.channels.hat.gain.value = 0.55;
    this.channels.tom.gain.value = 0.8;
    this.channels.cymbal.gain.value = 0.5;

    // Open hi-hat needs choking when a closed hat lands after it.
    this._openHat = null;
  }

  setRoom(amount) {
    this.roomSend.gain.value = Math.max(0, Math.min(0.6, amount));
  }

  setVoiceGain(voice, g) {
    if (this.channels[voice]) this.channels[voice].gain.value = g;
  }

  /** Dispatch by instrument name. Returns approximate loudness for masking. */
  play(name, t, vel = 1) {
    const v = Math.max(0.05, Math.min(1.3, vel));
    switch (name) {
      case 'kick': this.kick(t, v); return v * 1.0;
      case 'snare': this.snare(t, v); return v * 0.9;
      case 'ghost': this.snare(t, v * 0.28, true); return v * 0.25;
      case 'rim': this.rim(t, v); return v * 0.5;
      case 'hat': this.hat(t, v, false); return v * 0.45;
      case 'hatOpen': this.hat(t, v, true); return v * 0.6;
      case 'hatPedal': this.hat(t, v * 0.6, false, true); return v * 0.3;
      case 'ride': this.ride(t, v, false); return v * 0.5;
      case 'rideBell': this.ride(t, v, true); return v * 0.6;
      case 'crash': this.crash(t, v); return v * 0.95;
      case 'tom1': this.tom(t, v, 210); return v * 0.8;
      case 'tom2': this.tom(t, v, 160); return v * 0.8;
      case 'tom3': this.tom(t, v, 110); return v * 0.85;
      default: return 0;
    }
  }

  /* ---------------------------------------------------------------- */

  kick(t, v) {
    const ctx = this.ctx;
    const dest = this.channels.kick;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    // Harder hits snap from a higher pitch and decay faster.
    const start = 118 + 40 * v;
    osc.frequency.setValueAtTime(start, t);
    osc.frequency.exponentialRampToValueAtTime(46, t + 0.055);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.32);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.30 + 0.12 * v);

    // Beater click.
    const click = ctx.createBufferSource();
    click.buffer = this.noise;
    click.playbackRate.value = 1;
    const cf = ctx.createBiquadFilter();
    cf.type = 'bandpass';
    cf.frequency.value = 2400;
    cf.Q.value = 1.1;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.32 * v, t);
    cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.022);

    const shaper = ctx.createWaveShaper();
    shaper.curve = SOFT_CLIP;

    osc.connect(g); g.connect(shaper); shaper.connect(dest);
    click.connect(cf); cf.connect(cg); cg.connect(dest);

    osc.start(t); osc.stop(t + 0.5);
    click.start(t); click.stop(t + 0.05);
  }

  snare(t, v, ghost = false) {
    const ctx = this.ctx;
    const dest = this.channels.snare;
    const dur = ghost ? 0.06 : 0.10 + 0.09 * v;

    // Two detuned shell modes.
    for (const [f, amp] of [[185, 0.55], [330, 0.35]]) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(f * (1 + 0.08 * v), t);
      o.frequency.exponentialRampToValueAtTime(f * 0.85, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(amp * v, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(dest);
      o.start(t); o.stop(t + dur + 0.05);
    }

    // Snare wires.
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.playbackRate.value = 0.9 + Math.random() * 0.2;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = ghost ? 1400 : 900;
    const bp = ctx.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.value = 3200;
    bp.gain.value = 5;
    bp.Q.value = 0.8;
    const ng = ctx.createGain();
    const nAmp = (ghost ? 0.30 : 0.85) * v;
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(nAmp, t + 0.002);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + dur * (ghost ? 1.2 : 1.9));

    n.connect(hp); hp.connect(bp); bp.connect(ng); ng.connect(dest);
    n.start(t); n.stop(t + 0.5);
  }

  rim(t, v) {
    const ctx = this.ctx;
    const dest = this.channels.snare;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(1700, t);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2100;
    bp.Q.value = 6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5 * v, t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    o.connect(bp); bp.connect(g); g.connect(dest);
    o.start(t); o.stop(t + 0.08);
  }

  hat(t, v, open, pedal = false) {
    const ctx = this.ctx;
    const dest = this.channels.hat;
    const dur = pedal ? 0.05 : open ? 0.34 : 0.045 + 0.02 * v;

    // Choke a ringing open hat, the way a real foot would.
    if (this._openHat && !open) {
      try {
        this._openHat.gain.cancelScheduledValues(t);
        this._openHat.gain.setTargetAtTime(0.0001, t, 0.012);
      } catch (_) {}
      this._openHat = null;
    }

    const bank = ctx.createGain();
    // Inharmonic square bank is the classic recipe for metallic noise.
    const ratios = [1, 1.342, 1.2312, 1.6532, 1.9523, 2.1523];
    const base = 40 * (open ? 8 : 10);
    for (const r of ratios) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = base * r;
      o.connect(bank);
      o.start(t); o.stop(t + dur + 0.05);
    }
    bank.gain.value = 0.16;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = open ? 6000 : 7800;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 10000;
    bp.Q.value = 0.6;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v * (open ? 0.55 : 0.7), t + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    bank.connect(hp); hp.connect(bp); bp.connect(g); g.connect(dest);
    if (open) this._openHat = g;
  }

  ride(t, v, bell) {
    const ctx = this.ctx;
    const dest = this.channels.cymbal;
    const dur = bell ? 0.7 : 1.1;

    const bank = ctx.createGain();
    bank.gain.value = 0.1;
    const ratios = bell ? [1, 1.5, 2.02, 2.67] : [1, 1.342, 1.2312, 1.6532, 1.9523, 2.1523, 2.8];
    const base = bell ? 520 : 380;
    for (const r of ratios) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = base * r;
      o.connect(bank);
      o.start(t); o.stop(t + dur + 0.05);
    }

    const bp = ctx.createBiquadFilter();
    bp.type = bell ? 'bandpass' : 'highpass';
    bp.frequency.value = bell ? 3000 : 4200;
    bp.Q.value = bell ? 2 : 0.7;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v * (bell ? 0.6 : 0.34), t + 0.002);
    // Two-stage decay: a sharp stick attack over a long shimmer.
    g.gain.exponentialRampToValueAtTime(v * 0.08, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    // Stick attack.
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const nf = ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.value = 6000;
    nf.Q.value = 1;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.22 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);

    bank.connect(bp); bp.connect(g); g.connect(dest);
    n.connect(nf); nf.connect(ng); ng.connect(dest);
    n.start(t); n.stop(t + 0.08);
  }

  crash(t, v) {
    const ctx = this.ctx;
    const dest = this.channels.cymbal;
    const dur = 1.6 + 0.8 * v;

    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.playbackRate.value = 0.85;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(3000, t);
    hp.frequency.exponentialRampToValueAtTime(6500, t + dur);

    const bank = ctx.createGain();
    bank.gain.value = 0.05;
    for (const r of [1, 1.31, 1.62, 2.11, 2.74, 3.31]) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = 340 * r;
      o.connect(bank);
      o.start(t); o.stop(t + dur);
    }
    const bhp = ctx.createBiquadFilter();
    bhp.type = 'highpass';
    bhp.frequency.value = 4000;

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v * 0.5, t + 0.004);
    g.gain.exponentialRampToValueAtTime(v * 0.12, t + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    n.connect(hp); hp.connect(g);
    bank.connect(bhp); bhp.connect(g);
    g.connect(dest);
    n.start(t); n.stop(t + dur);
  }

  tom(t, v, freq) {
    const ctx = this.ctx;
    const dest = this.channels.tom;
    const dur = 0.28 + 0.25 * v;

    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(freq * 1.35, t);
    o.frequency.exponentialRampToValueAtTime(freq * 0.82, t + dur * 0.8);

    const o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.setValueAtTime(freq * 2.1, t);
    o2.frequency.exponentialRampToValueAtTime(freq * 1.5, t + dur * 0.4);
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.18 * v, t);
    g2.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.3);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(v * 0.85, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const nf = ctx.createBiquadFilter();
    nf.type = 'bandpass';
    nf.frequency.value = freq * 4;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.14 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.03);

    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(dest);
    n.connect(nf); nf.connect(ng); ng.connect(dest);
    o.start(t); o.stop(t + dur + 0.05);
    o2.start(t); o2.stop(t + dur);
    n.start(t); n.stop(t + 0.06);
  }
}

/* ------------------------------------------------------------------ */

function makeNoiseBuffer(ctx, seconds) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Exponentially-decaying noise burst; a convincing small room for pennies. */
function makeRoomImpulse(ctx, seconds, decay) {
  const rate = ctx.sampleRate;
  const len = Math.floor(rate * seconds);
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // Early reflections give it a size; the noise tail gives it a tone.
      const env = Math.pow(1 - t, decay);
      d[i] = (Math.random() * 2 - 1) * env;
    }
    // A couple of discrete early reflections read as walls.
    for (const [ms, amp] of [[11, 0.35], [19, 0.25], [31, 0.18]]) {
      const idx = Math.floor((ms / 1000) * rate) + (ch ? 37 : 0);
      if (idx < len) d[idx] += amp;
    }
  }
  return buf;
}

const SOFT_CLIP = (() => {
  const n = 1024;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = Math.tanh(x * 1.6) / Math.tanh(1.6);
  }
  return c;
})();
