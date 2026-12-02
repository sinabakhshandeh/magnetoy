import type { Sample } from './parse';

/** A processed reading: zero offset removed, optionally smoothed, plus derived quantities. */
export interface Derived {
  t: number;    // seconds since stream start
  bx: number;   // mT
  by: number;
  bz: number;
  mag: number;  // |B|, mT
  az: number;   // azimuth in XY plane, degrees (-180..180)
  el: number;   // elevation above XY plane, degrees (-90..90)
  temp: number; // °C
}

const DEG = 180 / Math.PI;
const ZERO_WINDOW = 50;

export class Processor {
  /** EMA weight of the newest sample: 1 = no smoothing, smaller = smoother. */
  alpha = 1;
  private offset = [0, 0, 0];
  private f: number[] | null = null;
  private recent: number[][] = [];
  private t0: number | null = null;
  private lastDevT = 0;
  private tBase = 0;

  process(s: Sample): Derived {
    // Device ms -> seconds since start. If the device resets (time jumps back), keep counting up.
    if (this.t0 === null) this.t0 = s.t;
    if (s.t < this.lastDevT) {
      this.tBase += this.lastDevT - this.t0;
      this.t0 = s.t;
    }
    this.lastDevT = s.t;
    const t = (this.tBase + s.t - this.t0) / 1000;

    this.recent.push([s.bx, s.by, s.bz]);
    if (this.recent.length > ZERO_WINDOW) this.recent.shift();

    const v = [s.bx - this.offset[0], s.by - this.offset[1], s.bz - this.offset[2]];
    if (!this.f || this.alpha >= 1) this.f = v;
    else for (let i = 0; i < 3; i++) this.f[i] += this.alpha * (v[i] - this.f[i]);

    const [x, y, z] = this.f;
    const xy = Math.hypot(x, y);
    return {
      t,
      bx: x,
      by: y,
      bz: z,
      mag: Math.hypot(xy, z),
      az: Math.atan2(y, x) * DEG,
      el: Math.atan2(z, xy) * DEG,
      temp: s.temp,
    };
  }

  /** Treat the current field (mean of recent raw samples) as zero: removes earth field / stray magnets. */
  zero(): void {
    if (!this.recent.length) return;
    this.offset = [0, 1, 2].map((i) => this.recent.reduce((a, r) => a + r[i], 0) / this.recent.length);
    this.f = null;
  }

  clearZero(): void {
    this.offset = [0, 0, 0];
    this.f = null;
  }

  get zeroed(): boolean {
    return this.offset.some((o) => o !== 0);
  }

  reset(): void {
    this.t0 = null;
    this.lastDevT = 0;
    this.tBase = 0;
    this.f = null;
    this.recent = [];
  }
}
