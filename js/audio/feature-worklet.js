/**
 * Feature extraction AudioWorklet.
 *
 * Runs on the audio thread and emits one compact feature frame per hop
 * (512 samples, ~10.7 ms at 48 kHz). Everything is inlined deliberately:
 * Safari does not reliably support static imports inside AudioWorkletGlobalScope.
 *
 * Two window sizes, because onsets and pitch want opposite things. Onsets
 * need time resolution, so flux comes from a short 1024-point window. Pitch
 * needs frequency resolution — 1024 points at 48 kHz is 47 Hz per bin, which
 * cannot tell a low E from an F — so chroma comes from a 4096-point window,
 * refined further by parabolic interpolation of each spectral peak. That gets
 * well under a semitone across the whole guitar range.
 *
 * Frame layout (Float32Array, FRAME_SIZE floats):
 *   0  time (seconds, context clock, centre of the analysis window)
 *   1  rms
 *   2  flux        broadband spectral flux (onset strength)
 *   3  fluxLow     20-200 Hz
 *   4  fluxMid     200-2000 Hz
 *   5  fluxHigh    2000+ Hz
 *   6  centroid    spectral centroid in Hz
 *   7  f0          dominant fundamental in Hz (0 if unvoiced)
 *   8  clarity     confidence of f0 in [0,1]
 *   9..20  chroma  12 pitch classes, L1-normalised
 *   21 fluxAccent  onset strength that preserves dynamics (see below)
 *
 * There are two onset envelopes because detection and tempo want opposite
 * things. `flux` is a log-domain difference, so a quiet strum registers as
 * clearly as a loud one — right for deciding *whether* a note happened.
 * `fluxAccent` uses square-root compression, which keeps the loudness
 * difference between an accented beat and an offbeat — right for deciding
 * *which* pulses are the beat, since that judgement is entirely about accent.
 */

const FFT_SIZE = 1024;      // onset / energy analysis
const PITCH_SIZE = 4096;    // chroma / f0 analysis
const PITCH_EVERY = 4;      // recompute pitch every N hops (~43 ms)
const HOP = 512;
const FRAME_SIZE = 22;

/* ------------------------------------------------------------------ */
/* Radix-2 in-place FFT                                                */
/* ------------------------------------------------------------------ */

class FFT {
  constructor(n) {
    this.n = n;
    this.levels = Math.log2(n) | 0;
    this.cos = new Float32Array(n / 2);
    this.sin = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let x = i, r = 0;
      for (let j = 0; j < this.levels; j++) { r = (r << 1) | (x & 1); x >>= 1; }
      this.rev[i] = r;
    }
  }

  /** In-place complex FFT. `re`/`im` are Float32Array(n). */
  transform(re, im) {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = i, k = 0; j < i + half; j++, k += step) {
          const l = j + half;
          const tre = re[l] * this.cos[k] + im[l] * this.sin[k];
          const tim = -re[l] * this.sin[k] + im[l] * this.cos[k];
          re[l] = re[j] - tre; im[l] = im[j] - tim;
          re[j] += tre; im[j] += tim;
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */

class FeatureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.fft = new FFT(FFT_SIZE);
    this.window = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
    }

    this.buf = new Float32Array(FFT_SIZE);   // sliding analysis window
    this.pending = new Float32Array(HOP * 4);
    this.pendingLen = 0;

    this.re = new Float32Array(FFT_SIZE);
    this.im = new Float32Array(FFT_SIZE);
    this.mag = new Float32Array(FFT_SIZE / 2);
    this.prevMag = new Float32Array(FFT_SIZE / 2);
    this.havePrev = false;

    // Long window for pitch.
    this.pfft = new FFT(PITCH_SIZE);
    this.pwin = new Float32Array(PITCH_SIZE);
    for (let i = 0; i < PITCH_SIZE; i++) {
      this.pwin[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (PITCH_SIZE - 1));
    }
    this.pbuf = new Float32Array(PITCH_SIZE);
    this.pre = new Float32Array(PITCH_SIZE);
    this.pim = new Float32Array(PITCH_SIZE);
    this.pmag = new Float32Array(PITCH_SIZE / 2);
    this.pBinHz = sampleRate / PITCH_SIZE;
    this.hopsSincePitch = 0;

    this.totalSamples = 0;
    this.t0 = -1;
    this.running = true;

    // Band membership for the short-window flux split.
    const binHz = sampleRate / FFT_SIZE;
    this.binHz = binHz;
    this.band = new Uint8Array(FFT_SIZE / 2);
    for (let b = 1; b < FFT_SIZE / 2; b++) {
      const hz = b * binHz;
      this.band[b] = hz < 200 ? 0 : hz < 2000 ? 1 : 2;
    }

    this.chroma = new Float32Array(12);
    this.f0 = 0;
    this.clarity = 0;

    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'stop') this.running = false;
    };
  }

  process(inputs) {
    if (!this.running) return false;
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const ch = input[0];

    if (this.t0 < 0) this.t0 = currentTime;

    // Accumulate the 128-sample quantum, flushing whole hops as they fill.
    if (this.pendingLen + ch.length > this.pending.length) this.pendingLen = 0;
    this.pending.set(ch, this.pendingLen);
    this.pendingLen += ch.length;

    let read = 0;
    while (this.pendingLen - read >= HOP) {
      const hop = this.pending.subarray(read, read + HOP);
      this.buf.copyWithin(0, HOP);
      this.buf.set(hop, FFT_SIZE - HOP);
      this.pbuf.copyWithin(0, HOP);
      this.pbuf.set(hop, PITCH_SIZE - HOP);
      read += HOP;
      this.totalSamples += HOP;
      this.emitFrame();
    }
    if (read > 0) {
      this.pending.copyWithin(0, read, this.pendingLen);
      this.pendingLen -= read;
    }
    return true;
  }

  emitFrame() {
    const n = FFT_SIZE, half = n / 2;
    const re = this.re, im = this.im, mag = this.mag, prev = this.prevMag;

    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const s = this.buf[i];
      sumSq += s * s;
      re[i] = s * this.window[i];
      im[i] = 0;
    }
    const rms = Math.sqrt(sumSq / n);

    this.fft.transform(re, im);

    let flux = 0, fLow = 0, fMid = 0, fHigh = 0, fluxAccent = 0;
    let centroidNum = 0, centroidDen = 0;

    for (let b = 1; b < half; b++) {
      const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      mag[b] = m;
      // Log-domain difference: perceptually even across loud and quiet playing.
      const d = this.havePrev ? Math.log1p(m * 100) - Math.log1p(prev[b] * 100) : 0;
      if (d > 0) {
        flux += d;
        if (this.band[b] === 0) fLow += d;
        else if (this.band[b] === 1) fMid += d;
        else fHigh += d;
      }
      if (this.havePrev) {
        const da = Math.sqrt(m) - Math.sqrt(prev[b]);
        if (da > 0) fluxAccent += da;
      }
      centroidNum += m * b;
      centroidDen += m;
    }
    const centroid = centroidDen > 1e-9 ? (centroidNum / centroidDen) * this.binHz : 0;

    // Pitch is analysed on the long window, and not every hop — a chord lasts
    // far longer than 43 ms, so there is nothing to gain from doing it more.
    if (++this.hopsSincePitch >= PITCH_EVERY) {
      this.hopsSincePitch = 0;
      this.analysePitch();
    }

    prev.set(mag);
    this.havePrev = true;

    const out = new Float32Array(FRAME_SIZE);
    // Timestamp the centre of the window so onsets line up with what was played.
    out[0] = this.t0 + (this.totalSamples - FFT_SIZE / 2) / sampleRate;
    out[1] = rms;
    out[2] = flux;
    out[3] = fLow;
    out[4] = fMid;
    out[5] = fHigh;
    out[6] = centroid;
    out[7] = this.f0;
    out[8] = this.clarity;
    for (let i = 0; i < 12; i++) out[9 + i] = this.chroma[i];
    out[21] = fluxAccent;

    this.port.postMessage(out, [out.buffer]);
  }

  /**
   * Chroma and f0 from the long window.
   *
   * Chroma is built from interpolated spectral *peaks* rather than from every
   * bin. Summing bins spreads a note's energy across neighbouring pitch
   * classes at low frequencies, where bins are wider than a semitone; peaks
   * with parabolic interpolation land the note where it actually is.
   */
  analysePitch() {
    const n = PITCH_SIZE, half = n / 2;
    const re = this.pre, im = this.pim, mag = this.pmag;

    for (let i = 0; i < n; i++) {
      re[i] = this.pbuf[i] * this.pwin[i];
      im[i] = 0;
    }
    this.pfft.transform(re, im);

    let peakMag = 0;
    for (let b = 1; b < half; b++) {
      const m = Math.sqrt(re[b] * re[b] + im[b] * im[b]);
      mag[b] = m;
      if (m > peakMag) peakMag = m;
    }

    const chroma = this.chroma;
    chroma.fill(0);
    if (peakMag < 1e-7) { this.f0 = 0; this.clarity = 0; return; }

    const minBin = Math.max(2, Math.floor(70 / this.pBinHz));
    const maxBin = Math.min(half - 2, Math.ceil(2200 / this.pBinHz));
    const floor = peakMag * 0.02;

    let bestFreq = 0, bestAmp = 0, total = 0;

    for (let b = minBin; b <= maxBin; b++) {
      const y1 = mag[b];
      if (y1 < floor) continue;
      const y0 = mag[b - 1], y2 = mag[b + 1];
      if (y1 < y0 || y1 < y2) continue;         // not a local maximum

      // Parabolic interpolation of the peak: sub-bin frequency accuracy.
      const den = y0 - 2 * y1 + y2;
      const shift = den !== 0 ? (0.5 * (y0 - y2)) / den : 0;
      if (shift < -1 || shift > 1) continue;
      const freq = (b + shift) * this.pBinHz;
      if (freq < 70 || freq > 2200) continue;
      const amp = y1 - 0.25 * (y0 - y2) * shift;

      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;

      // Amplitude, not power: one loud bass note should not swamp the chord.
      // Taper the extremes, where a guitar has little fundamental anyway.
      const w = freq < 100 ? 0.6 : freq > 1500 ? 0.5 : 1;
      chroma[pc] += amp * w;
      total += amp * w;

      if (amp > bestAmp && freq < 1200) { bestAmp = amp; bestFreq = freq; }
    }

    if (total > 1e-9) for (let i = 0; i < 12; i++) chroma[i] /= total;
    this.f0 = bestFreq;
    this.clarity = total > 1e-9 ? Math.min(1, bestAmp / total) : 0;
  }
}

registerProcessor('feature-processor', FeatureProcessor);
