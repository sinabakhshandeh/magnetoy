/** One sensor reading as sent by the firmware (field in mT, temperature in °C). */
export interface Sample {
  t: number; // device time, ms
  bx: number;
  by: number;
  bz: number;
  temp: number;
}

export type Parsed =
  | { kind: 'sample'; s: Sample }
  | { kind: 'meta'; text: string }
  | { kind: 'error'; text: string }
  | null;

export function parseLine(line: string): Parsed {
  const l = line.trim();
  if (!l) return null;
  if (l[0] === '#') return { kind: 'meta', text: l.slice(1).trim() };
  if (l[0] === '!') return { kind: 'error', text: l.slice(1).trim() };
  const p = l.split(',');
  if (p.length < 5) return null;
  const t = +p[0], bx = +p[1], by = +p[2], bz = +p[3], temp = +p[4];
  if (![t, bx, by, bz, temp].every(Number.isFinite)) return null;
  return { kind: 'sample', s: { t, bx, by, bz, temp } };
}
