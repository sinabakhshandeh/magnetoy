import type { Source } from './source';

/**
 * Simulated 2GO kit: a magnet circling above the sensor, plus noise.
 * Emits the same text lines as the firmware, so the whole pipeline is exercised.
 */
export class SimSource implements Source {
  readonly name = 'Demo (simulated)';
  private timer?: number;
  private rate = 100;
  private streaming = true;
  private t0 = 0;
  private sent = 0;
  private onLine: (l: string) => void = () => {};
  private onClose: () => void = () => {};

  async open(onLine: (line: string) => void, onClose: () => void): Promise<void> {
    this.onLine = onLine;
    this.onClose = onClose;
    this.t0 = performance.now();
    this.sent = 0;
    this.streaming = true;
    onLine(`# TLE493D-A2B6 stream fw=sim proto=1 fields=t_ms,bx,by,bz,temp units=ms,mT,mT,mT,C rate=${this.rate} range=FULL`);
    this.timer = window.setInterval(() => this.tick(), 20);
  }

  private tick(): void {
    const due = Math.floor(((performance.now() - this.t0) * this.rate) / 1000);
    for (; this.sent < due; this.sent++) {
      if (!this.streaming) continue;
      const t = (this.sent * 1000) / this.rate;
      const s = t / 1000;
      const th = s * 1.2; // rad/s
      const r = 18 + 4 * Math.sin(s * 0.25); // distance wobble -> magnitude changes
      const n = () => (Math.random() - 0.5) * 0.3;
      const bx = r * Math.cos(th) + n();
      const by = r * Math.sin(th) + n();
      const bz = 6 + 5 * Math.sin(s * 0.4) + n();
      const temp = 24 + 0.5 * Math.sin(s * 0.05) + (Math.random() - 0.5) * 0.4;
      this.onLine(`${Math.round(t)},${bx.toFixed(2)},${by.toFixed(2)},${bz.toFixed(2)},${temp.toFixed(1)}`);
    }
  }

  async close(): Promise<void> {
    if (this.timer === undefined) return;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.onClose();
  }

  async send(cmd: string): Promise<void> {
    const c = cmd.trim().toUpperCase();
    const m = /^RATE (\d+)$/.exec(c);
    if (m) {
      const hz = Number(m[1]);
      if (hz < 1 || hz > 500) return this.onLine('! RATE must be 1..500');
      // keep the simulated clock continuous across rate changes
      const tNow = (this.sent * 1000) / this.rate;
      this.rate = hz;
      this.sent = Math.floor((tNow * hz) / 1000);
      this.t0 = performance.now() - tNow;
      this.onLine(`# rate=${hz}`);
    } else if (c === 'RANGE FULL' || c === 'RANGE SHORT') this.onLine(`# range=${c.slice(6)}`);
    else if (c === 'STOP') { this.streaming = false; this.onLine('# stopped'); }
    else if (c === 'START') { this.streaming = true; this.onLine('# started'); }
    else if (c === 'INFO') this.onLine(`# TLE493D-A2B6 stream fw=sim proto=1 rate=${this.rate}`);
    else this.onLine(`! unknown command: ${c}`);
  }
}
