/**
 * Onset detection with self-masking.
 *
 * The hard problem here is that the phone's mic hears the drums we just
 * played. We know exactly when every hit was scheduled and how loud it was,
 * so instead of trying to separate the signals we simply discount flux in the
 * short window where our own hit dominates. Cheap, and it holds up on
 * speakers where spectral subtraction would not.
 */

const MEDIAN_WIN = 43;        // ~460 ms of history for the adaptive threshold
const MIN_GAP_S = 0.045;      // refractory period; faster than this is one event

export class OnsetDetector {
  constructor() {
    this.hist = new Float32Array(MEDIAN_WIN);
    this.histLen = 0;
    this.histPos = 0;
    this.scratch = new Float32Array(MEDIAN_WIN);
    this.prev = 0;
    this.prevPrev = 0;
    this.prevTime = 0;
    this.lastOnsetTime = -1;
    this.lastMasked = 0;
    this.lastAccent = 0;
    this.prevAccent = 0;
    this.prevLow = 0;
    this.prevHigh = 0;
    this.masks = [];          // { t, gain, decay } for drum hits we scheduled
    this.suppress = true;
    this.sensitivity = 1.0;
  }

  /** Register a drum hit so its energy does not read as a guitar onset. */
  addMask(time, gain, decay = 0.12) {
    this.masks.push({ t: time, gain, decay });
    if (this.masks.length > 64) this.masks.splice(0, this.masks.length - 64);
  }

  maskFactor(t) {
    if (!this.suppress) return 1;
    let m = 0;
    for (let i = this.masks.length - 1; i >= 0; i--) {
      const h = this.masks[i];
      const dt = t - h.t;
      if (dt < -0.02) continue;
      if (dt > h.decay * 4) { this.masks.splice(0, i + 1); break; }
      // Slight pre-echo allowance covers scheduling and speaker travel time.
      const a = dt < 0 ? 1 : Math.exp(-dt / h.decay);
      m += h.gain * a;
    }
    return Math.max(0.08, 1 - Math.min(0.92, m));
  }

  /**
   * @returns {null | { time, strength, low, high }} an onset when the previous
   *   frame turns out to have been a local peak above the adaptive threshold.
   */
  push(time, flux, low, mid, high, accent = 0) {
    const mask = this.maskFactor(time);
    const masked = flux * mask;
    // The tempo tracker wants a continuous envelope rather than just the
    // peaks, and it wants the accent-preserving one.
    this.lastMasked = masked;
    this.lastAccent = accent * mask;

    // Adaptive threshold: median of recent flux plus a margin. Median rather
    // than mean so a single strum does not raise the bar for the next one.
    let thresh = 0;
    if (this.histLen > 8) {
      const n = this.histLen;
      this.scratch.set(this.hist.subarray(0, n));
      const arr = this.scratch.subarray(0, n);
      Array.prototype.sort.call(arr, (a, b) => a - b);
      const median = arr[n >> 1];
      thresh = (median * 1.7 + 0.35) / this.sensitivity;
    } else {
      thresh = 1e9;
    }

    this.hist[this.histPos] = masked;
    this.histPos = (this.histPos + 1) % MEDIAN_WIN;
    if (this.histLen < MEDIAN_WIN) this.histLen++;

    let onset = null;
    // Peak-pick on the *previous* frame: we need one frame of lookahead to
    // confirm it was a local maximum. Costs 10 ms of latency, worth it.
    if (this.prev > thresh && this.prev >= this.prevPrev && this.prev >= masked) {
      if (this.prevTime - this.lastOnsetTime > MIN_GAP_S) {
        this.lastOnsetTime = this.prevTime;
        onset = {
          time: this.prevTime,
          strength: this.prev,
          accent: this.prevAccent,
          low: this.prevLow,
          high: this.prevHigh,
        };
      }
    }

    this.prevPrev = this.prev;
    this.prev = masked;
    this.prevLow = low;
    this.prevHigh = high;
    this.prevAccent = this.lastAccent;
    this.prevTime = time;
    return onset;
  }
}
