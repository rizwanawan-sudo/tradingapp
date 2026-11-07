/**
 * Musical structure tracking and anticipation.
 *
 * This is what separates a session drummer from a drum machine. A drum
 * machine reacts; a session player has already worked out that you are two
 * bars from the chorus and is winding up a fill for it.
 *
 * Three predictions are maintained continuously:
 *   1. Loop length  — how long the progression is, from bar-chroma similarity.
 *   2. Next chord   — from the loop, so a fill can land on a real change.
 *   3. Section move — from energy/density trend, so builds get answered.
 */

const HISTORY_BARS = 64;

export class StructureTracker {
  constructor() {
    this.bars = [];             // rolling per-bar feature summaries
    this.acc = this.blankBar();
    this.cycleLength = 0;       // detected progression length in bars
    this.cycleStrength = 0;
    this.cyclePhase = 0;        // which bar of the progression we are on
    this.energyTrend = 0;       // slope of recent energy, per bar
    this.densityTrend = 0;
    this.buildStrength = 0;     // [0,1] confidence that a build is happening
    this.sectionChangeProb = 0; // [0,1] for the *upcoming* bar line
    this.barsSinceChange = 0;
    this.predictedChord = null;
    this.intensity = 0;         // smoothed [0,1] performance intensity
    this.silenceBars = 0;
    this.section = 'intro';
    this.lastBarIndex = -1;      // absolute index of the most recently closed bar
    this._sectionEnergyRef = 0;
  }

  blankBar() {
    return {
      energy: 0, peak: 0, onsets: 0, frames: 0,
      chroma: new Float32Array(12), centroid: 0, lowRatio: 0,
      chords: [], startTime: 0,
    };
  }

  /** Per-frame accumulation into the current bar. */
  pushFrame(rms, centroid, low, high, chroma) {
    const a = this.acc;
    a.energy += rms;
    a.peak = Math.max(a.peak, rms);
    a.centroid += centroid;
    a.lowRatio += low / (low + high + 1e-9);
    a.frames++;
    for (let i = 0; i < 12; i++) a.chroma[i] += chroma[i];
  }

  pushOnset(strength) {
    this.acc.onsets += Math.min(3, strength);
  }

  pushChord(label) {
    if (this.acc.chords[this.acc.chords.length - 1] !== label) this.acc.chords.push(label);
  }

  /**
   * Close the current bar and re-derive every prediction.
   * @returns {object} the completed bar summary.
   */
  closeBar(time, barIndex = this.lastBarIndex + 1) {
    this.lastBarIndex = barIndex;
    const a = this.acc;
    const f = Math.max(1, a.frames);
    const bar = {
      energy: a.energy / f,
      peak: a.peak,
      onsets: a.onsets,
      density: a.onsets / 4,
      centroid: a.centroid / f,
      lowRatio: a.lowRatio / f,
      chroma: normalize(a.chroma),
      chord: a.chords[0] || null,
      chords: a.chords.slice(),
      time,
    };
    this.bars.push(bar);
    if (this.bars.length > HISTORY_BARS) this.bars.shift();
    this.acc = this.blankBar();

    this.silenceBars = bar.energy < 0.004 ? this.silenceBars + 1 : 0;

    this.detectCycle();
    this.updateTrends();
    this.updateSection(bar);
    this.predictNext();

    this.barsSinceChange++;
    return bar;
  }

  /**
   * Find the repeat length of the progression by correlating each bar's
   * chroma with the bar N earlier. Real progressions are 2, 4, 8, 12 or 16
   * bars; testing only those keeps it robust on short histories.
   */
  detectCycle() {
    const n = this.bars.length;
    if (n < 5) { this.cycleStrength *= 0.9; return; }

    const candidates = [2, 3, 4, 6, 8, 12, 16];
    let best = 0, bestScore = 0;

    for (const L of candidates) {
      const pairs = n - L;
      if (pairs < Math.max(2, L)) continue;
      let sum = 0;
      let weight = 0;
      for (let i = n - 1; i >= L && i >= n - L * 3; i--) {
        // Recent repetitions matter more than old ones.
        const w = Math.pow(0.9, n - 1 - i);
        sum += cosine(this.bars[i].chroma, this.bars[i - L].chroma) * w;
        weight += w;
      }
      if (weight === 0) continue;
      let score = sum / weight;
      // Prefer 4 and 8; they are overwhelmingly the common cases and this
      // stops a 4-bar loop being reported as 2 when bars 1 and 3 rhyme.
      score *= L === 4 || L === 8 ? 1.08 : L === 16 || L === 12 ? 1.0 : 0.94;
      if (score > bestScore) { bestScore = score; best = L; }
    }

    if (bestScore > 0.82) {
      if (this.cycleLength !== best) {
        this.cycleLength = best;
        this.cyclePhase = (n - 1) % best;
      } else {
        this.cyclePhase = (this.cyclePhase + 1) % this.cycleLength;
      }
      this.cycleStrength = bestScore;
    } else {
      this.cycleStrength *= 0.85;
      if (this.cycleLength) this.cyclePhase = (this.cyclePhase + 1) % this.cycleLength;
      if (this.cycleStrength < 0.5) { this.cycleLength = 0; this.cyclePhase = 0; }
    }
  }

  /** Least-squares slope over the last few bars, normalised by the mean. */
  updateTrends() {
    const n = this.bars.length;
    const win = Math.min(4, n);
    if (win < 2) return;

    const slice = this.bars.slice(n - win);
    this.energyTrend = slope(slice.map((b) => b.energy));
    this.densityTrend = slope(slice.map((b) => b.density));

    const meanE = slice.reduce((s, b) => s + b.energy, 0) / win;
    const relSlope = meanE > 1e-6 ? this.energyTrend / meanE : 0;
    const relDens = this.densityTrend / (slice.reduce((s, b) => s + b.density, 0) / win + 1e-6);

    const raw = Math.max(0, Math.min(1, relSlope * 2.2 + relDens * 0.8));
    // Asymmetric smoothing: react fast to a build, let go slowly.
    this.buildStrength += (raw - this.buildStrength) * (raw > this.buildStrength ? 0.6 : 0.2);

    const target = Math.max(0, Math.min(1, Math.log10(1 + meanE * 220) * 0.85));
    this.intensity += (target - this.intensity) * 0.35;
  }

  updateSection(bar) {
    const ref = this._sectionEnergyRef || bar.energy;
    const ratio = bar.energy / (ref + 1e-6);

    let next = this.section;
    if (this.silenceBars >= 2) next = 'silence';
    else if (this.section === 'silence') next = 'intro';
    // Nothing has changed for a long while: this is the groove, not an intro.
    else if (this.section === 'intro' && this.barsSinceChange >= 8) next = 'steady';
    else if (ratio > 1.6 && this.barsSinceChange >= 2) next = 'chorus';
    else if (ratio < 0.6 && this.barsSinceChange >= 2) next = 'verse';

    if (next !== this.section) {
      this.section = next;
      this.barsSinceChange = 0;
      this._sectionEnergyRef = bar.energy;
    } else {
      this._sectionEnergyRef = ref * 0.85 + bar.energy * 0.15;
    }
  }

  /**
   * Refresh the display-facing predictions. These describe the bar the
   * drummer is about to plan, which is two bars after the one just closed —
   * see phaseOfBar for why.
   */
  predictNext() {
    const planning = this.lastBarIndex + 2;
    this.predictedChord = this.chordForBar(planning + 1);
    this.sectionChangeProb = this.changeProbAfter(planning);
  }

  /**
   * Where a given bar sits in the progression, or -1 if there is no loop.
   *
   * Bars are planned before they begin, so by the time the drummer asks about
   * bar B the most recently *closed* bar is B-2 — the bar before last. Asking
   * about "the current phase" would therefore aim every fill two bars early.
   * Everything the brain reads is addressed by absolute bar index instead.
   */
  phaseOfBar(barIndex) {
    if (!this.cycleLength || this.lastBarIndex < 0) return -1;
    const delta = barIndex - this.lastBarIndex;
    const L = this.cycleLength;
    return (((this.cyclePhase + delta) % L) + L) % L;
  }

  /** True when `barIndex` is the last bar of the progression. */
  isLastBarOfCycle(barIndex) {
    const phase = this.phaseOfBar(barIndex);
    return phase >= 0 && phase === this.cycleLength - 1;
  }

  /** Probability that the bar line at the *end* of `barIndex` is a boundary. */
  changeProbAfter(barIndex) {
    if (this.silenceBars > 0) return 0;
    let p = 0;

    const phase = this.phaseOfBar(barIndex);
    if (phase >= 0) {
      // Landing on the top of the loop is the strongest single cue.
      if (phase === this.cycleLength - 1) p += 0.55 * this.cycleStrength;
      // Half-way through an 8 or 16 is a lesser but real boundary.
      else if (this.cycleLength >= 8 && phase === this.cycleLength / 2 - 1) {
        p += 0.22 * this.cycleStrength;
      }
    }

    // A sustained build almost always resolves at the next bar.
    p += this.buildStrength * 0.45;
    // Long stretches without a change make one more likely.
    p += Math.min(0.15, this.barsSinceChange * 0.012);

    return Math.max(0, Math.min(1, p));
  }

  /** The chord the loop says `barIndex` should carry, if it says anything. */
  chordForBar(barIndex) {
    const phase = this.phaseOfBar(barIndex);
    if (phase < 0) return null;
    // Find the most recent closed bar sharing this position in the loop.
    for (let i = this.bars.length - 1; i >= 0; i--) {
      const idx = this.lastBarIndex - (this.bars.length - 1 - i);
      if (this.phaseOfBar(idx) === phase && idx !== barIndex && this.bars[i].chord) {
        return this.bars[i].chord;
      }
    }
    return null;
  }
}

/* ------------------------------------------------------------------ */

function normalize(v) {
  const out = new Float32Array(12);
  let s = 0;
  for (let i = 0; i < 12; i++) s += v[i];
  if (s > 1e-9) for (let i = 0; i < 12; i++) out[i] = v[i] / s;
  return out;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < 12; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na * nb) + 1e-12);
}

function slope(ys) {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  let my = 0;
  for (const y of ys) my += y;
  my /= n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (ys[i] - my);
    den += (i - mx) * (i - mx);
  }
  return den > 0 ? num / den : 0;
}
