import { describe, expect, it } from 'vitest';
import { renderComposition, type VoiceContext } from '@instrum-music/core';
import { connection } from '../src/air-column';
import '../src/index';

describe('sustained instrument transitions', () => {
  it('carries pressure through a slur but resets on detached or independent notes', () => {
    const gesture = (gap: number, articulation = 'legato') => connection({
      note: 64, articulation: 'legato', previousNote: { note: 62, gap, velocity: .81, articulation, params: {} },
    } as VoiceContext);
    expect(gesture(0)).toBeCloseTo(.9);
    expect(gesture(.02)).toBeLessThan(gesture(0));
    expect(gesture(.1)).toBe(0);
    expect(gesture(-.2)).toBe(0);
    expect(gesture(0, 'spiccato')).toBe(0);
  });

  it('builds upper partials as the bow grips', () => {
    const sr = 24000;
    const { left } = renderComposition({
      instrument: 'violin', environment: 'dry',
      events: [{ note: 62, durationSec: 1, velocity: .75, params: { vibratoDepth: 0 } }],
    }, { sampleRate: sr });
    const brightness = (start: number) => {
      let high = 0, power = 0;
      for (let i = start; i < start + sr * .055; i++) {
        high += (left[i]! - left[i - 1]!) ** 2;
        power += left[i]! ** 2;
      }
      return high / power;
    };
    expect(brightness(sr * .4)).toBeGreaterThan(brightness(sr * .01));
  });
});
