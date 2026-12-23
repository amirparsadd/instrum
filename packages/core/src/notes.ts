/** Note name and pitch conversions. */

const LETTER_SEMITONES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/**
 * Convert a MIDI number or a note name (C4, F#3, Bb2, C-1) to a MIDI number.
 * C4 = 60, A4 = 69.
 */
export function noteToMidi(note: number | string): number {
  if (typeof note === 'number') {
    if (!Number.isFinite(note)) throw new Error(`Invalid note number: ${note}`);
    return note;
  }
  const match = /^([A-Ga-g])([#b♯♭]*)(-?\d+)$/.exec(note.trim());
  if (!match) {
    throw new Error(`Invalid note "${note}". Use a MIDI number or a name like C4, F#3 or Bb2.`);
  }
  const letter = match[1]!.toUpperCase();
  let semitone = LETTER_SEMITONES[letter]!;
  for (const ch of match[2]!) {
    semitone += ch === '#' || ch === '♯' ? 1 : -1;
  }
  const octave = parseInt(match[3]!, 10);
  return 12 * (octave + 1) + semitone;
}

/** Format a MIDI note number as a note name using sharps (60 → "C4"). */
export function midiToNoteName(midi: number): string {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const name = NOTE_NAMES[((rounded % 12) + 12) % 12]!;
  return `${name}${octave}`;
}

export { midiToFreq, mtof, freqToMidi } from './dsp/math';
