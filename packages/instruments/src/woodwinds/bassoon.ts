import { connection, radiate, settleAirColumn } from '../air-column';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum/core';

/**
 * Bassoon.
 *
 * A low, reedy, slightly comic double-reed bass with its unmistakable "hoot":
 * strong formants around 480 Hz, 1.05 kHz and a woody 2.4 kHz buzz, a warm low
 * body resonance and a soft breathy reed edge. Staccato is the signature —
 * a fat, short "tut" with a woody tongue burst — alongside lyrical legato,
 * a bold marcato and a 27 Hz growl.
 */

interface BassoonArt {
  attackMul: number;
  /** Added to the reed-formant strength. */
  reedAdd: number;
  breathMul: number;
  noiseCenterMul: number;
  chiff: number;
  chiffTau: number;
  brightnessAdd: number;
  slopeAdd: number;
  vibratoDepthMul: number;
  vibratoDelay: number;
  vibratoRateAdd: number;
  ampVib: number;
  /** Pitch scoop into the note in semitones. */
  scoopSemis?: number;
  scoopTau?: number;
  growl?: number;
  growlDepth?: number;
  accent?: number;
  accentTau?: number;
  percussiveTau?: number;
  gainMul: number;
  release: number;
}

const ARTICULATIONS: Record<string, BassoonArt> = {
  natural: {
    attackMul: 1,
    reedAdd: 0,
    breathMul: 1,
    noiseCenterMul: 1,
    chiff: 0.5,
    chiffTau: 0.022,
    brightnessAdd: 0,
    slopeAdd: 0,
    vibratoDepthMul: 1,
    vibratoDelay: 0.34,
    vibratoRateAdd: 0,
    ampVib: 0.03,
    gainMul: 1,
    release: 0.1,
  },
  legato: {
    attackMul: 0.4,
    reedAdd: -0.04,
    breathMul: 0.65,
    noiseCenterMul: 0.86,
    chiff: 0.06,
    chiffTau: 0.02,
    brightnessAdd: -0.05,
    slopeAdd: 0.14,
    vibratoDepthMul: 0.75,
    vibratoDelay: 0.15,
    vibratoRateAdd: -0.1,
    ampVib: 0.025,
    scoopSemis: -0.2,
    scoopTau: 0.035,
    gainMul: 0.97,
    release: 0.075,
  },
  staccato: {
    attackMul: 0.2,
    reedAdd: 0.1,
    breathMul: 1.25,
    noiseCenterMul: 1.45,
    chiff: 1.35,
    chiffTau: 0.018,
    brightnessAdd: 0.12,
    slopeAdd: -0.12,
    vibratoDepthMul: 0,
    vibratoDelay: 99,
    vibratoRateAdd: 0,
    ampVib: 0,
    accent: 0.42,
    accentTau: 0.02,
    percussiveTau: 0.08,
    gainMul: 0.98,
    release: 0.04,
  },
  marcato: {
    attackMul: 0.42,
    reedAdd: 0.16,
    breathMul: 1.2,
    noiseCenterMul: 1.1,
    chiff: 1.2,
    chiffTau: 0.024,
    brightnessAdd: 0.2,
    slopeAdd: -0.26,
    vibratoDepthMul: 0.8,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0.05,
    ampVib: 0.03,
    accent: 0.72,
    accentTau: 0.032,
    gainMul: 1.05,
    release: 0.1,
  },
  growl: {
    attackMul: 0.8,
    reedAdd: 0.08,
    breathMul: 1.75,
    noiseCenterMul: 1,
    chiff: 0.5,
    chiffTau: 0.025,
    brightnessAdd: 0.04,
    slopeAdd: -0.1,
    vibratoDepthMul: 0.2,
    vibratoDelay: 0.4,
    vibratoRateAdd: 0,
    ampVib: 0.02,
    growl: 27,
    growlDepth: 0.52,
    gainMul: 1,
    release: 0.08,
  },
};

const DEFAULT_ART: BassoonArt = ARTICULATIONS.natural!;

/** Woody double-reed formants: ~480 Hz "hoot", ~1.05 kHz nasal, ~2.4 kHz buzz. */
function bassoonFormant(hz: number, reed: number, body: number, brightness: number): number {
  const f0 = Math.exp(-Math.pow((hz - 140) / 90, 2));
  const f1 = Math.exp(-Math.pow((hz - 480) / 170, 2));
  const f2 = Math.exp(-Math.pow((hz - 1050) / 320, 2));
  const f3 = Math.exp(-Math.pow((hz - 2400) / 620, 2));
  return (
    0.44 +
    body * 0.36 * f0 +
    reed * (0.95 * f1 + 0.85 * f2 + 0.38 * f3 * (0.45 + 0.55 * brightness))
  );
}

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.round(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderBassoon(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // ---- variables -----------------------------------------------------------
  const reed = clamp01(ctx.p('reed', 0.49) + art.reedAdd);
  const body = clamp01(ctx.p('body', 0.6));
  const breath = clamp01(ctx.p('breath', 0.14));
  const attackParam = clamp(ctx.p('attack', 0.035), 0.006, 0.15);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 8), 0, 45);
  const vibratoRate = clamp(ctx.p('vibratoRate', 4.8) + art.vibratoRateAdd, 3.5, 7.5);
  const brightness = clamp01(ctx.p('brightness', 0.29) + (vel - 0.6) * 0.22 + art.brightnessAdd);

  const f = clamp(ctx.frequency, 45, sr * 0.28);
  const nyq = sr * 0.5;
  const gate = Math.max(0.005, ctx.gate);
  const att = clamp(attackParam * art.attackMul * (1 - .78 * connection(ctx)) * ctx.rng.range(.85, 1.15), 0.003, 0.35);
  const relTau = Math.max(0.01, art.release / 4.5);
  const percTau =
    art.percussiveTau !== undefined ? art.percussiveTau * clamp(Math.pow(130 / f, 0.2), 0.62, 1.55) : 0;

  let tActive: number;
  if (percTau > 0) tActive = gate <= att + percTau * 7 ? gate + relTau * 7 : att + percTau * 7;
  else tActive = gate + relTau * 7;
  const active = Math.max(1, Math.min(ctx.samples, Math.ceil(tActive * sr)));

  // ---- envelope + pitch increment ------------------------------------------
  const env = new Float32Array(active);
  const inc = new Float32Array(active);
  const vibAmt = vibratoDepth * art.vibratoDepthMul * 0.0005776;
  const growlHz = art.growl ?? 0;
  const growlDepth = art.growlDepth ?? 0;
  const accent = art.accent ?? 0;
  const accentTau = art.accentTau ?? 0.03;
  const scoopSemis = art.scoopSemis ?? 0;
  const scoopTau = Math.max(0.008, art.scoopTau ?? 0.05);
  const scoopDecay = Math.exp(-1 / (scoopTau * sr));
  let scoopEnv = 1;
  const attLevel = gate < att ? gate / att : 1;

  for (let i = 0; i < active; i++) {
    const t = i / sr;
    let e: number;
    if (percTau > 0) {
      e = t < att ? t / att : Math.exp(-(t - att) / percTau);
      if (t > gate) e *= Math.exp(-(t - gate) / relTau);
    } else if (t < att) {
      e = t / att;
    } else if (t <= gate) {
      e = 1;
    } else {
      e = attLevel * Math.exp(-(t - gate) / relTau);
    }
    if (growlDepth > 0 && growlHz > 0) e *= 1 - growlDepth * 0.5 * (1 - Math.cos(TAU * growlHz * t));
    if (accent > 0) e *= 1 + accent * Math.exp(-t / accentTau);

    let ratio = 1;
    if (scoopSemis !== 0) {
      ratio = Math.pow(2, (scoopSemis * scoopEnv) / 12);
      scoopEnv *= scoopDecay;
    }

    let vib = 0;
    if (vibAmt > 0 && t > art.vibratoDelay) {
      vib = smoothstep(art.vibratoDelay, art.vibratoDelay + 0.28, t);
      if (art.ampVib > 0) e *= 1 + art.ampVib * vib * Math.sin(TAU * vibratoRate * t);
    }
    env[i] = e;
    inc[i] = (f / sr) * ratio * (1 + vibAmt * vib * Math.sin(TAU * vibratoRate * t));
  }

  // ---- harmonic spectrum with woody double-reed formants --------------------
  const slope = 1.75 - brightness * 0.68 + art.slopeAdd - 0.16 * body;
  const maxN = 24;
  const raw: Array<{ n: number; amp: number }> = [];
  let maxAmp = 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = f * n;
    if (fn > nyq * 0.86) break;
    const amp = Math.pow(n, -slope) * bassoonFormant(fn, reed, body, brightness);
    raw.push({ n, amp });
    if (amp > maxAmp) maxAmp = amp;
  }
  const harmonics = raw.filter((h) => h.amp > maxAmp * 0.0018);
  let ampSum = 0;
  for (const h of harmonics) ampSum += h.amp;
  if (harmonics.length === 0 || ampSum <= 0) return;
  const norm = 0.62 / ampSum;

  // ---- additive tone --------------------------------------------------------
  const buf = new Float32Array(active);
  const pressure = settleAirColumn(ctx, inc, .85);
  for (const h of harmonics) {
    const g = h.amp * norm;
    const mult = h.n;
    let phase = ctx.rng.range(0, .08);
    for (let i = 0; i < active; i++) {
      buf[i]! += Math.sin(TAU * phase) * env[i]! * g;
      phase += inc[i]! * mult;
      if (phase >= 1) phase -= 1;
    }
  }

  // ---- reed breath + tongue noise ------------------------------------------
  const work = ctx.work.subarray(0, active);
  const noise = new Noise('white', ctx.rng.fork());
  const center = clamp(
    (950 + brightness * 1150 + reed * 550 + body * 180) * art.noiseCenterMul,
    450,
    Math.min(7500, nyq * 0.85),
  );
  const bp = new Biquad(sr, 'bandpass', center, 0.9);
  const chiffTau = Math.max(0.005, art.chiffTau);
  for (let i = 0; i < active; i++) {
    const t = i / sr;
    const chiff = 1 + art.chiff * Math.exp(-t / chiffTau);
    work[i] = bp.process(noise.next()) * env[i]! * chiff;
  }

  fadeTail(buf, sr, 0.016);
  fadeTail(work, sr, 0.016);

  // ---- output ---------------------------------------------------------------
  const velGain = (0.17 + 0.83 * Math.pow(vel, 1.2)) * art.gainMul;
  const noiseGain = (0.03 + 0.25 * breath) * art.breathMul * (0.42 + 0.58 * vel);
  const pan = clamp((ctx.note - 48) / 200, -0.16, 0.16);
  radiate(ctx, buf, pressure, 'reed');
  ctx.mix(buf, { gain: velGain, pan });
  ctx.mix(work, { gain: noiseGain, pan: pan * 0.5 });
}

const demoMarch: NoteEvent[] = [
  { note: 'C3', at: 0, duration: 0.5, velocity: 0.76, articulation: 'staccato' },
  { note: 'G3', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'E3', at: 1, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'G3', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'staccato' },
  { note: 'C3', at: 2, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'G3', at: 2.5, duration: 0.5, velocity: 0.66, articulation: 'staccato' },
  { note: 'E3', at: 3, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'G3', at: 3.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'F2', at: 4, duration: 0.75, velocity: 0.8, articulation: 'marcato' },
  { note: 'C3', at: 4.75, duration: 0.25, velocity: 0.68, articulation: 'staccato' },
  { note: 'F3', at: 5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'A3', at: 5.5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'F2', at: 6, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'C3', at: 6.5, duration: 0.5, velocity: 0.66, articulation: 'staccato' },
  { note: 'F3', at: 7, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'G3', at: 7.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'C3', at: 8, duration: 0.5, velocity: 0.76, articulation: 'staccato' },
  { note: 'E3', at: 8.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'G3', at: 9, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'C3', at: 9.5, duration: 6.5, velocity: 0.84, articulation: 'marcato' },
];

const demoTenor: NoteEvent[] = [
  { note: 'G2', at: 0, duration: 1.5, velocity: 0.62, articulation: 'natural' },
  { note: 'Bb2', at: 1.5, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'C3', at: 2, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'D3', at: 2.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'G3', at: 3, duration: 1, velocity: 0.74, articulation: 'natural', params: { body: 0.85 } },
  { note: 'F3', at: 4, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'Eb3', at: 4.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D3', at: 5, duration: 1, velocity: 0.66, articulation: 'legato' },
  { note: 'C3', at: 6, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'Bb2', at: 6.5, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'A2', at: 7, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'Bb3', at: 8, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'A3', at: 8.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'G3', at: 9, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'F3', at: 9.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'Eb3', at: 10, duration: 1, velocity: 0.68, articulation: 'legato' },
  { note: 'D3', at: 11, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'C3', at: 11.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D3', at: 12, duration: 1, velocity: 0.72, articulation: 'growl' },
  { note: 'G2', at: 14, duration: 2, velocity: 0.66, articulation: 'natural' },
];

export const bassoon = defineInstrument({
  id: 'bassoon',
  name: 'Bassoon',
  family: 'woodwinds',
  description:
    'A low, reedy and slightly comic bassoon with a woody "hoot" around 480 Hz, a nasal 1 kHz formant and a fat, short staccato. Sing a plaintive tenor line or bounce a staccato bass march — with growl and marcato for extra bite.',
  tags: ['acoustic', 'orchestral', 'classical', 'bass', 'woody', 'staccato'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.29,
      step: 0.01,
      description: 'Upper-harmonic and 2.4 kHz buzz energy — dark, chocolatey bassoon (0) to bright and reedy (1)',
    },
    {
      key: 'reed',
      label: 'Reed / Formant',
      min: 0,
      max: 1,
      default: 0.49,
      step: 0.01,
      description: 'Strength of the double-reed formants (480 Hz hoot, 1.05 kHz nasal peak) — smooth to honky',
    },
    {
      key: 'body',
      label: 'Woody Body',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Low wooden resonance around 140 Hz and bass weight of the folded bore',
    },
    {
      key: 'breath',
      label: 'Breath Noise',
      min: 0,
      max: 1,
      default: 0.14,
      step: 0.01,
      description: 'Air noise and the woody tongue chiff at the start of each note',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 45,
      default: 8,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the gentle delayed vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 7.5,
      default: 4.8,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0.006,
      max: 0.15,
      default: 0.035,
      step: 0.002,
      unit: 's',
      description: 'How quickly the reed speaks — crisp and tongued (low) to soft and blooming (high)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Centred bassoon tone with a woody hoot, light breath and gentle vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, slurred connection with a soft entry, tiny glide and darker colour' },
    { id: 'staccato', label: 'Staccato', description: 'The signature fat, short "tut" — bright woody tongue burst and quick decay' },
    { id: 'marcato', label: 'Marcato', description: 'Bold accented attack with extra reed buzz and a strong front' },
    { id: 'growl', label: 'Growl', description: 'Rough 27 Hz flutter on tone and breath — grumbling and comic' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.94,
  demos: [
    { name: 'Staccato bassoon march', bpm: 116, environment: 'chamber', events: demoMarch },
    { name: 'Lyrical tenor phrase', bpm: 76, environment: 'studio', events: demoTenor },
  ],
  render: renderBassoon,
});
