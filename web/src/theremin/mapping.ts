/**
 * Field → music mapping for the magnetic theremin.
 *
 * Pitch comes from |B|. A magnet's field falls off roughly as 1/r³, so log|B| is close to linear in
 * log(distance): mapping log|B| onto a log-frequency (semitone) axis makes equal hand movements feel
 * like roughly equal musical steps.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** Scale degrees in semitones above the key. `null` = no snapping (continuous glide). */
export const SCALES: Record<string, number[] | null> = {
  Glide: null,
  Chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Pentatonic: [0, 2, 4, 7, 9],
  Blues: [0, 3, 5, 6, 7, 10],
};

export const midiToFreq = (m: number) => 440 * 2 ** ((m - 69) / 12);
export const freqToMidi = (f: number) => 69 + 12 * Math.log2(f / 440);

/** "A4 +12¢" style name for a (fractional) MIDI note. */
export function noteName(midi: number): { name: string; cents: number } {
  const n = Math.round(midi);
  const cents = Math.round((midi - n) * 100);
  return { name: `${NOTE_NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`, cents };
}

export interface PitchSettings {
  bMin: number;       // mT: below this the theremin is silent (magnet "away")
  bMax: number;       // mT: field at the closest playing distance -> top of the range
  lowMidi: number;    // MIDI note at bMin
  octaves: number;    // range above lowMidi
  invert: boolean;    // true: closer = lower
  scale: number[] | null;
  key: number;        // 0 = C … 11 = B
}

/** Position of |B| in the playing range, 0..1 (log scale), or null when below the gate. */
export function fieldToPosition(mag: number, s: PitchSettings): number | null {
  if (mag < s.bMin) return null;
  const lo = Math.log(s.bMin), hi = Math.log(Math.max(s.bMax, s.bMin * 1.01));
  const p = Math.min(1, Math.max(0, (Math.log(mag) - lo) / (hi - lo)));
  return s.invert ? 1 - p : p;
}

/**
 * Snaps continuous MIDI pitch to the scale, with hysteresis: the current note is kept until the
 * hand moves clearly closer to another one, so sensor noise doesn't make the note flicker.
 */
export class Snapper {
  private current: number | null = null;

  reset(): void {
    this.current = null;
  }

  snap(midi: number, scale: number[] | null, key: number): number {
    if (!scale) return midi;
    const nearest = nearestInScale(midi, scale, key);
    if (this.current === null || Math.abs(midi - this.current) > Math.abs(midi - nearest) + 0.35) {
      this.current = nearest;
    }
    return this.current;
  }
}

function nearestInScale(midi: number, scale: number[], key: number): number {
  const base = Math.floor(midi) - 12;
  let best = Math.round(midi), bestD = Infinity;
  for (let m = base; m <= base + 24; m++) {
    if (!scale.includes((((m - key) % 12) + 12) % 12)) continue;
    const d = Math.abs(m - midi);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return best;
}

/** MIDI notes of the scale between lo and hi (for drawing guide lines). */
export function scaleNotes(lo: number, hi: number, scale: number[] | null, key: number): number[] {
  const out: number[] = [];
  for (let m = Math.ceil(lo); m <= Math.floor(hi); m++) {
    if (!scale || scale.includes((((m - key) % 12) + 12) % 12)) out.push(m);
  }
  return out;
}
