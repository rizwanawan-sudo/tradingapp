import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderTake, extractFrames, SR } from './harness.js';
import { FRAME_SIZE } from '../js/audio/engine.js';
import { OnsetDetector } from '../js/analysis/onset.js';
import { TempoTracker } from '../js/analysis/tempo.js';
import { BeatTracker } from '../js/analysis/beat.js';
import { ChordTracker } from '../js/analysis/chords.js';
import { StructureTracker } from '../js/analysis/structure.js';
import { DrummerBrain } from '../js/drummer/brain.js';
import { STYLES, parseRow } from '../js/drummer/patterns.js';

/**
 * Run the full listening chain over a rendered take, exactly as main.js does.
 */
async function listen(opts) {
  const take = renderTake(opts);
  const frames = await extractFrames(take.buf);

  const onset = new OnsetDetector();
  const tempo = new TempoTracker(512 / SR);
  const beat = new BeatTracker();
  const chords = new ChordTracker();
  const structure = new StructureTracker();

  const onsets = [];
  const chordChanges = [];
  let lastOnset = null;

  for (const f of frames) {
    const t = f[0];
    const rms = f[1], flux = f[2], low = f[3], mid = f[4], high = f[5];
    const chroma = f.subarray(9, 21);

    structure.pushFrame(rms, f[6], low, high, chroma);

    const o = onset.push(t, flux, low, mid, high, f[21]);
    tempo.push(onset.lastAccent);

    if (o) {
      onsets.push(o);
      lastOnset = o;
      structure.pushOnset(o.strength);
      if (beat.active) beat.observe(o, t);
    }

    const change = chords.push(t, chroma, rms);
    if (change) {
      chordChanges.push(change);
      structure.pushChord(change.label);
      beat.observeChordChange(change.time);
    }

    if (tempo.due) {
      const bpm = tempo.update(beat.active ? beat.bpm : 0);
      if (!beat.active) {
        if (tempo.confidence > 0.22 && lastOnset && t - lastOnset.time < 1.5) {
          beat.seed(lastOnset.time, bpm);
        }
      } else {
        const target = 60 / bpm;
        beat.period += (target - beat.period) * 0.06 * tempo.confidence;
      }
    }

    // Drive the bar clock from the frame timestamps.
    for (const b of beat.advance(t)) {
      if (b.barPhase === 0) {
        structure.closeBar(b.time);
        beat.resolveDownbeat();
      }
    }
  }

  return { take, frames, onsets, chordChanges, tempo, beat, chords, structure };
}

/* ------------------------------------------------------------------ */

test('worklet emits well-formed feature frames', async () => {
  const { frames } = await listen({ bpm: 100, bars: 6 });
  assert.ok(frames.length > 400, `expected many frames, got ${frames.length}`);

  for (const f of frames) {
    assert.equal(f.length, FRAME_SIZE);
    assert.ok(Number.isFinite(f[0]) && f[0] >= 0, 'timestamp finite and non-negative');
    assert.ok(Number.isFinite(f[1]) && f[1] >= 0, 'rms finite and non-negative');
    assert.ok(Number.isFinite(f[2]) && f[2] >= 0, 'flux finite and non-negative');
    assert.ok(Number.isFinite(f[21]) && f[21] >= 0, 'accent flux finite and non-negative');
    let cs = 0;
    for (let i = 9; i < 21; i++) {
      assert.ok(Number.isFinite(f[i]) && f[i] >= 0, 'chroma finite and non-negative');
      cs += f[i];
    }
    assert.ok(cs < 1.0001, 'chroma is normalised');
  }

  // Timestamps must be strictly increasing or the beat tracker is meaningless.
  for (let i = 1; i < frames.length; i++) {
    assert.ok(frames[i][0] > frames[i - 1][0], 'timestamps increase');
  }
});

test('detects onsets at roughly the strum rate', async () => {
  const bpm = 100, bars = 10, subdivision = 2;
  const { onsets } = await listen({ bpm, bars, subdivision });
  const expected = bars * 4 * subdivision;
  // Strums blur together sometimes; ask only that we are in the right league.
  assert.ok(onsets.length > expected * 0.6,
    `too few onsets: ${onsets.length} vs ~${expected}`);
  assert.ok(onsets.length < expected * 1.6,
    `too many onsets: ${onsets.length} vs ~${expected}`);
});

for (const bpm of [78, 100, 132, 168]) {
  test(`locks tempo at ${bpm} BPM`, async () => {
    const { tempo, beat } = await listen({ bpm, bars: 14 });
    assert.ok(tempo.bpm > 0, 'a tempo was produced');

    // Accept an octave relationship as a near miss but not as a pass.
    const err = Math.abs(tempo.bpm - bpm) / bpm;
    assert.ok(err < 0.06,
      `tempo ${tempo.bpm.toFixed(1)} is ${(err * 100).toFixed(1)}% off ${bpm}`);

    assert.ok(beat.active, 'beat tracker locked on');
    const berr = Math.abs(beat.bpm - bpm) / bpm;
    assert.ok(berr < 0.08, `beat period ${beat.bpm.toFixed(1)} off ${bpm}`);
  });
}

test('beat grid locks to the strums', async () => {
  const bpm = 110;
  const { beat, onsets } = await listen({ bpm, bars: 16, subdivision: 1 });
  assert.ok(beat.active, 'beat tracker locked on');

  // What matters is that the grid is *locked* to the playing, not that it sits
  // at phase zero. A constant offset is latency — the analysis window has a
  // centre, the mic has a delay — and the drums inherit it, which is what the
  // latency trim is for. Drift is the real failure, so measure how tightly the
  // onsets cluster around a common phase rather than how near zero they are.
  const phases = onsets.slice(-24).map((o) => {
    const p = beat.positionAt(o.time);
    return p - Math.floor(p);
  });
  assert.ok(phases.length >= 12, `too few onsets to judge: ${phases.length}`);

  let sx = 0, sy = 0;
  for (const p of phases) { sx += Math.cos(2 * Math.PI * p); sy += Math.sin(2 * Math.PI * p); }
  const concentration = Math.hypot(sx, sy) / phases.length;   // 1 = perfectly locked
  assert.ok(concentration > 0.9,
    `grid is not locked to the playing: concentration ${concentration.toFixed(2)}`);

  // And it should be locked near the beat, not to the offbeat.
  let offset = Math.atan2(sy, sx) / (2 * Math.PI);
  if (offset > 0.5) offset -= 1;
  assert.ok(Math.abs(offset) < 0.25,
    `grid sits ${offset.toFixed(2)} of a beat away from the strums`);
});

test('recognises the chords being played', async () => {
  const { chordChanges } = await listen({ bpm: 96, bars: 12, progression: ['Am', 'F', 'C', 'G'] });
  assert.ok(chordChanges.length >= 4, `expected chord changes, got ${chordChanges.length}`);

  const roots = new Set(chordChanges.map((c) => c.label.replace(/(m7|maj7|m|sus4|5|7)$/, '')));
  const wanted = ['A', 'F', 'C', 'G'];
  const hits = wanted.filter((r) => roots.has(r));
  assert.ok(hits.length >= 3,
    `expected at least 3 of ${wanted} among ${[...roots].join(',')}`);
});

test('finds the length of a repeating progression', async () => {
  const { structure } = await listen({ bpm: 104, bars: 18, progression: ['Am', 'F', 'C', 'G'] });
  assert.ok(structure.bars.length >= 12, `only closed ${structure.bars.length} bars`);
  assert.ok([4, 8].includes(structure.cycleLength),
    `expected a 4- or 8-bar loop, got ${structure.cycleLength}`);
  assert.ok(structure.cycleStrength > 0.8, 'loop detection is confident');
});

test('anticipates the top of the loop, from real audio', async () => {
  const { structure } = await listen({ bpm: 104, bars: 18, progression: ['Am', 'F', 'C', 'G'] });
  assert.ok(structure.cycleLength > 0, 'a loop was detected');

  // Look one full cycle ahead: the boundary signal must peak on the bar that
  // closes the loop, which is the bar a drummer would fill through.
  const L = structure.cycleLength;
  const first = structure.lastBarIndex + 2;    // the bar that would be planned next
  let bestBar = first, bestP = -1;
  for (let d = 0; d < L; d++) {
    const p = structure.changeProbAfter(first + d);
    assert.ok(p >= 0 && p <= 1, `probability out of range: ${p}`);
    if (p > bestP) { bestP = p; bestBar = first + d; }
  }

  assert.ok(structure.isLastBarOfCycle(bestBar),
    `anticipation peaked on loop position ${structure.phaseOfBar(bestBar)} of ${L}, not the last bar`);
  assert.ok(bestP > 0.3, `expected a clear signal at the loop end, got ${bestP.toFixed(2)}`);
});

test('a build in energy raises the drummer intensity', async () => {
  const st = new StructureTracker();
  // Feed synthetic bars of steadily rising energy and density.
  for (let bar = 0; bar < 10; bar++) {
    const energy = 0.004 + bar * 0.004;
    for (let f = 0; f < 90; f++) {
      st.pushFrame(energy, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 4 + bar; o++) st.pushOnset(2);
    st.closeBar(bar);
  }
  assert.ok(st.buildStrength > 0.3, `build not detected: ${st.buildStrength}`);
  assert.ok(st.energyTrend > 0, 'energy trend is positive');
  assert.ok(st.sectionChangeProb > 0.1, 'a change is anticipated during a build');
});

/* ------------------------------------------------------------------ */

test('every pattern in the library is well-formed', () => {
  for (const [key, style] of Object.entries(STYLES)) {
    assert.equal(style.levels.length, 5, `${key} needs 5 intensity levels`);
    style.levels.forEach((lv, i) => {
      for (const row of ['kick', 'snare', 'hat']) {
        assert.equal(typeof lv[row], 'string', `${key}[${i}].${row} missing`);
        assert.equal(lv[row].length, 16, `${key}[${i}].${row} is not 16 steps`);
        assert.match(lv[row], /^[-.xXor]{16}$/, `${key}[${i}].${row} has bad characters`);
      }
      for (const row of ['ride', 'cymbal']) {
        if (lv[row]) assert.equal(lv[row].length, 16, `${key}[${i}].${row} is not 16 steps`);
      }
      // A groove with nothing in it would be a silent bar.
      const n = parseRow(lv.kick).length + parseRow(lv.snare).length + parseRow(lv.hat).length;
      assert.ok(n > 0, `${key}[${i}] is empty`);
    });
  }
});

test('the brain plans playable bars across every style and intensity', () => {
  const st = new StructureTracker();
  for (let bar = 0; bar < 12; bar++) {
    for (let f = 0; f < 90; f++) {
      st.pushFrame(0.02, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 8; o++) st.pushOnset(2);
    st.closeBar(bar);
  }

  for (const style of Object.keys(STYLES)) {
    const brain = new DrummerBrain();
    brain.setStyle(style);
    for (let lvl = 0; lvl <= 4; lvl++) {
      brain.settings.intensityOverride = lvl / 4;
      for (let bar = 0; bar < 40; bar++) {
        const { events } = brain.plan(bar, st, 16);
        for (const e of events) {
          assert.ok(Number.isInteger(e.step) && e.step >= 0 && e.step < 16,
            `${style} L${lvl} bar ${bar}: step ${e.step} out of range`);
          assert.ok(Number.isFinite(e.vel) && e.vel > 0 && e.vel <= 1.3,
            `${style} L${lvl}: velocity ${e.vel} out of range`);
          assert.equal(typeof e.i, 'string');
        }
      }
    }
  }
});

test('finds the bar line from the accents, in 3/4 as well as 4/4', () => {
  for (const bpb of [3, 4]) {
    const beat = new BeatTracker();
    beat.beatsPerBar = bpb;
    beat.seed(0, 120);
    beat.beatCount = 0;
    beat.barPhase = 0;

    // Accent every bar, on the beat two places along from where we currently
    // think the bar starts.
    for (let k = 0; k < 40; k++) {
      const strong = k % bpb === 2;
      beat.observe({
        time: beat.nextBeat + (k - beat.beatCount) * beat.period,
        strength: strong ? 8 : 1.2,
        low: 0.5,
        high: 0.2,
      }, 0);
    }
    beat.resolveDownbeat();

    const downbeat = ((beat.beatCount - beat.barPhase) % bpb + bpb) % bpb;
    assert.equal(downbeat, 2, `${bpb}/4: bar line landed on beat index ${downbeat}`);
  }
});

test('plans valid bars in 3/4, where a bar is only 12 steps', () => {
  const st = new StructureTracker();
  for (let bar = 0; bar < 12; bar++) {
    for (let f = 0; f < 90; f++) {
      st.pushFrame(0.03, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 8; o++) st.pushOnset(2);
    st.closeBar(bar);
  }
  st.cycleLength = 4;
  st.cycleStrength = 0.95;
  st.cyclePhase = 3;              // last bar of the loop, so fills actually fire

  for (const style of Object.keys(STYLES)) {
    const brain = new DrummerBrain();
    brain.setStyle(style);
    brain.settings.fillAmount = 1;
    for (let lvl = 0; lvl <= 4; lvl++) {
      brain.settings.intensityOverride = lvl / 4;
      for (let bar = 0; bar < 60; bar++) {
        const { events } = brain.plan(bar, st, 12);
        for (const e of events) {
          assert.ok(Number.isInteger(e.step) && e.step >= 0 && e.step < 12,
            `${style} L${lvl} bar ${bar}: step ${e.step} outside a 12-step bar`);
        }
      }
    }
  }
});

test('the drummer drops out when the guitar stops', () => {
  const st = new StructureTracker();
  const brain = new DrummerBrain();
  for (let bar = 0; bar < 6; bar++) {
    for (let f = 0; f < 90; f++) st.pushFrame(0.0001, 0, 0.5, 0.5, new Float32Array(12));
    st.closeBar(bar);
  }
  assert.ok(st.silenceBars >= 3, 'silence was noticed');
  const { events } = brain.plan(10, st, 16);
  assert.equal(events.length, 0, 'plays nothing over silence');
});

test('fills land on the last bar of the loop, not two bars later', () => {
  // The bar being planned is two ahead of the newest closed bar, because a
  // bar has to be committed before it starts. Reading the tracker's current
  // loop position instead of asking about the planned bar by index put every
  // fill two bars late, which is the whole difference between a session
  // player and a drum machine.
  const st = new StructureTracker();
  for (let bar = 0; bar < 16; bar++) {
    for (let f = 0; f < 90; f++) {
      st.pushFrame(0.03, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 8; o++) st.pushOnset(2);
    st.closeBar(bar, bar);
  }
  st.cycleLength = 4;
  st.cycleStrength = 0.95;
  st.cyclePhase = 3;                  // bar 15 was the last bar of the loop

  // So bars 15, 19, 23 ... are loop-ends, and 16, 20, 24 ... are loop tops.
  assert.ok(st.isLastBarOfCycle(19), 'bar 19 should close the loop');
  assert.ok(!st.isLastBarOfCycle(20), 'bar 20 opens the loop, it does not close it');

  const brain = new DrummerBrain();
  brain.settings.intensityOverride = 0.6;
  brain.settings.fillAmount = 1;

  const onLoopEnd = [];
  const elsewhere = [];
  for (let bar = 16; bar < 216; bar++) {
    brain.plan(bar, st, 16);
    (st.isLastBarOfCycle(bar) ? onLoopEnd : elsewhere).push(brain.lastBarHadFill);
  }

  const rate = (a) => a.filter(Boolean).length / a.length;
  assert.ok(rate(onLoopEnd) > 0.85,
    `expected a fill at nearly every loop end, got ${(rate(onLoopEnd) * 100).toFixed(0)}%`);
  assert.ok(rate(elsewhere) < 0.25,
    `expected few fills mid-loop, got ${(rate(elsewhere) * 100).toFixed(0)}%`);
});

test('anticipates the change before the bar line, not after it', () => {
  const st = new StructureTracker();
  for (let bar = 0; bar < 16; bar++) {
    for (let f = 0; f < 90; f++) {
      st.pushFrame(0.03, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 8; o++) st.pushOnset(2);
    st.closeBar(bar, bar);
  }
  st.cycleLength = 8;
  st.cycleStrength = 0.9;
  st.cyclePhase = 7;                  // bar 15 closed an 8-bar loop

  // The boundary probability must peak on the bar that ends the loop.
  const atEnd = st.changeProbAfter(23);
  const midLoop = st.changeProbAfter(21);
  assert.ok(atEnd > midLoop,
    `loop end (${atEnd.toFixed(2)}) should beat mid-loop (${midLoop.toFixed(2)})`);
  assert.ok(atEnd > 0.4, `expected a strong signal at the loop end, got ${atEnd.toFixed(2)}`);
});

test('the fill control ranges from silent to every loop end', () => {
  const st = new StructureTracker();
  for (let bar = 0; bar < 16; bar++) {
    for (let f = 0; f < 90; f++) {
      st.pushFrame(0.03, 1500, 0.5, 0.5, new Float32Array(12).fill(1 / 12));
    }
    for (let o = 0; o < 8; o++) st.pushOnset(2);
    st.closeBar(bar, bar);
  }
  st.cycleLength = 4;
  st.cycleStrength = 0.95;
  st.cyclePhase = 3;

  // Over 200 bars of a 4-bar loop there are 50 loop ends to fill on.
  const count = (fillAmount) => {
    const brain = new DrummerBrain();
    brain.settings.intensityOverride = 0.6;
    brain.settings.fillAmount = fillAmount;
    let fills = 0;
    for (let bar = 16; bar < 216; bar++) {
      brain.plan(bar, st, 16);
      if (brain.lastBarHadFill) fills++;
    }
    return fills;
  };

  assert.equal(count(0), 0, 'fills can be switched off entirely');
  assert.ok(count(1) >= 45, `expected a fill at nearly every loop end, got ${count(1)}/50`);
});
