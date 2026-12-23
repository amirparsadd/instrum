import { clamp, TAU } from './math';

export type BiquadType =
  | 'lowpass'
  | 'highpass'
  | 'bandpass'
  | 'notch'
  | 'peak'
  | 'lowshelf'
  | 'highshelf'
  | 'allpass';

/**
 * RBJ cookbook biquad. Fixed-coefficient filter for EQ, tone shaping and
 * per-voice filtering where cutoff does not need per-sample modulation.
 *
 * ```ts
 * const f = new Biquad(sr, 'lowpass', 1200, 0.8);
 * const y = f.process(x);
 * ```
 */
export class Biquad {
  readonly sampleRate: number;
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private s1 = 0;
  private s2 = 0;

  constructor(sampleRate: number, type?: BiquadType, freq?: number, q = 0.707, gainDb = 0) {
    this.sampleRate = sampleRate;
    if (type !== undefined && freq !== undefined) this.set(type, freq, q, gainDb);
  }

  /**
   * Configure the filter. `q` is resonance (quality factor). For `peak`,
   * `lowshelf` and `highshelf`, `gainDb` is the boost/cut in dB.
   */
  set(type: BiquadType, freq: number, q = 0.707, gainDb = 0): this {
    const sr = this.sampleRate;
    const f = clamp(freq, 10, sr * 0.49);
    const w0 = (TAU * f) / sr;
    const cos = Math.cos(w0);
    const sin = Math.sin(w0);
    const qq = Math.max(q, 0.05);
    const alpha = sin / (2 * qq);
    const A = Math.pow(10, gainDb / 40);

    let b0 = 1;
    let b1 = 0;
    let b2 = 0;
    let a0 = 1;
    let a1 = 0;
    let a2 = 0;

    switch (type) {
      case 'lowpass':
        b0 = (1 - cos) / 2;
        b1 = 1 - cos;
        b2 = (1 - cos) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'highpass':
        b0 = (1 + cos) / 2;
        b1 = -(1 + cos);
        b2 = (1 + cos) / 2;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'bandpass':
        // Constant 0 dB peak gain.
        b0 = alpha;
        b1 = 0;
        b2 = -alpha;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'notch':
        b0 = 1;
        b1 = -2 * cos;
        b2 = 1;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'allpass':
        b0 = 1 - alpha;
        b1 = -2 * cos;
        b2 = 1 + alpha;
        a0 = 1 + alpha;
        a1 = -2 * cos;
        a2 = 1 - alpha;
        break;
      case 'peak':
        b0 = 1 + alpha * A;
        b1 = -2 * cos;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cos;
        a2 = 1 - alpha / A;
        break;
      case 'lowshelf': {
        const alphaS = (sin / 2) * Math.SQRT2;
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alphaS;
        b0 = A * (A + 1 - (A - 1) * cos + twoSqrtAAlpha);
        b1 = 2 * A * (A - 1 - (A + 1) * cos);
        b2 = A * (A + 1 - (A - 1) * cos - twoSqrtAAlpha);
        a0 = A + 1 + (A - 1) * cos + twoSqrtAAlpha;
        a1 = -2 * (A - 1 + (A + 1) * cos);
        a2 = A + 1 + (A - 1) * cos - twoSqrtAAlpha;
        break;
      }
      case 'highshelf': {
        const alphaS = (sin / 2) * Math.SQRT2;
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alphaS;
        b0 = A * (A + 1 + (A - 1) * cos + twoSqrtAAlpha);
        b1 = -2 * A * (A - 1 + (A + 1) * cos);
        b2 = A * (A + 1 + (A - 1) * cos - twoSqrtAAlpha);
        a0 = A + 1 - (A - 1) * cos + twoSqrtAAlpha;
        a1 = 2 * (A - 1 - (A + 1) * cos);
        a2 = A + 1 - (A - 1) * cos - twoSqrtAAlpha;
        break;
      }
    }

    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    return this;
  }

  /** Process one sample (transposed direct form II). */
  process(x: number): number {
    const y = this.b0 * x + this.s1;
    this.s1 = this.b1 * x - this.a1 * y + this.s2;
    this.s2 = this.b2 * x - this.a2 * y;
    return y;
  }

  reset(): void {
    this.s1 = 0;
    this.s2 = 0;
  }
}

export type SVFMode = 'lp' | 'bp' | 'hp' | 'notch';

/**
 * Zero-delay-feedback state variable filter with cheap per-sample cutoff
 * modulation. Good for filter sweeps, envelopes on cutoff and key tracking.
 *
 * ```ts
 * const f = new SVF(sr, 'lp');
 * for (...) y = f.process(x, cutoffHz, 2.0);
 * ```
 */
export class SVF {
  readonly sampleRate: number;
  mode: SVFMode;
  private ic1 = 0;
  private ic2 = 0;
  private lastCutoff = 1000;
  private lastQ = 0.707;

  constructor(sampleRate: number, mode: SVFMode = 'lp') {
    this.sampleRate = sampleRate;
    this.mode = mode;
  }

  process(x: number, cutoff?: number, q?: number): number {
    if (cutoff !== undefined) this.lastCutoff = cutoff;
    if (q !== undefined) this.lastQ = q;
    const f = clamp(this.lastCutoff, 10, this.sampleRate * 0.45);
    const k = 1 / Math.max(this.lastQ, 0.05);
    const g = Math.tan((Math.PI * f) / this.sampleRate);
    const a1 = 1 / (1 + g * (g + k));
    const a2 = g * a1;
    const a3 = g * a2;
    const v3 = x - this.ic2;
    const v1 = a1 * this.ic1 + a2 * v3;
    const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    switch (this.mode) {
      case 'lp':
        return v2;
      case 'bp':
        return v1;
      case 'hp':
        return x - k * v1 - v2;
      case 'notch':
        return x - k * v1;
    }
  }

  reset(): void {
    this.ic1 = 0;
    this.ic2 = 0;
  }
}

/** Simple one-pole low-pass filter (−6 dB/oct). */
export class OnePole {
  readonly sampleRate: number;
  private a = 0;
  private z = 0;

  constructor(sampleRate: number, cutoff = 1000) {
    this.sampleRate = sampleRate;
    this.setCutoff(cutoff);
  }

  setCutoff(cutoff: number): this {
    const f = clamp(cutoff, 1, this.sampleRate * 0.49);
    this.a = Math.exp((-TAU * f) / this.sampleRate);
    return this;
  }

  /** Low-pass output. */
  process(x: number): number {
    this.z = x * (1 - this.a) + this.z * this.a;
    return this.z;
  }

  /** High-pass output for the same internal state. */
  processHighpass(x: number): number {
    this.z = x * (1 - this.a) + this.z * this.a;
    return x - this.z;
  }

  reset(): void {
    this.z = 0;
  }
}

/** Removes DC offset from a signal. */
export class DCBlocker {
  private x1 = 0;
  private y1 = 0;
  private readonly r: number;

  constructor(r = 0.995) {
    this.r = r;
  }

  process(x: number): number {
    const y = x - this.x1 + this.r * this.y1;
    this.x1 = x;
    this.y1 = y;
    return y;
  }

  reset(): void {
    this.x1 = 0;
    this.y1 = 0;
  }
}
