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
 * French horn (horn in F).
 *
 * Warm, noble and round: a fundamental-rich additive harmonic series with a
 * smooth, gentle overtone bloom, soft felt-like attacks and a distant glow.
 * Raising the bell ("bell-up") adds projection and brilliance; the hand-stopped
 * technique pinches the spectrum into nasal, metallic formants around
 * 500–1200 Hz with the low register cut away.
 */

interface HornArt {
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
  /** Mild lip/reed buzz AM depth (0..1). */
  growl: number;
  growlRate: number;
  sat: number;
  /** Optional per-articulation spectral reshape (hand-stopped / bell-up). */
  specMul?: (freq: number) => number;
  percTau?: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, HornArt> = {
  natural: {
    attack: 0.046,
    release: 0.2,
    softAttack: true,
    brightAdd: 0,
    bloomTau: 0.07,
    bloomDepth: 0.82,
    accent: 0.08,
    accentTau: 0.1,
    scoopCents: -10,
    scoopTau: 0.04,
    vibDepthMul: 1,
    vibDelay: 0.3,
    vibRateAdd: 0,
    breathMul: 1,
    growl: 0,
    growlRate: 38,
    sat: 0,
    gainMul: 1,
  },
  legato: {
    attack: 0.078,
    release: 0.22,
    softAttack: true,
    brightAdd: -0.06,
    bloomTau: 0.1,
    bloomDepth: 0.68,
    accent: 0.03,
    accentTau: 0.12,
    scoopCents: -6,
    scoopTau: 0.06,
    vibDepthMul: 1.12,
    vibDelay: 0.12,
    vibRateAdd: -0.1,
    breathMul: 0.65,
    growl: 0,
    growlRate: 38,
    sat: 0,
    gainMul: 0.98,
  },
  marcato: {
    attack: 0.018,
    release: 0.14,
    softAttack: false,
    brightAdd: 0.16,
    bloomTau: 0.028,
    bloomDepth: 0.95,
    accent: 0.32,
    accentTau: 0.1,
    scoopCents: -30,
    scoopTau: 0.035,
    vibDepthMul: 0.85,
    vibDelay: 0.3,
    vibRateAdd: 0,
    breathMul: 1.5,
    growl: 0,
    growlRate: 38,
    sat: 0.85,
    gainMul: 1.04,
  },
  staccato: {
    attack: 0.01,
    release: 0.09,
    softAttack: false,
    brightAdd: 0.1,
    bloomTau: 0.02,
    bloomDepth: 0.9,
    accent: 0.24,
    accentTau: 0.055,
    scoopCents: -15,
    scoopTau: 0.015,
    vibDepthMul: 0.2,
    vibDelay: 99,
    vibRateAdd: 0,
    breathMul: 1.3,
    growl: 0,
    growlRate: 38,
    sat: 0.8,
    percTau: 0.11,
    gainMul: 1.02,
  },
  stopped: {
    attack: 0.02,
    release: 0.11,
    softAttack: false,
    brightAdd: 0.12,
    bloomTau: 0.024,
    bloomDepth: 0.9,
    accent: 0.16,
    accentTau: 0.06,
    scoopCents: -22,
    scoopTau: 0.02,
    vibDepthMul: 0.6,
    vibDelay: 0.24,
    vibRateAdd: 0,
    breathMul: 1.9,
    growl: 0.16,
    growlRate: 44,
    sat: 1.55,
    specMul: stoppedShape,
    gainMul: 0.94,
  },
  'bell-up': {
    attack: 0.03,
    release: 0.16,
    softAttack: true,
    brightAdd: 0.22,
    bloomTau: 0.036,
    bloomDepth: 1,
    accent: 0.14,
    accentTau: 0.08,
    scoopCents: -14,
    scoopTau: 0.03,
    vibDepthMul: 1,
    vibDelay: 0.24,
    vibRateAdd: 0,
    breathMul: 1.15,
    growl: 0,
    growlRate: 38,
    sat: 0.4,
    specMul: bellUpShape,
    gainMul: 1.06,
  },
};

const DEFAULT_ART: HornArt = ARTICULATIONS.natural!;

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

/** Warm, round horn bell response: generous low-mids, gentle upper presence. */
function hornFormant(freq: number, body: number): number {
  return (
    0.56 +
    gauss(freq, 340, 150, 0.34 + 0.34 * body) +
    gauss(freq, 680, 260, 0.26 + 0.3 * body) +
    gauss(freq, 1200, 380, 0.24) +
    gauss(freq, 1950, 600, 0.16) +
    gauss(freq, 2900, 900, 0.08)
  );
}

/** Hand-stopped horn: lows cut away, pinched nasal/metallic formants at ~560, 1050 and 2300 Hz. */
function stoppedShape(freq: number): number {
  const lowCut = 0.07 + 0.93 * smoothstep(220, 640, freq);
  const f1 = gauss(freq, 560, 180, 1.45);
  const f2 = gauss(freq, 1050, 240, 1.7);
  const f3 = gauss(freq, 2300, 520, 0.62);
  const top = freq > 3200 ? Math.max(0.1, 1 - (freq - 3200) / 3500) : 1;
  return lowCut * (0.12 + f1 + f2 + f3) * top;
}

/** Bell raised: projecting presence around 1.8 kHz and 3.2 kHz. */
function bellUpShape(freq: number): number {
  return 1 + 0.5 * gauss(freq, 1800, 700, 1) + 0.4 * gauss(freq, 3200, 900, 1);
}

function renderHorn(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const invSr = 1 / sr;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 35, sr * 0.4);
  const nyquist = sr * 0.5;

  const brightness = clamp01(ctx.p('brightness', 0.26));
  const breath = clamp01(ctx.p('breath', 0.12));
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 14), 0, 100);
  const vibratoRate = clamp(ctx.p('vibratoRate', 4.6), 2.5, 9);
  const bloom = clamp01(ctx.p('bloom', 0.55));
  const body = clamp01(ctx.p('body', 0.65));

  const effBright = clamp01(brightness + (vel - 0.6) * 0.3 + art.brightAdd);
  const slopeDark = 2.95 - 0.62 * effBright + (1 - body) * 0.15;
  const slopeBright = 1.85 - 0.8 * effBright;

  const harmonics: Array<{ n: number; dark: number; bright: number }> = [];
  let ampSum = 0;
  const maxN = f < 120 ? 38 : 32;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    if (fn > nyquist * 0.92) break;
    let form = hornFormant(fn, body);
    if (art.specMul) form *= art.specMul(fn);
    let dark = form * Math.pow(n, -slopeDark);
    let bright = form * Math.pow(n, -slopeBright);
    if (n === 1 && !art.specMul) {
      dark *= 1.15;
      bright *= 1.12;
    }
    if (Math.max(dark, bright) < 1e-5) continue;
    harmonics.push({ n, dark, bright });
    ampSum += Math.max(dark, bright);
  }
  if (harmonics.length === 0 || ampSum <= 0) return;

  const growl = art.growl;
  if (growl > 0.35) {
    const base = harmonics[0]!;
    if (f * 1.5 < nyquist * 0.8) {
      const subDark = base.dark * 0.42 * growl;
      const subBright = base.bright * 0.42 * growl;
      harmonics.push({ n: 0.5, dark: subDark, bright: subBright });
      harmonics.push({ n: 1.5, dark: subDark * 0.75, bright: subBright * 0.75 });
      ampSum += Math.max(subDark, subBright) * 1.75;
    }
  }
  const norm = (art.specMul ? 0.78 : 0.72) / ampSum;

  const gate = Math.max(0.01, ctx.gate);
  const releaseTau = art.release / 4.5;
  const attack = clamp(art.attack * (1 - .78 * connection(ctx)) * ctx.rng.range(.83, 1.16) * clamp(Math.pow(180 / f, 0.2), 0.85, 1.45), 0.004, 0.4);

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
  const tauFast = Math.max(0.006, art.bloomTau * (0.6 + 0.9 * bloom));
  const tauSlow = tauFast * 2.5;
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

  const gInc1 = art.growlRate * invSr;
  const gInc2 = art.growlRate * 1.37 * invSr;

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
    if (growl > 0) {
      gPh1 += gInc1;
      if (gPh1 >= 1) gPh1 -= 1;
      gPh2 += gInc2;
      if (gPh2 >= 1) gPh2 -= 1;
      const m = SINE[(gPh1 * SINE_N) | 0]! * 0.62 + SINE[(gPh2 * SINE_N) | 0]! * 0.38;
      env *= 1 - growl * 0.56 * (0.5 - 0.5 * m);
      ratio += m * 0.012 * growl;
    }
    if (hasVib && t > art.vibDelay) {
      const v = Math.min(1, (t - art.vibDelay) / 0.2);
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

  const tone = new Float32Array(needed);
  const pressure = settleAirColumn(ctx, inc, .65);
  for (const h of harmonics) {
    const dAmp = h.dark * norm;
    const bAmp = h.bright * norm;
    const mult = h.n;
    const slow = mult * f > 800;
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
  const centerPan = clamp((ctx.note - 57) / 150, -0.16, 0.16);
  ctx.mix(tone, { gain: velGain, pan: centerPan });

  if (breath > 0.001) {
    const noise = new Noise('white', ctx.rng.fork());
    const center = clamp(950 + effBright * 1400 + (art.specMul ? 500 : 0), 350, 6000);
    const bp = new Biquad(sr, 'bandpass', center, 0.62);
    const chiffDecay = Math.exp(-invSr / (0.026 + 0.016 * (1 - effBright)));
    const noiseGain = breath * art.breathMul * (0.3 + 0.7 * vel) * 0.085;
    const steady = 0.2 + 0.1 * vel;
    const rampInc = invSr / Math.max(0.002, attack * 0.8);
    let chiff = 1;
    let ramp = 0;
    for (let i = 0; i < needed; i++) {
      chiff *= chiffDecay;
      ramp += rampInc;
      if (ramp > 1) ramp = 1;
      const e = tabAF[i]! + tabBF[i]!;
      ctx.work[i] = bp.process(noise.next()) * ramp * (e * steady + chiff * 0.9);
    }
    ctx.mix(ctx.work, { gain: noiseGain, pan: centerPan, length: needed });
  }
}

const demoCall: NoteEvent[] = [
  { note: 'C4', at: 0, duration: 1.25, velocity: 0.76, articulation: 'natural' },
  { note: 'F4', at: 1.25, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'A4', at: 1.75, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'C5', at: 2.25, duration: 1.5, velocity: 0.88, articulation: 'natural' },
  { note: 'Bb4', at: 3.75, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'A4', at: 4.25, duration: 0.5, velocity: 0.8, articulation: 'marcato' },
  { note: 'G4', at: 4.75, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'F4', at: 5.25, duration: 0.75, velocity: 0.86, articulation: 'bell-up' },
  { note: 'G4', at: 6, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'A4', at: 6.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'Bb4', at: 7, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'A4', at: 7.5, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'G4', at: 8, duration: 2.5, velocity: 0.8, articulation: 'natural' },
  { note: 'F4', at: 10.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'D4', at: 11, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'F4', at: 11.5, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'C5', at: 12.5, duration: 3.5, velocity: 0.9, articulation: 'stopped' },
  { note: 'F4', at: 12.5, duration: 3.5, velocity: 0.62, articulation: 'natural', pan: -0.18 },
];

const demoTheme: NoteEvent[] = [
  { note: 'A3', at: 0, duration: 1.5, velocity: 0.7, articulation: 'legato' },
  { note: 'C4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'F4', at: 2, duration: 2, velocity: 0.8, articulation: 'natural', params: { vibratoDepth: 24 } },
  { note: 'E4', at: 4, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'C4', at: 5, duration: 1, velocity: 0.74, articulation: 'legato' },
  { note: 'D4', at: 6, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'F4', at: 6.5, duration: 1.5, velocity: 0.82, articulation: 'bell-up' },
  { note: 'A4', at: 8, duration: 1, velocity: 0.84, articulation: 'natural' },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'F4', at: 9.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'E4', at: 10, duration: 1, velocity: 0.76, articulation: 'stopped', params: { breath: 0.45 } },
  { note: 'D4', at: 11, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'C4', at: 11.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'F4', at: 12, duration: 4, velocity: 0.84, articulation: 'natural', params: { bloom: 0.4 } },
  { note: 'A3', at: 12, duration: 4, velocity: 0.6, articulation: 'legato', pan: -0.2 },
];

export const frenchHorn = defineInstrument({
  id: 'french-horn',
  name: 'French Horn',
  family: 'brass',
  description:
    'A warm, noble French horn: round and mellow with a fundamental-heavy tone, a smooth distant bloom and lyrical slurred legato — plus a raised-bell brilliance and the pinched, metallic hand-stopped colour.',
  tags: ['brass', 'orchestral', 'warm', 'cinematic', 'mellow', 'solo'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.26,
      step: 0.01,
      description: 'Spectral tilt — veiled and dark (0) to open and brassy (1)',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.12,
      step: 0.01,
      description: 'Air noise at the attack and the gentle breath bed under the tone',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 45,
      default: 14,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the gentle lip vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3,
      max: 7,
      default: 4.6,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'bloom',
      label: 'Brass Bloom',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Gentle swelling of the upper harmonics after the attack',
    },
    {
      key: 'body',
      label: 'Warm Body',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'Weight of the round 300–700 Hz low-mid resonance',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Warm sustained horn tone with a smooth, distant bloom' },
    { id: 'legato', label: 'Legato', description: 'Silky slurred connection with a very soft start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Noble accented attack with a short scoop and brassy bite' },
    { id: 'staccato', label: 'Staccato', description: 'Short, round tongued note with a soft pop' },
    { id: 'stopped', label: 'Stopped', description: 'Hand-stopped horn: nasal, metallic, pinched formants with the lows cut away' },
    { id: 'bell-up', label: 'Bell Up', description: 'Bell raised toward the audience: brighter, more projecting and brilliant' },
  ],
  defaultArticulation: 'natural',
  tail: 1.5,
  gain: 0.95,
  demos: [
    { name: 'Noble call', bpm: 80, environment: 'hall', events: demoCall },
    { name: 'Lyrical theme', bpm: 72, environment: 'hall', events: demoTheme },
  ],
  render: renderHorn,
});
