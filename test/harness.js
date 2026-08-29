/**
 * Headless test harness.
 *
 * Stubs the AudioWorklet globals so the real feature worklet can be driven
 * from Node, then runs synthetic guitar through the same analysis chain the
 * app uses. Nothing here is a mock of the DSP itself — the code under test is
 * exactly what ships.
 */

export const SR = 48000;

/* --- Synthetic guitar --------------------------------------------- */

const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12);

/** Chord voicings as MIDI note numbers, roughly how a guitar would hold them. */
export const CHORDS = {
  Am: [45, 52, 57, 60, 64, 69],
  F:  [41, 48, 53, 57, 60, 65],
  C:  [48, 52, 55, 60, 64, 67],
  G:  [43, 47, 50, 55, 59, 67],
  E:  [40, 47, 52, 56, 59, 64],
  D:  [50, 57, 62, 66],
};

/**
 * Render a strummed chord into `buf` at `at` seconds.
 * Strings are offset a few ms apart, which is what a strum actually is and
 * what makes the onset detector's job realistic.
 */
export function strum(buf, at, notes, amp = 1, sr = SR) {
  const start = Math.floor(at * sr);
  const spread = Math.floor(0.008 * sr);

  notes.forEach((midi, i) => {
    const f0 = NOTE(midi);
    const s0 = start + i * Math.floor(spread / Math.max(1, notes.length - 1));
    const decay = 0.55 + Math.random() * 0.15;
    const phase = Math.random() * Math.PI * 2;

    for (let h = 1; h <= 6; h++) {
      const f = f0 * h;
      if (f > sr / 2 - 1000) break;
      const ha = (amp / (h * 1.35)) * (0.9 + Math.random() * 0.2);
      const w = (2 * Math.PI * f) / sr;
      // Higher harmonics die faster on a real string; stop each one once it
      // is inaudible instead of rendering a fixed length for all of them.
      const tau = (decay * sr) / Math.pow(h, 0.4);
      const len = Math.min(buf.length - s0, Math.ceil(tau * 7));
      for (let n = 0; n < len; n++) {
        buf[s0 + n] += ha * Math.exp(-n / tau) * Math.sin(w * n + phase) * 0.12;
      }
    }

    // Pick attack: broadband and brief, the thing onset detection keys on.
    for (let n = 0; n < Math.floor(0.012 * sr); n++) {
      const idx = s0 + n;
      if (idx >= buf.length) break;
      const env = Math.exp(-n / (0.002 * sr));
      buf[idx] += (Math.random() * 2 - 1) * env * 0.06 * amp;
    }
  });
}

/**
 * Build a take: `bars` bars at `bpm`, eighth-note strumming with accents on
 * the beat, cycling through `progression` one chord per bar.
 */
export function renderTake({ bpm = 100, bars = 24, progression = ['Am', 'F', 'C', 'G'], sr = SR, subdivision = 2 }) {
  const beat = 60 / bpm;
  const total = Math.ceil((bars * 4 * beat + 2) * sr);
  const buf = new Float32Array(total);

  let t = 0.5;                       // half a second of room tone first
  for (let bar = 0; bar < bars; bar++) {
    const chord = CHORDS[progression[bar % progression.length]];
    for (let b = 0; b < 4; b++) {
      for (let s = 0; s < subdivision; s++) {
        const at = t + (b + s / subdivision) * beat;
        const onBeat = s === 0;
        const amp = onBeat ? (b === 0 ? 1.0 : 0.82) : 0.45;
        strum(buf, at, chord, amp, sr);
      }
    }
    t += 4 * beat;
  }

  // A little noise floor; silence is not realistic and hides threshold bugs.
  for (let i = 0; i < buf.length; i++) buf[i] += (Math.random() * 2 - 1) * 0.0008;
  return { buf, beat, startTime: 0.5 };
}

/* --- Worklet driver ------------------------------------------------ */

let ProcessorClass = null;

/** Load the real worklet module under stubbed AudioWorklet globals. */
export async function loadWorklet() {
  if (ProcessorClass) return ProcessorClass;

  globalThis.sampleRate = SR;
  globalThis.currentTime = 0;
  globalThis.AudioWorkletProcessor = class {
    constructor() {
      // `port` is captured by name, not through `this`, so a sink attached
      // later on the port object is the one that actually receives frames.
      const port = {
        onmessage: null,
        _sink: null,
        postMessage: (m) => { if (port._sink) port._sink(m); },
      };
      this.port = port;
    }
  };
  globalThis.registerProcessor = (name, cls) => { ProcessorClass = cls; };

  await import('../js/audio/feature-worklet.js');
  return ProcessorClass;
}

/**
 * Push a buffer through the worklet in 128-sample quanta and return every
 * feature frame it emits.
 */
export async function extractFrames(buf) {
  const Cls = await loadWorklet();
  const proc = new Cls();
  const frames = [];
  proc.port._sink = (f) => frames.push(f);

  const quantum = 128;
  for (let i = 0; i + quantum <= buf.length; i += quantum) {
    globalThis.currentTime = i / SR;
    proc.process([[buf.subarray(i, i + quantum)]], [], {});
  }
  return frames;
}
