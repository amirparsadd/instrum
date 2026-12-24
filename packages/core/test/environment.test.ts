import { describe, expect, it } from 'vitest';
import { applyEnvironment, getEnvironment } from '../src/index';

function tone(frames = 2000, sr = 16000) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = 0.4 * Math.sin((2 * Math.PI * 220 * i) / sr) * Math.min(1, i / 200);
    right[i] = left[i]! * 0.8;
  }
  return { left, right };
}

describe('applyEnvironment', () => {
  it('returns an unchanged copy for dry / missing environments', () => {
    const input = tone();
    for (const env of [undefined, null, 'dry', 'none'] as const) {
      const out = applyEnvironment(input, env, { sampleRate: 16000 });
      expect(out.left).toEqual(input.left);
      expect(out.right).toEqual(input.right);
      expect(out.left).not.toBe(input.left);
      expect(out.tailSeconds).toBe(0);
    }
  });

  it('appends the environment tail and processes the whole buffer deterministically', () => {
    const input = tone();
    const def = getEnvironment('hall');
    const a = applyEnvironment(input, 'hall', { sampleRate: 16000, seed: 3 });
    const b = applyEnvironment(input, 'hall', { sampleRate: 16000, seed: 3 });
    expect(a.left.length).toBe(input.left.length + Math.ceil(def.tail * 16000));
    expect(a.left).toEqual(b.left);
    expect(a.tailSeconds).toBe(def.tail);
    // the dry input is left untouched
    expect(input.left.length).toBe(2000);
    // the wet signal differs from the dry one and rings past the input
    let diff = 0;
    for (let i = 0; i < 2000; i++) diff += Math.abs(a.left[i]! - input.left[i]!);
    expect(diff).toBeGreaterThan(1);
    let tailEnergy = 0;
    for (let i = 2000; i < a.left.length; i++) tailEnergy += a.left[i]! ** 2;
    expect(tailEnergy).toBeGreaterThan(0);
    expect(a.left.every(Number.isFinite)).toBe(true);
  });

  it('accepts an environment object with parameters and validates bad references', () => {
    const input = tone();
    const wet = applyEnvironment(input, { id: 'room', params: { mix: 0.2 } }, { sampleRate: 16000 });
    const dry = applyEnvironment(input, { id: 'room', params: { mix: 0.9 } }, { sampleRate: 16000 });
    expect(wet.left).not.toEqual(dry.left);
    expect(() => applyEnvironment(input, { id: 'nope' }, { sampleRate: 16000 })).toThrow();
    expect(() => applyEnvironment(input, { id: 'room', params: { bogus: 1 } }, { sampleRate: 16000 })).toThrow(/bogus/);
  });
});
