import type { Theme } from '../ui/theme';
import { noteName, scaleNotes } from './mapping';

const HISTORY_MS = 8000;

function fitCanvas(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return g;
}

/**
 * Scrolling "piano roll" of the played pitch: one guide line per scale note, the pitch trace over
 * the last few seconds, and a dot at the current note. Doubles as a mouse/touch play pad.
 */
export class PitchRoll {
  lowMidi = 48;
  highMidi = 84;
  scale: number[] | null = null;
  key = 0;
  private hist: { t: number; m: number | null }[] = [];

  constructor(
    readonly canvas: HTMLCanvasElement,
    private theme: Theme,
    /** Mouse/touch play: y in 0..1 (bottom..top), x in 0..1; null when released. */
    onPad: (p: { x: number; y: number } | null) => void,
  ) {
    const pos = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
        y: Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height)),
      };
    };
    let down = false;
    canvas.addEventListener('pointerdown', (e) => {
      down = true;
      canvas.setPointerCapture(e.pointerId);
      onPad(pos(e));
    });
    canvas.addEventListener('pointermove', (e) => down && onPad(pos(e)));
    const up = () => {
      down = false;
      onPad(null);
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
  }

  setTheme(t: Theme): void {
    this.theme = t;
  }

  push(midi: number | null): void {
    const now = performance.now();
    this.hist.push({ t: now, m: midi });
    while (this.hist.length && this.hist[0].t < now - HISTORY_MS) this.hist.shift();
  }

  draw(): void {
    const g = fitCanvas(this.canvas);
    const t = this.theme;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    const padL = 44, padR = 16, padY = 14;
    const lo = this.lowMidi - 0.5, hi = this.highMidi + 0.5;
    const y = (m: number) => padY + (1 - (m - lo) / (hi - lo)) * (h - 2 * padY);
    const now = performance.now();
    const x = (tt: number) => padL + (1 - (now - tt) / HISTORY_MS) * (w - padL - padR);

    // guide lines: scale notes faint, C's stronger and labelled
    g.font = '11px system-ui, sans-serif';
    g.textBaseline = 'middle';
    for (const m of scaleNotes(lo, hi, this.scale, this.key)) {
      const isC = m % 12 === 0;
      const isKey = ((m - this.key) % 12 + 12) % 12 === 0;
      g.strokeStyle = t.grid;
      g.lineWidth = isC || isKey ? 1.5 : 1;
      g.globalAlpha = isC || isKey ? 1 : 0.6;
      g.beginPath();
      g.moveTo(padL, y(m));
      g.lineTo(w - padR, y(m));
      g.stroke();
      g.globalAlpha = 1;
      const span = hi - lo;
      if (isC || isKey || span <= 26) {
        g.fillStyle = isC || isKey ? t.text : t.text2;
        g.fillText(noteName(m).name, 6, y(m));
      }
    }

    // pitch trace (gaps while silent)
    g.strokeStyle = t.s[0];
    g.lineWidth = 2;
    g.lineJoin = 'round';
    g.beginPath();
    let pen = false;
    for (const p of this.hist) {
      if (p.m === null) {
        pen = false;
        continue;
      }
      const px = x(p.t), py = y(p.m);
      if (pen) g.lineTo(px, py);
      else g.moveTo(px, py);
      pen = true;
    }
    g.stroke();

    // current note dot, ringed with the surface colour
    const last = this.hist[this.hist.length - 1];
    if (last && last.m !== null) {
      const px = x(last.t), py = y(last.m);
      g.beginPath();
      g.arc(px, py, 7, 0, Math.PI * 2);
      g.fillStyle = t.s[0];
      g.strokeStyle = t.surface;
      g.lineWidth = 2;
      g.fill();
      g.stroke();
    }
  }
}

/** Oscilloscope of the audio output. */
export class Scope {
  private buf: Float32Array<ArrayBuffer>;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly analyser: AnalyserNode, private theme: Theme) {
    this.buf = new Float32Array(analyser.fftSize);
  }

  setTheme(t: Theme): void {
    this.theme = t;
  }

  draw(): void {
    const g = fitCanvas(this.canvas);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.analyser.getFloatTimeDomainData(this.buf);
    // trigger on a rising zero crossing so the wave stands still
    let start = 0;
    for (let i = 1; i < this.buf.length / 2; i++) {
      if (this.buf[i - 1] < 0 && this.buf[i] >= 0) {
        start = i;
        break;
      }
    }
    const n = Math.min(this.buf.length - start, 1024);
    g.strokeStyle = this.theme.grid;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
    g.strokeStyle = this.theme.s[0];
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i < n; i++) {
      const px = (i / (n - 1)) * w, py = h / 2 - this.buf[start + i] * h * 0.9;
      i ? g.lineTo(px, py) : g.moveTo(px, py);
    }
    g.stroke();
  }
}
