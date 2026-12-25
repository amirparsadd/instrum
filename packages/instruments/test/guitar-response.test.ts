import { describe, expect, it } from 'vitest';
import { renderComposition } from '@instrum-music/core';
import '../src/index';

describe('acoustic string response', () => {
  for (const instrument of ['guitar-nylon', 'guitar-acoustic']) {
    it(instrument + ' sheds high partials and retains the fundamental', () => {
      const sr = 24000;
      const { left } = renderComposition(
        {
          instrument,
          environment: 'dry',
          events: [{ note: 64, durationSec: 1.6, velocity: 0.73, params: { string: 1 } }],
        },
        { sampleRate: sr }
      );
      function brightness(start: number) {
        let e = 0,
          high = 0;
        for (let i = start; i < start + sr * 0.12; i++) {
          e += left[i] ** 2;
          high += (left[i + 1] - left[i]) ** 2;
        }
        expect(e).toBeGreaterThan(0.1);
        return high / e;
      }
      expect(brightness(0)).toBeGreaterThan(brightness(sr) * 1.3);
    });
  }
});
