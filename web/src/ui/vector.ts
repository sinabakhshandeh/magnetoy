import type { Theme } from './theme';

const TRAIL = 150;

/** Anything that can show the live field vector (3D WebGL scene, or this 2D canvas fallback). */
export interface VectorDisplay {
  push(x: number, y: number, z: number): void;
  clear(): void;
  /** Called every animation frame; redraws only when something changed. */
  draw(): void;
  setTheme(t: Theme): void;
  resetView(): void;
}

/**
 * Fallback 3D-ish view of the field vector on a 2D canvas, for browsers without WebGL.
 * Drag to rotate. Shows the B arrow, its shadow on the XY plane, and a fading trail.
 */
export class VectorView implements VectorDisplay {
  private ctx: CanvasRenderingContext2D;
  private yaw = -0.6;
  private pitch = 0.45;
  private trail: [number, number, number][] = [];
  private dirty = true;
  private readonly canvas: HTMLCanvasElement;

  constructor(host: HTMLElement, private theme: Theme) {
    const canvas = (this.canvas = document.createElement('canvas'));
    host.append(canvas);
    this.ctx = canvas.getContext('2d')!;
    let drag: { x: number; y: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.yaw += (e.clientX - drag.x) * 0.01;
      this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch + (e.clientY - drag.y) * 0.01));
      drag = { x: e.clientX, y: e.clientY };
      this.dirty = true;
    });
    canvas.addEventListener('pointerup', () => (drag = null));
    new ResizeObserver(() => (this.dirty = true)).observe(canvas);
  }

  setTheme(t: Theme): void {
    this.theme = t;
    this.dirty = true;
  }

  resetView(): void {
    this.yaw = -0.6;
    this.pitch = 0.45;
    this.dirty = true;
  }

  push(x: number, y: number, z: number): void {
    this.trail.push([x, y, z]);
    if (this.trail.length > TRAIL) this.trail.shift();
    this.dirty = true;
  }

  clear(): void {
    this.trail = [];
    this.dirty = true;
  }

  draw(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const { canvas, ctx, theme: t } = this;
    const dpr = devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const R = Math.min(w, h) * 0.38;
    const cx = w / 2, cy = h / 2;
    const cyw = Math.cos(this.yaw), syw = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const P = (x: number, y: number, z: number): [number, number] => {
      const x1 = x * cyw - y * syw;
      const y1 = x * syw + y * cyw;
      return [cx + x1 * R, cy - (z * cp + y1 * sp) * R];
    };
    const line = (a: [number, number], b: [number, number], color: string, width: number, dash: number[] = []) => {
      ctx.beginPath();
      ctx.setLineDash(dash);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.moveTo(...a);
      ctx.lineTo(...b);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    // scale: largest |B| in the trail, at least 1 mT
    let scale = 1;
    for (const [x, y, z] of this.trail) scale = Math.max(scale, Math.hypot(x, y, z));
    scale *= 1.1;

    // XY reference circle
    ctx.beginPath();
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * 2 * Math.PI;
      const [px, py] = P(Math.cos(a), Math.sin(a), 0);
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.strokeStyle = t.grid;
    ctx.lineWidth = 1;
    ctx.stroke();

    // axes, coloured like their Bx / By / Bz series; labels in text ink
    const O = P(0, 0, 0);
    const axes: [string, [number, number, number], string][] = [
      ['X', [1, 0, 0], t.s[0]],
      ['Y', [0, 1, 0], t.s[1]],
      ['Z', [0, 0, 1], t.s[2]],
    ];
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = t.text2;
    for (const [name, [x, y, z], color] of axes) {
      line(P(-x, -y, -z), P(x, y, z), color, 2);
      const [lx, ly] = P(x * 1.12, y * 1.12, z * 1.12);
      ctx.fillText(name, lx - 4, ly + 4);
    }

    // trail (fading)
    const n = this.trail.length;
    for (let i = 1; i < n; i++) {
      const a = this.trail[i - 1], b = this.trail[i];
      ctx.globalAlpha = (i / n) * 0.6;
      line(P(a[0] / scale, a[1] / scale, a[2] / scale), P(b[0] / scale, b[1] / scale, b[2] / scale), t.text2, 1.5);
    }
    ctx.globalAlpha = 1;

    if (n) {
      const [x, y, z] = this.trail[n - 1];
      const tip = P(x / scale, y / scale, z / scale);
      const shadow = P(x / scale, y / scale, 0);
      line(O, shadow, t.text2, 1, [4, 4]);
      line(shadow, tip, t.text2, 1, [4, 4]);
      line(O, tip, t.text, 3);
      // arrow head
      const ang = Math.atan2(tip[1] - O[1], tip[0] - O[0]);
      ctx.beginPath();
      ctx.fillStyle = t.text;
      ctx.moveTo(...tip);
      ctx.lineTo(tip[0] - 12 * Math.cos(ang - 0.4), tip[1] - 12 * Math.sin(ang - 0.4));
      ctx.lineTo(tip[0] - 12 * Math.cos(ang + 0.4), tip[1] - 12 * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fill();
    }

    ctx.fillStyle = t.text2;
    ctx.fillText(`scale: circle = ${scale.toFixed(1)} mT · drag to rotate`, 8, h - 8);
  }
}
