import type { Rng } from '../types';
import { hashSeed } from './math';

/**
 * Create a deterministic RNG (xmur3 seed hash + mulberry32) with helper methods.
 * The returned function yields floats in [0, 1).
 */
export function createRng(seed: number | string = 1): Rng {
  let state = hashSeed(seed);
  // Decorrelate sequential seeds such as 1, 2, 3.
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
  state = (state ^ (state >>> 16)) >>> 0;

  const next = (() => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Rng;

  next.range = (min: number, max: number) => min + (max - min) * next();
  next.int = (min: number, max: number) => Math.floor(next.range(min, max + 1));
  next.pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) throw new Error('Rng.pick: cannot pick from an empty array');
    return items[Math.floor(next() * items.length)] as T;
  };
  next.sign = () => (next() < 0.5 ? -1 : 1);
  next.fork = () =>
    createRng(`${Math.floor(next() * 0x100000000)}:${Math.floor(next() * 0x100000000)}`);
  next.gaussian = () => {
    // Box–Muller transform.
    const u = Math.max(next(), 1e-12);
    const v = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  return next;
}
