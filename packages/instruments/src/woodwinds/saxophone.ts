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
 * Alto saxophone.
 *
 * A smoky, vocal alto sax: rich even+odd harmonics shaped by warm vocal
 * formants around 800 Hz / 1.65 kHz / 3.2 kHz with a full low-end, breathy
 * air that follows the envelope and a bite of reed noise on the attack.
 * Articulations: natural, subtone, growl, bend (scoop up), fall (pitch drop at
 * the end) and a percussive slap-tongue.
 */

interface SaxArt {
  attackMul: number;
  /** Multiplier on the breath / onset noise level. */
  breathMul: number;
  noiseCenterMul: number;
  /** Tongue / chiff strength (before attack-bite scaling). */
  chiff: number;
  chiffTau: number;
  /** Extra multiplier for the onset burst level. */
  chiffMul: number;
  brightnessAdd: number;
  slopeAdd: number;
  vibratoDepthMul: number;
  vibratoDelay: number;
  vibratoRateAdd: number;
  ampVib: number;
  /** Growl/flutter rate in Hz. */
  growl?: number;
  growlDepth?: number;
  /** Pitch scoop into the note in semitones (negative = start below). */
  scoopSemis?: number;
  scoopTau?: number;
  scoopDip?: number;
  /** Pitch fall at the end of the held note in semitones (negative). */
  fallSemis?: number;
  accent?: number;
  accentTau?: number;
  percussiveTau?: number;
  gainMul: number;
  release: number;
}

const ARTICULATIONS: Record<string, SaxArt> = {
  natural: {
    attackMul: 1,
    breathMul: 1,
    noiseCenterMul: 1,
    chiff: 1,
    chiffTau: 0.028,
    chiffMul: 1,
    brightnessAdd: 0,
    slopeAdd: 0,
    vibratoDepthMul: 1,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0,
    ampVib: 0.055,
    gainMul: 1,
    release: 0.1,
  },
  subtone: {
    attackMul: 1.6,
    breathMul: 2.6,
    noiseCenterMul: 0.72,
    chiff: 0.3,
    chiffTau: 0.04,
    chiffMul: 0.5,
    brightnessAdd: -0.22,
    slopeAdd: 0.45,
    vibratoDepthMul: 0.55,
    vibratoDelay: 0.4,
    vibratoRateAdd: -0.2,
    ampVib: 0.03,
    gainMul: 0.6,
    release: 0.12,
  },
  growl: {
    attackMul: 0.85,
    breathMul: 1.9,
    noiseCenterMul: 1.05,
    chiff: 0.6,
    chiffTau: 0.03,
    chiffMul: 1,
    brightnessAdd: 0.06,
    slopeAdd: -0.1,
    vibratoDepthMul: 0.2,
    vibratoDelay: 0.4,
    vibratoRateAdd: 0,
    ampVib: 0.03,
    growl: 29,
    growlDepth: 0.5,
    gainMul: 1.02,
    release: 0.09,
  },
  bend: {
    attackMul: 0.6,
    breathMul: 1.05,
    noiseCenterMul: 1.05,
    chiff: 0.8,
    chiffTau: 0.035,
    chiffMul: 1,
    brightnessAdd: 0.08,
    slopeAdd: -0.1,
    vibratoDepthMul: 0.85,
    vibratoDelay: 0.32,
    vibratoRateAdd: 0.05,
    ampVib: 0.045,
    scoopSemis: -2.0,
    scoopTau: 0.085,
    scoopDip: 0.3,
    gainMul: 1,
    release: 0.1,
  },
  fall: {
    attackMul: 0.75,
    breathMul: 1.1,
    noiseCenterMul: 1,
    chiff: 0.9,
    chiffTau: 0.03,
    chiffMul: 1,
    brightnessAdd: 0.05,
    slopeAdd: -0.05,
    vibratoDepthMul: 0.7,
    vibratoDelay: 0.3,
    vibratoRateAdd: 0,
    ampVib: 0.04,
    fallSemis: -8,
    gainMul: 1,
    release: 0.07,
  },
  slap: {
    attackMul: 0.15,
    breathMul: 1.35,
    noiseCenterMul: 1.55,
    chiff: 2.0,
    chiffTau: 0.012,
    chiffMul: 1.65,
    brightnessAdd: 0.2,
    slopeAdd: -0.2,
    vibratoDepthMul: 0,
    vibratoDelay: 99,
    vibratoRateAdd: 0,
    ampVib: 0,
    accent: 0.32,
    accentTau: 0.02,
    percussiveTau: 0.055,
    gainMul: 0.86,
    release: 0.04,
  },
};

const DEFAULT_ART: SaxArt = ARTICULATIONS.natural!;

/** Warm, vocal sax formants around 330 Hz, 800 Hz, 1.65 kHz and 3.2 kHz. */
function saxFormant(hz: number, body: number, brightness: number): number {
  const low = Math.exp(-Math.pow((hz - 330) / 150, 2));
  const f1 = Math.exp(-Math.pow((hz - 800) / 330, 2));
  const f2 = Math.exp(-Math.pow((hz - 1650) / 480, 2));
  const f3 = Math.exp(-Math.pow((hz - 3200) / 900, 2));
  return 0.48 + body * (0.45 * low + 0.85 * f1 + 0.55 * f2) + brightness * (0.5 * f3);
}

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.round(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderSax(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // ---- variables -----------------------------------------------------------
  const breath = clamp01(ctx.p('breath', 0.19));
  const body = clamp01(ctx.p('body', 0.65));
  const bite = clamp01(ctx.p('attackBite', 0.45));
  const attackParam = clamp(ctx.p('attack', 0.03), 0.005, 0.14);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 10), 0, 60);
  const vibratoRate = clamp(ctx.p('vibratoRate', 5.2) + art.vibratoRateAdd, 3.5, 8.5);
  const brightness = clamp01(ctx.p('brightness', 0.39) + (vel - 0.6) * 0.22 + art.brightnessAdd);

  const f = clamp(ctx.frequency, 55, sr * 0.3);
  const nyq = sr * 0.5;
  const gate = Math.max(0.005, ctx.gate);
  const att = clamp(attackParam * art.attackMul * (1 - .78 * connection(ctx)) * ctx.rng.range(.85, 1.15) * (1 - 0.32 * bite), 0.003, 0.35);
  const relTau = Math.max(0.01, art.release / 4.5);
  const percTau =
    art.percussiveTau !== undefined ? art.percussiveTau * clamp(Math.pow(220 / f, 0.3), 0.55, 1.65) : 0;

  // Where a fall begins / how long it lasts.
  const fallSemis = art.fallSemis ?? 0;
  const fallStart = fallSemis !== 0 ? Math.max(0.02, gate - clamp(gate * 0.45, 0.16, 0.5)) : 0;
  const fallSpan = fallSemis !== 0 ? gate - fallStart + 0.18 : 1;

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
  const scoopTau = Math.max(0.008, art.scoopTau ?? 0.08);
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
      ratio *= Math.pow(2, (scoopSemis * scoopEnv) / 12);
      scoopEnv *= scoopDecay;
    }
    if (fallSemis !== 0 && t > fallStart) {
      const u = clamp01((t - fallStart) / fallSpan);
      ratio *= Math.pow(2, (fallSemis * Math.pow(u, 1.15)) / 12);
      e *= 1 - 0.5 * u;
    }

    let vib = 0;
    if (vibAmt > 0 && t > art.vibratoDelay) {
      vib = smoothstep(art.vibratoDelay, art.vibratoDelay + 0.28, t);
      if (art.ampVib > 0) e *= 1 + art.ampVib * vib * Math.sin(TAU * vibratoRate * t);
    }
    env[i] = e;
    inc[i] = (f / sr) * ratio * (1 + vibAmt * vib * Math.sin(TAU * vibratoRate * t));
  }

  // ---- harmonic spectrum with warm formants --------------------------------
  const slope = 1.7 - brightness * 0.68 + art.slopeAdd;
  const maxN = 26;
  const raw: Array<{ n: number; amp: number }> = [];
  let maxAmp = 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = f * n;
    if (fn > nyq * 0.86) break;
    const amp = Math.pow(n, -slope) * saxFormant(fn, body, brightness);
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

  // ---- breath noise, onset bite and slap-tongue burst ----------------------
  const work = ctx.work.subarray(0, active);
  const noise = new Noise('white', ctx.rng.fork());
  const lowReg = 1 - smoothstep(140, 320, f);
  const center = clamp(
    (1900 + brightness * 1200 + body * 700) * art.noiseCenterMul * (1 - 0.18 * lowReg) * (0.9 + 0.25 * bite),
    450,
    Math.min(8000, nyq * 0.85),
  );
  const bp = new Biquad(sr, 'bandpass', center, 0.86);
  const chiffTau = Math.max(0.004, art.chiffTau);
  // Attack bite sets how hard the reed noise snaps in at the very start; a
  // fast ~1.5 ms ramp lets the burst speak before the tone blooms.
  const chiffPeak = art.chiff * art.chiffMul * (0.15 + 1.5 * bite);
  const fastRampRate = 1 / 0.0015;
  for (let i = 0; i < active; i++) {
    const t = i / sr;
    const ramp = 1 - Math.exp(-t * fastRampRate);
    const chiff = chiffPeak * ramp * Math.exp(-t / chiffTau);
    work[i] = bp.process(noise.next()) * (env[i]! + chiff);
  }

  fadeTail(buf, sr, 0.016);
  fadeTail(work, sr, 0.016);

  // ---- output ---------------------------------------------------------------
  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.22)) * art.gainMul;
  const noiseGain =
    (0.04 + 0.3 * breath) * art.breathMul * art.chiffMul * (0.42 + 0.58 * vel) * (1 + 0.35 * lowReg);
  const pan = clamp((ctx.note - 65) / 190, -0.14, 0.14);
  radiate(ctx, buf, pressure, 'reed');
  ctx.mix(buf, { gain: velGain, pan });
  ctx.mix(work, { gain: noiseGain, pan: pan * 0.5 });
}

const demoBallad: NoteEvent[] = [
  { note: 'G3', at: 0, duration: 1.5, velocity: 0.6, articulation: 'subtone', params: { breath: 0.7 } },
  { note: 'Bb3', at: 1.5, duration: 0.5, velocity: 0.58, articulation: 'subtone' },
  { note: 'C4', at: 2, duration: 0.5, velocity: 0.64, articulation: 'natural' },
  { note: 'Eb4', at: 2.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 3, duration: 1, velocity: 0.72, articulation: 'natural' },
  { note: 'C4', at: 4, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'G3', at: 5, duration: 1, velocity: 0.58, articulation: 'subtone' },
  { note: 'Bb3', at: 6, duration: 1, velocity: 0.72, articulation: 'bend' },
  { note: 'Eb4', at: 8, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'F4', at: 9, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.76, articulation: 'natural' },
  { note: 'Ab4', at: 10, duration: 0.75, velocity: 0.78, articulation: 'bend' },
  { note: 'G4', at: 11, duration: 0.75, velocity: 0.74, articulation: 'fall' },
  { note: 'F4', at: 12, duration: 1, velocity: 0.62, articulation: 'subtone' },
  { note: 'Eb4', at: 13, duration: 1, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 14, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'C4', at: 14.5, duration: 1.5, velocity: 0.7, articulation: 'fall' },
];

const demoFunk: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.2, velocity: 0.85, articulation: 'slap', params: { attackBite: 0.9 } },
  { note: 'D4', at: 0.5, duration: 0.25, velocity: 0.7, articulation: 'natural' },
  { note: 'F4', at: 0.75, duration: 0.25, velocity: 0.72, articulation: 'natural' },
  { note: 'D4', at: 1, duration: 0.2, velocity: 0.82, articulation: 'slap' },
  { note: 'C4', at: 1.5, duration: 0.25, velocity: 0.7, articulation: 'natural' },
  { note: 'D4', at: 1.75, duration: 0.5, velocity: 0.8, articulation: 'growl' },
  { note: 'D4', at: 2.5, duration: 0.25, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 2.75, duration: 0.5, velocity: 0.8, articulation: 'fall' },
  { note: 'F4', at: 3.5, duration: 0.5, velocity: 0.76, articulation: 'bend' },
  { note: 'D4', at: 4, duration: 0.2, velocity: 0.86, articulation: 'slap' },
  { note: 'F4', at: 4.5, duration: 0.25, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 4.75, duration: 0.25, velocity: 0.74, articulation: 'natural' },
  { note: 'A4', at: 5, duration: 0.5, velocity: 0.82, articulation: 'growl' },
  { note: 'G4', at: 5.5, duration: 0.25, velocity: 0.72, articulation: 'natural' },
  { note: 'F4', at: 5.75, duration: 0.25, velocity: 0.7, articulation: 'natural' },
  { note: 'D4', at: 6, duration: 0.2, velocity: 0.84, articulation: 'slap' },
  { note: 'C4', at: 6.5, duration: 0.5, velocity: 0.66, articulation: 'subtone' },
  { note: 'D4', at: 7.25, duration: 0.5, velocity: 0.78, articulation: 'bend' },
  { note: 'D4', at: 8, duration: 1, velocity: 0.84, articulation: 'growl' },
  { note: 'D4', at: 10.5, duration: 5.5, velocity: 0.8, articulation: 'fall' },
];

export const saxophone = defineInstrument({
  id: 'saxophone',
  name: 'Alto Saxophone',
  family: 'woodwinds',
  description:
    'A smoky, vocal alto sax with warm formants, rich even-and-odd harmonics and breathy air riding the envelope. Play a late-night ballad with subtone, growl, bends and falls, or bark a funky riff full of slap-tongue stabs.',
  tags: ['acoustic', 'jazz', 'sax', 'smoky', 'funk', 'vocal'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.29,
      step: 0.01,
      description: 'Upper-harmonic edge and 3.2 kHz presence — dark, velvety (0) to bright and cutting (1)',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of air noise riding on the tone — from dry and focused to airy and smoky',
    },
    {
      key: 'body',
      label: 'Body / Warmth',
      min: 0,
      max: 1,
      default: 0.26,
      step: 0.01,
      description: 'Strength of the warm vocal body formants around 330–1650 Hz',
    },
    {
      key: 'attackBite',
      label: 'Attack Bite',
      min: 0,
      max: 1,
      default: 0.06,
      step: 0.01,
      description: 'How much reed buzz, attack snap and tongue noise hits the start of each note (0 = soft swell, 1 = hard biting attack)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 10,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the delayed, singing vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 8.5,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0.005,
      max: 0.14,
      default: 0.07,
      step: 0.002,
      unit: 's',
      description: 'How quickly the reed speaks — immediate and articulate (low) to soft and breathy (high)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Full, warm alto sax tone with a light tongued bite and singing delayed vibrato' },
    { id: 'subtone', label: 'Subtone', description: 'Soft, dark and very breathy low-volume tone — intimate late-night ballad playing' },
    { id: 'growl', label: 'Growl', description: 'Rough 29 Hz flutter on tone and breath — dirty, honking rhythm-and-blues growl' },
    { id: 'bend', label: 'Bend', description: 'Scoops up about 2 semitones into the note, starting soft and arriving with a swell' },
    { id: 'fall', label: 'Fall', description: 'Held note slumps ~7 semitones downward at the end while fading away' },
    { id: 'slap', label: 'Slap-Tongue', description: 'Percussive slap-tongue "bap" with a bright noise burst and very short decay' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.94,
  demos: [
    { name: 'Late-night ballad', bpm: 76, environment: 'studio', events: demoBallad },
    { name: 'Funky riff', bpm: 104, environment: 'room', events: demoFunk },
  ],
  render: renderSax,
});
