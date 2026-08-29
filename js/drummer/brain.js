/**
 * The session drummer's decision layer.
 *
 * A bar is committed just before it starts — the latest moment at which the
 * most information is available — and it is planned from the structure
 * tracker's *predictions* about where the music is going, not only from what
 * has already been played. That is what lets a fill arrive on the way into
 * the chorus instead of a bar after it, which is the difference between a
 * player and a loop.
 *
 * plan() is pure with respect to audio: it returns events, it does not make
 * sound. The scheduler turns them into times.
 */

import { STYLES, parseRow, pickFill, BUILD_FILL } from './patterns.js';

const STYLE_KEYS = Object.keys(STYLES);

export class DrummerBrain {
  constructor() {
    this.style = 'rock';
    this.styleLocked = false;
    this.level = 1;
    this.levelFloat = 1;
    this.settings = {
      fillAmount: 0.6,      // how eager the drummer is to fill
      humanize: 0.6,
      ghostNotes: true,
      complexity: 0.5,
      swingOverride: null,
      intensityOverride: null,
    };
    this.lastBarHadFill = false;
    this.barsSinceFill = 0;
    this.pendingCrash = false;
    this.plannedNote = '';       // human-readable reason, for the UI
    this._styleScores = {};
    for (const k of STYLE_KEYS) this._styleScores[k] = 0;
  }

  /**
   * Continuous style inference. Scores accumulate so the drummer does not
   * change genre because of one odd bar.
   */
  observeStyle(features) {
    if (this.styleLocked) return this.style;
    const { bpm, density, lowRatio, centroid, swingness, dynamics, energy } = features;
    const s = {};

    s.rock = 0.4
      + gaussian(bpm, 130, 45) * 0.6
      + clamp01(lowRatio * 1.4) * 0.4
      + clamp01(density / 8) * 0.3;

    s.pop = 0.35
      + gaussian(bpm, 112, 30) * 0.5
      + (1 - clamp01(dynamics)) * 0.3;

    s.funk = 0.1
      + gaussian(bpm, 100, 25) * 0.5
      + clamp01(density / 12) * 0.9
      + clamp01(swingness * 1.5) * 0.3;

    s.blues = 0.1
      + gaussian(bpm, 95, 35) * 0.4
      + clamp01((swingness - 0.12) * 4) * 1.4;

    s.ballad = 0.1
      + gaussian(bpm, 72, 22) * 0.9
      + (1 - clamp01(density / 5)) * 0.6
      + (1 - clamp01(energy * 90)) * 0.4;

    s.metal = 0.05
      + gaussian(bpm, 165, 45) * 0.6
      + clamp01((lowRatio - 0.55) * 4) * 0.9
      + clamp01(density / 10) * 0.5;

    s.jazz = 0.05
      + gaussian(bpm, 145, 55) * 0.3
      + clamp01((swingness - 0.15) * 4) * 1.1
      + (1 - clamp01(lowRatio * 1.6)) * 0.4
      + clamp01(dynamics) * 0.4;

    s.bossa = 0.05
      + gaussian(bpm, 128, 25) * 0.4
      + (1 - clamp01(energy * 120)) * 0.5
      + clamp01((centroid - 1400) / 2000) * 0.4;

    for (const k of STYLE_KEYS) {
      this._styleScores[k] = this._styleScores[k] * 0.88 + (s[k] || 0) * 0.12;
    }

    let best = this.style;
    for (const k of STYLE_KEYS) {
      if (this._styleScores[k] > this._styleScores[best] * 1.06) best = k;
    }
    this.style = best;
    return best;
  }

  setStyle(style) {
    if (style === 'auto') {
      this.styleLocked = false;
    } else if (STYLES[style]) {
      this.style = style;
      this.styleLocked = true;
    }
  }

  get swing() {
    if (this.settings.swingOverride !== null) return this.settings.swingOverride;
    return STYLES[this.style].swing;
  }

  /**
   * Plan one bar.
   *
   * @param {number} barIndex     absolute bar number
   * @param {object} st           StructureTracker
   * @param {number} stepsPerBar
   * @returns {{ events: Array, note: string }}
   */
  plan(barIndex, st, stepsPerBar = 16) {
    const rng = mulberry32(barIndex * 2654435761 >>> 0);
    const style = STYLES[this.style];

    // --- Intensity ------------------------------------------------
    const override = this.settings.intensityOverride;
    let target;
    if (override !== null && override !== undefined) {
      target = override * 4;
    } else {
      target = st.intensity * 3.2 + st.buildStrength * 1.4;
      if (st.section === 'chorus') target += 0.5;
      if (st.section === 'verse') target -= 0.3;
    }
    // Move at most one rung per bar; real drummers do not jump from brushes
    // to blast beats between bars.
    const clamped = Math.max(0, Math.min(4, target));
    this.levelFloat += Math.max(-1, Math.min(1, clamped - this.levelFloat));
    this.level = Math.round(this.levelFloat);

    // Guitar has stopped: drop out, leave a little hat so the pulse survives.
    if (st.silenceBars >= 1) {
      this.barsSinceFill++;
      this.lastBarHadFill = false;
      const events = st.silenceBars >= 3 ? [] : [
        { i: 'hat', step: 0, vel: 0.3 },
        { i: 'hat', step: 8, vel: 0.25 },
      ];
      return { events, note: st.silenceBars >= 3 ? 'waiting' : 'dropping out' };
    }

    const levelDef = style.levels[this.level];
    const events = [];
    const reasons = [];

    // --- Base groove ----------------------------------------------
    const useRide = !!levelDef.ride || (this.level >= 3 && st.section === 'chorus' && this.style !== 'metal');

    // Grooves are written as 16ths of a 4/4 bar. In 3/4 the bar simply ends
    // early, which lands the backbeat on 2 — right for the metre anyway.
    const fits = (step) => step < stepsPerBar;

    for (const ev of parseRow(levelDef.kick)) {
      if (fits(ev.step)) events.push({ i: 'kick', step: ev.step, vel: ev.vel });
    }
    for (const ev of parseRow(levelDef.snare)) {
      const inst = ev.char === 'r' ? 'rim' : ev.char === '.' ? 'ghost' : 'snare';
      if (inst === 'ghost' && !this.settings.ghostNotes) continue;
      if (fits(ev.step)) events.push({ i: inst, step: ev.step, vel: ev.vel });
    }
    const cymbalRow = levelDef.ride || (useRide ? levelDef.hat : null);
    if (useRide && cymbalRow) {
      for (const ev of parseRow(cymbalRow)) {
        if (fits(ev.step)) events.push({ i: ev.char === 'X' ? 'rideBell' : 'ride', step: ev.step, vel: ev.vel });
      }
    } else {
      for (const ev of parseRow(levelDef.hat)) {
        if (fits(ev.step)) events.push({ i: ev.char === 'o' ? 'hatOpen' : 'hat', step: ev.step, vel: ev.vel });
      }
    }
    if (levelDef.cymbal) {
      for (const ev of parseRow(levelDef.cymbal)) {
        if (fits(ev.step)) events.push({ i: 'crash', step: ev.step, vel: ev.vel * 0.7 });
      }
    }

    // --- Anticipation: does this bar need a fill? -----------------
    //
    // Both questions are asked about *this* bar by index, not about "now".
    // A bar is committed before it starts, so the newest closed bar is two
    // behind it; reading the tracker's current position would aim every fill
    // two bars early.
    const atCycleEnd = st.isLastBarOfCycle(barIndex);
    const changeProb = st.changeProbAfter(barIndex);
    const building = st.buildStrength > 0.55;

    let fillSteps = 0;
    let isBuild = false;

    if (this.level > 0 && this.settings.fillAmount > 0.02) {
      let p = 0;
      if (atCycleEnd) { p += 0.75 * st.cycleStrength; reasons.push('end of ' + st.cycleLength + '-bar loop'); }
      if (changeProb > 0.5) { p += changeProb * 0.5; reasons.push('change ahead'); }
      if (building) { p += 0.4; reasons.push('build'); }
      // Even with no structure detected, a drummer fills now and then.
      if (this.barsSinceFill >= 8) p += 0.35;
      p *= this.settings.fillAmount * 1.4;

      if (rng() < p) {
        if (building && changeProb > 0.6 && this.level >= 2) {
          fillSteps = stepsPerBar;
          isBuild = true;
        } else if (changeProb > 0.65 || (atCycleEnd && st.cycleLength >= 8)) {
          fillSteps = this.level >= 2 && rng() < 0.5 ? stepsPerBar : 8;
        } else {
          fillSteps = rng() < 0.65 ? 4 : 8;
        }
      }
    }

    if (fillSteps > 0) {
      // A bar is not always 16 steps — 3/4 gives 12 — and fills are written
      // in 16ths of a 4/4 bar. Drop to the largest fill that fits rather than
      // letting one start before the barline.
      fillSteps = [4, 8, 16].filter((s) => s <= Math.min(fillSteps, stepsPerBar)).pop() || 4;
      const start = stepsPerBar - fillSteps;
      // Clear the groove out of the way, but keep the kick on the downbeat if
      // the fill does not start there.
      for (let k = events.length - 1; k >= 0; k--) {
        const e = events[k];
        if (e.step >= start && !(e.i === 'kick' && e.step === 0)) events.splice(k, 1);
      }

      const fill = isBuild ? BUILD_FILL : pickFill(fillSteps, this.level, rng);
      if (fill) {
        for (const fe of fill.events) {
          const step = start + fe.step;
          if (step < 0 || step >= stepsPerBar) continue;
          const vel = fe.vel * (0.7 + this.levelFloat * 0.09);
          events.push({ i: fe.i, step, vel: Math.min(1.2, vel) });
        }
        // Kick under the fill keeps it grounded.
        if (fillSteps >= 8) events.push({ i: 'kick', step: start, vel: 0.7 });
      }
      this.pendingCrash = true;
      this.barsSinceFill = 0;
      this.lastBarHadFill = true;
      if (isBuild) reasons.unshift('building into the change');
    } else {
      this.barsSinceFill++;
      this.lastBarHadFill = false;
    }

    // --- Crash on the downbeat after a fill or into a new section --
    if (this.pendingCrash && fillSteps === 0) {
      events.push({ i: 'crash', step: 0, vel: 0.75 + this.level * 0.05 });
      events.push({ i: 'kick', step: 0, vel: 0.95 });
      this.pendingCrash = false;
      reasons.push('crash on the one');
    }

    // Open the hats on the last eighth before a predicted change — the
    // classic "here it comes" signal.
    if (changeProb > 0.55 && fillSteps === 0 && !useRide) {
      const step = Math.max(0, stepsPerBar - 2);
      for (let k = events.length - 1; k >= 0; k--) {
        if (events[k].step === step && (events[k].i === 'hat' || events[k].i === 'hatOpen')) events.splice(k, 1);
      }
      events.push({ i: 'hatOpen', step, vel: 0.7 });
    }

    // --- Feel: accents, ghosts, occasional variation --------------
    this.addFeel(events, rng, stepsPerBar);

    const note = reasons.length ? reasons.join(' · ') : `${style.label} · level ${this.level}`;
    this.plannedNote = note;
    return { events, note };
  }

  /** Accents on the downbeat, plus small idiomatic variations. */
  addFeel(events, rng, stepsPerBar) {
    const comp = this.settings.complexity;
    for (const e of events) {
      if (e.step === 0) e.vel = Math.min(1.2, e.vel * 1.12);
      else if (e.step % 4 === 0) e.vel = Math.min(1.2, e.vel * 1.04);
      else if (e.step % 2 === 1) e.vel *= 0.9;   // 16ths sit under the 8ths
    }

    // Drop a kick or add a ghost occasionally so bars are not identical.
    if (comp > 0.2 && rng() < comp * 0.5) {
      const extras = events.filter((e) => e.i === 'kick' && e.step > 0 && e.step % 4 !== 0);
      if (extras.length && rng() < 0.4) {
        events.splice(events.indexOf(extras[0]), 1);
      } else if (this.settings.ghostNotes) {
        const step = [3, 7, 11, 15][Math.floor(rng() * 4)];
        if (step < stepsPerBar && !events.some((e) => e.step === step && (e.i === 'snare' || e.i === 'ghost'))) {
          events.push({ i: 'ghost', step, vel: 0.3 });
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ */

function clamp01(x) { return Math.max(0, Math.min(1, x)); }

function gaussian(x, mu, sigma) {
  const d = (x - mu) / sigma;
  return Math.exp(-0.5 * d * d);
}

/** Small deterministic PRNG so a given bar always plans the same way. */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
