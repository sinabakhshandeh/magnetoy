/**
 * Theremin voice on the Web Audio API (no libraries):
 *
 *   osc ──▶ filter ──▶ amp ──▶ master ──┬──▶ dry ───────────┬──▶ voice ──▶ mix ──┬──▶ speakers
 *    ▲                                  └──▶ reverb ──▶ wet ─┘               ▲     ├──▶ analyser (scope)
 *  vibrato LFO (detune)                                         loops ───────┘     └──▶ recorder
 *
 * `voice` is the live instrument only (what the looper captures); `mix` is everything you hear.
 */
export type Wave = 'theremin' | 'sine' | 'triangle' | 'sawtooth' | 'square';

export class Synth {
  readonly ctx = new AudioContext();
  readonly analyser: AnalyserNode;
  private osc: OscillatorNode;
  private lfo: OscillatorNode;
  private lfoDepth: GainNode;
  private filter: BiquadFilterNode;
  private amp: GainNode;
  private master: GainNode;
  private dry: GainNode;
  private wet: GainNode;
  /** The live theremin sound only (post reverb). Tap this to capture loops. */
  readonly voice: GainNode;
  /** Everything audible: voice + anything connected here (e.g. loop playback). */
  readonly mix: GainNode;
  private recDest: MediaStreamAudioDestinationNode;
  private recorder?: MediaRecorder;
  private chunks: Blob[] = [];

  constructor() {
    const c = this.ctx;
    this.osc = c.createOscillator();
    this.lfo = c.createOscillator();
    this.lfoDepth = c.createGain();
    this.filter = c.createBiquadFilter();
    this.amp = c.createGain();
    this.master = c.createGain();
    this.dry = c.createGain();
    this.wet = c.createGain();
    const reverb = c.createConvolver();
    this.voice = c.createGain();
    this.mix = c.createGain();
    this.analyser = c.createAnalyser();
    this.recDest = c.createMediaStreamDestination();

    this.lfo.frequency.value = 5.5;
    this.lfo.connect(this.lfoDepth).connect(this.osc.detune);
    this.filter.type = 'lowpass';
    this.filter.Q.value = 3;
    this.amp.gain.value = 0;
    reverb.buffer = impulse(c, 2.4);
    this.analyser.fftSize = 2048;

    this.osc.connect(this.filter).connect(this.amp).connect(this.master);
    this.master.connect(this.dry).connect(this.voice);
    this.master.connect(reverb).connect(this.wet).connect(this.voice);
    this.voice.connect(this.mix);
    this.mix.connect(c.destination);
    this.mix.connect(this.analyser);
    this.mix.connect(this.recDest);

    this.setWave('theremin');
    this.setTone(0.6);
    this.setReverb(0.25);
    this.setVolume(0.7);
    this.setVibrato(15);
    this.osc.start();
    this.lfo.start();
  }

  /** Browsers start audio suspended until a user gesture: call from a click handler. */
  resume(): Promise<void> {
    return this.ctx.resume();
  }

  get running(): boolean {
    return this.ctx.state === 'running';
  }

  private freq = 440;
  private tone = 0.6;

  setPitch(freq: number, glide: number): void {
    this.freq = freq;
    const tc = Math.max(0.001, glide / 3);
    this.osc.frequency.setTargetAtTime(freq, this.ctx.currentTime, tc);
    this.filter.frequency.setTargetAtTime(this.cutoff(), this.ctx.currentTime, tc);
  }

  /** 0..1 note level (gate); smoothed to avoid clicks. */
  setLevel(level: number): void {
    this.amp.gain.setTargetAtTime(level, this.ctx.currentTime, 0.03);
  }

  setVolume(v: number): void {
    this.master.gain.setTargetAtTime(v * 0.5, this.ctx.currentTime, 0.02);
  }

  /**
   * 0..1 brightness. The low-pass cutoff follows the note (1.2× … ~19× its frequency), so tone changes
   * the timbre without ever filtering away the note itself.
   */
  setTone(t: number): void {
    this.tone = t;
    this.filter.frequency.setTargetAtTime(this.cutoff(), this.ctx.currentTime, 0.03);
  }

  private cutoff(): number {
    return Math.min(18000, this.freq * 1.2 * 16 ** this.tone);
  }

  setVibrato(cents: number): void {
    this.lfoDepth.gain.setTargetAtTime(cents, this.ctx.currentTime, 0.05);
  }

  setReverb(mix: number): void {
    this.dry.gain.value = 1 - mix * 0.5;
    this.wet.gain.value = mix * 1.2;
  }

  setWave(w: Wave): void {
    if (w === 'theremin') {
      // mostly sine with a few soft harmonics: the classic, slightly vocal theremin colour
      const real = new Float32Array([0, 0, 0, 0, 0, 0, 0]);
      const imag = new Float32Array([0, 1, 0.32, 0.14, 0.06, 0.03, 0.012]);
      this.osc.setPeriodicWave(this.ctx.createPeriodicWave(real, imag));
    } else this.osc.type = w;
  }

  startRecording(): void {
    this.chunks = [];
    this.recorder = new MediaRecorder(this.recDest.stream);
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start();
  }

  stopRecording(): Promise<Blob> {
    return new Promise((resolve) => {
      const r = this.recorder;
      if (!r) return resolve(new Blob());
      r.onstop = () => resolve(new Blob(this.chunks, { type: r.mimeType }));
      r.stop();
      this.recorder = undefined;
    });
  }
}

/** Synthetic room: decaying stereo noise. */
function impulse(ctx: AudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  }
  return buf;
}
