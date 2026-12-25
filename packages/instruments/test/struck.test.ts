import { describe, expect, it } from 'vitest';
import { createRng, renderComposition } from '@instrum-music/core';
import '../src/index';
import { impact } from '../src/percussion/impact';

describe('struck resonators', () => {
  it('shortens contact with velocity and reduces speed on a quick restrike of the same key', () => {
    const strike = (velocity: number, note = 60, gap = 2) =>
      impact(
        {
          note: 60,
          velocity,
          rng: createRng(1),
          previousNote: { note, gap, velocity: 0.92, articulation: 'natural', params: {} },
        },
        261.63,
        0.5,
        0.76
      );
    const soft = strike(0.2);
    const hard = strike(0.9);
    expect(soft.duration).toBeGreaterThan(hard.duration);
    expect(soft.weight(1600)).toBeLessThan(hard.weight(1600));
    expect(strike(0.9, 60, 0.01).duration).toBeGreaterThan(hard.duration);
    expect(strike(0.9, 61, 0.01).duration).toBeCloseTo(hard.duration, 10);
  });

  it('damps middle piano strings at key release, with a longer pedal decay', () => {
    const sampleRate = 24000;
    const tail = (articulation: string) => {
      const { left } = renderComposition(
        {
          instrument: 'piano-grand',
          environment: 'dry',
          events: [{ note: 60, velocity: 0.65, articulation, durationSec: 0.16 }],
        },
        { sampleRate, normalize: false }
      );
      return left.slice(sampleRate * 0.55, sampleRate * 0.75).reduce((sum, x) => sum + x * x, 0);
    };
    expect(tail('pedal')).toBeGreaterThan(tail('natural') * 20);
  });
});
