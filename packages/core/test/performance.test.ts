import { expect, it } from 'vitest';
import { assignStrings, auditionStart, inRegister, phraseTrack } from '../src/performance';
import type { InstrumentDefinition, Track } from '../src/types';

it('keeps low and high instruments in distinct registers', () => {
  expect(auditionStart('contrabass')).toBeLessThan(auditionStart('violin'));
  expect(auditionStart('timpani') + 24).toBeLessThanOrEqual(62);
  expect(inRegister('tuba', 79)).toBe(55);
  expect(inRegister('violin', 48)).toBe(60);
  expect(inRegister('custom', 42)).toBe(42);
});

it('uses physically separate strings for simultaneous attacks and preserves overrides', () => {
  const events = [64, 65, 57, 51].map((note, i) => ({
    note,
    startSec: 0,
    gate: 1,
    velocity: 1,
    gain: 1,
    articulation: 'natural',
    params: { string: i === 3 ? 6 : 0, fret: i === 3 ? 11 : 0 },
    explicitFret: i === 3,
  }));
  assignStrings(events);
  expect(new Set(events.map((e) => e.params.string)).size).toBe(4);
  expect(events[3].params).toEqual({ string: 6, fret: 11 });
  for (const e of events) expect([64, 59, 55, 50, 45, 40][e.params.string - 1] + e.params.fret).toBe(e.note);
});

it('matches swung onsets inside a phrase and preserves rests', () => {
  const track: Track = {
    instrument: 'cello',
    events: [0, 1.04, 3].map((at) => ({ at, note: 60, duration: 0.9 })),
  };
  const def = { family: 'strings', articulations: [{ id: 'legato' }] } as InstrumentDefinition;
  phraseTrack(track, def, 100, true);
  expect(track.events[0].duration).toBe(1.04);
  expect(track.events[1].articulation).toBe('legato');
  expect(track.events[2].articulation).toBeUndefined();
  expect(track.events[1].duration).toBe(0.9);
});
