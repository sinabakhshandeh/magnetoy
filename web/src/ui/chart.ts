import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { Theme } from './theme';

export interface SeriesDef {
  label: string;
  color: string;
  unit: string;
  /** Draw as dots instead of a line (for wrapped quantities like azimuth). */
  dots?: boolean;
}

const PLOT_HEIGHT = 260;

/** Thin wrapper around uPlot: one y-axis, fixed series colours, crosshair + live legend values. */
export class LiveChart {
  private plot?: uPlot;
  private ro: ResizeObserver;

  constructor(
    private readonly el: HTMLElement,
    private readonly yLabel: string,
    private series: SeriesDef[],
    private theme: Theme,
    private readonly yRange?: [number, number],
  ) {
    this.build();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);
  }

  setTheme(theme: Theme, series: SeriesDef[]): void {
    this.theme = theme;
    this.series = series;
    const data = this.plot?.data;
    this.plot?.destroy();
    this.build();
    if (data) this.plot!.setData(data as uPlot.AlignedData);
  }

  setData(x: ArrayLike<number>, ys: ArrayLike<number | null>[]): void {
    this.plot?.setData([x as number[], ...(ys as (number | null)[][])]);
  }

  private size() {
    return { width: Math.max(200, this.el.clientWidth), height: PLOT_HEIGHT };
  }

  private resize(): void {
    this.plot?.setSize(this.size());
  }

  private build(): void {
    const t = this.theme;
    const axis: uPlot.Axis = {
      stroke: t.text2,
      grid: { stroke: t.grid, width: 1 },
      ticks: { stroke: t.grid, width: 1 },
      font: '12px system-ui, sans-serif',
    };
    const opts: uPlot.Options = {
      ...this.size(),
      pxAlign: 0,
      cursor: { drag: { x: false, y: false }, points: { size: 8 } },
      legend: { live: true },
      scales: {
        x: { time: false },
        y: this.yRange ? { range: this.yRange } : { auto: true },
      },
      axes: [
        { ...axis, label: 'time (s)', labelFont: '12px system-ui, sans-serif' },
        { ...axis, label: this.yLabel, labelFont: '12px system-ui, sans-serif', size: 56 },
      ],
      series: [
        { label: 't', value: (_u, v) => (v == null ? '–' : v.toFixed(2) + ' s') },
        ...this.series.map((s) => ({
          label: s.label,
          stroke: s.color,
          width: 2,
          ...(s.dots ? { paths: () => null, points: { show: true, size: 3, width: 0, fill: s.color } } : {}),
          value: (_u: uPlot, v: number | null) => (v == null ? '–' : `${v.toFixed(2)} ${s.unit}`),
        })),
      ],
    };
    this.plot = new uPlot(opts, [[], ...this.series.map(() => [])], this.el);
  }
}
