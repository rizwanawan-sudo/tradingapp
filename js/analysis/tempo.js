/**
 * Tempo induction from the onset envelope.
 *
 * Autocorrelation says which periods are present; it does not say which one is
 * the beat. Strummed eighth notes are just as periodic at the eighth, at the
 * quarter and at the half, and all three show up as strong peaks. Picking the
 * tallest one gives you double- and half-time errors constantly.
 *
 * So this runs in two stages. Autocorrelation proposes candidates, then each
 * is evaluated as an actual pulse train and accepted or rejected on two
 * measurements:
 *
 *   salience — do its pulses land on the strongest events available? A period
 *              too short for the music puts half its pulses on silence.
 *   evenness — are its pulses equally strong? A subdivision alternates
 *              strong-weak against the performance's accents; so does any
 *              period at a 2:3 ratio to the beat.
 *
 * The beat is then the *shortest* period that passes both, with one extra
 * comparison: a candidate is rejected if playing it half as fast comes out
 * noticeably more even. That is what catches near-uniform strumming, where a
 * subdivision looks perfectly even on its own and only gives itself away
 * against the level where the bar accents line up.
 *
 * Between them these cover the usual failures. Divisions of the beat fail
 * evenness, multiples of it are longer than a period that already passed, and
 * triplet relatives fail evenness too. It is also roughly what a listener
 * does: tap as fast as you can while every tap still feels the same weight.
 *
 * Two details that look like nothing and are not. Candidates are refined onto
 * their true fractional period *before* being judged, because they arrive as
 * whole-frame autocorrelation lags and a quarter-frame error walks a pulse
 * train clean off the beat over a ten-second window. And pulses are read by
 * interpolating a smoothed envelope rather than by sampling the nearest
 * frame, because an onset straddling two frames splits its energy between
 * them — at a period of 37.5 frames that rounding alternates, and the phantom
 * strong-weak pattern it invents will halve the tempo.
 */

const HOP_S = 512 / 48000;    // nominal; refined from the real sample rate
const ENV_LEN = 768;          // ~8 s of history
const MIN_BPM = 48;
const MAX_BPM = 220;

export class TempoTracker {
  constructor(hopSeconds = HOP_S) {
    this.hop = hopSeconds;
    this.env = new Float32Array(ENV_LEN);
    this.pos = 0;
    this.filled = 0;
    this.lin = new Float32Array(ENV_LEN);
    this.sm = new Float32Array(ENV_LEN);

    this.minLag = Math.max(4, Math.floor(60 / MAX_BPM / this.hop));
    this.maxLag = Math.min(ENV_LEN - 2, Math.ceil(60 / MIN_BPM / this.hop));
    this.scores = new Float32Array(this.maxLag + 1);

    this.bpm = 0;
    this.confidence = 0;
    this.locked = false;
    this._sinceUpdate = 0;
    this._altBpm = 0;      // a competing reading, waiting to prove itself
    this._altCount = 0;
    this._heldFor = 0;     // updates the current reading has survived
  }

  push(flux) {
    this.env[this.pos] = flux;
    this.pos = (this.pos + 1) % ENV_LEN;
    if (this.filled < ENV_LEN) this.filled++;
    this._sinceUpdate++;
  }

  /** True roughly four times a second — the analysis is too heavy per-frame. */
  get due() {
    return this._sinceUpdate >= 24 && this.filled > this.maxLag * 2;
  }

  /**
   * @param {number} priorBpm  Current belief; biases the search so the tempo
   *   does not skitter between neighbouring peaks while the player is steady.
   */
  update(priorBpm = 0) {
    this._sinceUpdate = 0;
    const n = this.filled;
    const lin = this.lin;

    // Unwrap the ring buffer, newest last.
    for (let i = 0; i < n; i++) {
      lin[i] = this.env[(this.pos - n + i + ENV_LEN) % ENV_LEN];
    }

    // Remove the local mean and half-wave rectify: we want accent structure,
    // not the overall loudness envelope.
    let mean = 0;
    for (let i = 0; i < n; i++) mean += lin[i];
    mean /= n;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      lin[i] = Math.max(0, lin[i] - mean);
      energy += lin[i] * lin[i];
    }
    if (energy < 1e-6) { this.confidence *= 0.9; return this.bpm; }

    // A lightly smoothed copy for the pulse measurements. Wide enough to
    // absorb a frame or two of human timing jitter, narrow enough that
    // neighbouring subdivisions stay distinct even at the fastest tempi.
    const sm = this.sm;
    for (let i = 0; i < n; i++) {
      const a = i > 1 ? lin[i - 2] : 0;
      const b = i > 0 ? lin[i - 1] : 0;
      const c = lin[i];
      const d = i < n - 1 ? lin[i + 1] : 0;
      const e = i < n - 2 ? lin[i + 2] : 0;
      sm[i] = 0.1 * a + 0.2 * b + 0.4 * c + 0.2 * d + 0.1 * e;
    }

    const maxLag = Math.min(this.maxLag, (n / 2) | 0);
    let best = 0, bestScore = 0;
    this.scores.fill(0);

    for (let lag = this.minLag; lag <= maxLag; lag++) {
      let acf = 0;
      const count = n - lag;
      for (let i = 0; i < count; i++) acf += lin[i] * lin[i + lag];
      acf /= count;

      // Comb: reward periods whose multiples are also periodic.
      let score = acf;
      let weight = 1;
      for (let h = 2; h <= 4; h++) {
        const l2 = lag * h;
        if (l2 > n - 8) break;
        let a2 = 0;
        const c2 = n - l2;
        for (let i = 0; i < c2; i++) a2 += lin[i] * lin[i + l2];
        const w = 1 / h;
        score += (a2 / c2) * w;
        weight += w;
      }
      score /= weight;

      this.scores[lag] = score;
      if (score > bestScore) { bestScore = score; best = lag; }
    }

    if (best === 0) { this.confidence *= 0.9; return this.bpm; }

    // chooseTactus returns an already-refined fractional period.
    if (!this.prepareWindow(sm, n)) { this.confidence *= 0.9; return this.bpm; }
    const lag = this.chooseTactus(n, maxLag, priorBpm, sm);
    if (!lag) { this.confidence *= 0.9; return this.bpm; }

    const bpm = 60 / (lag * this.hop);

    // Confidence combines how clean the winning pulse train is with how
    // clearly it beat the alternatives.
    const sep = this._q1 > 0 ? 1 - this._q2 / this._q1 : 0;
    this.confidence = Math.max(0, Math.min(1,
      Math.min(1, this._quality * 1.7) * (0.45 + 0.55 * sep)));

    // Track the reading as a *hypothesis*, never as a running average.
    //
    // Early updates run on a part-filled window where the true period has too
    // few pulses to be considered at all, so they can favour something faster.
    // Averaging those against the correct reading that arrives later lands on
    // a tempo that is in neither — 62 and 83 average to 67, which matches
    // nothing in the music and cannot be recovered from. So small differences
    // refine the current estimate, and a genuinely different reading has to
    // turn up repeatedly before it takes over.
    const SAME = 0.04;   // ~2.8%, i.e. the same hypothesis being refined
    if (this.bpm === 0) {
      this.bpm = bpm;
      this._altBpm = 0;
      this._altCount = 0;
      this._heldFor = 0;
    } else if (Math.abs(Math.log2(bpm / this.bpm)) < SAME) {
      this.bpm += (bpm - this.bpm) * (0.15 + 0.3 * this.confidence);
      this._altCount = 0;
      this._heldFor++;
    } else {
      if (this._altBpm && Math.abs(Math.log2(bpm / this._altBpm)) < SAME) {
        this._altBpm += (bpm - this._altBpm) * 0.5;
        this._altCount++;
      } else {
        this._altBpm = bpm;
        this._altCount = 1;
      }

      // A reading that has survived a long time should not be unseated by a
      // few stray updates, so the bar rises with how well established the
      // current one is.
      //
      // Octave-related challengers need far more convincing than the rest,
      // for two reasons. Half- and double-time is the most common way beat
      // tracking goes wrong. And a half-time *feel* — four bars where the
      // player hits every other beat — is an ordinary musical event that
      // should change the groove, not the grid: halve the tempo for it and
      // the drums are in the wrong place when the eighths come back. Holding
      // the pulse through it is what a session player does.
      //
      // An earlier version had this backwards and let a confident octave jump
      // after two agreeing updates. One stray 50 then halved a 100 BPM
      // reading that had held for two minutes, and the drums played along to
      // the error for the rest of the take.
      const octave = Math.abs(Math.abs(Math.log2(this._altBpm / this.bpm)) - 1) < 0.08;
      const needed = octave
        ? Math.min(32, 16 + Math.floor(this._heldFor / 10))
        : Math.min(8, 4 + Math.floor(this._heldFor / 50));
      if (this._altCount >= needed) {
        this.bpm = this._altBpm;
        this._altCount = 0;
        this._heldFor = 0;
      }
    }

    this.locked = this.confidence > 0.3;
    return this.bpm;
  }

  /**
   * Pick the beat from among the periodicities autocorrelation found.
   *
   * Candidates are the strongest ACF peaks plus their octave and triplet
   * relatives — the errors worth considering are almost always simple ratios
   * of the truth, not arbitrary periods.
   */
  chooseTactus(n, maxLag, priorBpm, env) {
    // Local maxima of the comb score, strongest first.
    const peaks = [];
    for (let lag = this.minLag + 1; lag < maxLag; lag++) {
      const s = this.scores[lag];
      if (s > this.scores[lag - 1] && s >= this.scores[lag + 1]) peaks.push([lag, s]);
    }
    if (peaks.length === 0) return 0;
    peaks.sort((a, b) => b[1] - a[1]);

    const RATIOS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 1, 3 / 2, 2, 3, 4];
    const candidates = [];
    for (const [lag] of peaks.slice(0, 6)) {
      for (const r of RATIOS) {
        const p = lag * r;
        if (p < this.minLag || p > maxLag) continue;
        if (candidates.some((c) => Math.abs(c - p) < 0.4)) continue;
        candidates.push(p);
      }
    }
    if (candidates.length === 0) return 0;

    // A soft preference for tempi people actually count beats at, used to
    // break ties and to rank the fallback — never to overrule the evidence.
    const prior = (P) => {
      const bpm = 60 / (P * this.hop);
      let s = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 105) / 0.9, 2));
      // Stickiness: staying put is worth a little, so a steady player does not
      // get re-analysed into a different reading every few seconds.
      if (priorBpm > 0) {
        s *= 1 + 0.4 * Math.exp(-0.5 * Math.pow(Math.log2(bpm / priorBpm) / 0.08, 2));
      }
      return s;
    };

    candidates.sort((a, b) => a - b);

    const MIN_SALIENCE = 0.62;
    const MIN_EVENNESS = 0.70;

    const support = (m) => m.salience * m.evenness * m.evenness;

    /**
     * Tune a candidate onto the real period before judging it.
     *
     * Candidates are built from whole-frame autocorrelation lags, so a true
     * period of, say, 31.25 frames is only ever offered as 31. Over a
     * ten-second window that quarter-frame error walks the pulse train right
     * off the beat, and the candidate is rejected for being out of tune
     * rather than for being wrong. Refining first, then gating, is the
     * difference between finding the beat and discarding it.
     */
    const refine = (P0) => {
      let bestP = P0;
      let bestM = this.measurePulses(env, n, P0);
      let bestS = bestM ? support(bestM) : -1;
      for (const width of [0.03, 0.008]) {
        const stepSize = (P0 * width) / 4;
        for (let d = -4; d <= 4; d++) {
          if (d === 0) continue;
          const P = bestP + d * stepSize;
          if (P < this.minLag || P > maxLag) continue;
          const m = this.measurePulses(env, n, P);
          if (!m) continue;
          const s = support(m);
          if (s > bestS) { bestS = s; bestP = P; bestM = m; }
        }
      }
      return bestM ? { P: bestP, ...bestM } : null;
    };

    const scored = [];
    for (const P of candidates) {
      const c = refine(P);
      if (!c) continue;
      // Refinement can slide two candidates onto the same period.
      if (scored.some((o) => Math.abs(Math.log2(o.P / c.P)) < 0.01)) continue;
      c.valid = c.salience >= MIN_SALIENCE && c.evenness >= MIN_EVENNESS;
      scored.push(c);
    }
    if (scored.length === 0) return 0;
    scored.sort((a, b) => a.P - b.P);

    const valid = scored.filter((c) => c.valid);
    let chosen;
    if (valid.length) {
      // The shortest period that passes is the beat — but not if it only
      // scraped through. A weak candidate that happens to be fast should not
      // outrank a strongly-supported slower one, so require it to be within
      // reach of the best evidence on offer.
      const bestSupport = Math.max(...valid.map(support));
      const strong = valid.filter((c) => support(c) >= bestSupport * 0.7);

      // A candidate is still a subdivision if playing it half as fast makes
      // the pulses noticeably more even. This is the case the gate alone
      // cannot settle: strum eighths at nearly equal volume and the eighth
      // level looks perfectly even in isolation, and only the comparison with
      // the quarter level — where the bar accents line up — gives it away.
      const preferred = strong.filter((c) => !strong.some((o) =>
        Math.abs(Math.log2(o.P / c.P) - 1) < 0.08 && o.evenness > c.evenness + 0.10));
      const pool = preferred.length ? preferred : strong;

      const shortest = pool[0].P;
      const tied = pool.filter((c) => c.P < shortest * 1.06);
      chosen = tied.reduce((a, b) =>
        support(b) * prior(b.P) > support(a) * prior(a.P) ? b : a);
    } else {
      // Nothing is clean — unaccented or rubato playing. Fall back to the
      // best-supported candidate and let confidence report the doubt.
      chosen = scored.reduce((a, b) =>
        support(b) * prior(b.P) > support(a) * prior(a.P) ? b : a);
    }

    const best = chosen.P;
    const bestScore = support(chosen);

    // Confidence: how clean the winner is, and how clearly it beat the best
    // hypothesis at a genuinely different period.
    let runnerUp = 0;
    for (const c of scored) {
      if (Math.abs(Math.log2(c.P / best)) <= 0.12) continue;
      runnerUp = Math.max(runnerUp, support(c));
    }
    this._q1 = bestScore;
    this._q2 = Math.min(runnerUp, bestScore);
    this._quality = valid.length ? bestScore : bestScore * 0.5;
    return best;
  }

  /**
   * Per-window setup shared by every candidate: where the playing actually
   * is, and how strong the strongest events in it are.
   *
   * Hoisting this out of measurePulses is what makes it affordable to refine
   * every candidate rather than only the winner — the sort here is the
   * expensive part and it does not depend on the period being tested.
   */
  prepareWindow(env, n) {
    let max = 0;
    for (let i = 0; i < n; i++) if (env[i] > max) max = env[i];
    if (max <= 1e-9) { this._span = 0; return false; }

    // Trim silence at either end. Before the player started and after they
    // stopped is not evidence about the beat, and counting it as a run of
    // empty pulses wrecks the evenness statistic.
    const gate = max * 0.08;
    let lo = 0, hi = n - 1;
    while (lo < n && env[lo] < gate) lo++;
    while (hi > lo && env[hi] < gate) hi--;
    const span = hi - lo + 1;
    if (span < 32) { this._span = 0; return false; }

    if (!this._sorted || this._sorted.length < span) {
      this._sorted = new Float32Array(span);
      this._prefix = new Float64Array(span + 1);
    }
    const sorted = this._sorted.subarray(0, span);
    sorted.set(env.subarray(lo, hi + 1));
    Array.prototype.sort.call(sorted, (a, b) => b - a);

    const prefix = this._prefix;
    prefix[0] = 0;
    for (let i = 0; i < span; i++) prefix[i + 1] = prefix[i] + sorted[i];

    this._lo = lo;
    this._hi = hi;
    this._span = span;
    return true;
  }

  /**
   * Measure a candidate period as a pulse train.
   * @returns {null | { salience, evenness, onStrength }}
   */
  measurePulses(env, n, P) {
    if (P < 2 || !this._span) return null;
    const lo = this._lo, hi = this._hi, span = this._span;
    if (span < P * 4) return null;

    const nPulse = Math.floor((span - 1) / P);
    if (nPulse < 4) return null;

    // Pulses are read from the pre-smoothed envelope by interpolation.
    //
    // Sampling the raw envelope at the nearest frame is a trap: an onset that
    // straddles two frames has its energy split between them, so its apparent
    // height depends on where it fell relative to the hop grid. At a period
    // like 37.5 frames that alignment alternates, which reads as a perfect
    // strong-weak pattern that is not in the music. Smoothing first and then
    // interpolating removes the alignment sensitivity while keeping each
    // reading local — summing a wide window would fix it too, but by blurring
    // everything into looking evenly pulsed, noise included.
    const sampleAt = (c) => {
      if (c < 0 || c >= n - 1) return 0;
      const i = Math.floor(c), f = c - i;
      return env[i] + (env[i + 1] - env[i]) * f;
    };

    let bestPhase = 0, bestSum = -1;
    const phaseSteps = Math.ceil(P);
    for (let s = 0; s < phaseSteps; s++) {
      const ph = lo + (s * P) / phaseSteps;
      let sum = 0;
      for (let k = 0; k <= nPulse; k++) {
        const c = ph + k * P;
        if (c <= hi) sum += sampleAt(c);
      }
      if (sum > bestSum) { bestSum = sum; bestPhase = ph; }
    }

    const strengths = [];
    let total = 0;
    for (let k = 0; k <= nPulse; k++) {
      const c = bestPhase + k * P;
      if (c < lo || c > hi) continue;
      const m = sampleAt(c);
      total += m;
      strengths.push(m);
    }
    const count = strengths.length;
    if (total <= 0 || count < 5) return null;
    const onStrength = total / count;

    // Salience: how the pulses compare with the strongest events present at
    // all. Comparing against the top `count` values rather than the whole
    // envelope keeps this independent of how many pulses there are, which is
    // what stops it from simply preferring faster periods.
    const topN = Math.min(count, span);
    const meanTop = this._prefix[topN] / topN;
    const salience = meanTop > 1e-9 ? Math.min(1.5, onStrength / meanTop) : 0;

    // Evenness: the typical ratio between neighbouring pulses.
    //
    // Comparing each pulse with the one beside it, rather than pooling all the
    // even-numbered pulses against all the odd ones, matters more than it
    // looks. In 4/4 every downbeat falls on an even-numbered pulse, so the
    // pooled comparison reads ordinary bar accents as though they were
    // subdivision alternation and rejects the true beat. Neighbour ratios see
    // one strong pulse in four as three even pairs and one uneven one, and
    // the median shrugs it off — while a real subdivision, where *every*
    // adjacent pair is strong-weak, still scores low.
    const ratios = [];
    for (let i = 1; i < count; i++) {
      const a = strengths[i - 1], b = strengths[i];
      const mx = Math.max(a, b);
      ratios.push(mx > 1e-9 ? Math.min(a, b) / mx : 0);
    }
    ratios.sort((x, y) => x - y);
    const mid = ratios.length >> 1;
    const evenness = ratios.length % 2
      ? ratios[mid]
      : (ratios[mid - 1] + ratios[mid]) / 2;

    return { salience, evenness, onStrength };
  }
}
