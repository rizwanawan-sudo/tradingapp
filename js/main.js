/**
 * Session Drummer — application wiring.
 *
 * Signal path:
 *   mic -> worklet features -> onset/tempo/beat/chord/structure
 *       -> brain (plans a bar) -> scheduler (times it) -> kit (sounds it)
 *
 * The loop back into the onset detector is deliberate: every hit we schedule
 * is registered as a mask so the drummer does not hear itself and speed up.
 */

import { AudioEngine } from './audio/engine.js';
import { OnsetDetector } from './analysis/onset.js';
import { TempoTracker } from './analysis/tempo.js';
import { BeatTracker } from './analysis/beat.js';
import { ChordTracker } from './analysis/chords.js';
import { StructureTracker } from './analysis/structure.js';
import { DrumKit } from './drummer/kit.js';
import { DrummerBrain } from './drummer/brain.js';
import { Scheduler } from './drummer/scheduler.js';
import { GridView, TraceView } from './ui/visuals.js';
import { STYLES } from './drummer/patterns.js';

class SessionDrummer {
  constructor() {
    this.engine = new AudioEngine();
    this.onset = new OnsetDetector();
    this.tempo = null;              // needs the real sample rate
    this.beat = new BeatTracker();
    this.chords = new ChordTracker();
    this.structure = new StructureTracker();
    this.brain = new DrummerBrain();
    this.kit = null;
    this.scheduler = null;

    this.running = false;
    this.lastOnset = null;
    this.swingAccum = 0;
    this.swingCount = 0;
    this.swingness = 0;
    this.strengths = [];
    this.dynamics = 0;
    this.barsPlayed = 0;
    this.lastChordLabel = null;
    this.autoStart = true;
    this._lastTempoBpm = 0;
    this._lowConfFrames = 0;
  }

  async start(speakerMode) {
    await this.engine.start({ speakerMode });
    const ctx = this.engine.ctx;

    this.tempo = new TempoTracker(512 / ctx.sampleRate);
    this.kit = new DrumKit(ctx, this.engine.master);
    this.scheduler = new Scheduler(ctx, this.kit, this.beat, this.brain, this.structure, this.onset);
    this.scheduler.onBeat = (b) => this.onBeat(b);
    this.scheduler.onBarPlanned = (bar, plan) => { this.lastPlanNote = plan.note; };
    this.scheduler.start();

    this.engine.onFrame = (f) => this.onFrame(f);
    this.running = true;
  }

  async stop() {
    this.running = false;
    if (this.scheduler) this.scheduler.stop();
    await this.engine.stop();
  }

  /* ---------------------------------------------------------------- */

  onFrame(f) {
    const t = f[0];
    const rms = f[1], flux = f[2], low = f[3], mid = f[4], high = f[5];
    const centroid = f[6];
    const chroma = f.subarray(9, 21);

    this.structure.pushFrame(rms, centroid, low, high, chroma);

    const onset = this.onset.push(t, flux, low, mid, high, f[21]);
    this.tempo.push(this.onset.lastAccent);

    if (onset) {
      this.lastOnset = onset;
      this.structure.pushOnset(onset.strength);
      this.observeSwing(onset);
      this.observeDynamics(onset);
      if (this.beat.active) this.beat.observe(onset, t);
    }

    const change = this.chords.push(t, chroma, rms);
    if (change) {
      this.lastChordLabel = change.label;
      this.structure.pushChord(change.label);
      this.beat.observeChordChange(change.time);
    }

    if (this.tempo.due) this.updateTempo(t);

    if (this.trace) this.trace.push(rms, flux, !!onset);
  }

  updateTempo(t) {
    const bpm = this.tempo.update(this.beat.active ? this.beat.bpm : 0);
    this._lastTempoBpm = bpm;

    if (!this.beat.active) {
      // Cold start: we need a confident tempo and something to align to.
      if (this.autoStart && this.tempo.confidence > 0.22 && this.lastOnset &&
          t - this.lastOnset.time < 1.5 && bpm > 40) {
        this.beat.seed(this.lastOnset.time, bpm);
        this.scheduler.nextStep = null;
      }
      return;
    }

    // Nudge the beat period toward the tempo estimate. Slowly: the PLL is
    // already tracking short-term phase, this only handles real drift.
    const target = 60 / bpm;
    const ratio = target / this.beat.period;
    if (ratio > 1.4 || ratio < 0.7) {
      // Octave jump or genuine re-count. Re-seed rather than glide there.
      if (this.tempo.confidence > 0.4) {
        this.beat.period = target;
        this.scheduler.nextStep = null;
      }
    } else {
      this.beat.period += (target - this.beat.period) * 0.06 * this.tempo.confidence;
    }

    // If we have lost the plot entirely, stop pretending.
    if (this.tempo.confidence < 0.08 && this.structure.silenceBars > 3) {
      this._lowConfFrames++;
      if (this._lowConfFrames > 20) {
        this.beat.active = false;
        this.beat.confidence = 0;
        this._lowConfFrames = 0;
      }
    } else {
      this._lowConfFrames = 0;
    }
  }

  /** Called by the scheduler for every beat that elapses. */
  onBeat(b) {
    if (b.barPhase === 0) {
      // A new bar started, so the previous one is complete.
      this.structure.closeBar(b.time, b.barIndex - 1);
      this.barsPlayed++;

      this.brain.observeStyle({
        bpm: this.beat.bpm,
        density: this.structure.bars.length ? this.structure.bars[this.structure.bars.length - 1].density : 0,
        lowRatio: this.structure.bars.length ? this.structure.bars[this.structure.bars.length - 1].lowRatio : 0.5,
        centroid: this.structure.bars.length ? this.structure.bars[this.structure.bars.length - 1].centroid : 1000,
        swingness: this.swingness,
        dynamics: this.dynamics,
        energy: this.structure.bars.length ? this.structure.bars[this.structure.bars.length - 1].energy : 0,
      });

      // Re-check the bar line and the meter every few bars.
      if (this.barsPlayed % 2 === 0) {
        this.beat.resolveDownbeat();
        const meter = this.beat.inferMeter();
        if (meter !== this.beat.beatsPerBar && this.meterMode === 'auto') {
          this.beat.beatsPerBar = meter;
          this.scheduler.nextStep = null;
        }
      }
      // Let the swing estimate follow the playing.
      this.swingAccum *= 0.7;
      this.swingCount *= 0.7;
    }
  }

  observeSwing(onset) {
    if (!this.beat.active) return;
    const pos = this.beat.positionAt(onset.time);
    const phi = pos - Math.floor(pos);
    if (phi > 0.35 && phi < 0.85) {
      this.swingAccum += phi;
      this.swingCount += 1;
    }
    if (this.swingCount > 6) this.swingness = this.swingAccum / this.swingCount - 0.5;
  }

  observeDynamics(onset) {
    this.strengths.push(onset.strength);
    if (this.strengths.length > 48) this.strengths.shift();
    const n = this.strengths.length;
    if (n < 8) return;
    let m = 0;
    for (const s of this.strengths) m += s;
    m /= n;
    let v = 0;
    for (const s of this.strengths) v += (s - m) * (s - m);
    this.dynamics = Math.sqrt(v / n) / (m + 1e-9);
  }
}

/* ================================================================== */
/* UI                                                                  */
/* ================================================================== */

const app = new SessionDrummer();
const $ = (id) => document.getElementById(id);

const els = {
  start: $('startBtn'),
  play: $('playBtn'),
  status: $('status'),
  bpm: $('bpm'),
  meter: $('meter'),
  chord: $('chord'),
  key: $('key'),
  styleOut: $('styleOut'),
  level: $('level'),
  barbeat: $('barbeat'),
  loopLen: $('loopLen'),
  nextChord: $('nextChord'),
  changeProb: $('changeProb'),
  section: $('section'),
  planNote: $('planNote'),
  grid: $('grid'),
  trace: $('trace'),
  pulse: $('pulse'),
  level_meter: $('levelMeter'),
  panelToggle: $('panelToggle'),
  panel: $('panel'),
};

const grid = new GridView(els.grid);
const trace = new TraceView(els.trace);
app.trace = trace;
app.meterMode = 'auto';

function resizeAll() { grid.resize(); trace.resize(); }
window.addEventListener('resize', resizeAll);

/* --- controls ----------------------------------------------------- */

els.start.addEventListener('click', async () => {
  if (app.running) {
    await app.stop();
    els.start.textContent = 'Start listening';
    els.start.classList.remove('active');
    setStatus('Stopped');
    return;
  }
  els.start.disabled = true;
  setStatus('Requesting microphone…');
  try {
    const speakerMode = $('speakerMode').checked;
    // Only worth suppressing our own kit when the mic can actually hear it.
    app.onset.suppress = speakerMode;
    $('bleed').checked = speakerMode;
    await app.start(speakerMode);
    bindSettings();
    els.start.textContent = 'Stop';
    els.start.classList.add('active');
    setStatus('Listening — play something');
    resizeAll();
  } catch (err) {
    setStatus('Microphone blocked: ' + (err && err.message ? err.message : err));
  } finally {
    els.start.disabled = false;
  }
});

els.play.addEventListener('click', () => {
  if (!app.scheduler) return;
  app.scheduler.enabled = !app.scheduler.enabled;
  els.play.textContent = app.scheduler.enabled ? 'Drums on' : 'Drums off';
  els.play.classList.toggle('active', app.scheduler.enabled);
});

els.panelToggle.addEventListener('click', () => {
  els.panel.classList.toggle('open');
  els.panelToggle.textContent = els.panel.classList.contains('open') ? 'Hide settings' : 'Settings';
});

// Populate the style picker from the pattern library.
const styleSel = $('styleSel');
for (const [k, v] of Object.entries(STYLES)) {
  const o = document.createElement('option');
  o.value = k; o.textContent = v.label;
  styleSel.appendChild(o);
}

let settingsBound = false;

function bindSettings() {
  const s = app.brain.settings;
  const sch = app.scheduler;
  const kit = app.kit;

  // Ranges are re-applied on every start so a restarted engine picks up the
  // current slider positions, but the listeners must only be attached once.
  const once = (el, ev, fn) => { if (!settingsBound) el.addEventListener(ev, fn); };

  bindRange('volume', 0.9, (v) => { app.engine.master.gain.value = v; });
  bindRange('fills', s.fillAmount, (v) => { s.fillAmount = v; });
  bindRange('humanize', s.humanize, (v) => { s.humanize = v; });
  bindRange('complexity', s.complexity, (v) => { s.complexity = v; });
  bindRange('room', 0.16, (v) => kit.setRoom(v));
  bindRange('latency', 0, (v) => { sch.outputOffset = v / 1000; }, (v) => `${Math.round(v)} ms`);
  bindRange('sensitivity', 1, (v) => { app.onset.sensitivity = v; });

  bindRange('mixKick', 1.0, (v) => kit.setVoiceGain('kick', v));
  bindRange('mixSnare', 0.9, (v) => kit.setVoiceGain('snare', v));
  bindRange('mixHat', 0.55, (v) => kit.setVoiceGain('hat', v));
  bindRange('mixTom', 0.8, (v) => kit.setVoiceGain('tom', v));
  bindRange('mixCym', 0.5, (v) => kit.setVoiceGain('cymbal', v));

  once(styleSel, 'change', () => app.brain.setStyle(styleSel.value));

  const intensitySel = $('intensitySel');
  once(intensitySel, 'change', () => {
    s.intensityOverride = intensitySel.value === 'auto' ? null : Number(intensitySel.value);
  });

  const meterSel = $('meterSel');
  once(meterSel, 'change', () => {
    app.meterMode = meterSel.value === 'auto' ? 'auto' : 'manual';
    if (meterSel.value !== 'auto') {
      app.beat.beatsPerBar = Number(meterSel.value);
      sch.nextStep = null;
    }
  });

  const swingRange = $('swing');
  once(swingRange, 'input', () => {
    const v = Number(swingRange.value);
    s.swingOverride = v < 0 ? null : v;
    $('swingVal').textContent = v < 0 ? 'auto' : v.toFixed(2);
  });

  once($('bleed'), 'change', (e) => { app.onset.suppress = e.target.checked; });
  once($('ghosts'), 'change', (e) => { s.ghostNotes = e.target.checked; });

  once($('tapBtn'), 'click', onTap);
  once($('resetBtn'), 'click', () => {
    app.beat.active = false;
    app.tempo.bpm = 0;
    app.structure = new StructureTracker();
    app.scheduler.structure = app.structure;
    app.scheduler.plans.clear();
    app.scheduler.nextStep = null;
    setStatus('Re-listening…');
  });

  settingsBound = true;
}

function bindRange(id, initial, onChange, fmt) {
  const el = $(id);
  if (!el) return;
  const out = $(id + 'Val');
  el.value = initial;
  const apply = () => {
    const v = Number(el.value);
    onChange(v);
    if (out) out.textContent = fmt ? fmt(v) : v.toFixed(2);
  };
  if (!el.dataset.bound) {
    el.addEventListener('input', apply);
    el.dataset.bound = '1';
  }
  apply();
}

/* --- tap tempo ---------------------------------------------------- */

let taps = [];
function onTap() {
  const now = performance.now() / 1000;
  taps = taps.filter((t) => now - t < 3);
  taps.push(now);
  if (taps.length < 2) { setStatus('Keep tapping…'); return; }
  let sum = 0;
  for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
  const period = sum / (taps.length - 1);
  const bpm = 60 / period;
  if (bpm < 40 || bpm > 240) return;
  app.tempo.bpm = bpm;
  app.beat.period = period;
  app.beat.nextBeat = app.engine.now + period;
  app.beat.beatCount = 0;
  app.beat.barPhase = 0;
  app.beat.active = true;
  app.beat.confidence = 0.6;
  app.scheduler.nextStep = null;
  setStatus(`Tapped ${Math.round(bpm)} BPM`);
}

function setStatus(msg) { els.status.textContent = msg; }

/* --- render loop -------------------------------------------------- */

function render() {
  requestAnimationFrame(render);
  if (!app.running || !app.scheduler) return;

  const st = app.structure;
  const beat = app.beat;
  const now = app.engine.now;

  els.bpm.textContent = beat.active && beat.bpm ? Math.round(beat.bpm) : '—';
  els.meter.textContent = `${beat.beatsPerBar}/4`;
  els.chord.textContent = app.chords.current ? app.chords.current.label : '—';
  els.key.textContent = app.chords.key ? app.chords.key.label : '—';
  els.styleOut.textContent = STYLES[app.brain.style].label + (app.brain.styleLocked ? '' : ' *');
  els.level.textContent = app.brain.level;
  els.barbeat.textContent = beat.active
    ? `${app.scheduler.currentBar + 1}.${Math.floor(app.scheduler.currentStep / 4) + 1}`
    : '—';
  els.loopLen.textContent = st.cycleLength ? `${st.cycleLength} bars` : '—';
  els.nextChord.textContent = st.predictedChord || '—';
  els.changeProb.textContent = Math.round(st.sectionChangeProb * 100) + '%';
  els.section.textContent = st.section;
  els.planNote.textContent = app.brain.plannedNote || '—';

  // Pulse on the beat.
  const toBeat = beat.active ? (beat.nextBeat - now) / beat.period : 1;
  const phase = 1 - Math.max(0, Math.min(1, toBeat));
  const flash = Math.pow(1 - Math.abs(phase - 1), 6);
  els.pulse.style.transform = `scale(${1 + flash * 0.35})`;
  els.pulse.style.opacity = String(0.35 + flash * 0.65);
  els.pulse.classList.toggle('downbeat', beat.barPhase === 0);

  els.level_meter.style.width = Math.min(100, app.engine.inputLevel * 700) + '%';

  const spb = beat.beatsPerBar * 4;
  const plan = app.scheduler.plans.get(app.scheduler.currentBar);
  grid.draw(plan, beat.active ? app.scheduler.currentStep : -1, spb, app.scheduler.recent, now);
  trace.draw(st);

  // Only the three automatic states are managed here; anything the user
  // triggered (a tap, a reset, an error) is left alone until it is stale.
  const AUTO = ['Listening — play something', 'Finding the pulse…', 'Locked on'];
  if (app.running && AUTO.includes(els.status.textContent)) {
    setStatus(beat.active
      ? 'Locked on'
      : (app.tempo && app.tempo.confidence > 0.1 ? 'Finding the pulse…' : 'Listening — play something'));
  }
}
requestAnimationFrame(render);

// Service worker: makes the app installable and usable without a connection.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
