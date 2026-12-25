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
 * Oboe.
 *
 * A reedy, nasal double-reed oboe: full harmonic series shaped by twin formant
 * peaks around 1.1 kHz and 2.7 kHz (the classic penetrating "nasal" colour),
 * a narrow, slightly nervous delayed vibrato, and a short reed-noise burst at
 * the onset. Articulations cover plain cantabile, smooth legato, crackling
 * staccato, a biting marcato accent and a wide, singing vibrato.
 */

interface OboeArt {
  attackMul: number;
  /** Added to the reed-formant strength. */
  reedAdd: number;
  breathMul: number;
  noiseCenterMul: number;
  /** Strength of the reed onset burst. */
  chiff: number;
  chiffTau: number;
  brightnessAdd: number;
  /** Added to the spectral tilt exponent (+ = darker). */
  slopeAdd: number;
  vibratoDepthMul: number;
  vibratoDelay: number;
  vibratoRateAdd: number;
  /** Amplitude vibrato depth (fraction). */
  ampVib: number;
  /** Accented attack envelope. */
  accent?: number;
  accentTau?: number;
  /** Percussive decay for staccato. */
  percussiveTau?: number;
  gainMul: number;
  release: number;
}

const ARTICULATIONS: Record<string, OboeArt> = {
  natural: {
    attackMul: 1,
    reedAdd: 0,
    breathMul: 1,
    noiseCenterMul: 1,
    chiff: 0.5,
    chiffTau: 0.022,
    brightnessAdd: 0,
    slopeAdd: 0,
    vibratoDepthMul: 0.8,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0,
    ampVib: 0.045,
    gainMul: 1,
    release: 0.1,
  },
  legato: {
    attackMul: 0.45,
    reedAdd: -0.04,
    breathMul: 0.62,
    noiseCenterMul: 0.88,
    chiff: 0.08,
    chiffTau: 0.02,
    brightnessAdd: -0.06,
    slopeAdd: 0.16,
    vibratoDepthMul: 0.68,
    vibratoDelay: 0.15,
    vibratoRateAdd: -0.15,
    ampVib: 0.03,
    gainMul: 0.97,
    release: 0.075,
  },
  staccato: {
    attackMul: 0.24,
    reedAdd: 0.12,
    breathMul: 1.25,
    noiseCenterMul: 1.28,
    chiff: 1.15,
    chiffTau: 0.015,
    brightnessAdd: 0.14,
    slopeAdd: -0.1,
    vibratoDepthMul: 0,
    vibratoDelay: 99,
    vibratoRateAdd: 0,
    ampVib: 0,
    accent: 0.3,
    accentTau: 0.022,
    percussiveTau: 0.07,
    gainMul: 0.96,
    release: 0.045,
  },
  marcato: {
    attackMul: 0.42,
    reedAdd: 0.18,
    breathMul: 1.3,
    noiseCenterMul: 1.15,
    chiff: 1.2,
    chiffTau: 0.026,
    brightnessAdd: 0.22,
    slopeAdd: -0.28,
    vibratoDepthMul: 0.75,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0.05,
    ampVib: 0.04,
    accent: 0.72,
    accentTau: 0.032,
    gainMul: 1.05,
    release: 0.1,
  },
  vibrato: {
    attackMul: 0.9,
    reedAdd: 0.04,
    breathMul: 0.95,
    noiseCenterMul: 1.02,
    chiff: 0.35,
    chiffTau: 0.025,
    brightnessAdd: 0.02,
    slopeAdd: -0.04,
    vibratoDepthMul: 1.9,
    vibratoDelay: 0.07,
    vibratoRateAdd: 0.3,
    ampVib: 0.17,
    gainMul: 1,
    release: 0.11,
  },
};

const DEFAULT_ART: OboeArt = ARTICULATIONS.natural!;

/** Nasal double-reed formant response (about 1.1 kHz and 2.7 kHz). */
function oboeFormant(hz: number, reed: number, brightness: number): number {
  const f1 = Math.exp(-Math.pow((hz - 1150) / 270, 2));
  const f2 = Math.exp(-Math.pow((hz - 2700) / 650, 2));
  const f3 = Math.exp(-Math.pow((hz - 4300) / 900, 2));
  return 0.52 + reed * (0.98 * f1 + 0.62 * f2 + 0.34 * f3 * (0.45 + 0.55 * brightness));
}

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.round(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderOboe(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // ---- variables -----------------------------------------------------------
  const reed = clamp01(ctx.p('reed', 0.49) + art.reedAdd);
  const breath = clamp01(ctx.p('breath', 0.14));
  const attackParam = clamp(ctx.p('attack', 0.04), 0.006, 0.15);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 16), 0, 70);
  const vibratoRate = clamp(ctx.p('vibratoRate', 5.5) + art.vibratoRateAdd, 3.5, 9);
  const brightness = clamp01(ctx.p('brightness', 0.39) + (vel - 0.6) * 0.22 + art.brightnessAdd);

  const f = clamp(ctx.frequency, 90, sr * 0.32);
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
  const accent = art.accent ?? 0;
  const accentTau = art.accentTau ?? 0.03;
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
    if (accent > 0) e *= 1 + accent * Math.exp(-t / accentTau);

    let vib = 0;
    if (vibAmt > 0 && t > art.vibratoDelay) {
      vib = smoothstep(art.vibratoDelay, art.vibratoDelay + 0.24, t);
      if (art.ampVib > 0) e *= 1 + art.ampVib * vib * Math.sin(TAU * vibratoRate * t);
    }
    env[i] = e;
    inc[i] = (f / sr) * (1 + vibAmt * vib * Math.sin(TAU * vibratoRate * t));
  }

  // ---- harmonic spectrum with nasal reed formants --------------------------
  const slope = 1.55 - brightness * 0.62 + art.slopeAdd;
  const maxN = 24;
  const raw: Array<{ n: number; amp: number }> = [];
  let maxAmp = 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = f * n;
    if (fn > nyq * 0.87) break;
    const formant = oboeFormant(fn, reed, brightness);
    // A hint of odd-harmonic hollowing under the reed peaks.
    const thin = 1 - 0.12 * (1 - reed) * (n % 2 === 0 ? 1 : 0);
    const amp = Math.pow(n, -slope) * formant * thin;
    raw.push({ n, amp });
    if (amp > maxAmp) maxAmp = amp;
  }
  const harmonics = raw.filter((h) => h.amp > maxAmp * 0.0018);
  let ampSum = 0;
  for (const h of harmonics) ampSum += h.amp;
  if (harmonics.length === 0 || ampSum <= 0) return;
  const norm = 0.6 / ampSum;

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

  // ---- reed noise + onset burst --------------------------------------------
  const work = ctx.work.subarray(0, active);
  const noise = new Noise('white', ctx.rng.fork());
  const center = clamp((2500 + brightness * 1100 + reed * 800) * art.noiseCenterMul, 600, Math.min(8000, nyq * 0.85));
  const bp = new Biquad(sr, 'bandpass', center, 0.95);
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
  const noiseGain = (0.03 + 0.24 * breath) * art.breathMul * (0.42 + 0.58 * vel);
  const pan = clamp((ctx.note - 70) / 180, -0.15, 0.15);
  radiate(ctx, buf, pressure, 'reed');
  ctx.mix(buf, { gain: velGain, pan });
  ctx.mix(work, { gain: noiseGain, pan: pan * 0.5 });
}

const demoCantabile: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 1.5, velocity: 0.68, articulation: 'natural' },
  { note: 'E4', at: 1.5, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'F4', at: 2, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'G4', at: 2.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 3, duration: 1, velocity: 0.78, articulation: 'natural' },
  { note: 'A4', at: 4, duration: 0.5, velocity: 0.76, articulation: 'marcato', params: { reed: 0.9 } },
  { note: 'G4', at: 4.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 5, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'E4', at: 5.5, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'D4', at: 6, duration: 1.5, velocity: 0.66, articulation: 'natural' },
  { note: 'F4', at: 8, duration: 1, velocity: 0.7, articulation: 'natural' },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 9.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'D5', at: 10, duration: 2, velocity: 0.86, articulation: 'vibrato' },
  { note: 'C5', at: 12, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'Bb4', at: 12.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 13, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'G4', at: 13.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'E4', at: 14, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'D4', at: 14.5, duration: 2, velocity: 0.68, articulation: 'natural' },
];

const demoGigue: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.5, velocity: 0.8, articulation: 'marcato' },
  { note: 'G4', at: 0.5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'A4', at: 1, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'B4', at: 1.5, duration: 0.5, velocity: 0.76, articulation: 'staccato' },
  { note: 'D5', at: 2, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'C5', at: 2.5, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'B4', at: 3, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'A4', at: 3.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'G4', at: 4, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 4.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'B4', at: 5, duration: 1, velocity: 0.82, articulation: 'marcato' },
  { note: 'C5', at: 6, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'D5', at: 6.5, duration: 0.5, velocity: 0.76, articulation: 'staccato' },
  { note: 'E5', at: 7, duration: 0.5, velocity: 0.8, articulation: 'staccato' },
  { note: 'D5', at: 7.5, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'B4', at: 8, duration: 1, velocity: 0.84, articulation: 'vibrato' },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'A4', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'B4', at: 10, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'D5', at: 10.5, duration: 5.5, velocity: 0.88, articulation: 'natural' },
];

export const oboe = defineInstrument({
  id: 'oboe',
  name: 'Oboe',
  family: 'woodwinds',
  description:
    'A reedy, nasal and penetrating double-reed oboe with twin formant peaks around 1.1 and 2.7 kHz, a narrow plaintive vibrato and a crisp reed-noise onset. Sing a baroque cantabile, snap out staccato notes or bloom into wide expressive vibrato.',
  tags: ['acoustic', 'orchestral', 'baroque', 'classical', 'reedy', 'expressive'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Upper harmonic energy — dark, covered oboe (0) to bright, cutting and brilliant (1)',
    },
    {
      key: 'reed',
      label: 'Reed / Nasal Formant',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Strength of the double-reed formant peaks around 1.1 kHz and 2.7 kHz — from smooth to deeply nasal',
    },
    {
      key: 'breath',
      label: 'Breath / Reed Noise',
      min: 0,
      max: 1,
      default: 0.02,
      step: 0.01,
      description: 'Air and reed buzz riding on the tone, plus the chiff at the start of each note',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 70,
      default: 9,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the delayed vibrato in cents (0 = straight, pinched tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 9,
      default: 5.5,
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
      description: 'How quickly the reed speaks — snappy and tongued (low) to soft and swelled (high)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Plain, centred oboe tone with a light reed accent and gentle vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected slur with a soft entry, darker colour and no reed click' },
    { id: 'staccato', label: 'Staccato', description: 'Short, crackling tongued note with a bright reed chirp and quick decay' },
    { id: 'marcato', label: 'Marcato', description: 'Hard-tongued, accented attack with extra reed buzz and biting brightness' },
    { id: 'vibrato', label: 'Espressivo Vibrato', description: 'Wide, singing pitch and amplitude vibrato that starts almost immediately' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.94,
  demos: [
    { name: 'Baroque cantabile', bpm: 72, environment: 'chamber', events: demoCantabile },
    { name: 'Staccato gigue', bpm: 116, environment: 'hall', events: demoGigue },
  ],
  render: renderOboe,
});
