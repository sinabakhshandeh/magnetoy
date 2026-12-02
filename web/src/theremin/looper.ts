/**
 * Loop station: 10 tempo-synced tracks recorded from the live theremin voice.
 *
 * Timing model: every track is exactly one loop long (bars × beats at the tempo). The transport
 * keeps one origin time `t0` (AudioContext seconds); loop k starts at t0 + k·L. Recording captures
 * raw samples from an AudioWorklet between two loop boundaries, so loops are sample-aligned.
 *
 *   voice ──▶ capture worklet (only while recording)
 *   track source (loop) ──▶ gate (song arrangement) ──▶ level (volume/mute/solo) ──▶ bus ──▶ mix
 *   metronome ──▶ speakers only (never recorded)
 */

export const TRACKS = 10;
const LOOKAHEAD = 0.2; // seconds scheduled ahead
const TICK_MS = 25;

export type TrackState = 'empty' | 'armed' | 'recording' | 'playing';

export interface Track {
  index: number;
  name: string;
  buffer: AudioBuffer | null;
  state: TrackState;
  volume: number;
  muted: boolean;
  solo: boolean;
  /** Song arrangement: is this track on in section i? */
  sections: boolean[];
  gate: GainNode;
  level: GainNode;
  source: AudioBufferSourceNode | null;
}

interface Capture {
  track: Track;
  startFrame: number;
  frames: number;
  l: Float32Array<ArrayBuffer>;
  r: Float32Array<ArrayBuffer>;
}

const WORKLET = `
class LoopCapture extends AudioWorkletProcessor {
  constructor() { super(); this.on = false; this.port.onmessage = (e) => (this.on = e.data); }
  process(inputs) {
    const i = inputs[0];
    if (this.on && i && i.length) {
      const l = i[0].slice(), r = (i[1] || i[0]).slice();
      this.port.postMessage({ f: currentFrame, l, r }, [l.buffer, r.buffer]);
    }
    return true;
  }
}
registerProcessor('loop-capture', LoopCapture);`;

export class Looper {
  bpm = 100;
  bars = 2;
  readonly beatsPerBar = 4;
  metronome = true;
  countIn = true;
  songMode = false;
  sectionCount = 8;
  /** Seconds to shift captures later, compensating output + sensor latency (you play to what you hear). */
  latency = 0;
  readonly tracks: Track[];
  readonly bus: GainNode;

  running = false;
  private t0 = 0;
  private stopAt = Infinity;
  private nextBeat = 0;
  private nextBoundary = 0;
  private capture: Capture | null = null;
  private pendingArm: Track | null = null;
  private captureNode: AudioWorkletNode | null = null;
  private timer?: number;

  /** Called whenever track states / transport change (for the UI). */
  onChange: () => void = () => {};

  constructor(private readonly ctx: AudioContext, private readonly voice: AudioNode, mix: AudioNode) {
    this.bus = ctx.createGain();
    this.bus.connect(mix);
    this.tracks = Array.from({ length: TRACKS }, (_, index) => {
      const gate = ctx.createGain();
      const level = ctx.createGain();
      gate.connect(level).connect(this.bus);
      return {
        index, name: `Track ${index + 1}`, buffer: null, state: 'empty' as TrackState, volume: 0.8,
        muted: false, solo: false, sections: Array(32).fill(true), gate, level, source: null,
      };
    });
    this.latency = (ctx.outputLatency || 0) + (ctx.baseLatency || 0) + 0.03; // + ~30 ms sensor/USB
    this.applyLevels();
  }

  get loopLen(): number {
    return (this.bars * this.beatsPerBar * 60) / this.bpm;
  }
  private get beatLen(): number {
    return 60 / this.bpm;
  }
  /** Tempo and length can only change while no track holds audio (all loops share one length). */
  get locked(): boolean {
    return this.tracks.some((t) => t.buffer);
  }

  /** Transport position for the UI. */
  position(): { loop: number; phase: number; bar: number; beat: number; countIn: boolean } | null {
    if (!this.running) return null;
    const t = this.ctx.currentTime - this.t0;
    if (t < 0) return { loop: -1, phase: 0, bar: 0, beat: Math.floor((t + this.loopLen) / this.beatLen) % this.beatsPerBar + 1, countIn: true };
    const loop = Math.floor(t / this.loopLen);
    const inLoop = t - loop * this.loopLen;
    const beats = Math.floor(inLoop / this.beatLen);
    return {
      loop,
      phase: inLoop / this.loopLen,
      bar: Math.floor(beats / this.beatsPerBar) + 1,
      beat: (beats % this.beatsPerBar) + 1,
      countIn: false,
    };
  }

  // ---- transport ------------------------------------------------------------------------
  /** Starts playback. With `countInBars`, loop 0 begins after that many bars of metronome. */
  start(countInBars = 0): void {
    if (this.running) return;
    const barLen = this.beatLen * this.beatsPerBar;
    this.t0 = this.ctx.currentTime + 0.12 + countInBars * barLen;
    this.nextBeat = this.t0 - countInBars * barLen;
    this.nextBoundary = this.t0;
    this.stopAt = this.songMode ? this.t0 + this.sectionCount * this.loopLen : Infinity;
    this.running = true;
    for (const t of this.tracks) if (t.buffer) this.startSource(t);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    this.tick();
    this.onChange();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    window.clearInterval(this.timer);
    for (const t of this.tracks) {
      t.source?.stop();
      t.source = null;
      t.gate.gain.cancelScheduledValues(0);
      t.gate.gain.value = 1;
      if (t.state === 'armed' || t.state === 'recording') t.state = t.buffer ? 'playing' : 'empty';
    }
    this.pendingArm = null;
    this.endCapture(false);
    this.onChange();
  }

  private startSource(t: Track): void {
    t.source?.stop();
    const s = this.ctx.createBufferSource();
    s.buffer = t.buffer;
    s.loop = true;
    s.connect(t.gate);
    const when = Math.max(this.ctx.currentTime + 0.02, this.t0);
    s.start(when, (((when - this.t0) % this.loopLen) + this.loopLen) % this.loopLen);
    t.source = s;
    if (t.state !== 'recording') t.state = 'playing';
  }

  // ---- recording ------------------------------------------------------------------------
  /** Arms a track: recording starts at the next loop boundary (after a count-in if stopped). */
  async arm(t: Track): Promise<void> {
    if (this.capture || this.pendingArm) return;
    await this.ensureWorklet();
    this.pendingArm = t;
    t.state = 'armed';
    if (!this.running) this.start(this.countIn ? 1 : 0);
    this.onChange();
  }

  cancelArm(): void {
    if (this.pendingArm) {
      this.pendingArm.state = this.pendingArm.buffer ? 'playing' : 'empty';
      this.pendingArm = null;
    }
    this.endCapture(false);
    this.onChange();
  }

  get busy(): boolean {
    return !!(this.capture || this.pendingArm);
  }

  private async ensureWorklet(): Promise<void> {
    if (this.captureNode) return;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await this.ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    this.captureNode = new AudioWorkletNode(this.ctx, 'loop-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    const sink = this.ctx.createGain();
    sink.gain.value = 0;
    this.voice.connect(this.captureNode).connect(sink).connect(this.ctx.destination); // keeps it pulled
    this.captureNode.port.onmessage = (e) => this.onBlock(e.data);
  }

  private beginCapture(t: Track, boundary: number): void {
    const sr = this.ctx.sampleRate;
    const frames = Math.round(this.loopLen * sr);
    this.capture = {
      track: t,
      startFrame: Math.round((boundary + this.latency) * sr),
      frames,
      l: new Float32Array(frames),
      r: new Float32Array(frames),
    };
    this.captureNode!.port.postMessage(true);
  }

  private onBlock(d: { f: number; l: Float32Array; r: Float32Array }): void {
    const c = this.capture;
    if (!c) return;
    const end = c.startFrame + c.frames;
    const from = Math.max(d.f, c.startFrame), to = Math.min(d.f + d.l.length, end);
    if (to > from) {
      c.l.set(d.l.subarray(from - d.f, to - d.f), from - c.startFrame);
      c.r.set(d.r.subarray(from - d.f, to - d.f), from - c.startFrame);
    }
    if (d.f + d.l.length >= end) this.endCapture(true);
  }

  private endCapture(keep: boolean): void {
    const c = this.capture;
    this.captureNode?.port.postMessage(false);
    if (!c) return;
    this.capture = null;
    if (keep) {
      fadeEdges(c.l, c.r, this.ctx.sampleRate);
      const buf = this.ctx.createBuffer(2, c.frames, this.ctx.sampleRate);
      buf.copyToChannel(c.l, 0);
      buf.copyToChannel(c.r, 1);
      c.track.buffer = buf;
      c.track.state = 'playing';
      if (this.running) this.startSource(c.track);
    } else c.track.state = c.track.buffer ? 'playing' : 'empty';
    this.onChange();
  }

  // ---- mixing ---------------------------------------------------------------------------
  applyLevels(): void {
    const anySolo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      const on = !t.muted && (!anySolo || t.solo);
      t.level.gain.setTargetAtTime(on ? t.volume : 0, this.ctx.currentTime, 0.01);
    }
  }

  clear(t: Track): void {
    if (this.capture?.track === t || this.pendingArm === t) this.cancelArm();
    t.source?.stop();
    t.source = null;
    t.buffer = null;
    t.state = 'empty';
    this.onChange();
  }

  // ---- scheduler ------------------------------------------------------------------------
  private tick(): void {
    const now = this.ctx.currentTime, horizon = now + LOOKAHEAD;

    while (this.nextBeat < horizon && this.nextBeat < this.stopAt) {
      if (this.metronome || this.nextBeat < this.t0) {
        const beatIdx = Math.round((this.nextBeat - this.t0) / this.beatLen);
        this.click(this.nextBeat, ((beatIdx % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar === 0);
      }
      this.nextBeat += this.beatLen;
    }

    while (this.nextBoundary < horizon && this.nextBoundary < this.stopAt) {
      const b = this.nextBoundary;
      const section = Math.round((b - this.t0) / this.loopLen);
      for (const t of this.tracks) {
        const on = !this.songMode || t.sections[section % this.sectionCount];
        t.gate.gain.setTargetAtTime(on ? 1 : 0, b, 0.004);
      }
      if (this.pendingArm) {
        const t = this.pendingArm;
        this.pendingArm = null;
        this.beginCapture(t, b); // sample-exact start at b; the UI label flips when b actually arrives
        window.setTimeout(() => {
          if (this.capture?.track !== t) return;
          t.state = 'recording';
          this.onChange();
        }, Math.max(0, (b - now) * 1000));
      }
      this.nextBoundary += this.loopLen;
    }

    // capture fallback: if the voice delivered no blocks (e.g. silent graph), finish on time
    if (this.capture && now > (this.capture.startFrame + this.capture.frames) / this.ctx.sampleRate + 0.25) {
      this.endCapture(true);
    }
    if (now >= this.stopAt) this.stop();
  }

  private click(when: number, accent: boolean): void {
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1100;
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(accent ? 0.35 : 0.2, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    o.connect(g).connect(this.ctx.destination);
    o.start(when);
    o.stop(when + 0.08);
  }

  // ---- export ---------------------------------------------------------------------------
  /** Renders the arrangement (sectionCount loops; in Song mode only the cells that are on). */
  async render(): Promise<AudioBuffer> {
    const sr = this.ctx.sampleRate;
    const L = this.loopLen;
    const total = Math.ceil((this.sectionCount * L + 0.05) * sr);
    const off = new OfflineAudioContext(2, total, sr);
    const master = off.createGain();
    master.gain.value = this.bus.gain.value;
    master.connect(off.destination);
    const anySolo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      if (!t.buffer || t.muted || (anySolo && !t.solo)) continue;
      const s = off.createBufferSource();
      s.buffer = t.buffer;
      s.loop = true;
      const g = off.createGain();
      for (let k = 0; k < this.sectionCount; k++) {
        const on = !this.songMode || t.sections[k];
        g.gain.setValueAtTime(on ? t.volume : 0, k * L);
      }
      s.connect(g).connect(master);
      s.start(0);
      s.stop(this.sectionCount * L);
    }
    return off.startRendering();
  }
}

/** 5 ms fades at loop edges so the seam never clicks. */
function fadeEdges(l: Float32Array, r: Float32Array, sr: number): void {
  const n = Math.min(Math.round(sr * 0.005), l.length >> 1);
  for (let i = 0; i < n; i++) {
    const g = i / n;
    l[i] *= g;
    r[i] *= g;
    l[l.length - 1 - i] *= g;
    r[r.length - 1 - i] *= g;
  }
}
