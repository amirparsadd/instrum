import { TAU } from './math';

/**
 * Band-limited oscillator helpers.
 *
 * All functions take a normalized `phase` in [0, 1) and (for the band-limited
 * shapes) the phase increment `dt = frequency / sampleRate`.
 */

export function wrapPhase(phase: number): number {
  return phase - Math.floor(phase);
}

export function oscSine(phase: number): number {
  return Math.sin(TAU * phase);
}

/** PolyBLEP residual for a discontinuity at phase 0. */
export function polyBlep(t: number, dt: number): number {
  const d = Math.min(Math.abs(dt), 0.5);
  if (d <= 0) return 0;
  if (t < d) {
    const x = t / d;
    return x + x - x * x - 1;
  }
  if (t > 1 - d) {
    const x = (t - 1) / d;
    return x * x + x + x + 1;
  }
  return 0;
}

/** Band-limited sawtooth in [-1, 1] (polyBLEP). */
export function oscSaw(phase: number, phaseInc: number): number {
  return 2 * phase - 1 - polyBlep(phase, phaseInc);
}

/**
 * Band-limited pulse wave with zero DC offset. A 50% pulse (±1) is a square
 * wave; narrower pulses swing above +1 and are not peak-limited.
 * `pulseWidth` in (0, 1).
 */
export function oscPulse(phase: number, phaseInc: number, pulseWidth = 0.5): number {
  const w = Math.min(Math.max(pulseWidth, 0.02), 0.98);
  const naive = phase < w ? 1 : -1;
  const shifted = wrapPhase(phase - w);
  const dc = 2 * w - 1;
  return naive + polyBlep(phase, phaseInc) - polyBlep(shifted, phaseInc) - dc;
}

/** Alias for a 50% pulse (band-limited square wave). */
export function oscSquare(phase: number, phaseInc: number): number {
  return oscPulse(phase, phaseInc, 0.5);
}

/** Naive triangle wave in [-1, 1]; alias content is low, especially after filtering. */
export function oscTriangle(phase: number): number {
  return 4 * Math.abs(phase - 0.5) - 1;
}

/** Naive (un-band-limited) saw, mostly useful inside low-passed paths. */
export function oscSawNaive(phase: number): number {
  return 2 * phase - 1;
}

/** Two-operator phase-modulation (FM) sample. `modIndex` is in radians. */
export function fmSample(
  carrierPhase: number,
  modPhase: number,
  modIndex: number,
  feedback = 0,
): number {
  const mod = Math.sin(TAU * modPhase + feedback * Math.sin(TAU * modPhase));
  return Math.sin(TAU * carrierPhase + modIndex * mod);
}

/**
 * Advance a phase accumulator by `inc` and wrap into [0, 1).
 * Usage: `phase = advancePhase(phase, freq / sr)`.
 */
export function advancePhase(phase: number, inc: number): number {
  const p = phase + inc;
  return p - Math.floor(p);
}
