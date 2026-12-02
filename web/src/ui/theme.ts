/** Reads the chart colour roles defined as CSS custom properties in style.css. */
export interface Theme {
  surface: string;
  text: string;
  text2: string;
  grid: string;
  s: string[]; // categorical slots 1..8, fixed order
}

export function readTheme(): Theme {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n).trim();
  return {
    surface: v('--surface-1'),
    text: v('--text-primary'),
    text2: v('--text-secondary'),
    grid: v('--grid'),
    s: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => v(`--series-${i}`)),
  };
}

/** Calls `fn` when the OS light/dark preference flips. */
export function onThemeChange(fn: () => void): void {
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', fn);
}
