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
} from '@instrum-music/core';

/**
 * Clarinet.
 *
 * A hollow, woody clarinet built on the odd-harmonic series: the low
 * chalumeau register is dark and rich, the clarion register pure and singing,
 * and the `hollowness` variable blends the even partials back in for a reedier
 * colour. Articulations include smooth legato, a biting marcato, a 31 Hz growl
 * and a klezmer-style pitch bend that scoops up into the note.
 */

interface ClarinetArt {
  attackMul: number;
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
  /** Flutter / growl rate in Hz (amplitude + breath modulation). */
  growl?: number;
  growlDepth?: number;
  /** Pitch scoop into the note in semitones (negative = start below). */
  scoopSemis?: number;
  scoopTau?: number;
  /** Level dip at the start of a scoop (fraction). */
  scoopDip?: number;
  accent?: number;
  accentTau?: number;
  percussiveTau?: number;
  gainMul: number;
  release: number;
}

const ARTICULATIONS: Record<string, ClarinetArt> = {
  natural: {
    attackMul: 1,
    breathMul: 1,
    noiseCenterMul: 1,
    chiff: 0.4,
    chiffTau: 0.02,
    brightnessAdd: 0,
    slopeAdd: 0,
    vibratoDepthMul: 1,
    vibratoDelay: 0.34,
    vibratoRateAdd: 0,
    ampVib: 0.035,
    gainMul: 1,
    release: 0.09,
  },
  legato: {
    attackMul: 0.4,
    breathMul: 0.65,
    noiseCenterMul: 0.9,
    chiff: 0.05,
    chiffTau: 0.02,
    brightnessAdd: -0.04,
    slopeAdd: 0.12,
    vibratoDepthMul: 0.75,
    vibratoDelay: 0.14,
    vibratoRateAdd: -0.1,
    ampVib: 0.03,
    scoopSemis: -0.22,
    scoopTau: 0.03,
    gainMul: 0.97,
    release: 0.065,
  },
  staccato: {
    attackMul: 0.22,
    breathMul: 1.2,
    noiseCenterMul: 1.15,
    chiff: 1.1,
    chiffTau: 0.014,
    brightnessAdd: 0.12,
    slopeAdd: -0.1,
    vibratoDepthMul: 0,
    vibratoDelay: 99,
    vibratoRateAdd: 0,
    ampVib: 0,
    accent: 0.3,
    accentTau: 0.018,
    percussiveTau: 0.06,
    gainMul: 0.96,
    release: 0.045,
  },
  marcato: {
    attackMul: 0.45,
    breathMul: 1.2,
    noiseCenterMul: 1.1,
    chiff: 1.25,
    chiffTau: 0.024,
    brightnessAdd: 0.2,
    slopeAdd: -0.24,
    vibratoDepthMul: 0.8,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0.05,
    ampVib: 0.035,
    accent: 0.7,
    accentTau: 0.03,
    gainMul: 1.05,
    release: 0.09,
  },
  growl: {
    attackMul: 0.8,
    breathMul: 1.7,
    noiseCenterMul: 1.05,
    chiff: 0.5,
    chiffTau: 0.025,
    brightnessAdd: 0.05,
    slopeAdd: -0.08,
    vibratoDepthMul: 0.2,
    vibratoDelay: 0.4,
    vibratoRateAdd: 0,
    ampVib: 0.02,
    growl: 31,
    growlDepth: 0.52,
    gainMul: 1,
    release: 0.08,
  },
  bend: {
    attackMul: 0.55,
    breathMul: 1.05,
    noiseCenterMul: 1.06,
    chiff: 0.55,
    chiffTau: 0.03,
    brightnessAdd: 0.1,
    slopeAdd: -0.12,
    vibratoDepthMul: 0.9,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0.1,
    ampVib: 0.04,
    scoopSemis: -2.4,
    scoopTau: 0.075,
    scoopDip: 0.35,
    gainMul: 1,
    release: 0.1,
  },
};

const DEFAULT_ART: ClarinetArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.round(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderClarinet(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // ---- variables -----------------------------------------------------------
  const breath = clamp01(ctx.p('breath', 0.09));
  const hollowness = clamp01(ctx.p('hollowness', 0.94));
  const attackParam = clamp(ctx.p('attack', 0.035), 0.006, 0.15);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 11), 0, 50);
  const vibratoRate = clamp(ctx.p('vibratoRate', 5.0) + art.vibratoRateAdd, 3.5, 8);
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.6) * 0.22 + art.brightnessAdd);

  const f = clamp(ctx.frequency, 70, sr * 0.3);
  const nyq = sr * 0.5;
  const gate = Math.max(0.005, ctx.gate);
  const att = clamp(attackParam * art.attackMul * (1 - .78 * connection(ctx)) * ctx.rng.range(.85, 1.15), 0.003, 0.35);
  const relTau = Math.max(0.01, art.release / 4.5);
  const percTau =
    art.percussiveTau !== undefined ? art.percussiveTau * clamp(Math.pow(440 / f, 0.3), 0.55, 1.6) : 0;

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
  const scoopDip = art.scoopDip ?? 0;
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
      if (scoopDip > 0) e *= 1 - scoopDip * scoopEnv;
      ratio = Math.pow(2, (scoopSemis * scoopEnv) / 12);
      scoopEnv *= scoopDecay;
    }

    let vib = 0;
    if (vibAmt > 0 && t > art.vibratoDelay) {
      vib = smoothstep(art.vibratoDelay, art.vibratoDelay + 0.26, t);
      if (art.ampVib > 0) e *= 1 + art.ampVib * vib * Math.sin(TAU * vibratoRate * t);
    }
    env[i] = e;
    inc[i] = (f / sr) * ratio * (1 + vibAmt * vib * Math.sin(TAU * vibratoRate * t));
  }

  // ---- odd-harmonic clarinet spectrum --------------------------------------
  // Register blend: low chalumeau is darker/richer, clarion is purer.
  const lowBlend = 1 - smoothstep(190, 285, f);
  const highBlend = smoothstep(400, 620, f);
  const slope = 2.15 - brightness * 0.85 + art.slopeAdd - 0.25 * lowBlend + 0.55 * highBlend;
  const evenBase = 0.06 + 0.55 * (1 - hollowness);
  const evenLevel = evenBase * (1 + 0.35 * lowBlend) * (1 - 0.55 * highBlend);
  const oddBoost = 0.9 + 0.25 * hollowness;

  const maxN = 20;
  const raw: Array<{ n: number; amp: number }> = [];
  let maxAmp = 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = f * n;
    if (fn > nyq * 0.86) break;
    let amp = Math.pow(n, -slope);
    amp *= n % 2 === 1 ? oddBoost : evenLevel;
    // Gentle bell/body colour around 1.5 kHz for woody presence.
    amp *= 1 + 0.25 * Math.exp(-Math.pow((fn - 1500) / 420, 2)) * (0.4 + 0.6 * brightness);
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

  // ---- breath + tongue noise -----------------------------------------------
  const work = ctx.work.subarray(0, active);
  const noise = new Noise('white', ctx.rng.fork());
  const center = clamp((2200 + brightness * 1100 + (1 - hollowness) * 600) * art.noiseCenterMul, 600, Math.min(8000, nyq * 0.85));
  const bp = new Biquad(sr, 'bandpass', center, 0.92);
  const chiffTau = Math.max(0.005, art.chiffTau);
  for (let i = 0; i < active; i++) {
    const t = i / sr;
    const chiff = 1 + art.chiff * Math.exp(-t / chiffTau);
    work[i] = bp.process(noise.next()) * env[i]! * chiff;
  }

  fadeTail(buf, sr, 0.016);
  fadeTail(work, sr, 0.016);

  // ---- output ---------------------------------------------------------------
  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.22)) * art.gainMul;
  const noiseGain = (0.025 + 0.24 * breath) * art.breathMul * (0.42 + 0.58 * vel);
  const pan = clamp((ctx.note - 58) / 200, -0.14, 0.14);
  radiate(ctx, buf, pressure, 'reed');
  ctx.mix(buf, { gain: velGain, pan });
  ctx.mix(work, { gain: noiseGain, pan: pan * 0.5 });
}

const demoMozart: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 1.5, velocity: 0.64, articulation: 'natural' },
  { note: 'A3', at: 1.5, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'D4', at: 2, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F#4', at: 2.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A4', at: 3, duration: 1, velocity: 0.72, articulation: 'legato' },
  { note: 'B4', at: 4, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'A4', at: 4.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'F#4', at: 5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'E4', at: 5.5, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'F#4', at: 6, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'G4', at: 6.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A4', at: 7, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'D5', at: 8, duration: 1.5, velocity: 0.84, articulation: 'natural' },
  { note: 'C#5', at: 9.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'B4', at: 10, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'A4', at: 10.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G4', at: 11, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F#4', at: 12, duration: 1, velocity: 0.72, articulation: 'natural' },
  { note: 'E4', at: 13, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D3', at: 14, duration: 2, velocity: 0.66, articulation: 'natural' },
];

const demoKlezmer: NoteEvent[] = [
  { note: 'F4', at: 0, duration: 0.75, velocity: 0.78, articulation: 'bend' },
  { note: 'Gb4', at: 0.75, duration: 0.25, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 1, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'Bb4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'C5', at: 2, duration: 0.75, velocity: 0.8, articulation: 'bend' },
  { note: 'Db5', at: 2.75, duration: 0.25, velocity: 0.7, articulation: 'legato' },
  { note: 'C5', at: 3, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'Bb4', at: 3.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A4', at: 4, duration: 0.75, velocity: 0.78, articulation: 'bend' },
  { note: 'Gb4', at: 4.75, duration: 0.25, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 5, duration: 1, velocity: 0.74, articulation: 'growl', params: { hollowness: 0.45 } },
  { note: 'A4', at: 6, duration: 0.5, velocity: 0.72, articulation: 'growl' },
  { note: 'Bb4', at: 6.5, duration: 0.5, velocity: 0.72, articulation: 'growl' },
  { note: 'C5', at: 7, duration: 1, velocity: 0.8, articulation: 'bend' },
  { note: 'Db5', at: 8, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'C5', at: 8.5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'Bb4', at: 9, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'A4', at: 9.5, duration: 0.75, velocity: 0.76, articulation: 'bend' },
  { note: 'Gb4', at: 10.25, duration: 0.25, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 10.5, duration: 5.5, velocity: 0.72, articulation: 'natural' },
];

export const clarinet = defineInstrument({
  id: 'clarinet',
  name: 'Clarinet',
  family: 'woodwinds',
  description:
    'A hollow, woody clarinet with an odd-harmonic core: dark, rich chalumeau in the low register and a pure, singing clarion up high. Smooth legato, a biting marcato, 31 Hz growl and klezmer-style pitch bends give it plenty of character.',
  tags: ['acoustic', 'orchestral', 'classical', 'klezmer', 'hollow', 'woody'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.48,
      step: 0.01,
      description: 'Upper-harmonic energy — dark chocolate chalumeau (0) to bright, penetrating clarion (1)',
    },
    {
      key: 'breath',
      label: 'Breath / Air Noise',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of air noise and tongue chiff around the reed tone',
    },
    {
      key: 'hollowness',
      label: 'Hollowness / Register Blend',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Odd-harmonic purity — from a full, reedy even+odd spectrum (0) to a hollow, cylindrical clarinet (1)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 50,
      default: 5,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the subtle delayed vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 8,
      default: 5,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0.006,
      max: 0.15,
      default: 0.09,
      step: 0.002,
      unit: 's',
      description: 'How quickly the reed speaks — crisp and articulate (low) to soft and rounded (high)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Centred clarinet tone with a light tongue, woody body and gentle vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth slurred connection with a soft start, tiny pitch glide and darker colour' },
    { id: 'staccato', label: 'Staccato', description: 'Crisp, short "tut" note with a bright tongue chiff and quick decay' },
    { id: 'marcato', label: 'Marcato', description: 'Accented, hard-tongued attack with a biting, bright front' },
    { id: 'growl', label: 'Growl', description: 'Dirty 31 Hz flutter on tone and breath — brassy and rough' },
    { id: 'bend', label: 'Pitch Bend', description: 'Starts about 2.4 semitones flat and scoops up into the note, klezmer style' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.94,
  demos: [
    { name: 'Mozart-ish phrase in D', bpm: 90, environment: 'chamber', events: demoMozart },
    { name: 'Klezmer bend & growl', bpm: 104, environment: 'chamber', events: demoKlezmer },
  ],
  render: renderClarinet,
});
