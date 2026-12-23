import { clamp, clamp01, TAU } from './math';

export interface AdsrOptions {
  /** Attack time in seconds (linear ramp 0 → 1). Default 0.01. */
  attack?: number;
  /** Decay time in seconds (exponential fall to sustain, ~-40 dB after `decay`). Default 0.15. */
  decay?: number;
  /** Sustain level 0..1. Default 0.7. */
  sustain?: number;
  /** Release time in seconds (exponential fall, ~-40 dB after `release`). Default 0.2. */
  release?: number;
}

/**
 * Classic ADSR envelope.
 *
 * - Attack is a linear ramp to 1.
 * - Decay is exponential towards `sustain` (down ~40 dB of the remaining gap after `decay` seconds).
 * - Release starts at `t = gate` from whatever level the envelope had and decays
 *   down ~40 dB after `release` seconds.
 */
export function adsr(t: number, gate: number, opts: AdsrOptions = {}): number {
  if (t < 0) return 0;
  const a = Math.max(0, opts.attack ?? 0.01);
  const d = Math.max(1e-4, opts.decay ?? 0.15);
  const s = clamp01(opts.sustain ?? 0.7);
  const r = Math.max(1e-4, opts.release ?? 0.2);
  const decayTau = d / 3.5;

  const levelAfterAttack = (time: number): number => {
    if (a > 0 && time <= a) return time / a;
    const td = time - a;
    return s + (1 - s) * Math.exp(-td / decayTau);
  };

  if (t <= gate) return levelAfterAttack(t);
  const levelAtGate = gate <= 0 ? 0 : levelAfterAttack(gate);
  return levelAtGate * Math.exp(-(t - gate) / (r / 4.5));
}

/**
 * Attack / release gate envelope. Linear attack, exponential release
 * (~-40 dB after `release` seconds once the gate ends).
 */
export function gateEnv(t: number, gate: number, attack = 0.005, release = 0.08): number {
  if (t < 0) return 0;
  if (t <= gate) return attack > 0 ? Math.min(1, t / attack) : 1;
  const atGate = attack > 0 ? Math.min(1, gate / attack) : 1;
  return atGate * Math.exp(-(t - gate) / Math.max(1e-4, release / 4.5));
}

/**
 * Percussive envelope: linear attack ramping 0 → 1 over `attack` seconds,
 * then exponential decay with time constant `tau` seconds.
 */
export function percEnv(t: number, attack = 0.002, tau = 0.2): number {
  if (t < 0) return 0;
  if (t < attack) return attack > 0 ? t / attack : 1;
  return Math.exp(-(t - attack) / Math.max(tau, 1e-5));
}

/** Smooth raised-cosine LFO in [-1, 1] at `rateHz`. */
export function sineLfo(t: number, rateHz: number, phase = 0): number {
  return Math.sin(TAU * rateHz * t + phase);
}

/** Apply a linear fade-in and fade-out in place (times in seconds). */
export function applyFade(
  buffer: Float32Array,
  sampleRate: number,
  fadeInSec = 0.002,
  fadeOutSec = 0.01,
): void {
  const n = buffer.length;
  const fi = Math.min(Math.floor(fadeInSec * sampleRate), Math.floor(n / 2));
  const fo = Math.min(Math.floor(fadeOutSec * sampleRate), Math.floor(n / 2));
  for (let i = 0; i < fi; i++) buffer[i]! *= i / fi;
  for (let i = 0; i < fo; i++) {
    const idx = n - 1 - i;
    buffer[idx]! *= i / fo;
  }
}

/** Clamp helper re-exported for convenience in instrument files. */
export { clamp, clamp01 };
