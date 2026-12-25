import { it, expect } from 'vitest';
import { renderComposition, analyzeReference, type NoteEvent } from '@instrum-music/core';
import '../src/index';
function play(event: Partial<NoteEvent>) {
  return renderComposition(
    { instrument: 'electric-string', events: [{ note: 45, durationSec: 1, ...event }] },
    { sampleRate: 16000, normalize: false },
  ).left;
}
it('moves one string through three contacts and an automated bend', () => {
  const samples = play({
    frets: [
      { time: 0.15, technique: 'slide', semitones: 12 },
      { time: 0.4, technique: 'pull', semitones: 0 },
      { time: 0.6, technique: 'hammer', semitones: 7 },
    ],
    automation: {
      pitch: [
        [0, 0],
        [0.75, 0],
        [0.85, 5],
      ],
    },
  });
  const { frames } = analyzeReference(samples, 16000);
  for (const [index, hz] of [
    [3, 110],
    [14, 220],
    [24, 110],
    [34, 165],
    [45, 220],
  ])
    expect(Math.abs((frames[index].hz ?? 0) - hz)).toBeLessThan(1);
});
it('applies partial envelopes, parameter changes, and gain automation', () => {
  const a = play({
    harmonics: [
      {
        level: 1,
        decay: 0,
        envelope: [
          [0, 1],
          [0.3, 0],
        ],
      },
    ],
    params: { pick: 0 },
  });
  expect(a[5100]).toBe(0);
  const b = play({
    automation: {
      gain: [
        [0, 1],
        [0.6, 0],
      ],
      params: {
        brightness: [
          [0, 0],
          [0.4, 1],
        ],
      },
    },
  });
  expect(b[9900]).toBe(0);
  expect(b[900]).not.toBe(play({})[900]);
  expect(() => play({ frets: [{ time: 2, semitones: 4, technique: 'slide' }] })).toThrow();
});
