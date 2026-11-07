/**
 * Lookahead scheduler.
 *
 * Web Audio can only be trusted to start a sound at an exact time if that
 * time is in the future, but the beat tracker keeps revising where the future
 * is. The compromise: schedule only ~120 ms ahead, so a phase correction
 * arrives before the note does in almost every case, and any note already
 * committed is off by an amount too small to hear.
 */

const LOOKAHEAD_S = 0.12;
const TICK_MS = 25;

// How tightly each voice sits against the grid, in seconds of standard
// deviation. Kick and snare are the spine and stay tight; hats and cymbals
// breathe. These numbers are the difference between "quantised" and "played".
const TIMING_SPREAD = {
  kick: 0.004, snare: 0.005, ghost: 0.009, rim: 0.005,
  hat: 0.008, hatOpen: 0.008, hatPedal: 0.010,
  ride: 0.009, rideBell: 0.008, crash: 0.006,
  tom1: 0.006, tom2: 0.006, tom3: 0.006,
};

const VOICE_OF = {
  kick: 'kick', snare: 'snare', ghost: 'snare', rim: 'snare',
  hat: 'hat', hatOpen: 'hat', hatPedal: 'hat',
  ride: 'cymbal', rideBell: 'cymbal', crash: 'cymbal',
  tom1: 'tom', tom2: 'tom', tom3: 'tom',
};

export class Scheduler {
  constructor(ctx, kit, beat, brain, structure, onsetDetector) {
    this.ctx = ctx;
    this.kit = kit;
    this.beat = beat;
    this.brain = brain;
    this.structure = structure;
    this.onset = onsetDetector;

    this.enabled = false;
    this.outputOffset = 0;        // seconds; user latency trim
    this.masterVel = 1;

    this.nextStep = null;         // absolute sixteenth index still to schedule
    this.plans = new Map();       // barNumber -> { events, note }
    this.recent = [];             // scheduled hits, for the UI
    this.currentBar = 0;
    this.currentStep = 0;
    this.timer = null;
    this.onBarPlanned = null;
    this.onBeat = null;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.nextStep = null;
    this.plans.clear();
  }

  /** Absolute beat index that begins the current bar. */
  barOriginBeat() {
    return this.beat.beatCount - this.beat.barPhase;
  }

  /**
   * Map an absolute sixteenth index to { bar, localStep }.
   *
   * `bar` is anchored to the beat tracker's own bar counter so that it names
   * the same bar the structure tracker does. The drummer's predictions are
   * addressed by bar index, and they are worthless if the two components
   * disagree about which bar is which.
   */
  locate(step) {
    const spb = this.beat.beatsPerBar * 4;
    const origin = this.barOriginBeat() * 4;
    const rel = step - origin;
    const bar = this.beat.barCount + Math.floor(rel / spb);
    const localStep = ((rel % spb) + spb) % spb;
    return { bar, localStep, stepsPerBar: spb };
  }

  /**
   * Context time of a sixteenth, including swing. Derived from the beat
   * tracker's live projection, so it moves as the tracker corrects.
   */
  stepTime(step) {
    const beatIdx = Math.floor(step / 4);
    const sub = step - beatIdx * 4;          // 0..3
    const beatStart = this.beat.nextBeat + (beatIdx - this.beat.beatCount) * this.beat.period;

    let phi = sub / 4;
    const sw = this.brain.swing;
    if (sw > 0.01) {
      // Warp the beat so the "and" lands late: straight 0.5 -> 0.5 + k.
      const k = sw * 0.5;
      phi = phi <= 0.5
        ? phi * (0.5 + k) / 0.5
        : (0.5 + k) + (phi - 0.5) * (0.5 - k) / 0.5;
    }
    return beatStart + phi * this.beat.period;
  }

  tick() {
    if (!this.beat.active) return;
    const now = this.ctx.currentTime;
    const horizon = now + LOOKAHEAD_S;

    // The beat grid is driven from the audio clock, here, so bar boundaries
    // and scheduling always agree on what time it is.
    for (const b of this.beat.advance(now)) {
      if (this.onBeat) this.onBeat(b);
    }

    // (Re)acquire the grid position after a start or a big correction.
    if (this.nextStep === null) {
      this.nextStep = Math.ceil((this.beat.beatCount + (now - this.beat.nextBeat) / this.beat.period) * 4) + 1;
    }

    let guard = 0;
    while (guard++ < 64) {
      const t = this.stepTime(this.nextStep);
      if (t > horizon) break;
      if (t < now - 0.05) { this.nextStep++; continue; }   // we fell behind; skip

      const { bar, localStep, stepsPerBar } = this.locate(this.nextStep);
      this.currentBar = bar;
      this.currentStep = localStep;

      const plan = this.getPlan(bar, stepsPerBar);
      if (this.enabled && plan) {
        for (const ev of plan.events) {
          if (ev.step !== localStep) continue;
          this.fire(ev, t);
        }
      }
      this.nextStep++;
    }

    // Retire stale plans.
    for (const k of this.plans.keys()) {
      if (k < this.currentBar - 2) this.plans.delete(k);
    }
    if (this.recent.length > 128) this.recent.splice(0, this.recent.length - 128);
  }

  /**
   * Plans are built a bar ahead of the bar they cover, which is exactly when
   * the structure tracker's prediction for that bar is freshest.
   */
  getPlan(bar, stepsPerBar) {
    let plan = this.plans.get(bar);
    if (!plan) {
      plan = this.brain.plan(bar, this.structure, stepsPerBar);
      this.plans.set(bar, plan);
      if (this.onBarPlanned) this.onBarPlanned(bar, plan);
    }
    return plan;
  }

  fire(ev, t) {
    const h = this.brain.settings.humanize;
    const spread = (TIMING_SPREAD[ev.i] || 0.006) * h;
    const jitter = gauss() * spread;

    // Feel: the kick leans forward, the backbeat sits back a hair. Subtle and
    // tempo-relative, because "laid back" means less at 180 bpm than at 70.
    let push = 0;
    if (ev.i === 'kick') push = -0.004 * h;
    else if (ev.i === 'snare') push = 0.005 * h * (1 - this.brain.levelFloat / 6);
    push *= this.beat.period / 0.5;

    const when = t + jitter + push + this.outputOffset;
    if (when <= this.ctx.currentTime) return;

    const vel = Math.max(0.05, ev.vel * this.masterVel * (1 + gauss() * 0.06 * h));
    const loudness = this.kit.play(ev.i, when, vel);

    // Tell the onset detector what it is about to hear from us.
    if (this.onset) {
      const decay = ev.i === 'crash' ? 0.18 : ev.i === 'kick' ? 0.07 : 0.05;
      this.onset.addMask(when, Math.min(1, loudness * 0.9), decay);
    }

    this.recent.push({ i: ev.i, t: when, vel, voice: VOICE_OF[ev.i] || 'kick' });
  }
}

/** Box-Muller, clipped — real players are not uniformly sloppy. */
function gauss() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  const g = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.max(-2.5, Math.min(2.5, g));
}
