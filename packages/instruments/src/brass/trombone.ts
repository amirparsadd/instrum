import { connection, radiate, settleAirColumn } from '../air-column';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Tenor/bass trombone.
 *
 * Rich low brass with a broad, warm overtone bloom, a fundamental-heavy low
 * register and a characteristic slide: the "slide" articulation glides up two
 * semitones into the pitch, the "wah" articulation sweeps a plunger formant
 * between a hollow closed colour and an open, brilliant one.
 */

interface TromboneArt {
  attack: number;
  release: number;
  softAttack: boolean;
  brightAdd: number;
  bloomTau: number;
  bloomDepth: number;
  accent: number;
  accentTau: number;
  scoopCents: number;
  scoopTau: number;
  vibDepthMul: number;
  vibDelay: number;
  vibRateAdd: number;
  breathMul: number;
  growl: number;
  growlRate: number;
  sat: number;
  /** Slide-in from this many semitones below the note. */
  slideSemis?: number;
  /** Plunger wah rate in Hz (sweeps the closed↔open colour). */
  wahRate?: number;
  /** Exponential amplitude decay tau (staccato). */
  percTau?: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, TromboneArt> = {
  natural: {
    attack: 0.036,
    release: 0.15,
    softAttack: false,
    brightAdd: 0,
    bloomTau: 0.042,
    bloomDepth: 0.92,
    accent: 0.14,
    accentTau: 0.1,
    scoopCents: -16,
    scoopTau: 0.03,
    vibDepthMul: 1,
    vibDelay: 0.2,
    vibRateAdd: 0,
    breathMul: 1,
    growl: 0,
    growlRate: 27,
    sat: 0,
    gainMul: 1,
  },
  legato: {
    attack: 0.066,
    release: 0.16,
    softAttack: true,
    brightAdd: -0.08,
    bloomTau: 0.07,
    bloomDepth: 0.72,
    accent: 0.04,
    accentTau: 0.12,
    scoopCents: -8,
    scoopTau: 0.05,
    vibDepthMul: 1.15,
    vibDelay: 0.1,
    vibRateAdd: -0.15,
    breathMul: 0.6,
    growl: 0,
    growlRate: 27,
    sat: 0,
    gainMul: 0.98,
  },
  marcato: {
    attack: 0.014,
    release: 0.12,
    softAttack: false,
    brightAdd: 0.18,
    bloomTau: 0.02,
    bloomDepth: 1,
    accent: 0.45,
    accentTau: 0.09,
    scoopCents: -42,
    scoopTau: 0.035,
    vibDepthMul: 0.85,
    vibDelay: 0.26,
    vibRateAdd: 0,
    breathMul: 1.7,
    growl: 0,
    growlRate: 27,
    sat: 1.12,
    gainMul: 1.05,
  },
  staccato: {
    attack: 0.009,
    release: 0.08,
    softAttack: false,
    brightAdd: 0.12,
    bloomTau: 0.018,
    bloomDepth: 0.95,
    accent: 0.3,
    accentTau: 0.06,
    scoopCents: -24,
    scoopTau: 0.015,
    vibDepthMul: 0.2,
    vibDelay: 99,
    vibRateAdd: 0,
    breathMul: 1.5,
    growl: 0,
    growlRate: 27,
    sat: 1.05,
    percTau: 0.12,
    gainMul: 1.02,
  },
  growl: {
    attack: 0.032,
    release: 0.14,
    softAttack: false,
    brightAdd: 0.02,
    bloomTau: 0.05,
    bloomDepth: 0.95,
    accent: 0.16,
    accentTau: 0.1,
    scoopCents: -25,
    scoopTau: 0.035,
    vibDepthMul: 0.8,
    vibDelay: 0.2,
    vibRateAdd: 0,
    breathMul: 1.6,
    growl: 0.78,
    growlRate: 27,
    sat: 1.45,
    gainMul: 1,
  },
  slide: {
    attack: 0.03,
    release: 0.14,
    softAttack: true,
    brightAdd: 0.05,
    bloomTau: 0.04,
    bloomDepth: 0.92,
    accent: 0.12,
    accentTau: 0.08,
    scoopCents: 0,
    scoopTau: 0.02,
    vibDepthMul: 0.9,
    vibDelay: 0.24,
    vibRateAdd: 0,
    breathMul: 1.25,
    growl: 0,
    growlRate: 27,
    sat: 0,
    slideSemis: 2,
    gainMul: 1.02,
  },
  wah: {
    attack: 0.024,
    release: 0.13,
    softAttack: false,
    brightAdd: -0.02,
    bloomTau: 0.03,
    bloomDepth: 1,
    accent: 0.12,
    accentTau: 0.08,
    scoopCents: -12,
    scoopTau: 0.025,
    vibDepthMul: 1,
    vibDelay: 0.3,
    vibRateAdd: 0,
    breathMul: 1,
    growl: 0,
    growlRate: 27,
    sat: 1.1,
    wahRate: 3.4,
    gainMul: 0.92,
  },
};

const DEFAULT_ART: TromboneArt = ARTICULATIONS.natural!;

const SINE_N = 4096;
const SINE = new Float32Array(SINE_N + 1);
for (let i = 0; i <= SINE_N; i++) SINE[i] = Math.sin((TAU * i) / SINE_N);

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

function shape(x: number, drive: number): number {
  const y = clamp(x * drive, -3, 3);
  const y2 = y * y;
  return (y * (27 + y2)) / (27 + 9 * y2);
}

/** Trombone bell response: warm low-mid body, broad shout around 1.1–1.9 kHz, modest top. */
function tromboneFormant(freq: number, body: number): number {
  return (
    0.48 +
    gauss(freq, 320, 150, 0.34 + 0.3 * body) +
    gauss(freq, 620, 260, 0.3 + 0.36 * body) +
    gauss(freq, 1150, 350, 0.42) +
    gauss(freq, 1900, 520, 0.34) +
    gauss(freq, 2750, 760, 0.28)
  );
}

/** Plunger closed colour: hollow, nasal around 500 Hz, rolled off above ~1 kHz. */
function closedShape(freq: number): number {
  const lp = 1 / (1 + Math.pow(freq / 880, 4));
  return (0.32 + 1.15 * gauss(freq, 520, 280, 1)) * lp;
}

/** Plunger fully open colour: broad mid boost. */
function openShape(freq: number): number {
  return 0.86 + 0.5 * gauss(freq, 1750, 750, 1);
}

function renderTrombone(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const invSr = 1 / sr;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 35, sr * 0.4);
  const nyquist = sr * 0.5;

  const brightness = clamp01(ctx.p('brightness', 0.34));
  const bloom = clamp01(ctx.p('bloom', 0.62));
  const breath = clamp01(ctx.p('breath', 0.14));
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 16), 0, 100);
  const vibratoRate = clamp(ctx.p('vibratoRate', 4.8), 2.5, 9);
  const body = clamp01(ctx.p('body', 0.78));

  const effBright = clamp01(brightness + (vel - 0.6) * 0.36 + art.brightAdd);
  const slopeDark = 2.75 - 0.7 * effBright + (1 - body) * 0.12;
  const slopeBright = 1.62 - 0.86 * effBright;
  const hasWah = art.wahRate !== undefined;

  const harmonics: Array<{ n: number; dark: number; bright: number }> = [];
  let ampSum = 0;
  const maxN = f < 120 ? 40 : 32;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    if (fn > nyquist * 0.92) break;
    const form = tromboneFormant(fn, body);
    let dark = form * Math.pow(n, -slopeDark);
    let bright = form * Math.pow(n, -slopeBright);
    if (n === 1) {
      dark *= 1.12;
      bright *= 1.08;
    }
    if (hasWah) {
      dark *= closedShape(fn);
      bright *= openShape(fn);
    }
    if (Math.max(dark, bright) < 1e-5) continue;
    harmonics.push({ n, dark, bright });
    ampSum += Math.max(dark, bright);
  }
  if (harmonics.length === 0 || ampSum <= 0) return;

  if (art.growl > 0.01) {
    const base = harmonics[0]!;
    if (f * 1.5 < nyquist * 0.8) {
      const subDark = base.dark * 0.42 * art.growl;
      const subBright = base.bright * 0.42 * art.growl;
      harmonics.push({ n: 0.5, dark: subDark, bright: subBright });
      harmonics.push({ n: 1.5, dark: subDark * 0.75, bright: subBright * 0.75 });
      ampSum += Math.max(subDark, subBright) * 1.75;
    }
  }
  const norm = (hasWah ? 0.76 : 0.72) / ampSum;

  const gate = Math.max(0.01, ctx.gate);
  const releaseTau = art.release / 4.5;
  const attack = clamp(art.attack * (1 - .78 * connection(ctx)) * ctx.rng.range(.83, 1.16) * clamp(Math.pow(170 / f, 0.22), 0.85, 1.5), 0.004, 0.35);

  let effectiveHold = gate;
  if (art.percTau !== undefined) effectiveHold = Math.min(gate, attack + art.percTau * 6.5);
  const needed = Math.min(ctx.samples, Math.ceil((effectiveHold + releaseTau * 7 + 0.008) * sr));
  if (needed <= 0) return;

  const inc = new Float32Array(needed);
  const tabAF = new Float32Array(needed);
  const tabBF = new Float32Array(needed);
  const tabAS = new Float32Array(needed);
  const tabBS = new Float32Array(needed);

  const bloomDepth = clamp(art.bloomDepth * (0.28 + 0.78 * bloom) * (0.72 + 0.32 * vel), 0, 1);
  const tauFast = Math.max(0.005, art.bloomTau * (0.6 + 0.9 * bloom));
  const tauSlow = tauFast * 2.6;
  const fastMul = Math.exp(-invSr / tauFast);
  const slowMul = Math.exp(-invSr / tauSlow);

  const accent = art.accent * (0.55 + 0.6 * vel);
  const accentDecay = Math.exp(-invSr / Math.max(0.005, art.accentTau));
  const percDecay = art.percTau !== undefined ? Math.exp(-invSr / art.percTau) : 1;
  const relDecay = Math.exp(-invSr / releaseTau);

  const scoopCents = art.scoopCents * (0.6 + 0.5 * vel) * ctx.rng.range(.72, 1.27);
  const scoopAmt = scoopCents !== 0 ? Math.pow(2, scoopCents / 1200) - 1 : 0;
  const scoopDecay = scoopAmt !== 0 ? Math.exp(-invSr / Math.max(0.004, art.scoopTau)) : 1;

  const vibAmt = Math.pow(2, (clamp(vibratoDepth, 0, 100) * art.vibDepthMul) / 1200) - 1;
  const vibRate = clamp(vibratoRate + art.vibRateAdd, 2, 10);
  const vibInc = vibRate * invSr;
  const hasVib = vibAmt > 0.0002 && art.vibDelay < 10;

  const growl = art.growl;
  const gInc1 = art.growlRate * invSr;
  const gInc2 = art.growlRate * 1.37 * invSr;

  const slideSemis = art.slideSemis ?? 0;
  const slideAmt = slideSemis > 0 ? Math.pow(2, -slideSemis / 12) : 1;
  const slideTime = slideSemis > 0 ? Math.min(0.15, Math.max(0.06, gate * 0.65)) : 0;
  const wahInc = (art.wahRate ?? 0) * invSr;

  const baseInc = f * invSr;
  const gateSample = gate * sr;
  let accentCur = 1;
  let percCur = 1;
  let relCur = 1;
  let fastCur = 1;
  let slowCur = 1;
  let scoopCur = 1;
  let gPh1 = 0;
  let gPh2 = 0.3;
  let vPh = 0;
  let wahPh = 0;

  for (let i = 0; i < needed; i++) {
    const t = i * invSr;
    let a: number;
    if (t < attack) {
      const u = t / attack;
      a = art.softAttack ? u * u * (3 - 2 * u) : u;
    } else {
      a = 1;
    }
    if (i > gateSample) relCur *= relDecay;
    accentCur *= accentDecay;
    percCur *= percDecay;
    fastCur *= fastMul;
    slowCur *= slowMul;
    if (scoopCur > 0.0005) scoopCur *= scoopDecay;
    else scoopCur = 0;

    const bRawF = bloomDepth * (1 - fastCur);
    const bRawS = bloomDepth * (1 - slowCur);
    let env = a * (1 + accent * accentCur) * percCur * relCur;
    let ratio = 1;
    if (scoopCur > 0) ratio += scoopAmt * scoopCur;

    let bF = bRawF;
    let bS = bRawS;
    if (slideSemis > 0 && t < slideTime) {
      const rem = 1 - t / slideTime;
      ratio *= 1 + (slideAmt - 1) * rem * rem;
      bF = bRawF * (1 - rem);
      bS = bRawS * (1 - rem);
    }
    if (hasWah) {
      wahPh += wahInc;
      if (wahPh >= 1) wahPh -= 1;
      const w = 0.5 - 0.5 * Math.cos(TAU * wahPh);
      bF = bloomDepth * w;
      bS = bF;
      env *= 0.78 + 0.22 * w;
    }
    if (growl > 0) {
      gPh1 += gInc1;
      if (gPh1 >= 1) gPh1 -= 1;
      gPh2 += gInc2;
      if (gPh2 >= 1) gPh2 -= 1;
      const m = SINE[(gPh1 * SINE_N) | 0]! * 0.62 + SINE[(gPh2 * SINE_N) | 0]! * 0.38;
      env *= 1 - growl * 0.56 * (0.5 - 0.5 * m);
      ratio += m * 0.013 * growl;
    }
    if (hasVib && t > art.vibDelay) {
      const v = Math.min(1, (t - art.vibDelay) / 0.18);
      vPh += vibInc;
      if (vPh >= 1) vPh -= 1;
      ratio += vibAmt * v * v * (3 - 2 * v) * SINE[(vPh * SINE_N) | 0]!;
    }
    if (ratio < 0.25) ratio = 0.25;
    else if (ratio > 1.12) ratio = 1.12;

    inc[i] = baseInc * ratio;
    tabAF[i] = env * (1 - bF);
    tabBF[i] = env * bF;
    tabAS[i] = env * (1 - bS);
    tabBS[i] = env * bS;
  }

  const tone = new Float32Array(needed);
  const pressure = settleAirColumn(ctx, inc, .65);
  for (const h of harmonics) {
    const dAmp = h.dark * norm;
    const bAmp = h.bright * norm;
    const mult = h.n;
    const slow = mult * f > 850;
    const tA = slow ? tabAS : tabAF;
    const tB = slow ? tabBS : tabBF;
    let phase = ctx.rng.range(0, .08);
    for (let i = 0; i < needed; i++) {
      phase += inc[i]! * mult;
      if (phase >= 1) phase -= 1;
      const p = phase * SINE_N;
      const idx = p | 0;
      const fr = p - idx;
      const s = SINE[idx]! + (SINE[idx + 1]! - SINE[idx]!) * fr;
      tone[i]! += s * (dAmp * tA[i]! + bAmp * tB[i]!);
    }
  }

  if (art.sat > 0) {
    for (let i = 0; i < needed; i++) tone[i] = shape(tone[i]!, art.sat);
  }
  radiate(ctx, tone, pressure, 'lip');
  const fadeN = Math.min(needed, Math.floor(0.006 * sr));
  for (let i = 0; i < fadeN; i++) tone[needed - 1 - i]! *= i / fadeN;

  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.12)) * art.gainMul;
  const centerPan = clamp((ctx.note - 56) / 150, -0.18, 0.18);
  ctx.mix(tone, { gain: velGain, pan: centerPan });

  if (breath > 0.001) {
    const noise = new Noise('white', ctx.rng.fork());
    const center = clamp(1200 + effBright * 1700 + (hasWah ? -150 : 0), 400, 7000);
    const bp = new Biquad(sr, 'bandpass', center, 0.65);
    const chiffDecay = Math.exp(-invSr / (0.02 + 0.014 * (1 - effBright)));
    const noiseGain = breath * art.breathMul * (0.3 + 0.7 * vel) * 0.085;
    const steady = 0.15 + 0.1 * vel;
    const rampInc = invSr / Math.max(0.002, attack * 0.8);
    let chiff = 1;
    let ramp = 0;
    for (let i = 0; i < needed; i++) {
      chiff *= chiffDecay;
      ramp += rampInc;
      if (ramp > 1) ramp = 1;
      const e = tabAF[i]! + tabBF[i]!;
      ctx.work[i] = bp.process(noise.next()) * ramp * (e * steady + chiff * 1.02);
    }
    ctx.mix(ctx.work, { gain: noiseGain, pan: centerPan, length: needed });
  }
}

const demoSwagger: NoteEvent[] = [
  { note: 'Bb2', at: 0, duration: 1, velocity: 0.86, articulation: 'marcato' },
  { note: 'F3', at: 1, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'Bb3', at: 1.5, duration: 0.5, velocity: 0.84, articulation: 'natural' },
  { note: 'A3', at: 2, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'Ab3', at: 2.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'G3', at: 3, duration: 1, velocity: 0.84, articulation: 'slide' },
  { note: 'F3', at: 4, duration: 1, velocity: 0.86, articulation: 'growl' },
  { note: 'Eb3', at: 5, duration: 0.5, velocity: 0.8, articulation: 'marcato' },
  { note: 'D3', at: 5.5, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'Eb3', at: 6, duration: 0.5, velocity: 0.8, articulation: 'staccato' },
  { note: 'F3', at: 6.5, duration: 0.5, velocity: 0.82, articulation: 'slide' },
  { note: 'G3', at: 7, duration: 1, velocity: 0.86, articulation: 'natural' },
  { note: 'Ab3', at: 8, duration: 0.5, velocity: 0.8, articulation: 'legato' },
  { note: 'G3', at: 8.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'F3', at: 9, duration: 1.5, velocity: 0.86, articulation: 'wah' },
  { note: 'Bb2', at: 10.5, duration: 0.5, velocity: 0.78, articulation: 'staccato' },
  { note: 'D3', at: 11, duration: 0.5, velocity: 0.8, articulation: 'marcato' },
  { note: 'F3', at: 11.5, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'Bb3', at: 12, duration: 2, velocity: 0.9, articulation: 'natural', params: { brightness: 0.65, bloom: 0.75 } },
  { note: 'Bb2', at: 14, duration: 2, velocity: 0.84, articulation: 'wah', params: { brightness: 0.55 } },
];

const demoBallad: NoteEvent[] = [
  { note: 'Bb3', at: 0, duration: 1.5, velocity: 0.78, articulation: 'slide' },
  { note: 'D4', at: 0, duration: 1.5, velocity: 0.6, articulation: 'legato', pan: -0.18 },
  { note: 'C4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'Bb3', at: 2, duration: 1, velocity: 0.76, articulation: 'natural', params: { vibratoDepth: 30 } },
  { note: 'G3', at: 3, duration: 1, velocity: 0.72, articulation: 'legato' },
  { note: 'F3', at: 4, duration: 1.5, velocity: 0.8, articulation: 'wah' },
  { note: 'D3', at: 4, duration: 1.5, velocity: 0.58, articulation: 'legato', pan: 0.16 },
  { note: 'Eb3', at: 5.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'F3', at: 6, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'G3', at: 6.5, duration: 1.5, velocity: 0.84, articulation: 'natural' },
  { note: 'Ab3', at: 8, duration: 1, velocity: 0.82, articulation: 'growl' },
  { note: 'G3', at: 9, duration: 1, velocity: 0.76, articulation: 'slide' },
  { note: 'F3', at: 10, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'D3', at: 10.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'Eb3', at: 11, duration: 1, velocity: 0.76, articulation: 'wah', params: { breath: 0.45 } },
  { note: 'Bb2', at: 13, duration: 3, velocity: 0.86, articulation: 'natural', params: { bloom: 0.7 } },
];

export const trombone = defineInstrument({
  id: 'trombone',
  name: 'Trombone',
  family: 'brass',
  description:
    'A rich tenor-bass trombone with a broad, warm overtone bloom, a fat low register, lip-slur legato, rough growl, a plunger wah and the signature two-semitone slide smear into the note.',
  tags: ['brass', 'jazz', 'big-band', 'orchestral', 'warm', 'slide'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.34,
      step: 0.01,
      description: 'Spectral tilt — dark, mellow low brass (0) to a bright brassy shout (1)',
    },
    {
      key: 'bloom',
      label: 'Brass Bloom',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Broadness and strength of the overtone bloom opening after the attack',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Air noise in the attack and the steady breath bed',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 50,
      default: 4,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the lip vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3,
      max: 7.5,
      default: 4.8,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'body',
      label: 'Low Body',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'Warmth and weight of the 300–650 Hz body resonance',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Full, singing trombone tone with a broad blooming attack' },
    { id: 'legato', label: 'Legato', description: 'Smooth lip-slur connection with a soft start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Accented, brassy punch with a fast pitch scoop and blat' },
    { id: 'staccato', label: 'Staccato', description: 'Short, tight tongued note with a quick pop' },
    { id: 'growl', label: 'Growl', description: 'Rough flutter-tongued growl with subharmonic buzz and drive' },
    { id: 'slide', label: 'Slide Smear', description: 'Glissando up into the note from two semitones below with blooming tone' },
    { id: 'wah', label: 'Plunger Wah', description: 'Plunger mute sweeping between a hollow closed colour and an open, bright one' },
  ],
  defaultArticulation: 'natural',
  tail: 1.4,
  gain: 0.95,
  demos: [
    { name: 'Big band swagger', bpm: 112, environment: 'studio', events: demoSwagger },
    { name: 'Blue smear ballad', bpm: 80, environment: 'room', events: demoBallad },
  ],
  render: renderTrombone,
});
