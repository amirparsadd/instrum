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
} from '@instrum/core';

/**
 * Glockenspiel.
 *
 * High carbon-steel bars tuned to 1 : 2.76 : 5.40 : 8.93, struck with plastic
 * or brass mallets. The bright partial series decays quickly on top of a
 * ringing fundamental, while a second slightly detuned bar layer produces the
 * characteristic twinkling chorus / beating shimmer. Five techniques: natural,
 * soft plastic, hard brass, damped and an exaggerated shimmer chorus.
 */

interface GlockArt {
  /** Added to the effective hardness. */
  brightAdd: number;
  /** Multiplies the upper partial amplitudes. */
  partialMul: number;
  /** Multiplies the ringing decay. */
  decayMul: number;
  /** Fixed short T60 (seconds at mid-high register) for damped strokes. */
  mutedSeconds?: number;
  /** Multiplies mallet click noise. */
  clickMul: number;
  /** Multiplies the shimmer detune / second-layer level. */
  shimmerMul: number;
  /** Extra level of the detuned chorus layer. */
  chorusAdd: number;
  /** Slow chorus swell on the detuned layer (0 = off). */
  swell: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, GlockArt> = {
  natural: {
    brightAdd: 0,
    partialMul: 1,
    decayMul: 1,
    clickMul: 1,
    shimmerMul: 1,
    chorusAdd: 0,
    swell: 0,
    toneMul: 1,
    attackExtra: 0,
    gainMul: 1,
    fadeOut: 0.25,
  },
  soft: {
    brightAdd: -0.3,
    partialMul: 0.28,
    decayMul: 1.06,
    clickMul: 0.4,
    shimmerMul: 0.6,
    chorusAdd: -0.08,
    swell: 0,
    toneMul: 0.5,
    attackExtra: 0.002,
    gainMul: 0.96,
    fadeOut: 0.3,
  },
  hard: {
    brightAdd: 0.32,
    partialMul: 1.75,
    decayMul: 0.94,
    clickMul: 1.6,
    shimmerMul: 1,
    chorusAdd: 0,
    swell: 0,
    toneMul: 1.4,
    attackExtra: 0,
    gainMul: 1,
    fadeOut: 0.22,
  },
  damped: {
    brightAdd: -0.1,
    partialMul: 0.45,
    decayMul: 1,
    mutedSeconds: 0.17,
    clickMul: 0.65,
    shimmerMul: 0.2,
    chorusAdd: -0.2,
    swell: 0,
    toneMul: 0.82,
    attackExtra: 0.0005,
    gainMul: 0.95,
    fadeOut: 0.04,
  },
  shimmer: {
    brightAdd: 0.06,
    partialMul: 1.15,
    decayMul: 1.08,
    clickMul: 0.9,
    shimmerMul: 2.4,
    chorusAdd: 0.3,
    swell: 1,
    toneMul: 1.05,
    attackExtra: 0,
    gainMul: 0.96,
    fadeOut: 0.35,
  },
};

const DEFAULT_ART: GlockArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderGlockenspiel(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const hardness = clamp01(ctx.p('hardness', 0.71));
  const decay = clamp01(ctx.p('decay', 0.66));
  const shimmer = clamp01(ctx.p('shimmer', 0.14));
  const mallet = clamp01(ctx.p('mallet', 0.4));
  const partials = clamp01(ctx.p('partials', 0.55));
  const width = clamp01(ctx.p('width', 0.5));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 60, sr * 0.42);
  const effHard = clamp01(hardness * 0.75 + (vel - 0.55) * 0.5 + art.brightAdd + 0.06);
  const velGain = (0.13 + 0.87 * Math.pow(vel, 1.25)) * art.gainMul;

  // High bars ring shorter; low bars still sing.
  const baseT60 = clamp(2.6 * Math.pow(2, -(note - 78) / 26), 0.55, 4.0);
  const mutedFactor = clamp(Math.pow(2, -(note - 84) / 40), 0.7, 1.35);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * decay)
      : baseT60 * (0.5 + 0.78 * decay) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.3 + 0.1, 6.5);
  if (ringSeconds <= 0.002) return;

  // Classic tuned glockenspiel bar partials.
  const ratios = [1, 2.756, 5.404, 8.933];
  const baseAmps = [1, 0.36, 0.16, 0.07];
  const slopes = [0, 1.5, 2.6, 4.2];

  let ampSum = 0;
  const contact = impact(ctx, f0, effHard, 0.21);
  const modeFreqs: number[] = [];
  const modeAmps: number[] = [];
  const modeDecays: number[] = [];
  for (let m = 0; m < ratios.length; m++) {
    const r = ratios[m]!;
    const freq = f0 * r;
    // Hardness and the partials variable lift the upper bar modes.
    const hardFactor = m === 0 ? 1 : (0.22 + 0.98 * effHard) * (0.3 + 0.9 * partials) * art.partialMul;
    const amp = baseAmps[m]! * hardFactor;
    if (freq > sr * 0.46 || amp < 1e-4) {
      modeFreqs.push(0);
      modeAmps.push(0);
      modeDecays.push(0.05);
      continue;
    }
    modeFreqs.push(freq);
    const struck = amp * contact.weight(freq);
    modeAmps.push(struck);
    modeDecays.push(Math.max(0.025, t60 / (1 + slopes[m]! * (0.55 + 0.45 * (1 - effHard)))));
    ampSum += struck;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;
  const phases = ratios.map(() => ctx.rng.range(-0.4, 0.4));

  const attack = clamp(0.0012 + (1 - vel) * 0.0015 + art.attackExtra, 0.001, 0.02);
  const lpCut = clamp((2400 + effHard * 7800 + f0 * 2.0) * art.toneMul, 1400, sr * 0.45);

  // Main bar + detuned chorus bar. Shimmer sets detune and the chorus level.
  const detuneCents = (1.4 + 5.8 * shimmer) * art.shimmerMul + 0.4 * width;
  const spread = width * 0.78;
  const chorusGain = clamp01((0.26 + 0.42 * shimmer) * art.shimmerMul + art.chorusAdd);
  const layers = [
    { cents: detuneCents * 0.5, gain: 0.62, pan: -spread, attack: attack },
    { cents: -detuneCents * 0.5, gain: chorusGain, pan: spread, attack: attack + 0.001 + 0.012 * shimmer * (art.swell > 0 ? 1.6 : 0.6) },
  ];
  const swellRate = (TAU * (0.9 + 1.4 * shimmer)) / sr;
  const swellDepth = art.swell > 0 ? 0.4 : 0;

  for (const layer of layers) {
    const pitch = Math.pow(2, layer.cents / 1200);
    const modal = new ModalSynth(sr, layer.attack);
    for (let m = 0; m < ratios.length; m++) {
      const freq = modeFreqs[m]!;
      if (freq <= 0) continue;
      modal.add(freq * pitch, modeAmps[m]! * norm * layer.gain, modeDecays[m]!, phases[m]!);
    }
    const buf = modal.render(ringSeconds, { attack: layer.attack });
    const hp = new Biquad(sr, 'highpass', 260, 0.7);
    const pk = new Biquad(sr, 'peak', clamp(f0, 150, sr * 0.4), 1.2, 0.6 + 2.2 * partials);
    const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
    for (let i = 0; i < buf.length; i++) {
      let x = hp.process(buf[i]!);
      x = pk.process(x);
      x = lp.process(x);
      if (swellDepth > 0) x *= 1 - swellDepth * 0.5 * (1 - Math.cos(swellRate * i));
      buf[i] = x;
    }
    fadeTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: clamp(layer.pan, -1, 1) });
  }

  // Bright mallet click (plastic / brass on steel).
  const clickLevel = mallet * (0.25 + 0.75 * Math.pow(vel, 1.3)) * art.clickMul;
  const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
  if (clickLevel > 0.002 && clickLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1900 + effHard * 3600 + f0 * 0.8, 1000, 10000), 0.8);
    const tau = 0.0058 - 0.0028 * effHard;
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      click[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0003));
    }
    ctx.mix(click, { gain: clickLevel * 1.45, pan: 0 });
  }
}

const demoBallet: NoteEvent[] = [
  // Twinkling 4-bar nursery melody in the upper register, with echo repeats
  // played soft, hard and shimmering.
  { note: 'C6', at: 0, duration: 0.5, velocity: 0.74 },
  { note: 'C6', at: 0.5, duration: 0.5, velocity: 0.6, articulation: 'soft', pan: 0.15 },
  { note: 'G6', at: 1, duration: 0.5, velocity: 0.78 },
  { note: 'G6', at: 1.5, duration: 0.5, velocity: 0.6, articulation: 'soft', pan: 0.15 },
  { note: 'A6', at: 2, duration: 0.5, velocity: 0.8 },
  { note: 'A6', at: 2.5, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'G6', at: 3, duration: 1, velocity: 0.74 },
  { note: 'F6', at: 4, duration: 0.5, velocity: 0.72 },
  { note: 'F6', at: 4.5, duration: 0.5, velocity: 0.58, articulation: 'soft', pan: -0.15 },
  { note: 'E6', at: 5, duration: 0.5, velocity: 0.74 },
  { note: 'E6', at: 5.5, duration: 0.5, velocity: 0.58, articulation: 'soft', pan: -0.15 },
  { note: 'D6', at: 6, duration: 0.5, velocity: 0.74 },
  { note: 'D6', at: 6.5, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'C6', at: 7, duration: 1, velocity: 0.78 },
  { note: 'G6', at: 8, duration: 0.5, velocity: 0.76 },
  { note: 'G6', at: 8.5, duration: 0.75, velocity: 0.7, articulation: 'shimmer' },
  { note: 'C6', at: 9.5, duration: 0.3, velocity: 0.62, articulation: 'damped' },
  { note: 'F6', at: 10, duration: 0.5, velocity: 0.74 },
  { note: 'D6', at: 10.5, duration: 1, velocity: 0.7 },
  { note: 'C6', at: 12, duration: 2.5, velocity: 0.82, articulation: 'shimmer' },
];

const demoMusicBox: NoteEvent[] = [
  // Four-bar music-box figure showing damped notes and a shimmering closing chord.
  { note: 'G5', at: 0, duration: 1, velocity: 0.66 },
  { note: 'C6', at: 0.5, duration: 1, velocity: 0.7 },
  { note: 'E6', at: 1, duration: 0.5, velocity: 0.72, articulation: 'soft' },
  { note: 'C6', at: 1.5, duration: 0.3, velocity: 0.62, articulation: 'damped' },
  { note: 'D6', at: 3, duration: 1, velocity: 0.72, articulation: 'soft' },
  { note: 'G5', at: 4, duration: 0.5, velocity: 0.66, pan: -0.1 },
  { note: 'C6', at: 4.5, duration: 0.5, velocity: 0.7, pan: -0.1 },
  { note: 'E6', at: 5, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'G6', at: 5.5, duration: 1.5, velocity: 0.74, articulation: 'shimmer', pan: 0.2 },
  { note: 'C6', at: 7, duration: 0.3, velocity: 0.6, articulation: 'damped' },
  { note: 'A5', at: 8, duration: 1, velocity: 0.66 },
  { note: 'C6', at: 8.5, duration: 0.5, velocity: 0.68 },
  { note: 'F6', at: 9, duration: 0.5, velocity: 0.72, articulation: 'soft' },
  { note: 'A5', at: 10, duration: 0.5, velocity: 0.64 },
  { note: 'D6', at: 10.5, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'E6', at: 11.5, duration: 0.5, velocity: 0.64, articulation: 'soft' },
  { note: 'C6', at: 12, duration: 2, velocity: 0.74, params: { shimmer: 0.8, decay: 0.7 } },
  { note: 'E6', at: 12.05, duration: 2, velocity: 0.66, params: { shimmer: 0.8, decay: 0.7 } },
  { note: 'G6', at: 12.1, duration: 2, velocity: 0.7, articulation: 'shimmer', params: { shimmer: 0.8, decay: 0.7 } },
  { note: 'C6', at: 15, duration: 1.5, velocity: 0.7, articulation: 'soft' },
];

export const glockenspiel = defineInstrument({
  id: 'glockenspiel',
  name: 'Glockenspiel',
  family: 'percussion',
  description:
    'Bright orchestral glockenspiel: carbon-steel bars tuned to 1 : 2.76 : 5.40 : 8.93 struck with plastic or brass mallets, with a shimmering detuned chorus layer for twinkling upper-register sparkle. Five techniques — natural, soft, hard, damped and a chorus-heavy shimmer.',
  tags: ['acoustic', 'mallets', 'metallic', 'bright', 'orchestral', 'sparkle'],
  params: [
    {
      key: 'hardness',
      label: 'Mallet Hardness',
      min: 0,
      max: 1,
      default: 0.71,
      step: 0.01,
      description: 'Plastic-to-brass mallet hardness: more upper bar partials and a sharper strike',
    },
    {
      key: 'decay',
      label: 'Ring / Decay',
      min: 0,
      max: 1,
      default: 0.66,
      step: 0.01,
      description: 'How long the steel bars ring',
    },
    {
      key: 'shimmer',
      label: 'Shimmer',
      min: 0,
      max: 1,
      default: 0.14,
      step: 0.01,
      description: 'Detune and level of the chorus bar layer — from pure to twinkling beating',
    },
    {
      key: 'mallet',
      label: 'Mallet Noise',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Click of mallet on steel',
    },
    {
      key: 'partials',
      label: 'Partial Brightness',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Energy in the upper (2.76×, 5.4×, 8.93×) bar partials',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread between the main bar and its detuned chorus partner',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Medium plastic mallets: bright, balanced bell-like ping' },
    { id: 'soft', label: 'Soft Plastic', description: 'Soft mallets: rounder, darker, mostly fundamental' },
    { id: 'hard', label: 'Hard Brass', description: 'Brass mallets: brilliant, cutting upper partials' },
    { id: 'damped', label: 'Damped', description: 'Hand stops the bar: tiny dry ping' },
    { id: 'shimmer', label: 'Shimmer Chorus', description: 'Wide double-layer chorus with slow beating and swelling detuned bar' },
  ],
  defaultArticulation: 'natural',
  tail: 4,
  gain: 0.9,
  demos: [
    { name: 'Ballet of sparks', bpm: 100, environment: 'hall', events: demoBallet },
    { name: 'Damped music box', bpm: 92, environment: 'chamber', events: demoMusicBox },
  ],
  render: renderGlockenspiel,
});
