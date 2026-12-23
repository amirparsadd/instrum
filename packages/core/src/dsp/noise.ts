import type { Rng } from '../types';

export type NoiseColor = 'white' | 'pink' | 'brown';

/**
 * Stateful noise generator. `next()` returns values roughly in [-1, 1].
 * Uses the supplied deterministic RNG.
 */
export class Noise {
  private readonly rng: Rng;
  private readonly kind: NoiseColor;
  private b0 = 0;
  private b1 = 0;
  private b2 = 0;
  private brown = 0;

  constructor(kind: NoiseColor = 'white', rng: Rng = Math.random as Rng) {
    this.kind = kind;
    this.rng = rng;
  }

  next(): number {
    const white = this.rng() * 2 - 1;
    switch (this.kind) {
      case 'white':
        return white;
      case 'pink': {
        this.b0 = 0.99765 * this.b0 + white * 0.099046;
        this.b1 = 0.963 * this.b1 + white * 0.2965164;
        this.b2 = 0.57 * this.b2 + white * 1.0526913;
        return (this.b0 + this.b1 + this.b2 + white * 0.1848) * 0.32;
      }
      case 'brown': {
        this.brown = (this.brown + 0.02 * white) / 1.02;
        return this.brown * 9;
      }
    }
  }
}

/** Convenience: sample `count` values of colored noise into a new array. */
export function noiseBuffer(kind: NoiseColor, count: number, rng: Rng): Float32Array {
  const noise = new Noise(kind, rng);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = noise.next();
  return out;
}
