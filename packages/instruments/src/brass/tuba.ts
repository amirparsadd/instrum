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
 * Tuba.
 *
 * The fat, round foundation of the brass section: a fundamental-heavy additive
 * series with a big soft lip attack, a broad warm overtone bloom and a deep
 * 100–500 Hz bell resonance. Handles oom-pah bass duties, long pedal notes and
 * a rough low growl with equal ease.
 */

interface TubaArt {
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
  percTau?: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, TubaArt> = {
  natural: {
    attack: 0.04,
    release: 0.17,
    softAttack: true,
    brightAdd: 0,
    bloomTau: 0.06,
    bloomDepth: 0.88,
    accent: 0.1,
    accentTau: 0.1,
    scoopCents: -12,
    scoopTau: 0.035,
    vibDepthMul: 1,
    vibDelay: 0.24,
    vibRateAdd: 0,
    breathMul: 1,
    growl: 0,
    growlRate: 25,
    sat: 0,
    gainMul: 1,
  },
  legato: {
    attack: 0.07,
    release: 0.18,
    softAttack: true,
    brightAdd: -0.08,
    bloomTau: 0.085,
    bloomDepth: 0.7,
    accent: 0.03,
    accentTau: 0.12,
    scoopCents: -6,
    scoopTau: 0.05,
    vibDepthMul: 1.15,
    vibDelay: 0.1,
    vibRateAdd: -0.15,
    breathMul: 0.65,
    growl: 0,
    growlRate: 25,
    sat: 0,
    gainMul: 0.98,
  },
  marcato: {
    attack: 0.015,
    release: 0.13,
    softAttack: false,
    brightAdd: 0.16,
    bloomTau: 0.024,
    bloomDepth: 0.98,
    accent: 0.4,
    accentTau: 0.09,
    scoopCents: -32,
    scoopTau: 0.032,
    vibDepthMul: 0.85,
    vibDelay: 0.28,
    vibRateAdd: 0,
    breathMul: 1.6,
    growl: 0,
    growlRate: 25,
    sat: 0.95,
    gainMul: 1.05,
  },
  staccato: {
    attack: 0.01,
    release: 0.08,
    softAttack: false,
    brightAdd: 0.1,
    bloomTau: 0.018,
    bloomDepth: 0.92,
    accent: 0.28,
    accentTau: 0.06,
    scoopCents: -18,
    scoopTau: 0.014,
    vibDepthMul: 0.2,
    vibDelay: 99,
    vibRateAdd: 0,
    breathMul: 1.4,
    growl: 0,
    growlRate: 25,
    sat: 0.8,
    percTau: 0.12,
    gainMul: 1.02,
  },
  growl: {
    attack: 0.036,
    release: 0.16,
    softAttack: false,
    brightAdd: 0.02,
    bloomTau: 0.055,
    bloomDepth: 0.94,
    accent: 0.14,
    accentTau: 0.1,
    scoopCents: -20,
    scoopTau: 0.035,
    vibDepthMul: 0.8,
    vibDelay: 0.22,
    vibRateAdd: 0,
    breathMul: 1.6,
    growl: 0.76,
    growlRate: 25,
    sat: 1.35,
    gainMul: 1,
  },
  pedal: {
    attack: 0.065,
    release: 0.28,
    softAttack: true,
    brightAdd: -0.12,
    bloomTau: 0.1,
    bloomDepth: 0.68,
    accent: 0.04,
    accentTau: 0.15,
    scoopCents: -8,
    scoopTau: 0.06,
    vibDepthMul: 1.1,
    vibDelay: 0.15,
    vibRateAdd: -0.1,
    breathMul: 0.8,
    growl: 0,
    growlRate: 25,
    sat: 0,
    gainMul: 1,
  },
};

const DEFAULT_ART: TubaArt = ARTICULATIONS.natural!;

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

/** Deep tuba bell response: big low body around 100–500 Hz and a soft rolloff above 1 kHz. */
function tubaFormant(freq: number, sub: number): number {
  return (
    0.5 +
    gauss(freq, 115, 60, 0.36 * (0.4 + 0.6 * sub)) +
    gauss(freq, 240, 110, 0.42 + 0.26 * sub) +
    gauss(freq, 470, 190, 0.36) +
    gauss(freq, 860, 300, 0.26) +
    gauss(freq, 1600, 520, 0.18)
  );
}

function renderTuba(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const invSr = 1 / sr;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 28, sr * 0.4);
  const nyquist = sr * 0.5;

  const brightness = clamp01(ctx.p('brightness', 0.4));
  const bloom = clamp01(ctx.p('bloom', 0.55));
  const breath = clamp01(ctx.p('breath', 0.32));
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 10), 0, 100);
  const vibratoRate = clamp(ctx.p('vibratoRate', 4.4), 2.5, 9);
  const sub = clamp01(ctx.p('sub', 0.55));

  const effBright = clamp01(brightness + (vel - 0.6) * 0.3 + art.brightAdd);
  const slopeDark = 2.95 - 0.62 * effBright + (1 - sub) * 0.14;
  const slopeBright = 1.9 - 0.78 * effBright;

  const harmonics: Array<{ n: number; dark: number; bright: number }> = [];
  let ampSum = 0;
  const maxN = f < 90 ? 42 : f < 150 ? 34 : 28;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    if (fn > nyquist * 0.9) break;
    const form = tubaFormant(fn, sub);
    const lowBoost = n === 1 ? 1 + 0.5 * sub : n === 2 ? 1 + 0.24 * sub : n === 3 ? 1 + 0.1 * sub : 1;
    let dark = lowBoost * form * Math.pow(n, -slopeDark);
    let bright = lowBoost * form * Math.pow(n, -slopeBright);
    if (n === 1) {
      dark *= 1.18;
      bright *= 1.1;
    }
    if (Math.max(dark, bright) < 1e-5) continue;
    harmonics.push({ n, dark, bright });
    ampSum += Math.max(dark, bright);
  }
  if (harmonics.length === 0 || ampSum <= 0) return;

  const growl = art.growl;
  if (growl > 0.01) {
    const base = harmonics[0]!;
    if (f * 1.5 < nyquist * 0.8) {
      const subDark = base.dark * 0.44 * growl;
      const subBright = base.bright * 0.44 * growl;
      harmonics.push({ n: 0.5, dark: subDark, bright: subBright });
      harmonics.push({ n: 1.5, dark: subDark * 0.75, bright: subBright * 0.75 });
      ampSum += Math.max(subDark, subBright) * 1.75;
    }
  }
  const norm = 0.74 / ampSum;

  const gate = Math.max(0.01, ctx.gate);
  const releaseTau = art.release / 4.5;
  const attack = clamp(art.attack * (1 - .78 * connection(ctx)) * ctx.rng.range(.83, 1.16) * clamp(Math.pow(110 / f, 0.22), 0.85, 1.5), 0.004, 0.4);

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
      env *= 1 - growl * 0.58 * (0.5 - 0.5 * m);
      ratio += m * 0.013 * growl;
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
    const slow = mult * f > 500;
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

  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.1)) * art.gainMul;
  const centerPan = clamp((ctx.note - 45) / 150, -0.14, 0.14);
  ctx.mix(tone, { gain: velGain, pan: centerPan });

  if (breath > 0.001) {
    const noise = new Noise('white', ctx.rng.fork());
    const center = clamp(620 + effBright * 950, 250, 4500);
    const bp = new Biquad(sr, 'bandpass', center, 0.6);
    const chiffDecay = Math.exp(-invSr / (0.03 + 0.02 * (1 - effBright)));
    const noiseGain = breath * art.breathMul * (0.3 + 0.7 * vel) * 0.08;
    const steady = 0.2 + 0.1 * vel;
    const rampInc = invSr / Math.max(0.002, attack * 0.8);
    let chiff = 1;
    let ramp = 0;
    for (let i = 0; i < needed; i++) {
      chiff *= chiffDecay;
      ramp += rampInc;
      if (ramp > 1) ramp = 1;
      const e = tabAF[i]! + tabBF[i]!;
      ctx.work[i] = bp.process(noise.next()) * ramp * (e * steady + chiff * 0.95);
    }
    ctx.mix(ctx.work, { gain: noiseGain, pan: centerPan, length: needed });
  }
}

const demoPolka: NoteEvent[] = [
  { note: 'C2', at: 0, duration: 1, velocity: 0.86, articulation: 'marcato' },
  { note: 'G2', at: 1, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'C3', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'C2', at: 2, duration: 1, velocity: 0.8, articulation: 'natural' },
  { note: 'G2', at: 3, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'B2', at: 3.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'F2', at: 4, duration: 1, velocity: 0.84, articulation: 'marcato' },
  { note: 'C3', at: 5, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'A2', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'F2', at: 6, duration: 1, velocity: 0.82, articulation: 'growl' },
  { note: 'C3', at: 7, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'F2', at: 7.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'G2', at: 8, duration: 1, velocity: 0.84, articulation: 'marcato' },
  { note: 'D3', at: 9, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'B2', at: 9.5, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'G2', at: 10, duration: 1, velocity: 0.8, articulation: 'natural' },
  { note: 'F2', at: 11, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'C2', at: 12, duration: 1, velocity: 0.88, articulation: 'marcato' },
  { note: 'G2', at: 13, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'C2', at: 14, duration: 2, velocity: 0.88, articulation: 'natural', params: { sub: 0.75, bloom: 0.7 } },
];

const demoPedal: NoteEvent[] = [
  { note: 'C2', at: 0, duration: 2.5, velocity: 0.82, articulation: 'pedal' },
  { note: 'G2', at: 1, duration: 1, velocity: 0.66, articulation: 'legato' },
  { note: 'Eb2', at: 2, duration: 1, velocity: 0.7, articulation: 'legato' },
  { note: 'C2', at: 3, duration: 1, velocity: 0.8, articulation: 'natural' },
  { note: 'F2', at: 4, duration: 2, velocity: 0.82, articulation: 'pedal' },
  { note: 'C3', at: 5, duration: 1, velocity: 0.66, articulation: 'legato' },
  { note: 'A2', at: 6, duration: 1, velocity: 0.72, articulation: 'legato' },
  { note: 'G2', at: 7, duration: 1, velocity: 0.8, articulation: 'marcato' },
  { note: 'G2', at: 8, duration: 1.5, velocity: 0.82, articulation: 'growl' },
  { note: 'F2', at: 9, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'Eb2', at: 9.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'D2', at: 10, duration: 1, velocity: 0.76, articulation: 'legato' },
  { note: 'C2', at: 12, duration: 4, velocity: 0.88, articulation: 'pedal', params: { sub: 0.8, bloom: 0.75, vibratoDepth: 22 } },
];

export const tuba = defineInstrument({
  id: 'tuba',
  name: 'Tuba',
  family: 'brass',
  description:
    'A deep, fat and round tuba with a fundamental-heavy low register, soft felt-like lip attacks and a broad warm overtone bloom — built for oom-pah bass lines, growling riffs and long pedal tones.',
  tags: ['brass', 'orchestral', 'bass', 'warm', 'jazz', 'low'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Spectral tilt — dark, pillowy sub bass (0) to an open brassy bark (1)',
    },
    {
      key: 'bloom',
      label: 'Brass Bloom',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How strongly the upper harmonics swell open after the soft attack',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.32,
      step: 0.01,
      description: 'Soft breath noise and attack chiff around the lip',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 40,
      default: 10,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the slow lip vibrato in cents (0 = straight tone)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3,
      max: 7,
      default: 4.4,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'sub',
      label: 'Low End',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Weight of the fundamental and the lowest harmonics — the fatness of the tuba',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Round, full tuba tone with a soft lip attack and warm bloom' },
    { id: 'legato', label: 'Legato', description: 'Smooth slurred phrasing with a soft start and gentle vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Fat accented bark with a pitch scoop and a bright brassy bloom' },
    { id: 'staccato', label: 'Staccato', description: 'Short, tight oom-pah pop with a quick decay' },
    { id: 'growl', label: 'Growl', description: 'Low, rough flutter growl with subharmonic grunt and overdrive' },
    { id: 'pedal', label: 'Pedal', description: 'Long, powerful pedal tone: soft swell into a dark, steady drone' },
  ],
  defaultArticulation: 'natural',
  tail: 1.6,
  gain: 0.95,
  demos: [
    { name: 'Oom-pah polka', bpm: 112, environment: 'studio', events: demoPolka },
    { name: 'Pedal undercurrent', bpm: 72, environment: 'room', events: demoPedal },
  ],
  render: renderTuba,
});
