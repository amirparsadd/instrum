import { clamp } from './math';

/**
 * Circular delay line with fractional read.
 *
 * Order of operations for a feedback comb:
 * ```ts
 * const y = line.read(delaySamples); // earlier output
 * line.write(input + y * feedback);  // current input
 * ```
 * `read(d)` returns the sample written `d` writes ago (d >= 1, fractional
 * delays are linearly interpolated).
 */
export class DelayLine {
  readonly sampleRate: number;
  readonly maxSamples: number;
  private readonly buffer: Float32Array;
  private writeIndex = 0;

  constructor(maxSeconds: number, sampleRate: number) {
    this.sampleRate = sampleRate;
    this.maxSamples = Math.max(2, Math.ceil(maxSeconds * sampleRate) + 2);
    this.buffer = new Float32Array(this.maxSamples);
  }

  write(x: number): void {
    this.buffer[this.writeIndex] = x;
    this.writeIndex++;
    if (this.writeIndex >= this.maxSamples) this.writeIndex = 0;
  }

  /** Read `delaySamples` back from the write head (1 = one sample ago). */
  read(delaySamples: number): number {
    const len = this.maxSamples;
    const d = clamp(delaySamples, 1, len - 2);
    const whole = Math.floor(d);
    const frac = d - whole;
    let i0 = this.writeIndex - whole;
    if (i0 < 0) i0 += len;
    let i1 = i0 - 1;
    if (i1 < 0) i1 += len;
    const a = this.buffer[i0]!;
    const b = this.buffer[i1]!;
    return a + (b - a) * frac;
  }

  readSeconds(seconds: number): number {
    return this.read(seconds * this.sampleRate);
  }

  /** Read the delayed sample, then write `x`. Returns the delayed sample. */
  tick(x: number, delaySamples: number): number {
    const y = this.read(delaySamples);
    this.write(x);
    return y;
  }

  clear(): void {
    this.buffer.fill(0);
    this.writeIndex = 0;
  }
}

/** Feedback comb filter with a one-pole low-pass in the loop. */
export class CombFilter {
  private readonly line: DelayLine;
  private readonly delaySamples: number;
  private lp = 0;
  readonly damping: number;
  readonly feedback: number;

  constructor(sampleRate: number, delaySeconds: number, feedback = 0.5, damping = 0.3) {
    this.line = new DelayLine(delaySeconds + 0.05, sampleRate);
    this.delaySamples = Math.max(1, delaySeconds * sampleRate);
    this.feedback = clamp(feedback, 0, 0.999);
    this.damping = clamp(damping, 0, 0.99);
  }

  process(x: number): number {
    const delayed = this.line.read(this.delaySamples);
    this.lp = delayed * (1 - this.damping) + this.lp * this.damping;
    this.line.write(x + this.lp * this.feedback);
    return this.lp;
  }
}
