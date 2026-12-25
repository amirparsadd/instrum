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
 * Concert flute.
 *
 * A silvery, breathy orchestral flute: a nearly-pure harmonic series (few
 * partials, gently brightened by breath pressure), a band-passed breath-noise
 * layer that follows the envelope with an extra chiff burst at the onset, and
 * a delayed, expressive vibrato. Flutter-tonguing adds a fast 27 Hz amplitude /
 * breath flutter, overblowing lifts the octave partials, and breathy playing
 * swaps tone for air.
 */

interface FluteArt {
  /** Multiplier on the attack parameter. */
  attackMul: number;
  /** Multiplier on breath-noise amount. */
  breathMul: number;
  /** Strength of the onset chiff accent on the breath noise. */
  chiff: number;
  /** Decay time constant of the chiff burst (seconds). */
  chiffTau: number;
  /** Noise band-pass centre multiplier. */
  noiseCenterMul: number;
  brightnessAdd: number;
  /** Added to the spectral tilt exponent (+ = darker, fewer highs). */
  slopeAdd: number;
  vibratoDepthMul: number;
  vibratoDelay: number;
  vibratoRateAdd: number;
  /** Amplitude vibrato depth (fraction of level). */
  ampVib: number;
  /** Flutter-tonguing rate in Hz (amplitude + breath flutter). */
  flutter?: number;
  flutterDepth?: number;
  /** Blow into the upper octave: even partials dominate. */
  overblow?: boolean;
  /** Accented attack envelope. */
  accent?: number;
  accentTau?: number;
  /** Percussive exponential decay time constant (staccato), scaled by pitch. */
  percussiveTau?: number;
  gainMul: number;
  /** Release time to near-silence after the gate (seconds). */
  release: number;
}

const ARTICULATIONS: Record<string, FluteArt> = {
  natural: {
    attackMul: 1,
    breathMul: 1,
    chiff: 0.45,
    chiffTau: 0.045,
    noiseCenterMul: 1,
    brightnessAdd: 0,
    slopeAdd: 0,
    vibratoDepthMul: 1,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0,
    ampVib: 0.06,
    gainMul: 1,
    release: 0.09,
  },
  legato: {
    attackMul: 0.42,
    breathMul: 0.72,
    chiff: 0.06,
    chiffTau: 0.03,
    noiseCenterMul: 0.88,
    brightnessAdd: -0.05,
    slopeAdd: 0.14,
    vibratoDepthMul: 0.88,
    vibratoDelay: 0.14,
    vibratoRateAdd: -0.12,
    ampVib: 0.05,
    gainMul: 0.98,
    release: 0.07,
  },
  staccato: {
    attackMul: 0.22,
    breathMul: 1.2,
    chiff: 1.15,
    chiffTau: 0.022,
    noiseCenterMul: 1.12,
    brightnessAdd: 0.12,
    slopeAdd: -0.12,
    vibratoDepthMul: 0,
    vibratoDelay: 99,
    vibratoRateAdd: 0,
    ampVib: 0,
    percussiveTau: 0.075,
    gainMul: 0.95,
    release: 0.045,
  },
  flutter: {
    attackMul: 1,
    breathMul: 1.55,
    chiff: 0.7,
    chiffTau: 0.035,
    noiseCenterMul: 1.05,
    brightnessAdd: 0.06,
    slopeAdd: -0.06,
    vibratoDepthMul: 0.3,
    vibratoDelay: 0.35,
    vibratoRateAdd: 0,
    ampVib: 0.03,
    flutter: 27.5,
    flutterDepth: 0.62,
    gainMul: 0.98,
    release: 0.08,
  },
  overblown: {
    attackMul: 0.5,
    breathMul: 1.3,
    chiff: 0.85,
    chiffTau: 0.03,
    noiseCenterMul: 1.18,
    brightnessAdd: 0.28,
    slopeAdd: -0.45,
    vibratoDepthMul: 0.8,
    vibratoDelay: 0.24,
    vibratoRateAdd: 0.12,
    ampVib: 0.05,
    overblow: true,
    gainMul: 1.02,
    release: 0.09,
  },
  breathy: {
    attackMul: 0.85,
    breathMul: 2.2,
    chiff: 0.6,
    chiffTau: 0.06,
    noiseCenterMul: 1.32,
    brightnessAdd: -0.08,
    slopeAdd: 0.5,
    vibratoDepthMul: 0.55,
    vibratoDelay: 0.36,
    vibratoRateAdd: -0.1,
    ampVib: 0.035,
    gainMul: 0.8,
    release: 0.11,
  },
};

const DEFAULT_ART: FluteArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.round(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderFlute(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // ---- variables -----------------------------------------------------------
  const breath = clamp01(ctx.p('breath', 0.29));
  const tone = clamp01(ctx.p('tone', 0.34));
  const attackParam = clamp(ctx.p('attack', 0.055), 0.008, 0.2);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 14), 0, 80);
  const vibratoRate = clamp(ctx.p('vibratoRate', 5.2) + art.vibratoRateAdd, 3, 9);
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.6) * 0.22 + art.brightnessAdd);

  const f = clamp(ctx.frequency, 80, sr * 0.35);
  const nyq = sr * 0.5;
  const gate = Math.max(0.005, ctx.gate);
  const att = clamp(attackParam * art.attackMul * (1 - .78 * connection(ctx)) * ctx.rng.range(.85, 1.15), 0.004, 0.4);
  const relTau = Math.max(0.01, art.release / 4.5);
  const percTau =
    art.percussiveTau !== undefined ? art.percussiveTau * clamp(Math.pow(440 / f, 0.28), 0.5, 1.7) : 0;

  // Only synthesise up to the point where the envelope is inaudible.
  let tActive: number;
  if (percTau > 0) tActive = gate <= att + percTau * 7 ? gate + relTau * 7 : att + percTau * 7;
  else tActive = gate + relTau * 7;
  const active = Math.max(1, Math.min(ctx.samples, Math.ceil(tActive * sr)));

  // ---- envelope + pitch-increment tables ------------------------------------
  const env = new Float32Array(active);
  const inc = new Float32Array(active);
  const vibAmt = vibratoDepth * art.vibratoDepthMul * 0.0005776; // ratio per cent (small-angle)
  const flutterHz = art.flutter ?? 0;
  const flutterDepth = art.flutterDepth ?? 0;
  const accent = art.accent ?? 0;
  const accentTau = art.accentTau ?? 0.035;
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
    if (flutterDepth > 0 && flutterHz > 0) {
      e *= 1 - flutterDepth * 0.5 * (1 - Math.cos(TAU * flutterHz * t));
    }
    if (accent > 0) e *= 1 + accent * Math.exp(-t / accentTau);

    let vib = 0;
    if (vibAmt > 0 && t > art.vibratoDelay) {
      vib = smoothstep(art.vibratoDelay, art.vibratoDelay + 0.3, t);
      if (art.ampVib > 0) e *= 1 + art.ampVib * vib * Math.sin(TAU * vibratoRate * t);
    }
    env[i] = e;
    inc[i] = (f / sr) * (1 + vibAmt * vib * Math.sin(TAU * vibratoRate * t));
  }

  // ---- harmonic spectrum ----------------------------------------------------
  // Flute: few partials; brightness/tone/velocity open the upper series.
  const slope = 3.45 - brightness * 1.4 - tone * 0.65 + art.slopeAdd;
  const maxN = 12;
  const raw: Array<{ n: number; amp: number }> = [];
  let maxAmp = 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = f * n;
    if (fn > nyq * 0.86) break;
    let amp = Math.pow(n, -slope);
    if (n >= 3) amp *= 0.85 + 0.3 * tone;
    if (art.overblow) {
      if (n === 1) amp *= 0.6;
      else if (n === 2) amp *= 2.7;
      else if (n === 3) amp *= 1.5;
      else if (n === 4) amp *= 2.1;
      else if (n === 6) amp *= 1.7;
      else amp *= 1.25;
    }
    raw.push({ n, amp });
    if (amp > maxAmp) maxAmp = amp;
  }
  const harmonics = raw.filter((h) => h.amp > maxAmp * 0.0015);
  let ampSum = 0;
  for (const h of harmonics) ampSum += h.amp;
  if (harmonics.length === 0 || ampSum <= 0) return;
  const norm = 0.62 / ampSum;

  // ---- additive tone --------------------------------------------------------
  const buf = new Float32Array(active);
  const pressure = settleAirColumn(ctx, inc, 1.2);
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

  // ---- shaped breath noise with onset chiff ---------------------------------
  const work = ctx.work.subarray(0, active);
  const noise = new Noise('white', ctx.rng.fork());
  const registerAir = 0.78 + 0.22 * clamp(f / 440, 0.35, 1.2);
  const center = clamp(
    (1400 + tone * 2300 + brightness * 1000) * registerAir * art.noiseCenterMul,
    500,
    Math.min(7800, nyq * 0.85),
  );
  const bp = new Biquad(sr, 'bandpass', center, 0.85);
  const bore = new Biquad(sr, 'bandpass', f * 2, 8);
  const chiffTau = Math.max(0.006, art.chiffTau);
  for (let i = 0; i < active; i++) {
    const t = i / sr;
    const chiff = .42 + (.58 + art.chiff) * Math.exp(-t / chiffTau);
    const air = noise.next();
    work[i] = (bp.process(air) + 1.35 * bore.process(air)) * env[i]! * chiff;
  }

  fadeTail(buf, sr, 0.016);
  fadeTail(work, sr, 0.016);

  // ---- output ---------------------------------------------------------------
  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.25)) * art.gainMul;
  const noiseGain = (0.05 + 0.36 * breath) * art.breathMul * (0.45 + 0.55 * vel);
  const pan = clamp((ctx.note - 68) / 180, -0.18, 0.18);
  radiate(ctx, buf, pressure, 'jet');
  ctx.mix(buf, { gain: velGain, pan });
  ctx.mix(work, { gain: noiseGain, pan: pan * 0.6 });
}

const demoAir: NoteEvent[] = [
  { note: 'Db4', at: 0, duration: 1.5, velocity: 0.6, articulation: 'natural' },
  { note: 'F4', at: 1.5, duration: 0.5, velocity: 0.56, articulation: 'legato' },
  { note: 'Ab4', at: 2, duration: 1, velocity: 0.64, articulation: 'legato' },
  { note: 'Bb4', at: 3, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'Ab4', at: 3.5, duration: 0.5, velocity: 0.6, articulation: 'natural' },
  { note: 'F4', at: 4, duration: 1.5, velocity: 0.58, articulation: 'breathy', params: { breath: 0.75 } },
  { note: 'Db4', at: 5.5, duration: 0.5, velocity: 0.54, articulation: 'breathy' },
  { note: 'Eb4', at: 6, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'F4', at: 6.5, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'Ab4', at: 7, duration: 1, velocity: 0.7, articulation: 'flutter' },
  { note: 'Db5', at: 8, duration: 1.5, velocity: 0.82, articulation: 'natural' },
  { note: 'C5', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'Bb4', at: 10, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'Ab4', at: 10.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 11, duration: 0.5, velocity: 0.58, articulation: 'flutter' },
  { note: 'Gb4', at: 11.5, duration: 0.5, velocity: 0.6, articulation: 'legato' },
  { note: 'Ab4', at: 12, duration: 1.5, velocity: 0.68, articulation: 'natural' },
  { note: 'Db4', at: 13.5, duration: 2.5, velocity: 0.58, articulation: 'breathy' },
];

const demoBirds: NoteEvent[] = [
  { note: 'G5', at: 0, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'B5', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'staccato' },
  { note: 'D6', at: 1, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'B5', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'flutter' },
  { note: 'A5', at: 2, duration: 0.5, velocity: 0.78, articulation: 'overblown' },
  { note: 'G5', at: 2.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D5', at: 3, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'G5', at: 3.5, duration: 0.5, velocity: 0.62, articulation: 'breathy' },
  { note: 'C6', at: 4, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'E6', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'C6', at: 5, duration: 0.5, velocity: 0.66, articulation: 'flutter' },
  { note: 'A5', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'overblown' },
  { note: 'F5', at: 6, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'E5', at: 6.5, duration: 0.5, velocity: 0.62, articulation: 'legato' },
  { note: 'D5', at: 7, duration: 1, velocity: 0.6, articulation: 'breathy' },
  { note: 'G5', at: 8, duration: 0.5, velocity: 0.68, articulation: 'flutter' },
  { note: 'B5', at: 8.5, duration: 0.5, velocity: 0.7, articulation: 'flutter' },
  { note: 'D6', at: 9, duration: 1.5, velocity: 0.78, articulation: 'overblown', params: { tone: 0.85 } },
  { note: 'G5', at: 10.5, duration: 1.5, velocity: 0.66, articulation: 'flutter' },
  { note: 'D6', at: 12, duration: 4, velocity: 0.84, articulation: 'natural' },
];

export const flute = defineInstrument({
  id: 'flute',
  name: 'Concert Flute',
  family: 'woodwinds',
  description:
    'A silvery, breathy concert flute with an airy low register, band-passed breath noise and a soft chiff at the onset. Flutter-tongue, overblow and whispery breathy playing turn one pure tube into many colours.',
  tags: ['acoustic', 'orchestral', 'classical', 'airy', 'bright', 'solo'],
  params: [
    {
      key: 'breath',
      label: 'Breath / Air Noise',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Amount of moving air around the tone — from a focused, clear flute to a windy whisper',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.23,
      step: 0.01,
      description: 'Upper-harmonic energy and air-band presence — mellow and hollow (0) to brilliant and silvery (1)',
    },
    {
      key: 'tone',
      label: 'Tone Colour',
      min: 0,
      max: 1,
      default: 0.15,
      step: 0.01,
      description: 'Pure wooden pipe (0) to metallic silver edge with brighter, higher air noise (1)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 8,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the delayed breath vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 7.5,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'attack',
      label: 'Attack / Chiff',
      min: 0.008,
      max: 0.16,
      default: 0.14,
      step: 0.002,
      unit: 's',
      description: 'Softness of the breath onset — longer values give a gentle, blooming entry',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Clear, singing flute tone with a soft chiff and delayed vibrato' },
    { id: 'legato', label: 'Legato', description: 'Soft, connected slur with no chiff and a gentle earlier vibrato' },
    { id: 'staccato', label: 'Staccato', description: 'Short, chirping "tu" attack with a bright chiff and quick decay' },
    { id: 'flutter', label: 'Flutter-Tongue', description: 'Rolled 27 Hz flutter on both tone and breath — purring and agitated' },
    { id: 'overblown', label: 'Overblown', description: 'Blown into the upper octave: lifted even partials and a bright, reedy edge' },
    { id: 'breathy', label: 'Breathy', description: 'Airy and whispery, with soft attack, dark pitch and heavy moving breath noise' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.94,
  demos: [
    { name: 'Clair de lune air', bpm: 76, environment: 'chamber', events: demoAir },
    { name: 'Bird-like arpeggio', bpm: 100, environment: 'hall', events: demoBirds },
  ],
  render: renderFlute,
});
