import { describe, expect, it } from 'vitest';
import { getInstrument } from '@instrum-music/core';
import '@instrum-music/instruments';
import {
  GM_DRUM_808,
  GM_DRUM_KIT,
  GM_DRUM_KITS,
  GM_INSTRUMENTS,
  GM_PROGRAM_NAMES,
  gmDrumArticulation,
  gmInstrument,
  gmProgramName,
} from '../src/index';

describe('General MIDI mapping', () => {
  it('covers all 128 programs and every name is present', () => {
    expect(GM_PROGRAM_NAMES).toHaveLength(128);
    expect(GM_INSTRUMENTS).toHaveLength(128);
    expect(GM_PROGRAM_NAMES.every((name) => name.trim().length > 0)).toBe(true);
    expect(GM_PROGRAM_NAMES[0]).toBe('Acoustic Grand Piano');
    expect(GM_PROGRAM_NAMES[127]).toBe('Gunshot');
    expect(gmProgramName(0)).toBe('Acoustic Grand Piano');
    expect(gmProgramName(999)).toBe('Program 1000');
  });

  it('maps every GM program to a real Instrum instrument and articulation', () => {
    for (let program = 0; program < GM_INSTRUMENTS.length; program++) {
      const mapping = GM_INSTRUMENTS[program]!;
      const def = getInstrument(mapping.instrument);
      expect(def, `program ${program} (${GM_PROGRAM_NAMES[program]})`).toBeDefined();
      if (mapping.articulation) {
        expect(
          def.articulations.some((a) => a.id === mapping.articulation),
          `program ${program} (${GM_PROGRAM_NAMES[program]}): ${mapping.instrument} has no articulation "${mapping.articulation}"`,
        ).toBe(true);
      }
    }
  });

  it('maps GM drum notes to real articulations on each drum kit', () => {
    expect(GM_DRUM_KITS).toEqual(['drum-kit', 'drum-808']);
    for (const [kit, table] of [
      ['drum-kit', GM_DRUM_KIT],
      ['drum-808', GM_DRUM_808],
    ] as const) {
      const def = getInstrument(kit);
      const valid = new Set(def.articulations.map((a) => a.id));
      for (const [note, articulation] of Object.entries(table)) {
        expect(valid.has(articulation), `${kit} note ${note} → ${articulation}`).toBe(true);
      }
    }
    expect(gmDrumArticulation(36, 'drum-kit')).toBe('kick');
    expect(gmDrumArticulation(38, 'drum-kit')).toBe('snare');
    expect(gmDrumArticulation(42, 'drum-kit')).toBe('closed-hat');
    expect(gmDrumArticulation(46, 'drum-kit')).toBe('open-hat');
    expect(gmDrumArticulation(42, 'drum-808')).toBe('closed-hat');
    expect(gmDrumArticulation(46, 'drum-808')).toBe('open-hat');
    // Unknown kit notes fall back safely, custom kits use the generic table.
    expect(gmDrumArticulation(120, 'drum-kit')).toBe('snare');
    expect(gmDrumArticulation(36, 'my-own-kit')).toBe('kick');
  });

  it('resolves out-of-range programs to the default mapping', () => {
    expect(gmInstrument(-1)).toEqual({ instrument: 'piano-grand' });
    expect(gmInstrument(500)).toEqual({ instrument: 'piano-grand' });
    expect(gmInstrument(Number.NaN)).toEqual({ instrument: 'piano-grand' });
    expect(gmInstrument(40)).toEqual({ instrument: 'violin' });
  });
});
