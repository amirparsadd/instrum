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
 * Bb trumpet.
 *
 * Additive brass synthesis: a phase-locked harmonic series whose upper
 * harmonics bloom open over the first 30–100 ms after the attack ("brass
 * blat"), shaped by the bell formants, lip-buzz flutter for growl, breath and
 * sizzle noise at the attack, and an onset pitch scoop on hard articulations.
 * A harmon mute narrows the formant to a thin, nasal, buzzy colour.
 */

interface TrumpetArt {
  /** Linear attack time in seconds. */
  attack: number;
  /** Release time (~ -40 dB after this many seconds past the gate). */
  release: number;
  softAttack: boolean;
  /** Added to the velocity/brightness-derived effective brightness. */
  brightAdd: number;
  /** Base overtone-bloom time constant (s). */
  bloomTau: number;
  /** Fraction of dark→bright contrast that the bloom reaches (0..1). */
  bloomDepth: number;
  accent: number;
  accentTau: number;
  /** Onset scoop in cents (negative = start flat and rise). */
  scoopCents: number;
  scoopTau: number;
  vibDepthMul: number;
  vibDelay: number;
  vibRateAdd: number;
  breathMul: number;
  /** Lip-growl depth 0..1. */
  growl: number;
  growlRate: number;
  /** Waveshaper drive (0 = clean). */
  sat: number;
  /** Harmon mute spectral colour. */
  mute: boolean;
  /** Second-order pitch fall at the end of the note (semitones down; 0 = off). */
  fallSemis?: number;
  /** Exponential amplitude decay tau during the gate (staccato). */
  percTau?: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, TrumpetArt> = {
  natural: {
    attack: 0.026,
    release: 0.13,
    softAttack: false,
    brightAdd: 0,
    bloomTau: 0.03,
    bloomDepth: 0.9,
    accent: 0.16,
    accentTau: 0.08,
    scoopCents: -14,
    scoopTau: 0.022,
    vibDepthMul: 1,
    vibDelay: 0.16,
    vibRateAdd: 0,
    breathMul: 1,
    growl: 0,
    growlRate: 30,
    sat: 0,
    mute: false,
    gainMul: 1,
  },
  legato: {
    attack: 0.055,
    release: 0.15,
    softAttack: true,
    brightAdd: -0.08,
    bloomTau: 0.058,
    bloomDepth: 0.72,
    accent: 0.04,
    accentTau: 0.1,
    scoopCents: -8,
    scoopTau: 0.045,
    vibDepthMul: 1.18,
    vibDelay: 0.08,
    vibRateAdd: -0.15,
    breathMul: 0.6,
    growl: 0,
    growlRate: 30,
    sat: 0,
    mute: false,
    gainMul: 0.98,
  },
  marcato: {
    attack: 0.011,
    release: 0.11,
    softAttack: false,
    brightAdd: 0.2,
    bloomTau: 0.016,
    bloomDepth: 1,
    accent: 0.48,
    accentTau: 0.075,
    scoopCents: -56,
    scoopTau: 0.028,
    vibDepthMul: 0.85,
    vibDelay: 0.24,
    vibRateAdd: 0,
    breathMul: 1.9,
    growl: 0,
    growlRate: 30,
    sat: 1.15,
    mute: false,
    gainMul: 1.06,
  },
  staccato: {
    attack: 0.007,
    release: 0.07,
    softAttack: false,
    brightAdd: 0.15,
    bloomTau: 0.014,
    bloomDepth: 0.95,
    accent: 0.32,
    accentTau: 0.05,
    scoopCents: -22,
    scoopTau: 0.012,
    vibDepthMul: 0.2,
    vibDelay: 99,
    vibRateAdd: 0,
    breathMul: 1.5,
    growl: 0,
    growlRate: 30,
    sat: 1.05,
    mute: false,
    percTau: 0.105,
    gainMul: 1.02,
  },
  growl: {
    attack: 0.028,
    release: 0.13,
    softAttack: false,
    brightAdd: 0.02,
    bloomTau: 0.04,
    bloomDepth: 0.95,
    accent: 0.18,
    accentTau: 0.09,
    scoopCents: -28,
    scoopTau: 0.032,
    vibDepthMul: 0.8,
    vibDelay: 0.18,
    vibRateAdd: 0,
    breathMul: 1.7,
    growl: 0.74,
    growlRate: 31,
    sat: 1.5,
    mute: false,
    gainMul: 1,
  },
  'harmon-mute': {
    attack: 0.018,
    release: 0.11,
    softAttack: false,
    brightAdd: 0.08,
    bloomTau: 0.022,
    bloomDepth: 0.85,
    accent: 0.12,
    accentTau: 0.06,
    scoopCents: -18,
    scoopTau: 0.022,
    vibDepthMul: 1.3,
    vibDelay: 0.14,
    vibRateAdd: -0.1,
    breathMul: 1.35,
    growl: 0,
    growlRate: 34,
    sat: 1.6,
    mute: true,
    gainMul: 0.9,
  },
  fall: {
    attack: 0.022,
    release: 0.2,
    softAttack: false,
    brightAdd: 0.06,
    bloomTau: 0.026,
    bloomDepth: 0.92,
    accent: 0.16,
    accentTau: 0.08,
    scoopCents: -40,
    scoopTau: 0.03,
    vibDepthMul: 0.9,
    vibDelay: 0.16,
    vibRateAdd: 0,
    breathMul: 1.1,
    growl: 0,
    growlRate: 30,
    sat: 0.9,
    mute: false,
    fallSemis: 6,
    gainMul: 1,
  },
};

const DEFAULT_ART: TrumpetArt = ARTICULATIONS.natural!;

const SINE_N = 4096;
const SINE = new Float32Array(SINE_N + 1);
for (let i = 0; i <= SINE_N; i++) SINE[i] = Math.sin((TAU * i) / SINE_N);

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Fast bounded tanh approximation (Padé) used for brass overdrive colour. */
function shape(x: number, drive: number): number {
  const y = clamp(x * drive, -3, 3);
  const y2 = y * y;
  return (y * (27 + y2)) / (27 + 9 * y2);
}

/** Approximate magnitude response of a trumpet bell with two body modes and a bell presence peak. */
function trumpetFormant(freq: number, bell: number): number {
  return (
    0.38 +
    gauss(freq, 820, 270, 0.42) +
    gauss(freq, 1250, 330, 0.46) +
    gauss(freq, 2200, 520, 0.32 + 0.55 * bell) +
    gauss(freq, 3350, 850, 0.08 + 0.58 * bell)
  );
}

/** Harmon (stem) mute: thin low end, strong nasal peaks around 1.4 kHz and 2.6 kHz, rolled-off top. */
function harmonMuteShape(freq: number): number {
  const lowCut = 0.14 + 0.86 * smoothstep(240, 900, freq);
  const peaks = 0.16 + 1.75 * gauss(freq, 1350, 460, 1) + 1.15 * gauss(freq, 2650, 720, 1);
  const top = freq > 3800 ? Math.max(0.08, 1 - (freq - 3800) / 4200) : 1;
  return lowCut * peaks * top;
}

function renderTrumpet(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const invSr = 1 / sr;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 40, sr * 0.4);
  const nyquist = sr * 0.5;

  const brightness = clamp01(ctx.p('brightness', 0.44));
  const bloom = clamp01(ctx.p('bloom', 0.55));
  const breath = clamp01(ctx.p('breath', 0.35));
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 18), 0, 100);
  const vibratoRate = clamp(ctx.p('vibratoRate', 5.5), 2.5, 9);
  const bell = clamp01(ctx.p('bell', 0.34));

  // Velocity and the brightness control shape both tilt and the bloom amount.
  const effBright = clamp01(brightness + (vel - 0.6) * 0.38 + art.brightAdd);
  const slopeDark = 2.65 - 0.75 * effBright;
  const slopeBright = 1.5 - 0.95 * effBright;

  const harmonics: Array<{ n: number; dark: number; bright: number }> = [];
  let ampSum = 0;
  const maxN = art.mute ? 32 : 28;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    if (fn > nyquist * 0.92) break;
    const form = trumpetFormant(fn, bell);
    const spec = art.mute ? harmonMuteShape(fn) : 1;
    const dark = spec * form * Math.pow(n, -slopeDark);
    const bright = spec * form * (art.mute ? 1.25 : 1) * Math.pow(n, -slopeBright);
    if (Math.max(dark, bright) < 1e-5) continue;
    harmonics.push({ n, dark, bright });
    ampSum += Math.max(dark, bright);
  }
  if (harmonics.length === 0 || ampSum <= 0) return;

  // Growl adds rough subharmonic partials to the lip buzz.
  if (art.growl > 0.01) {
    const base = harmonics[0]!;
    if (f * 1.5 < nyquist * 0.8) {
      const subDark = base.dark * 0.4 * art.growl;
      const subBright = base.bright * 0.4 * art.growl;
      harmonics.push({ n: 0.5, dark: subDark, bright: subBright });
      harmonics.push({ n: 1.5, dark: subDark * 0.75, bright: subBright * 0.75 });
      ampSum += Math.max(subDark, subBright) * 1.75;
    }
  }
  const norm = (art.mute ? 0.82 : 0.7) / ampSum;

  const gate = Math.max(0.01, ctx.gate);
  const releaseTau = art.release / 4.5;
  const attack = clamp(art.attack * (1 - .78 * connection(ctx)) * ctx.rng.range(.83, 1.16) * clamp(Math.pow(260 / f, 0.22), 0.85, 1.4), 0.004, 0.3);

  // Render only as far as the note is audible (release tail included).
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
  const tauFast = Math.max(0.004, art.bloomTau * (0.6 + 0.9 * bloom));
  const tauSlow = tauFast * 2.8;
  const fastMul = Math.exp(-invSr / tauFast);
  const slowMul = Math.exp(-invSr / tauSlow);

  const accent = art.accent * (0.55 + 0.6 * vel);
  const accentDecay = Math.exp(-invSr / Math.max(0.005, art.accentTau));
  const percDecay = art.percTau !== undefined ? Math.exp(-invSr / art.percTau) : 1;
  const relDecay = Math.exp(-invSr / releaseTau);

  const scoopCents = art.scoopCents * (0.6 + 0.5 * vel) * ctx.rng.range(.72, 1.27);
  const scoopAmt = scoopCents !== 0 ? Math.pow(2, scoopCents / 1200) - 1 : 0;
  const scoopDecay = scoopAmt !== 0 ? Math.exp(-invSr / Math.max(0.004, art.scoopTau)) : 1;

  const vibAmt =
    Math.pow(2, (clamp(vibratoDepth, 0, 100) * art.vibDepthMul) / 1200) - 1;
  const vibRate = clamp(vibratoRate + art.vibRateAdd, 2, 10);
  const vibInc = vibRate * invSr;
  const hasVib = vibAmt > 0.0002 && art.vibDelay < 10;

  const growl = art.growl;
  const growlRate = art.growlRate;
  const gInc1 = growlRate * invSr;
  const gInc2 = growlRate * 1.37 * invSr;
  const fallSemis = art.fallSemis ?? 0;
  const fallRatio = fallSemis > 0 ? 1 - (1 - Math.pow(2, -fallSemis / 12)) : 1;
  const fallStart = gate * 0.62;
  const fallDur = Math.max(0.03, gate * 0.38);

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

    let env = a * (1 + accent * accentCur) * percCur * relCur;
    let ratio = 1;
    if (scoopCur > 0) ratio += scoopAmt * scoopCur;
    if (fallSemis > 0 && t > fallStart) {
      const u = Math.min(1, (t - fallStart) / fallDur);
      ratio *= 1 + (fallRatio - 1) * u * u;
      env *= 1 - 0.5 * u * u;
    }
    if (growl > 0) {
      gPh1 += gInc1;
      if (gPh1 >= 1) gPh1 -= 1;
      gPh2 += gInc2;
      if (gPh2 >= 1) gPh2 -= 1;
      const m = SINE[(gPh1 * SINE_N) | 0]! * 0.62 + SINE[(gPh2 * SINE_N) | 0]! * 0.38;
      env *= 1 - growl * 0.55 * (0.5 - 0.5 * m);
      ratio += m * 0.012 * growl;
    }
    if (hasVib && t > art.vibDelay) {
      const v = Math.min(1, (t - art.vibDelay) / 0.18);
      vPh += vibInc;
      if (vPh >= 1) vPh -= 1;
      ratio += vibAmt * v * v * (3 - 2 * v) * SINE[(vPh * SINE_N) | 0]!;
    }
    if (ratio < 0.25) ratio = 0.25;
    else if (ratio > 1.12) ratio = 1.12;

    const bF = bloomDepth * (1 - fastCur);
    const bS = bloomDepth * (1 - slowCur);
    inc[i] = baseInc * ratio;
    tabAF[i] = env * (1 - bF);
    tabBF[i] = env * bF;
    tabAS[i] = env * (1 - bS);
    tabBS[i] = env * bS;
  }

  // Additive harmonic render with sine-wavetable oscillators.
  const tone = new Float32Array(needed);
  const pressure = settleAirColumn(ctx, inc, .65);
  for (const h of harmonics) {
    const dAmp = h.dark * norm;
    const bAmp = h.bright * norm;
    const mult = h.n;
    const slow = mult * f > 900;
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

  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.15)) * art.gainMul;
  const centerPan = clamp((ctx.note - 67) / 140, -0.18, 0.18);
  ctx.mix(tone, { gain: velGain, pan: centerPan });

  // Breath: attack "chiff"/sizzle plus a steady airy bed following the brass envelope.
  if (breath > 0.001) {
    const noise = new Noise('white', ctx.rng.fork());
    const center = clamp(1900 + effBright * 2200 + (art.mute ? 700 : 0), 500, 9000);
    const bp = new Biquad(sr, 'bandpass', center, 0.65);
    const chiffDecay = Math.exp(-invSr / (0.016 + 0.012 * (1 - effBright)));
    const noiseGain = breath * art.breathMul * (0.3 + 0.7 * vel) * (art.mute ? 0.055 : 0.075);
    const steady = 0.16 + 0.1 * vel;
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

const demoFanfare: NoteEvent[] = [
  { note: 'F4', at: 0, duration: 0.5, velocity: 0.84, articulation: 'marcato' },
  { note: 'Bb4', at: 0.5, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'Bb4', at: 0.75, duration: 0.25, velocity: 0.7, articulation: 'staccato' },
  { note: 'D5', at: 1, duration: 0.75, velocity: 0.88, articulation: 'marcato' },
  { note: 'F5', at: 1.75, duration: 1.5, velocity: 0.92, articulation: 'natural' },
  { note: 'D5', at: 3.25, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'C5', at: 3.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'Bb4', at: 4, duration: 0.75, velocity: 0.8, articulation: 'legato' },
  { note: 'A4', at: 4.75, duration: 0.25, velocity: 0.72, articulation: 'legato' },
  { note: 'Bb4', at: 5, duration: 1.25, velocity: 0.86, articulation: 'natural' },
  { note: 'D5', at: 5, duration: 1.25, velocity: 0.52, articulation: 'harmon-mute', pan: 0.25 },
  { note: 'G4', at: 6.5, duration: 0.25, velocity: 0.7, articulation: 'staccato' },
  { note: 'Bb4', at: 6.75, duration: 0.25, velocity: 0.74, articulation: 'staccato' },
  { note: 'D5', at: 7, duration: 0.5, velocity: 0.84, articulation: 'marcato' },
  { note: 'F5', at: 7.5, duration: 0.5, velocity: 0.86, articulation: 'marcato' },
  { note: 'D5', at: 8, duration: 0.25, velocity: 0.8, articulation: 'staccato' },
  { note: 'Bb4', at: 8.25, duration: 0.25, velocity: 0.76, articulation: 'staccato' },
  { note: 'G4', at: 8.5, duration: 0.5, velocity: 0.8, articulation: 'marcato' },
  { note: 'F4', at: 9, duration: 3, velocity: 0.9, articulation: 'natural', params: { brightness: 0.72, breath: 0.45 } },
  { note: 'D5', at: 12, duration: 4, velocity: 0.84, articulation: 'fall' },
];

const demoMidnight: NoteEvent[] = [
  { note: 'D5', at: 0, duration: 1.5, velocity: 0.7, articulation: 'harmon-mute' },
  { note: 'F5', at: 1, duration: 0.5, velocity: 0.76, articulation: 'harmon-mute' },
  { note: 'G5', at: 1.5, duration: 1, velocity: 0.8, articulation: 'harmon-mute', params: { vibratoDepth: 28 } },
  { note: 'F5', at: 2.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'D5', at: 3, duration: 1, velocity: 0.68, articulation: 'harmon-mute' },
  { note: 'C5', at: 4, duration: 1, velocity: 0.7, articulation: 'legato' },
  { note: 'D5', at: 5, duration: 1.5, velocity: 0.8, articulation: 'natural' },
  { note: 'Bb4', at: 5, duration: 1.5, velocity: 0.56, articulation: 'harmon-mute', pan: -0.22 },
  { note: 'C5', at: 6.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A4', at: 7, duration: 1, velocity: 0.74, articulation: 'growl' },
  { note: 'G4', at: 8, duration: 2, velocity: 0.84, articulation: 'growl', params: { breath: 0.5 } },
  { note: 'Bb4', at: 8, duration: 2, velocity: 0.58, articulation: 'harmon-mute', pan: 0.22 },
  { note: 'F4', at: 10, duration: 0.5, velocity: 0.72, articulation: 'marcato' },
  { note: 'G4', at: 10.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'Bb4', at: 11, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'D5', at: 11.5, duration: 2, velocity: 0.86, articulation: 'natural' },
  { note: 'C5', at: 12, duration: 1, velocity: 0.6, articulation: 'legato' },
  { note: 'D5', at: 13.5, duration: 2.5, velocity: 0.82, articulation: 'fall' },
];

export const trumpet = defineInstrument({
  id: 'trumpet',
  name: 'Trumpet',
  family: 'brass',
  description:
    'A bright, heroic Bb trumpet with sizzling overtone bloom on hard attacks, lip slurs, a buzzing growl and the thin, nasal colour of a harmon mute — from soft jazz ballads to screaming fanfares.',
  tags: ['brass', 'jazz', 'orchestral', 'solo', 'bright', 'fanfare'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Overall spectral tilt — warm and covered (0) to brilliant and cutting (1)',
    },
    {
      key: 'bloom',
      label: 'Brass Bloom',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'How strongly the upper harmonics sizzle open after the attack (the classic brass blat)',
    },
    {
      key: 'breath',
      label: 'Breath / Sizzle',
      min: 0,
      max: 1,
      default: 0.29,
      step: 0.01,
      description: 'Air noise in the attack and steady breath bed',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 11.5,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the lip vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 8,
      default: 5.05,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'bell',
      label: 'Bell Presence',
      min: 0,
      max: 1,
      default: 0.48,
      step: 0.01,
      description: 'Strength of the bell resonance peaks around 2–3.5 kHz — from mellow to piercing',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced sustained tone with a singing bloom and gentle onset scoop' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected slur with a soft attack and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Hard accented attack with a deep pitch scoop, bright blat and sizzle' },
    { id: 'staccato', label: 'Staccato', description: 'Tight, short toot with a crisp popped attack' },
    { id: 'growl', label: 'Growl', description: 'Rough lip-flutter growl with buzzing subharmonics and overdrive' },
    { id: 'harmon-mute', label: 'Harmon Mute', description: 'Classic stem mute: thin, nasal, buzzy and intimate — Miles colour' },
    { id: 'fall', label: 'Fall', description: 'A held note that bends downward at the release like a tired brass sigh' },
  ],
  defaultArticulation: 'natural',
  tail: 1.3,
  gain: 0.95,
  demos: [
    { name: 'Front-row fanfare', bpm: 104, environment: 'hall', events: demoFanfare },
    { name: 'Midnight mute', bpm: 84, environment: 'studio', events: demoMidnight },
  ],
  render: renderTrumpet,
});
