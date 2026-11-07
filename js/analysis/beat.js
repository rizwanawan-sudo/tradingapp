/**
 * Beat phase tracking and downbeat inference.
 *
 * The tempo tracker says how long a beat is; this decides *where* the beats
 * fall and keeps a continuously-running grid that the drummer can read into
 * the future. That forward projection is the whole point — a drummer that
 * waits to hear a beat before playing it is always late.
 */

export class BeatTracker {
  constructor() {
    this.period = 0.5;          // seconds per beat
    this.nextBeat = 0;          // context time of the next projected beat
    this.beatCount = 0;         // beats since tracking began
    this.beatsPerBar = 4;
    this.barPhase = 0;          // which beat of the bar `beatCount` is
    // Index of the bar currently in progress. Bars are planned before they
    // start, so the drummer needs to name a specific future bar rather than
    // rely on "the next one" — see StructureTracker.phaseOfBar.
    this.barCount = -1;
    this.confidence = 0;
    this.active = false;

    // Accent accumulator, indexed by beat-in-bar, for downbeat inference.
    this.accent = [new Float32Array(8), new Float32Array(8)];
    this.chordChange = new Float32Array(8);
    this.tripleScore = 0;
    this.quadScore = 0;
    this._meterVotes = 0;
    this._meterCandidate = 4;

    this._onsets = [];          // recent onsets for cold-start alignment
    this._lastCorrection = 0;
  }

  setPeriodFromBpm(bpm) {
    if (bpm > 0) this.period = 60 / bpm;
  }

  get bpm() {
    return this.period > 0 ? 60 / this.period : 0;
  }

  /** Cold start: place the grid on the most recent strong onset. */
  seed(time, bpm) {
    this.setPeriodFromBpm(bpm);
    this.nextBeat = time + this.period;
    this.beatCount = 0;
    this.barPhase = 0;
    this.barCount = -1;
    this.active = true;
    this.confidence = 0.2;
  }

  /**
   * Feed a detected onset. Returns the signed phase error in seconds if the
   * onset was close enough to a beat to be informative.
   */
  observe(onset, now) {
    if (!this.active) return null;
    const t = onset.time;

    // Which grid point is this onset nearest?
    const k = Math.round((t - this.nextBeat) / this.period);
    const expected = this.nextBeat + k * this.period;
    let err = t - expected;

    const tolerance = this.period * 0.28;
    if (Math.abs(err) > tolerance) {
      this._onsets.push(onset);
      if (this._onsets.length > 48) this._onsets.shift();
      this.confidence = Math.max(0, this.confidence - 0.015);
      return null;
    }

    // Weight the correction by how strong and how central the onset was.
    const closeness = 1 - Math.abs(err) / tolerance;
    const w = Math.min(1, onset.strength / 4) * closeness;

    // Phase-locked loop. Small alpha keeps the pulse musically steady; the
    // tempo tracker handles genuine tempo changes, this only trims phase.
    const alpha = 0.09 * w;
    const beta = 0.006 * w;

    this.nextBeat += err * alpha;
    this.period += (err * beta) / Math.max(1, Math.abs(k) + 1);
    this.period = Math.max(0.24, Math.min(1.4, this.period));

    this.confidence = Math.min(1, this.confidence + 0.02 * w);

    // Accumulate accent by position in the bar for downbeat inference.
    const beatIdx = this.beatCount + k;
    const posQuad = ((beatIdx % 4) + 4) % 4;
    const posTriple = ((beatIdx % 3) + 3) % 3;
    this.accent[0][posQuad] += onset.strength * (onset.low > 0 ? 1 + Math.min(1, onset.low) : 1);
    this.accent[1][posTriple] += onset.strength;

    return err;
  }

  /** Called when the harmony changes; chord changes love downbeats. */
  observeChordChange(time) {
    if (!this.active) return;
    const k = Math.round((time - this.nextBeat) / this.period);
    const err = Math.abs(time - (this.nextBeat + k * this.period));
    if (err > this.period * 0.3) return;
    const beatIdx = this.beatCount + k;
    this.chordChange[((beatIdx % 4) + 4) % 4] += 1;
  }

  /**
   * Advance the grid past `now`, returning the beats that just elapsed so the
   * caller can update bar position. The scheduler reads `beatTime()` for
   * future beats rather than relying on this.
   */
  advance(now) {
    const fired = [];
    let guard = 0;
    while (this.active && now >= this.nextBeat && guard++ < 16) {
      if (this.barPhase === 0) this.barCount++;
      fired.push({
        index: this.beatCount,
        time: this.nextBeat,
        barPhase: this.barPhase,
        barIndex: this.barCount,
      });
      this.beatCount++;
      this.barPhase = (this.barPhase + 1) % this.beatsPerBar;
      this.nextBeat += this.period;
    }
    return fired;
  }

  /** Context time of the beat `n` beats after the next one (n may be 0). */
  beatTime(n) {
    return this.nextBeat + n * this.period;
  }

  /** Continuous beat position at a given time, in beats since start. */
  positionAt(time) {
    return this.beatCount + (time - this.nextBeat) / this.period;
  }

  /**
   * Re-evaluate where the bar line sits. Decays the evidence each time so the
   * estimate can follow a genuine reharmonisation rather than locking forever.
   */
  resolveDownbeat() {
    // Accents are accumulated modulo both 3 and 4; use whichever matches the
    // metre we are currently counting in, or the bar line lands in 3/4 by
    // reference to a four-beat grid that isn't there.
    const bpb = this.beatsPerBar;
    const accents = bpb === 3 ? this.accent[1] : this.accent[0];
    const chordVote = (i) => (bpb === 4 ? this.chordChange[i] * 2.5 : 0);

    const scoreAt = (i) => accents[i] + chordVote(i);
    let best = 0, bestVal = -1;
    for (let i = 0; i < bpb; i++) {
      const v = scoreAt(i);
      if (v > bestVal) { bestVal = v; best = i; }
    }

    // `best` is the beat index (mod bpb) that most looks like a downbeat.
    const currentDownbeatIdx = ((this.beatCount - this.barPhase) % bpb + bpb) % bpb;
    if (best !== currentDownbeatIdx) {
      const shift = ((best - currentDownbeatIdx) % bpb + bpb) % bpb;
      // Only move if the evidence is decisive; a wrong flip is very audible.
      const ranked = [];
      for (let i = 0; i < bpb; i++) ranked.push(scoreAt(i));
      ranked.sort((a, b) => b - a);
      if (ranked[0] > ranked[1] * 1.35 + 0.5) {
        this.barPhase = ((this.barPhase - shift) % bpb + bpb) % bpb;
      }
    }

    for (let i = 0; i < 8; i++) {
      this.accent[0][i] *= 0.6;
      this.accent[1][i] *= 0.6;
      this.chordChange[i] *= 0.6;
    }
  }

  /**
   * Distinguish 3/4 from 4/4 by how unevenly accents spread over each cycle.
   *
   * Two things make this harder than it looks. The raw peak-to-mean measure
   * tops out at n-1, so a four-bin score and a three-bin score are not
   * comparable until both are normalised — compared raw, the test is biased
   * by the metre it is trying to detect. And on evenly-accented playing both
   * scores sit near zero, where any ratio test flips on noise alone.
   *
   * Flipping matters: a metre change resets the step grid and renumbers bars,
   * which throws away the loop the structure tracker had found. So 4/4 is the
   * default, a switch needs a clear margin over an absolute floor, and it
   * needs to keep saying so for several evaluations running.
   */
  inferMeter() {
    const spread = (arr, n) => {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += arr[i];
      if (sum <= 0) return 0;
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, arr[i]);
      // Normalised to [0,1] so the two cycle lengths can be compared at all.
      return (peak / (sum / n) - 1) / (n - 1);
    };
    this.quadScore = 0.7 * this.quadScore + 0.3 * spread(this.accent[0], 4);
    this.tripleScore = 0.7 * this.tripleScore + 0.3 * spread(this.accent[1], 3);

    const want = (this.tripleScore > this.quadScore * 1.6 && this.tripleScore > 0.12) ? 3 : 4;
    if (want === this.beatsPerBar) {
      this._meterVotes = 0;
      return this.beatsPerBar;
    }
    this._meterVotes = this._meterCandidate === want ? this._meterVotes + 1 : 1;
    this._meterCandidate = want;
    if (this._meterVotes >= 4) {
      this._meterVotes = 0;
      return want;
    }
    return this.beatsPerBar;
  }
}
