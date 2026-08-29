/**
 * Microphone capture and the shared AudioContext.
 *
 * The input chain is deliberately minimal — a high-pass to kill handling
 * rumble and a gentle low-pass above the guitar's useful harmonics — because
 * every extra stage adds latency between the string and the beat tracker.
 */

export const FRAME_SIZE = 22;

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.worklet = null;
    this.master = null;
    this.onFrame = null;
    this.inputLevel = 0;
    this.running = false;
  }

  /**
   * @param {{ suppressBleed: boolean }} opts  When the user is on speakers we
   *   let the browser's own AEC run; on headphones we turn it off because it
   *   chews transients that the onset detector needs.
   */
  async start(opts = {}) {
    if (this.running) return;
    const useAec = !!opts.speakerMode;

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: useAec,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    });

    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx({ latencyHint: 'interactive' });
    await this.ctx.resume();

    await this.ctx.audioWorklet.addModule('js/audio/feature-worklet.js');

    const src = this.ctx.createMediaStreamSource(this.stream);

    const hp = this.ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 60;
    hp.Q.value = 0.7;

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 8000;
    lp.Q.value = 0.7;

    this.worklet = new AudioWorkletNode(this.ctx, 'feature-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    this.worklet.port.onmessage = (e) => {
      const f = e.data;
      this.inputLevel = f[1];
      if (this.onFrame) this.onFrame(f);
    };

    src.connect(hp);
    hp.connect(lp);
    lp.connect(this.worklet);

    // Output bus for the drummer. Kept separate from the analysis chain so the
    // drums never feed back into the worklet inside the graph.
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.9;
    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -6;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.15;
    this.master.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);

    this.running = true;
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    try { this.worklet.port.postMessage({ type: 'stop' }); } catch (_) {}
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ctx) await this.ctx.close();
    this.ctx = null;
    this.stream = null;
    this.worklet = null;
  }

  get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }
}
