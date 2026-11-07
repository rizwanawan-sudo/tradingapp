import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TempoTracker } from '../js/analysis/tempo.js';

/**
 * Tactus selection tests that drive the onset envelope directly.
 *
 * The full-audio tests in analysis.test.js prove the whole chain works; these
 * are here because octave errors are the failure mode of any beat tracker,
 * and synthesising the envelope instead of the audio makes it cheap enough to
 * cover a wide range of tempi and playing densities in a second.
 */

const HOP = 512 / 48000;

/**
 * @param {object} o
 * @param {number} o.bpm
 * @param {number} o.subdivision  strums per beat
 * @param {number} o.accent       relative strength of an offbeat strum
 * @param {number} o.downbeat     relative strength of beat 1
 * @param {number} o.jitter       timing noise, in frames
 */
function envelope({ bpm, subdivision = 2, accent = 0.5, downbeat = 1.4, jitter = 0.3, seconds = 9 }) {
  const beat = 60 / bpm / HOP;                 // frames per beat
  const step = beat / subdivision;
  const n = Math.ceil(seconds / HOP);
  const env = new Float32Array(n);

  let rnd = 12345;
  const rand = () => {
    rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
    return rnd / 0x7fffffff;
  };

  for (let k = 0; k * step < n; k++) {
    const onBeat = k % subdivision === 0;
    const beatIdx = Math.floor(k / subdivision);
    let amp = onBeat ? 1 : accent;
    if (onBeat && beatIdx % 4 === 0) amp *= downbeat;
    amp *= 0.85 + rand() * 0.3;

    const centre = k * step + (rand() - 0.5) * 2 * jitter;
    // Onsets are a couple of frames wide once they reach the envelope.
    for (let d = -1; d <= 2; d++) {
      const i = Math.round(centre) + d;
      if (i >= 0 && i < n) env[i] += amp * Math.exp(-Math.abs(d - 0.5) * 1.4);
    }
  }
  return env;
}

function detect(opts) {
  const t = new TempoTracker(HOP);
  for (const v of envelope(opts)) t.push(v);
  return t.update(0);
}

/**
 * Drive the tracker the way the app does: update repeatedly as the envelope
 * streams in, rather than once over a full window.
 *
 * This is the harder path and it is the one that ships. The early updates run
 * on a part-filled buffer where the true period has too few pulses to even be
 * considered, so they can favour something faster; what happens to those early
 * wrong readings when the correct one arrives is the whole question.
 */
function detectStreaming(opts) {
  const t = new TempoTracker(HOP);
  for (const v of envelope(opts)) {
    t.push(v);
    if (t.due) t.update(t.bpm);
  }
  return t.bpm;
}

const TEMPI = [62, 70, 78, 88, 96, 104, 110, 120, 132, 144, 150, 160, 168, 180];

for (const subdivision of [1, 2, 4]) {
  const label = { 1: 'quarter', 2: 'eighth', 4: 'sixteenth' }[subdivision];
  test(`picks the beat, not an octave of it (${label}-note strumming)`, () => {
    const wrong = [];
    for (const bpm of TEMPI) {
      const got = detect({ bpm, subdivision });
      if (Math.abs(got - bpm) / bpm > 0.05) wrong.push(`${bpm}->${got.toFixed(1)}`);
    }
    assert.equal(wrong.length, 0, `octave/ratio errors: ${wrong.join(', ')}`);
  });
}

test('holds up when the playing is barely accented', () => {
  // accent 0.8 means offbeats are nearly as loud as beats — the hardest case
  // for telling the beat from its subdivision.
  const wrong = [];
  for (const bpm of [80, 100, 120, 140]) {
    const got = detect({ bpm, subdivision: 2, accent: 0.8 });
    if (Math.abs(got - bpm) / bpm > 0.05) wrong.push(`${bpm}->${got.toFixed(1)}`);
  }
  assert.ok(wrong.length <= 1, `too many misreads: ${wrong.join(', ')}`);
});

test('survives loose timing', () => {
  const wrong = [];
  for (const bpm of [90, 110, 130]) {
    const got = detect({ bpm, subdivision: 2, jitter: 1.2 });
    if (Math.abs(got - bpm) / bpm > 0.06) wrong.push(`${bpm}->${got.toFixed(1)}`);
  }
  assert.equal(wrong.length, 0, `misreads with loose timing: ${wrong.join(', ')}`);
});

test('reports low confidence on an unpulsed signal', () => {
  const t = new TempoTracker(HOP);
  let rnd = 7;
  for (let i = 0; i < 800; i++) {
    rnd = (rnd * 1103515245 + 12345) & 0x7fffffff;
    t.push((rnd / 0x7fffffff) * 0.4);
  }
  t.update(0);
  assert.ok(t.confidence < 0.55, `noise should not read as confident: ${t.confidence}`);
});

test('a half-integer period is not mistaken for alternation', () => {
  // 150 BPM at this hop is exactly 37.5 frames per beat. Sampling that with
  // rounding makes alternate pulses land early then late, which used to read
  // as a strong-weak pattern and halve the tempo.
  const got = detect({ bpm: 150, subdivision: 2 });
  assert.ok(Math.abs(got - 150) / 150 < 0.05, `expected ~150, got ${got.toFixed(1)}`);
});

test('tracks a tempo change rather than fighting it', () => {
  const t = new TempoTracker(HOP);
  for (const v of envelope({ bpm: 100, subdivision: 2, seconds: 9 })) t.push(v);
  const first = t.update(0);
  assert.ok(Math.abs(first - 100) / 100 < 0.05, `expected ~100, got ${first.toFixed(1)}`);

  // Same player, now noticeably faster.
  for (const v of envelope({ bpm: 118, subdivision: 2, seconds: 9 })) t.push(v);
  let bpm = first;
  for (let i = 0; i < 12; i++) bpm = t.update(bpm);
  assert.ok(Math.abs(bpm - 118) / 118 < 0.06, `expected ~118, got ${bpm.toFixed(1)}`);
});

for (const subdivision of [1, 2, 4]) {
  const label = { 1: 'quarter', 2: 'eighth', 4: 'sixteenth' }[subdivision];
  test(`holds the right tempo while streaming (${label}-note strumming)`, () => {
    const wrong = [];
    for (const bpm of TEMPI) {
      const got = detectStreaming({ bpm, subdivision, seconds: 16 });
      if (Math.abs(got - bpm) / bpm > 0.05) wrong.push(`${bpm}->${got.toFixed(1)}`);
    }
    assert.equal(wrong.length, 0, `drifted while streaming: ${wrong.join(', ')}`);
  });
}

test('never settles between two competing readings', () => {
  // The failure this guards against: early updates read ~83, later ones read
  // the true 62, and averaging the two parks the tempo at 67 — a tempo that is
  // in neither, and that no amount of further evidence pulls out of.
  const t = new TempoTracker(HOP);
  const env = envelope({ bpm: 62, subdivision: 4, seconds: 20 });
  const seen = [];
  for (const v of env) {
    t.push(v);
    if (t.due) { t.update(t.bpm); seen.push(t.bpm); }
  }
  assert.ok(seen.length > 10, 'the tracker actually ran');
  assert.ok(Math.abs(t.bpm - 62) / 62 < 0.05, `expected ~62, got ${t.bpm.toFixed(1)}`);

  // Once settled, it must stay settled rather than wandering.
  const tail = seen.slice(-8);
  for (const v of tail) {
    assert.ok(Math.abs(v - 62) / 62 < 0.06,
      `wandered off the tempo late in the take: ${v.toFixed(1)}`);
  }
});

test('a long-held tempo rides out a passage that looks like half-time', () => {
  // Steady eighths at 100, then four seconds where every other beat drops out
  // — which genuinely reads as 50 — then steady again. A tracker that treats
  // the newest reading as the truth halves here and stays halved, and the
  // drums then play along to the error. An earlier version let an
  // octave-related challenger win after two agreeing updates and did exactly
  // that, on a reading that had held for over two minutes.
  const steady = envelope({ bpm: 100, subdivision: 2, seconds: 14 });
  const sparse = envelope({ bpm: 50, subdivision: 1, seconds: 4, downbeat: 1 });

  const t = new TempoTracker(HOP);
  const seen = [];
  const feed = (env) => {
    for (const v of env) {
      t.push(v);
      if (t.due) { t.update(t.bpm); seen.push(t.bpm); }
    }
  };
  feed(steady);
  const beforeDip = t.bpm;
  assert.ok(Math.abs(beforeDip - 100) / 100 < 0.05,
    `expected ~100 before the dip, got ${beforeDip.toFixed(1)}`);

  feed(sparse);
  feed(envelope({ bpm: 100, subdivision: 2, seconds: 10 }));

  assert.ok(Math.abs(t.bpm - 100) / 100 < 0.05,
    `expected ~100 after the dip, got ${t.bpm.toFixed(1)}`);

  const halved = seen.filter((v) => Math.abs(v - 50) / 50 < 0.08).length;
  assert.equal(halved, 0, `reported half-time on ${halved} of ${seen.length} updates`);
});
