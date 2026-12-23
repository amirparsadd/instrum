import { DelayLine } from './delay';
import { Biquad, type BiquadType } from './filters';
import { clamp, saturate, TAU } from './math';
import { Noise } from './noise';
import { createRng } from './rng';
import type { Rng } from '../types';

/** Apply a biquad filter in place to a stereo buffer. */
export function applyFilter(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  type: BiquadType,
  freq: number,
  q = 0.707,
  gainDb = 0,
): void {
  const fl = new Biquad(sampleRate, type, freq, q, gainDb);
  const fr = new Biquad(sampleRate, type, freq, q, gainDb);
  for (let i = 0; i < left.length; i++) {
    left[i] = fl.process(left[i]!);
    right[i] = fr.process(right[i]!);
  }
}

/** Soft-saturate both channels in place. */
export function applySaturation(left: Float32Array, right: Float32Array, drive = 2): void {
  const d = Math.max(drive, 0.01);
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.tanh(left[i]! * d) / Math.tanh(d);
    right[i] = Math.tanh(right[i]! * d) / Math.tanh(d);
  }
}

/** Add a feedback echo to a stereo buffer in place. */
export function applyEcho(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  options: { time?: number; feedback?: number; mix?: number; pingPong?: boolean } = {},
): void {
  const time = clamp(options.time ?? 0.25, 0.01, 4);
  const feedback = clamp(options.feedback ?? 0.35, 0, 0.9);
  const mix = clamp(options.mix ?? 0.3, 0, 1);
  const pingPong = options.pingPong ?? false;
  const delaySamples = Math.max(1, time * sampleRate);
  const maxSeconds = time + 0.1;

  if (pingPong) {
    const lineA = new DelayLine(maxSeconds, sampleRate);
    const lineB = new DelayLine(maxSeconds, sampleRate);
    for (let i = 0; i < left.length; i++) {
      const send = (left[i]! + right[i]!) * 0.5;
      const a = lineA.read(delaySamples);
      const b = lineB.read(delaySamples);
      lineA.write(send + b * feedback);
      lineB.write(a);
      left[i]! += a * mix;
      right[i]! += b * mix;
    }
  } else {
    const lineL = new DelayLine(maxSeconds, sampleRate);
    const lineR = new DelayLine(maxSeconds, sampleRate);
    for (let i = 0; i < left.length; i++) {
      const yl = lineL.read(delaySamples);
      const yr = lineR.read(delaySamples);
      lineL.write(left[i]! + yl * feedback);
      lineR.write(right[i]! + yr * feedback);
      left[i]! += yl * mix;
      right[i]! += yr * mix;
    }
  }
}

/** Add a stereo chorus to a buffer in place. */
export function applyChorus(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  options: { rate?: number; depthMs?: number; delayMs?: number; mix?: number } = {},
): void {
  const rate = options.rate ?? 0.4;
  const depthMs = options.depthMs ?? 3;
  const delayMs = options.delayMs ?? 12;
  const mix = options.mix ?? 0.5;
  const lineL = new DelayLine((delayMs + depthMs) / 1000 + 0.05, sampleRate);
  const lineR = new DelayLine((delayMs + depthMs) / 1000 + 0.05, sampleRate);
  for (let i = 0; i < left.length; i++) {
    const t = i / sampleRate;
    const xl = left[i]!;
    const xr = right[i]!;
    const dl = Math.max(1, ((delayMs + depthMs * Math.sin(TAU * rate * t)) / 1000) * sampleRate);
    const dr = Math.max(
      1,
      ((delayMs + depthMs * Math.sin(TAU * rate * t + Math.PI / 2)) / 1000) * sampleRate,
    );
    const wl = lineL.read(dl);
    const wr = lineR.read(dr);
    lineL.write(xl);
    lineR.write(xr);
    left[i] = xl + wl * mix;
    right[i] = xr + wr * mix;
  }
}

/** Quantize amplitude and sample-and-hold for a lo-fi digital colour (in place). */
export function applyBitcrush(
  left: Float32Array,
  right: Float32Array,
  options: { bits?: number; hold?: number } = {},
): void {
  const levels = Math.pow(2, Math.max(1, options.bits ?? 8) - 1);
  const hold = Math.max(1, Math.round(options.hold ?? 4));
  let counter = 0;
  let heldL = 0;
  let heldR = 0;
  for (let i = 0; i < left.length; i++) {
    if (counter === 0) {
      heldL = Math.round(left[i]! * levels) / levels;
      heldR = Math.round(right[i]! * levels) / levels;
    }
    left[i] = heldL;
    right[i] = heldR;
    counter++;
    if (counter >= hold) counter = 0;
  }
}

export interface TapeOptions {
  /** Wow depth 0..1 (slow pitch drift). Default 0.25. */
  wow?: number;
  /** Flutter depth 0..1 (fast wobble). Default 0.15. */
  flutter?: number;
  /** Tape saturation drive (1 = clean). Default 1.4. */
  drive?: number;
  /** Tone 0..1, from dull (0) to bright (1). Default 0.6. */
  tone?: number;
  /** Hiss level 0..1 (default 0.04). */
  hiss?: number;
  rng?: Rng;
}

/**
 * Tape character in place: wow & flutter (modulated delay), soft saturation,
 * gentle band-limiting and hiss. Used by the lofi environment.
 */
export function applyTape(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  options: TapeOptions = {},
): void {
  const n = Math.min(left.length, right.length);
  const wow = clamp(options.wow ?? 0.25, 0, 1);
  const flutter = clamp(options.flutter ?? 0.15, 0, 1);
  const drive = Math.max(1, options.drive ?? 1.4);
  const tone = clamp(options.tone ?? 0.6, 0, 1);
  const hiss = clamp(options.hiss ?? 0.04, 0, 1);

  const srcL = left.slice(0, n);
  const srcR = right.slice(0, n);
  const baseMs = 8;
  const wowDepthMs = wow * 3.2;
  const flutterDepthMs = flutter * 0.45;
  const lineL = new DelayLine(0.05, sampleRate);
  const lineR = new DelayLine(0.05, sampleRate);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const wowPhase = Math.sin(TAU * 0.47 * t) + 0.35 * Math.sin(TAU * 0.83 * t + 1.1);
    const flutterPhase = Math.sin(TAU * 6.8 * t + 0.4) + 0.5 * Math.sin(TAU * 11.3 * t);
    const dl =
      Math.max(1, (baseMs + wowDepthMs * wowPhase + flutterDepthMs * flutterPhase) * 0.001 * sampleRate);
    const dr =
      Math.max(1, (baseMs + wowDepthMs * Math.sin(TAU * 0.47 * t + 0.6) + flutterDepthMs * flutterPhase) * 0.001 * sampleRate);
    const wl = lineL.read(dl);
    const wr = lineR.read(dr);
    lineL.write(srcL[i]!);
    lineR.write(srcR[i]!);
    left[i] = Math.tanh(wl * drive) / Math.tanh(drive);
    right[i] = Math.tanh(wr * drive) / Math.tanh(drive);
  }

  const cutoff = 900 + tone * tone * 11500;
  applyFilter(left, right, sampleRate, 'lowpass', cutoff, 0.707);
  applyFilter(left, right, sampleRate, 'highpass', 35, 0.707);

  if (hiss > 0.0001) {
    const seed = Math.floor((options.rng ? options.rng() : Math.random()) * 0xffffffff);
    const noiseL = new Noise('white', createRng(seed));
    const noiseR = new Noise('white', createRng(seed ^ 0x9e3779b9));
    const level = hiss * 0.02;
    for (let i = 0; i < n; i++) {
      left[i]! += noiseL.next() * level;
      right[i]! += noiseR.next() * level;
    }
  }
}

export function peakOf(left: Float32Array, right: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < left.length; i++) {
    const a = Math.abs(left[i]!);
    const b = Math.abs(right[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  return peak;
}

/** Peak-normalize a stereo pair in place. Returns the peak before scaling. */
export function normalizeStereo(left: Float32Array, right: Float32Array, targetPeak = 0.891): number {
  const peak = peakOf(left, right);
  if (peak > 1e-9) {
    const scale = targetPeak / peak;
    for (let i = 0; i < left.length; i++) {
      left[i]! *= scale;
      right[i]! *= scale;
    }
  }
  return peak;
}

/** Linear fade-in / fade-out on a stereo pair in place (times in seconds). */
export function applyStereoFade(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  fadeInSec = 0,
  fadeOutSec = 0,
): void {
  const n = Math.min(left.length, right.length);
  const fi = Math.min(Math.floor(fadeInSec * sampleRate), Math.floor(n / 2));
  const fo = Math.min(Math.floor(fadeOutSec * sampleRate), Math.floor(n / 2));
  for (let i = 0; i < fi; i++) {
    const g = i / fi;
    left[i]! *= g;
    right[i]! *= g;
  }
  for (let i = 0; i < fo; i++) {
    const idx = n - 1 - i;
    const g = i / fo;
    left[idx]! *= g;
    right[idx]! *= g;
  }
}
