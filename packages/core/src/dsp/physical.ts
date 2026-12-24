import type { Rng } from '../types';
import { DelayLine } from './delay';
import { clamp, TAU } from './math';
import { createRng } from './rng';

/**
 * Additive modal synthesis: a bank of damped sine partials (modes).
 * Perfect for bells, mallets, keys, plucks and metal.
 *
 * ```ts
 * const modal = new ModalSynth(sr, 0.002); // 2 ms attack
 * modal.add(440, 1, 2.5).add(880 * 1.01, 0.4, 1.2);
 * const samples = modal.render(2.0); // 2 seconds
 * ```
 */
export class ModalSynth {
  readonly sampleRate: number;
  private readonly attack: number;
  private modes: Array<{ freq: number; amp: number; decay: number; phase: number }> = [];

  constructor(sampleRate: number, attackSeconds = 0.002) {
    this.sampleRate = sampleRate;
    this.attack = Math.max(0, attackSeconds);
  }

  /**
   * Add a mode.
   * @param freq Frequency in Hz (modes above Nyquist are ignored).
   * @param amp Peak amplitude of the mode (default 1).
   * @param decayT60 Time in seconds for the mode to fall by 60 dB (default 1).
   * @param phase Initial phase in radians (default 0).
   */
  add(freq: number, amp = 1, decayT60 = 1, phase = 0): this {
    if (
      Number.isFinite(freq) &&
      Number.isFinite(amp) &&
      freq > 0 &&
      Math.abs(amp) > 1e-9 &&
      freq < this.sampleRate * 0.48
    ) {
      this.modes.push({ freq, amp, decay: Math.max(decayT60, 0.001), phase });
    }
    return this;
  }

  get modeCount(): number {
    return this.modes.length;
  }

  /** Render the mode bank for `seconds` seconds. */
  render(seconds: number, options?: { attack?: number }): Float32Array {
    const sr = this.sampleRate;
    const samples = Math.max(1, Math.ceil(seconds * sr));
    const out = new Float32Array(samples);

    for (const mode of this.modes) {
      const w = (TAU * mode.freq) / sr;
      const cw = Math.cos(w);
      const sw = Math.sin(w);
      const decayPerSample = Math.exp(-6.907755 / (mode.decay * sr));
      let env = mode.amp;
      let s = Math.sin(mode.phase);
      let c = Math.cos(mode.phase);
      const cutoff = Math.abs(mode.amp) * 1e-5;
      for (let i = 0; i < samples; i++) {
        out[i]! += env * s;
        const ns = s * cw + c * sw;
        c = c * cw - s * sw;
        s = ns;
        env *= decayPerSample;
        if (Math.abs(env) < cutoff) break;
      }
    }

    const attackSec = options?.attack ?? this.attack;
    const attackSamples = Math.min(samples, Math.max(0, Math.floor(attackSec * sr)));
    if (attackSamples > 1) {
      for (let i = 0; i < attackSamples; i++) out[i]! *= i / attackSamples;
    }
    return out;
  }
}

export interface KarplusStrongOptions {
  sampleRate: number;
  frequency: number;
  /** Output length in seconds. */
  duration: number;
  /** T60 decay time in seconds (default 2). */
  decay?: number;
  /** High-frequency damping 0..1 (default 0.5). */
  damping?: number;
  /** Excitation brightness 0..1 (default 0.7). */
  brightness?: number;
  /** Pluck position 0..0.5 along the string (default 0.2). */
  pickPosition?: number;
  /** Peak level of the generated excitation (default 1). */
  excitationGain?: number;
  /** Optional custom excitation burst; overrides the pluck generator. */
  excitation?: Float32Array;
  rng?: Rng;
}

/**
 * Karplus–Strong plucked string with fractional-delay tuning, tunable
 * damping, pick position and brightness. Returns a mono Float32Array.
 */
export function karplusStrong(options: KarplusStrongOptions): Float32Array {
  const sr = options.sampleRate;
  const freq = clamp(options.frequency, 16, sr * 0.45);
  const duration = Math.max(options.duration, 0.02);
  const samples = Math.ceil(duration * sr);
  const decayT60 = Math.max(options.decay ?? 2, 0.02);
  const damping = clamp(options.damping ?? 0.5, 0, 1);
  const brightness = clamp(options.brightness ?? 0.7, 0, 1);
  const pickPosition = clamp(options.pickPosition ?? 0.2, 0, 0.5);
  const excitationGain = options.excitationGain ?? 1;
  const rng = options.rng ?? createRng(1);

  const period = sr / freq;
  const out = new Float32Array(samples);

  // Build excitation burst (one period long).
  let excitation = options.excitation;
  if (!excitation) {
    const excLen = Math.max(2, Math.ceil(period));
    excitation = new Float32Array(excLen);
    const pickDelay = Math.max(1, Math.round(pickPosition * period));
    const lpCoef = 0.08 + brightness * 0.9;
    let lp = 0;
    let peak = 0;
    const raw = new Float32Array(excLen);
    for (let i = 0; i < excLen; i++) raw[i] = rng() * 2 - 1;
    for (let i = 0; i < excLen; i++) {
      // Bridge velocity of a displaced string is a bipolar pulse. Blend
      // contact roughness into that pulse instead of seeding random partials.
      const pulse = i < pickDelay ? 1 - pickDelay/excLen : -pickDelay/excLen;
      const rough = raw[i]! - raw[(i + excLen - pickDelay) % excLen]!;
      const combed = pulse + (.06 + .24 * brightness) * rough;
      lp += lpCoef * (combed - lp);
      excitation[i] = lp;
      if (Math.abs(lp) > peak) peak = Math.abs(lp);
    }
    if (peak > 1e-9) {
      const scale = excitationGain / peak;
      for (let i = 0; i < excLen; i++) excitation[i]! *= scale;
    }
  }

  // Loop filter: one-pole low-pass; loop gain chosen so fundamental decays
  // by roughly 60 dB in `decayT60` seconds.
  // Compensate the low-pass phase delay at the fundamental. A first-order
  // allpass supplies fractional delay without linear interpolation losses.
  const lpMix = 0.5 * damping;
  const omega = TAU / period;
  const filterDelay = Math.atan2(lpMix*Math.sin(omega), 1-lpMix*Math.cos(omega))/omega;
  const target = period - filterDelay;
  const whole = Math.max(1, Math.floor(target - .25));
  const k = Math.tan(omega*(target-whole)/2)/Math.tan(omega/2);
  const a = (1-k)/(1+k);
  let memory = 0;
  const loopGain = Math.min(0.9995, Math.pow(10, -3 / (freq * decayT60)));
  const line = new DelayLine((period + 8) / sr, sr);
  let lpState = 0;
  const excLen = excitation.length;

  for (let i = 0; i < samples; i++) {
    const x = line.read(whole);
    const delayed = memory + a*x;
    memory = x - a*delayed;
    lpState += (1 - lpMix) * (delayed - lpState);
    const exc = i < excLen ? excitation[i]! : 0;
    const y = exc + loopGain * lpState;
    line.write(y);
    out[i] = y;
  }
  return out;
}
