import { impact } from './impact';
import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Tubular bells (orchestral chimes).
 *
 * Long metal tubes with a strongly inharmonic partial series, each partial
 * split into a close doublet so the whole chime beats slowly against itself.
 * Decay lasts many seconds, the rail/hammer strike is bright and metallic, and
 * a cross-fed early-reflection pair places the tubes in a wide stereo space.
 * Four techniques: natural, soft felt, hard hammer and hand damped.
 */

interface BellsArt {
  /** Added to the effective strike hardness. */
  brightAdd: number;
  /** Multiplies the upper inharmonic partials. */
  partialMul: number;
  /** Multiplies the long ring. */
  decayMul: number;
  /** Fixed short T60 (seconds) for damped tubes. */
  mutedSeconds?: number;
  /** Multiplies the hammer strike noise. */
  strikeMul: number;
  /** Multiplies the doublet beating depth (0 = pure single modes). */
  beatMul: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, BellsArt> = {
  natural: {
    brightAdd: 0,
    partialMul: 1,
    decayMul: 1,
    strikeMul: 1,
    beatMul: 1,
    attackExtra: 0,
    toneMul: 1,
    gainMul: 1,
    fadeOut: 0.5,
  },
  soft: {
    brightAdd: -0.3,
    partialMul: 0.3,
    decayMul: 1.05,
    strikeMul: 0.35,
    beatMul: 1,
    attackExtra: 0.004,
    toneMul: 0.48,
    gainMul: 0.96,
    fadeOut: 0.55,
  },
  hard: {
    brightAdd: 0.32,
    partialMul: 1.75,
    decayMul: 0.96,
    strikeMul: 1.75,
    beatMul: 1.15,
    attackExtra: 0,
    toneMul: 1.38,
    gainMul: 1,
    fadeOut: 0.45,
  },
  damped: {
    brightAdd: -0.1,
    partialMul: 0.5,
    decayMul: 1,
    mutedSeconds: 0.4,
    strikeMul: 0.8,
    beatMul: 0.2,
    attackExtra: 0,
    toneMul: 0.82,
    gainMul: 0.95,
    fadeOut: 0.05,
  },
};

const DEFAULT_ART: BellsArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Mix a mono buffer with a cross-fed early-reflection pair for stereo width. */
function mixWide(ctx: VoiceContext, buf: Float32Array, gain: number, width: number, scale = 1): void {
  const sr = ctx.sampleRate;
  const w = clamp01(width);
  const L = ctx.out.left;
  const R = ctx.out.right;
  const n = Math.min(buf.length, L.length);
  if (w <= 0.001) {
    for (let i = 0; i < n; i++) {
      const v = buf[i]! * gain;
      L[i]! += v;
      R[i]! += v;
    }
    return;
  }
  const dL = Math.floor((0.005 + 0.004 * w) * scale * sr);
  const dR = dL + Math.floor((0.003 + 0.006 * w) * scale * sr);
  const wet = 0.55 * w;
  const dry = 1 - 0.08 * w;
  for (let i = 0; i < n; i++) {
    const v = buf[i]! * gain;
    L[i]! += v * dry + (i >= dR ? buf[i - dR]! * gain * wet : 0);
    R[i]! += v * dry + (i >= dL ? buf[i - dL]! * gain * wet : 0);
  }
}

function renderTubularBells(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.55));
  const decay = clamp01(ctx.p('decay', 0.55));
  const inharmonic = clamp01(ctx.p('inharmonic', 0.5));
  const strike = clamp01(ctx.p('strike', 0.45));
  const beating = clamp01(ctx.p('beating', 0.5));
  const width = clamp01(ctx.p('width', 0.55));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 60, sr * 0.4);
  const effBright = clamp01(brightness * 0.74 + (vel - 0.55) * 0.5 + art.brightAdd + 0.04);
  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.22)) * art.gainMul;

  // Chimes ring for many seconds; low tubes longest.
  const baseT60 = clamp(7.4 * Math.pow(2, -(note - 60) / 30), 3.0, 10.5);
  const mutedFactor = clamp(Math.pow(2, -(note - 60) / 36), 0.72, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * decay)
      : baseT60 * (0.5 + 0.62 * decay) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.3 + 0.25, 12);
  if (ringSeconds <= 0.002) return;

  // Inharmonic tube partials (bar-like series stretched by power law).
  const baseRatios = [1, 2.0, 2.74, 3.98, 5.36, 6.9, 8.92, 11.2];
  const baseAmps = [1, 0.4, 0.5, 0.3, 0.22, 0.14, 0.09, 0.06];
  const warp = 1 + (inharmonic - 0.5) * 0.1;
  const decaySlope = 0.14 + 0.15 * (1 - effBright) + (art.mutedSeconds !== undefined ? 0.6 : 0);
  const beatDepth = 0.92 * clamp01(art.beatMul);

  // Collect per-mode arrays. Every partial is a doublet: two frequencies split
  // by a small constant beat rate (Hz) that grows with the partial index.
  interface ModeDef {
    freq: number;
    amp: number;
    t60: number;
    phase: number;
  }
  const contact = impact(ctx, f0, effBright, 0.31);
  const modes: ModeDef[] = [];
  let ampSum = 0;
  for (let j = 0; j < baseRatios.length; j++) {
    const r = Math.pow(baseRatios[j]!, warp);
    const freq = f0 * r;
    if (freq > sr * 0.46) continue;
    const tilt = j === 0 ? 1 : Math.pow(0.9, j - 1);
    const amp = contact.weight(freq) * baseAmps[j]! * (j === 0 ? 1 : (0.24 + 1.08 * effBright) * art.partialMul) * tilt;
    if (amp < 1e-4) continue;
    const d = Math.max(0.03, t60 / (1 + decaySlope * (r - 1) * 0.7));
    // Doublet: main mode plus a detuned partner whose level sets beat depth.
    const split = beating * (0.75 + 0.5 * j);
    const sideAmp = amp * 0.34 * beatDepth;
    ampSum += amp + sideAmp;
    modes.push({ freq, amp, t60: d, phase: ctx.rng.range(-0.4, 0.4) });
    if (sideAmp > 1e-4 && split > 0.001) {
      modes.push({
        freq: freq + split,
        amp: sideAmp,
        t60: d * 0.94,
        phase: ctx.rng.range(-0.4, 0.4) + Math.PI * 0.5,
      });
    }
  }
  // Two very short inharmonic strike "clang" modes that live only in the attack.
  const clangR = [13.7, 16.4];
  for (let j = 0; j < clangR.length; j++) {
    const freq = f0 * clangR[j]! * (1 + (inharmonic - 0.5) * 0.1);
    if (freq > sr * 0.46) continue;
    const amp = 0.07 * (0.3 + effBright) * art.partialMul;
    if (amp < 1e-4) continue;
    ampSum += amp;
    modes.push({ freq, amp, t60: 0.09 + 0.05 * j, phase: ctx.rng.range(-0.4, 0.4) });
  }
  if (ampSum <= 0 || modes.length === 0) return;
  const norm = 1 / ampSum;

  const attack = clamp(0.0016 + (1 - vel) * 0.002 + art.attackExtra, 0.001, 0.02);
  const modal = new ModalSynth(sr, attack);
  for (const md of modes) modal.add(md.freq, md.amp * norm, md.t60, md.phase);
  const buf = modal.render(ringSeconds, { attack });

  const hp = new Biquad(sr, 'highpass', 55, 0.7);
  const pk = new Biquad(sr, 'peak', clamp(f0, 70, sr * 0.4), 1.0, 1.2 + 3.2 * (1 - effBright * 0.6));
  const pkHi = new Biquad(sr, 'peak', clamp(f0 * 3.5, 200, sr * 0.4), 1.2, 0.5 + 3.0 * effBright);
  const lpCut = clamp((1100 + 7000 * effBright + f0 * 2.0) * art.toneMul, 650, sr * 0.45);
  const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
  for (let i = 0; i < buf.length; i++) {
    let x = hp.process(buf[i]!);
    x = pk.process(x);
    x = pkHi.process(x);
    buf[i] = lp.process(x);
  }
  fadeTail(buf, sr, art.fadeOut);
  mixWide(ctx, buf, velGain, width, 1.5);

  // Hammer strike noise: metallic 'kling' + a tiny low rail knock.
  const strikeLevel = strike * (0.25 + 0.75 * Math.pow(vel, 1.25)) * art.strikeMul;
  const strikeLen = Math.min(ctx.samples, Math.floor(0.06 * sr));
  if (strikeLevel > 0.002 && strikeLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1500 + 3300 * effBright + f0 * 0.7, 900, 9000), 0.85);
    const bpLow = new Biquad(sr, 'bandpass', clamp(160 + f0 * 1.1, 120, 800), 1.2);
    const tau = 0.0098 - 0.0042 * effBright;
    const bufStrike = new Float32Array(strikeLen);
    for (let i = 0; i < strikeLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0004));
      const n = noise.next();
      bufStrike[i] = bp.process(n) * env + bpLow.process(n) * Math.exp(-t / 0.014) * 0.7;
    }
    ctx.mix(bufStrike, { gain: strikeLevel * 2.3 });
  }
}

const demoCathedral: NoteEvent[] = [
  // Slow D-minor chime sequence with long overlapping tails.
  { note: 'D4', at: 0, duration: 2, velocity: 0.68, articulation: 'soft' },
  { note: 'A4', at: 1, duration: 2, velocity: 0.76 },
  { note: 'F4', at: 2, duration: 2, velocity: 0.72 },
  { note: 'D4', at: 3.5, duration: 2, velocity: 0.82, articulation: 'hard' },
  { note: 'C4', at: 5, duration: 2, velocity: 0.66, articulation: 'soft' },
  { note: 'G4', at: 6, duration: 2, velocity: 0.74 },
  { note: 'E4', at: 7.5, duration: 1.5, velocity: 0.72, articulation: 'damped' },
  { note: 'D4', at: 9, duration: 2, velocity: 0.82 },
  { note: 'A4', at: 11, duration: 2, velocity: 0.86, articulation: 'hard' },
  { note: 'D4', at: 13, duration: 2, velocity: 0.8 },
];

const demoChime: NoteEvent[] = [
  // G-major bell peal, wider beating and a brighter strike.
  { note: 'G4', at: 0, duration: 2, velocity: 0.72, params: { beating: 0.7, brightness: 0.65 } },
  { note: 'B4', at: 0.75, duration: 2, velocity: 0.7 },
  { note: 'D5', at: 1.5, duration: 2, velocity: 0.78, articulation: 'hard' },
  { note: 'G5', at: 2.5, duration: 2, velocity: 0.8, articulation: 'hard' },
  { note: 'D5', at: 4, duration: 2, velocity: 0.68, articulation: 'soft' },
  { note: 'C5', at: 5, duration: 2, velocity: 0.74 },
  { note: 'E5', at: 6, duration: 1.5, velocity: 0.78, articulation: 'damped' },
  { note: 'D5', at: 7, duration: 2, velocity: 0.76 },
  { note: 'G4', at: 8.5, duration: 2, velocity: 0.8 },
  { note: 'G4', at: 10, duration: 3, velocity: 0.84, params: { decay: 0.75 } },
];

export const tubularBells = defineInstrument({
  id: 'tubular-bells',
  name: 'Tubular Bells',
  family: 'percussion',
  description:
    'Full-size orchestral chimes: long inharmonic metal tubes whose partials split into slowly beating doublets, with a ringing decay of many seconds, a bright hammer strike and a wide stereo reflection field. Four techniques: natural, soft felt, hard hammer and hand damped.',
  tags: ['acoustic', 'metallic', 'orchestral', 'cinematic', 'bell', 'dramatic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.94,
      step: 0.01,
      description: 'Strike hardness and energy in the upper inharmonic tube partials',
    },
    {
      key: 'decay',
      label: 'Ring / Decay',
      min: 0,
      max: 1,
      default: 1.0,
      step: 0.01,
      description: 'Length of the long bell sustain — from a few seconds to a full peal',
    },
    {
      key: 'inharmonic',
      label: 'Inharmonicity',
      min: 0,
      max: 1,
      default: 0.79,
      step: 0.01,
      description: 'Compresses or stretches the partial series away from harmonic ratios',
    },
    {
      key: 'strike',
      label: 'Hammer Strike',
      min: 0,
      max: 1,
      default: 0.06,
      step: 0.01,
      description: 'Metallic hammer noise and low rail knock on the attack',
    },
    {
      key: 'beating',
      label: 'Beating',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Doublet detuning in Hz — slow shimmering beats up to a fast warble',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Stereo spread of the tubes from cross-fed reflections',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Standard chime mallet: full inharmonic bloom and long beating tail' },
    { id: 'soft', label: 'Soft Felt', description: 'Soft felt mallet: dark, deep and slow to bloom with a hushed strike' },
    { id: 'hard', label: 'Hard Hammer', description: 'Hard hammer: brilliant clanging attack with strong upper partials' },
    { id: 'damped', label: 'Damped', description: 'Hand pressed on the tube: short dark clunk with most ring removed' },
  ],
  defaultArticulation: 'natural',
  tail: 8,
  gain: 0.92,
  demos: [
    { name: 'D minor chimes', bpm: 66, environment: 'hall', events: demoCathedral },
    { name: 'G major peal', bpm: 72, environment: 'cathedral', events: demoChime },
  ],
  render: renderTubularBells,
});
