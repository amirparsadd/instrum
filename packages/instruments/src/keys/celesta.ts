import { impact } from '../percussion/impact';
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
 * Celesta.
 *
 * Struck steel bars over tuned wooden resonators: a modal bank of free-bar
 * partials (1, 2.76, 5.40, 8.93, 13.34, 18.64 ×) with faster-decaying upper
 * modes, a soft felt hammer noise and a tuned resonator mode that blooms
 * underneath. A pair of slightly detuned bar layers adds the fragile,
 * celestial shimmer; the damped stop drops felt onto the bars.
 */

interface CelestaArt {
  /** Added to the bar hardness (upper partial energy). */
  hardAdd: number;
  /** Multiplies the bar T60. */
  decayMul: number;
  /** Scales the wooden resonator mode and body peaks. */
  resonatorMul: number;
  /** Scales the felt hammer noise. */
  hammerMul: number;
  /** Scales the detuned shimmer layer gain. */
  shimmerMul: number;
  /** Extra shimmer detune in cents on top of the detune variable. */
  shimmerCentsAdd: number;
  /** Damping rate after key-up (1/s); null lets the bar ring freely. */
  releaseRate: number | null;
  /** Attack smoothing multiplier. */
  attackMul: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, CelestaArt> = {
  natural: {
    hardAdd: 0,
    decayMul: 1,
    resonatorMul: 1,
    hammerMul: 1,
    shimmerMul: 1,
    shimmerCentsAdd: 0,
    releaseRate: null,
    attackMul: 1,
    gainMul: 1,
  },
  soft: {
    hardAdd: -0.3,
    decayMul: 1.06,
    resonatorMul: 1.4,
    hammerMul: 0.4,
    shimmerMul: 0.6,
    shimmerCentsAdd: 0,
    releaseRate: null,
    attackMul: 1.5,
    gainMul: 0.84,
  },
  bright: {
    hardAdd: 0.36,
    decayMul: 0.94,
    resonatorMul: 0.65,
    hammerMul: 1.5,
    shimmerMul: 0.8,
    shimmerCentsAdd: 2,
    releaseRate: null,
    attackMul: 0.75,
    gainMul: 0.92,
  },
  damped: {
    hardAdd: -0.12,
    decayMul: 0.28,
    resonatorMul: 0.6,
    hammerMul: 1.15,
    shimmerMul: 0.2,
    shimmerCentsAdd: 0,
    releaseRate: 30,
    attackMul: 0.9,
    gainMul: 0.95,
  },
  shimmer: {
    hardAdd: 0.12,
    decayMul: 1.22,
    resonatorMul: 0.8,
    hammerMul: 0.65,
    shimmerMul: 2.0,
    shimmerCentsAdd: 9,
    releaseRate: null,
    attackMul: 1,
    gainMul: 0.86,
  },
};

const DEFAULT_ART: CelestaArt = ARTICULATIONS.natural!;

/** Free-free steel bar mode ratios, relative amplitudes and T60 fractions. */
const BAR_RATIOS = [1, 2.756, 5.404, 8.933, 13.344, 18.64] as const;
const BAR_AMPS = [1, 0.42, 0.2, 0.09, 0.05, 0.028] as const;
const BAR_T60 = [1, 0.62, 0.4, 0.26, 0.17, 0.11] as const;

function buildBarModal(
  ctx: VoiceContext,
  freq: number,
  baseT60: number,
  hard: number,
  resAmt: number,
  detuneRatio: number,
  attack: number,
  decayStretch: number,
  seconds: number,
): Float32Array {
  const sr = ctx.sampleRate;
  const modal = new ModalSynth(sr, attack);
  const nyquist = sr * 0.47;
  const f0 = freq * detuneRatio;
  const contact = impact(ctx, f0, hard, .43);
  const hardFactor = Math.pow(0.22 + 0.78 * hard, 0.9);
  // One random start phase per note for the fundamental; the tuned resonator
  // keeps a fixed quadrature relationship to it so the bloom is consistent.
  const basePhase = ctx.rng.range(0, TAU);
  for (let k = 0; k < BAR_RATIOS.length; k++) {
    const fk = f0 * BAR_RATIOS[k]!;
    if (fk >= nyquist) break;
    const amp = contact.weight(fk) * BAR_AMPS[k]! * (k === 0 ? 1 : Math.pow(hardFactor, k));
    if (amp < 0.0015) break;
    const t60 = baseT60 * BAR_T60[k]! * decayStretch;
    modal.add(fk, amp, t60, k === 0 ? basePhase : ctx.rng.range(0, TAU));
  }
  // Tuned wooden resonator under the bar: long, warm bloom on the fundamental.
  if (resAmt > 0.005) {
    modal.add(f0, 0.8 * resAmt, baseT60 * 1.35 * decayStretch, basePhase + Math.PI / 2);
  }
  return modal.render(seconds);
}

function shapeBar(
  ctx: VoiceContext,
  buf: Float32Array,
  usable: number,
  hard: number,
  res: number,
  releaseRate: number | null,
): void {
  const sr = ctx.sampleRate;
  const gateSample = Math.min(usable, Math.floor(ctx.gate * sr));
  if (releaseRate !== null && gateSample < usable) {
    const relMult = Math.exp(-releaseRate / sr);
    let rel = 1;
    for (let i = gateSample; i < usable; i++) {
      rel *= relMult;
      buf[i]! *= rel;
    }
  }
  const filters: Biquad[] = [
    new Biquad(sr, 'highpass', 130, 0.7),
    new Biquad(sr, 'peak', 430, 1.2, 1.2 + 4.6 * res),
    new Biquad(sr, 'peak', 1080, 1.5, 1.0 + 3.6 * res),
    new Biquad(sr, 'highshelf', 5200, 0.7, -2.5 + 5.5 * hard),
    new Biquad(sr, 'lowpass', clamp(4800 + 10500 * hard, 2400, sr * 0.45), 0.62),
  ];
  for (let i = 0; i < usable; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x;
  }
  // Fade the last 0.3 s so truncation never clicks.
  const fade = Math.min(usable, Math.floor(0.3 * sr));
  for (let i = 0; i < fade; i++) {
    buf[usable - fade + i]! *= 1 - (i + 1) / (fade + 1);
  }
}

function renderCelesta(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const hardness = clamp01(ctx.p('hardness', 0.45));
  const decayP = clamp01(ctx.p('decay', 0.66));
  const resonator = clamp01(ctx.p('resonator', 0.66));
  const detune = clamp01(ctx.p('detune', 0.25));
  const hammer = clamp01(ctx.p('hammer', 0.35));
  const width = clamp01(ctx.p('width', 0.5));

  const f = clamp(ctx.frequency, 55, sr * 0.3);
  const hard = clamp01(hardness * 0.78 + (vel - 0.5) * 0.48 + 0.05 + art.hardAdd);
  const res = clamp01((0.25 + 0.75 * resonator) * art.resonatorMul);
  const pitchFactor = clamp(Math.pow(523.25 / f, 0.36), 0.42, 1.65);
  const baseT60 = clamp((1.0 + 2.9 * decayP) * pitchFactor * art.decayMul, 0.08, 8);
  const attack = clamp((0.0016 + 0.003 * (1 - vel)) * art.attackMul, 0.0008, 0.02);
  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.25)) * art.gainMul;

  const ring = clamp(baseT60 * 1.25 + 0.25, 0.25, 4.6);
  const usable = Math.min(ctx.samples, Math.ceil((ctx.gate + ring) * sr));
  if (usable <= 0) return;
  // ModalSynth renders exactly ctx.duration seconds; render ceil-duration >= usable.
  const renderSeconds = usable / sr;

  const centerPan = clamp((ctx.note - 68) / 90, -0.22, 0.22) * (0.3 + 0.7 * width);
  const main = buildBarModal(ctx, f, baseT60, hard, res, 1, attack, 1, renderSeconds);
  shapeBar(ctx, main, usable, hard, res, art.releaseRate);
  const mainBuf = main.length >= usable ? main : new Float32Array(usable);
  if (main.length < usable) mainBuf.set(main);
  ctx.mix(mainBuf, { gain: velGain * 0.38, pan: centerPan, length: usable });

  // Detuned "celestial" bar layers: slightly sharp left, flat right, spread by width.
  const layerGain = 0.5 * detune * art.shimmerMul * (0.45 + 0.55 * width);
  if (layerGain > 0.008 && renderSeconds > 0.02) {
    const cents = 2 + 10 * detune + art.shimmerCentsAdd;
    const spread = 0.2 + 0.8 * width;
    for (let side = 0; side < 2; side++) {
      const sign = side === 0 ? -1 : 1;
      const ratio = Math.pow(2, (sign * cents) / 1200);
      if (f * ratio >= sr * 0.42) continue;
      const layer = buildBarModal(ctx, f, baseT60 * 1.05, hard, res * 0.3, ratio, attack * 1.3, 1.08, renderSeconds);
      shapeBar(ctx, layer, usable, hard, res * 0.3, art.releaseRate);
      const layerBuf = layer.length >= usable ? layer : new Float32Array(usable);
      if (layer.length < usable) layerBuf.set(layer);
      ctx.mix(layerBuf, {
        gain: velGain * 0.38 * layerGain,
        pan: clamp(centerPan + sign * spread, -1, 1),
        length: usable,
      });
    }
  }

  // Soft felt hammer: a tiny band-passed "tock" plus a low wooden knock.
  const hammerLevel = hammer * art.hammerMul * (0.06 + 0.26 * Math.pow(vel, 1.3));
  if (hammerLevel > 0.0015) {
    const clickLen = Math.min(ctx.samples, Math.floor(0.04 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1900 + 2800 * hard, 900, 7000), 0.95);
    const knockF = clamp(f * 0.5, 150, 620);
    const work = ctx.work;
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const felt = Math.exp(-t / 0.0032) * (1 - Math.exp(-t / 0.00035));
      const knock = Math.sin(TAU * knockF * t) * Math.exp(-t / 0.011) * (1 - Math.exp(-t / 0.0009));
      work[i] = bp.process(noise.next()) * felt * 0.85 + knock * 0.5;
    }
    ctx.mix(work, { gain: hammerLevel, pan: centerPan * 0.5, length: clickLen });
  }
}

const demoWaltz: NoteEvent[] = [
  // 4½-bar twinkling waltz in C: C | Am | F | G → C
  // Bar 1 — C
  { note: 'C5', at: 0, duration: 1, velocity: 0.62, articulation: 'natural' },
  { note: 'E5', at: 1, duration: 0.5, velocity: 0.56, articulation: 'natural' },
  { note: 'G5', at: 1.5, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'C6', at: 2, duration: 1, velocity: 0.76, articulation: 'bright' },
  { note: 'G5', at: 2.5, duration: 0.5, velocity: 0.5, articulation: 'soft' },
  // Bar 2 — Am
  { note: 'A4', at: 3, duration: 1, velocity: 0.6, articulation: 'natural' },
  { note: 'C5', at: 4, duration: 0.5, velocity: 0.54, articulation: 'soft' },
  { note: 'E5', at: 4.5, duration: 0.5, velocity: 0.6, articulation: 'natural' },
  { note: 'A5', at: 5, duration: 1, velocity: 0.74, articulation: 'bright' },
  { note: 'E5', at: 5.5, duration: 0.5, velocity: 0.52, articulation: 'damped' },
  // Bar 3 — F
  { note: 'F4', at: 6, duration: 1, velocity: 0.6, articulation: 'natural' },
  { note: 'A4', at: 7, duration: 0.5, velocity: 0.54, articulation: 'soft' },
  { note: 'C5', at: 7.5, duration: 0.5, velocity: 0.58, articulation: 'natural' },
  { note: 'F5', at: 8, duration: 1, velocity: 0.7, articulation: 'shimmer' },
  { note: 'C6', at: 8.5, duration: 0.5, velocity: 0.64, articulation: 'shimmer' },
  // Bar 4 — G
  { note: 'G4', at: 9, duration: 1, velocity: 0.6, articulation: 'natural' },
  { note: 'B4', at: 10, duration: 0.5, velocity: 0.56, articulation: 'natural' },
  { note: 'D5', at: 10.5, duration: 0.5, velocity: 0.6, articulation: 'natural' },
  { note: 'G5', at: 11, duration: 1, velocity: 0.72, articulation: 'bright' },
  // Cadence — C
  { note: 'C6', at: 12, duration: 1.5, velocity: 0.8, articulation: 'shimmer' },
];

export const celesta = defineInstrument({
  id: 'celesta',
  name: 'Celesta',
  family: 'keys',
  description:
    'A delicate celesta of struck steel bars over tuned wooden resonators: soft felt hammers, sweet singing decay and a fragile detuned shimmer layer. Music-box twinkle with warm orchestral depth.',
  tags: ['bells', 'mallet', 'acoustic', 'twinkly', 'orchestral', 'polyphonic'],
  params: [
    {
      key: 'hardness',
      label: 'Hammer Hardness',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Bar partial brightness and attack hardness — felt-soft (0) to glassy (1)',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How long the bars ring — short chime (0) to long bell-like tail (1)',
    },
    {
      key: 'resonator',
      label: 'Resonator',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Warmth of the tuned wooden resonator under each bar',
    },
    {
      key: 'detune',
      label: 'Shimmer Detune',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Gain and detuning of the celestial double-tuned bar layers',
    },
    {
      key: 'hammer',
      label: 'Hammer Noise',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Soft felt hammer "tock" and wooden knock at the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread of the detuned shimmer layers',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced celesta touch: sweet bell attack with a gentle shimmer' },
    { id: 'soft', label: 'Soft', description: 'Feather-soft felt hammer, darker and rounder with more resonator' },
    { id: 'bright', label: 'Bright', description: 'Hard mallet sparkle: more upper bar partials and hammer noise' },
    { id: 'damped', label: 'Damped', description: 'Felt pads stop the bar: short, muted chime that cuts off after release' },
    { id: 'shimmer', label: 'Shimmer', description: 'Wide detuned layer of celestial bars beating slowly around the note' },
  ],
  defaultArticulation: 'natural',
  tail: 4.6,
  gain: 0.95,
  demos: [{ name: 'Sugar-plum waltz', bpm: 132, environment: 'hall', events: demoWaltz }],
  render: renderCelesta,
});
