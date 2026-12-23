/** Small math helpers shared across the DSP toolkit. */

export const TAU = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Maps x from [inMin, inMax] to [outMin, outMax], clamped. */
export function mapRange(x: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
  const t = clamp01((x - inMin) / (inMax - inMin || 1));
  return outMin + (outMax - outMin) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
  return t * t * (3 - 2 * t);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(gain, 1e-12));
}

/** Converts a MIDI note number to Hz. */
export function mtof(midi: number, a4 = 440): number {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

export const midiToFreq = mtof;

export function freqToMidi(hz: number, a4 = 440): number {
  return 69 + 12 * Math.log2(Math.max(hz, 1e-9) / a4);
}

/** Converts a pitch offset in cents to a frequency ratio. */
export function centsToRatio(cents: number): number {
  return Math.pow(2, cents / 1200);
}

export function ratioToCents(ratio: number): number {
  return 1200 * Math.log2(Math.max(ratio, 1e-9));
}

/** Exponential decay towards zero. 63% of the way down at t = tau. */
export function expDecay(t: number, tau: number): number {
  return t <= 0 ? 1 : Math.exp(-t / Math.max(tau, 1e-6));
}

/** Exponential decay reaching -60 dB at t = t60. */
export function t60Decay(t: number, t60: number): number {
  return t <= 0 ? 1 : Math.exp((-6.907755 * t) / Math.max(t60, 1e-6));
}

/** Smooth saturating waveshaper, unity for small signals. */
export function softClip(x: number, drive = 1): number {
  return Math.tanh(x * drive);
}

/** Sine-shaped saturation that maps [-1, 1] back to [-1, 1]. */
export function saturate(x: number, drive = 2): number {
  const d = Math.max(drive, 1e-3);
  return Math.tanh(x * d) / Math.tanh(d);
}

/**
 * Constant-power pan law scaled so pan = 0 gives (1, 1).
 * Hard left gives (1.414, 0), hard right gives (0, 1.414).
 */
export function panGains(pan: number): [number, number] {
  const p = clamp(pan, -1, 1);
  const theta = ((p + 1) * Math.PI) / 4;
  return [Math.cos(theta) * Math.SQRT2, Math.sin(theta) * Math.SQRT2];
}

/** Deterministic hash of a number or string to an unsigned 32-bit integer. */
export function hashSeed(value: number | string): number {
  const str = typeof value === 'string' ? value : String(value);
  let h = 2166136261 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    h ^= h >>> 13;
  }
  return h >>> 0;
}
