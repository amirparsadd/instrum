import { expect, it } from 'vitest';
import { sharedStrings, pianoBoard } from '../src/resonance';

it('passes energy across the gate without leaking into the opposite channel', () => {
  for (const model of [sharedStrings, pianoBoard]) {
    const left = new Float32Array(12000);
    const right = new Float32Array(left.length);
    for (let i = 0; i < 1200; i++) left[i] = Math.sin((i * 2 * Math.PI * 110) / 24000);
    model({ left, right }, 24000, 440, [
      { note: 45, startSec: 0, gate: 0.25, articulation: 'pedal', params: {}, velocity: 1, gain: 1 },
    ]);
    expect(right.every((x) => x === 0)).toBe(true);
    const power = (at: number) => left.slice(at, at + 1000).reduce((s, x) => s + x * x, 0);
    expect(power(1300)).toBeGreaterThan(0.001);
    expect(power(10000)).toBeLessThan(power(1300) * 0.05);
  }
});
