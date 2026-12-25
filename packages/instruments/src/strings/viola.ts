import { connection } from '../air-column';
import { bowStroke } from './bow';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  panGains,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Solo viola.
 *
 * A warm, darker alto cousin of the violin. Bowed tones are synthesized from a
 * band-limited harmonic series (up to 36 partials) that is shaped by the
 * viola's larger wooden body (air mode near 225 Hz, wood modes 380–550 Hz, a
 * nasal 800 Hz region and a lower bridge hill around 2.1 kHz), then baked into
 * a single 2048-point wavetable and played through two detuned stereo voices
 * with delayed vibrato. Bow-hair noise follows the bow envelope. Pizzicato is
 * a Karplus–Strong pluck through a viola body EQ; spiccato is a bowed stroke
 * with a fast percussive decay.
 */

const TS = 2048;
const SINE_SIZE = 2048;
const SINE_LUT = (() => {
  const t = new Float32Array(SINE_SIZE);
  for (let i = 0; i < SINE_SIZE; i++) t[i] = Math.sin((TAU * i) / SINE_SIZE);
  return t;
})();

/** Cheap LFO sine lookup: phase in cycles. */
function lfo(cycles: number): number {
  return SINE_LUT[Math.floor(cycles * SINE_SIZE) & (SINE_SIZE - 1)]!;
}

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Magnitude response of the viola body (warm, a little nasal, darker hill). */
function violaBody(freq: number, warmth: number): number {
  return (
    0.32 +
    gauss(freq, 185, 70, 0.5 * warmth) +
    gauss(freq, 225, 58, 0.96) +
    gauss(freq, 385, 78, 0.62) +
    gauss(freq, 545, 88, 0.36) +
    gauss(freq, 830, 150, 0.42) +
    gauss(freq, 1180, 220, 0.28) +
    gauss(freq, 2150, 460, 0.76) +
    gauss(freq, 3400, 650, 0.4)
  );
}

/** Build a peak-normalized wavetable from harmonic amplitudes amps[1..maxN]. */
function buildTable(amps: Float32Array, maxN: number): Float32Array {
  const tbl = new Float32Array(TS + 1);
  for (let n = 1; n <= maxN; n++) {
    const a = amps[n]!;
    if (a <= 0) continue;
    const w = (TAU * n) / TS;
    const sw = Math.sin(w);
    const cw = Math.cos(w);
    let s = 0;
    let c = 1;
    for (let i = 0; i < TS; i++) {
      tbl[i] += a * s;
      const ns = s * cw + c * sw;
      c = c * cw - s * sw;
      s = ns;
    }
  }
  let peak = 0;
  for (let i = 0; i < TS; i++) {
    const v = Math.abs(tbl[i]!);
    if (v > peak) peak = v;
  }
  const g = peak > 1e-9 ? 1 / peak : 0;
  for (let i = 0; i < TS; i++) tbl[i] *= g;
  tbl[TS] = tbl[0]!;
  return tbl;
}

interface EnvSpec {
  attack: number;
  release: number;
  percussiveTau?: number;
  accent?: number;
  accentRate?: number;
  tremoloRate?: number;
  swell?: number;
}

/** Build the amplitude envelope, rendered only as long as it is audible. */
function buildEnv(sr: number, maxSamples: number, gate: number, spec: EnvSpec): { env: Float32Array; n: number } {
  const safeMax = Math.max(1, maxSamples);
  const gateSamples = clamp(Math.round(gate * sr), 1, safeMax);
  const attackSamples = Math.max(1, Math.round(spec.attack * sr));
  const invSr = 1 / sr;
  const accent = spec.accent ?? 0;
  const accentK = Math.exp(-(spec.accentRate ?? 15) * invSr);
  const tremoloRate = spec.tremoloRate ?? 0;
  const swell = spec.swell ?? 0;

  if (spec.percussiveTau !== undefined) {
    const tauS = Math.max(8, spec.percussiveTau * sr);
    const k = Math.exp(-1 / tauS);
    const len = Math.min(safeMax, attackSamples + Math.ceil(tauS * 9.5) + 2);
    const env = new Float32Array(len);
    let acc = accent;
    let decay = 1;
    for (let i = 0; i < len; i++) {
      let e = i < attackSamples ? i / attackSamples : (decay *= k);
      if (accent > 0) {
        e *= 1 + acc;
        acc *= accentK;
      }
      env[i] = e;
      if (i > attackSamples && e < 1e-4) return { env, n: i + 1 };
    }
    return { env, n: len };
  }

  const releaseTau = Math.max(0.004, spec.release / 4.6);
  const relK = Math.exp(-1 / (releaseTau * sr));
  const len = Math.min(safeMax, gateSamples + Math.ceil(releaseTau * sr * 10.5) + 2);
  const env = new Float32Array(Math.max(gateSamples, len));
  let acc = accent;
  let t = 0;
  const swellSpan = Math.max(1, gateSamples * 0.94);
  for (let i = 0; i < gateSamples; i++) {
    let e = i < attackSamples ? i / attackSamples : 1;
    if (accent > 0) {
      e *= 1 + acc;
      acc *= accentK;
    }
    if (tremoloRate > 0) e *= 0.22 + 0.78 * Math.abs(lfo(0.07 + t * tremoloRate));
    if (swell > 0) {
      const u = i < swellSpan ? i / swellSpan : 1;
      e *= 1 - swell * (1 - u * u * (3 - 2 * u));
    }
    env[i] = e;
    t += invSr;
  }
  let e = env[gateSamples - 1]!;
  let n = gateSamples;
  for (let i = gateSamples; i < env.length; i++) {
    e *= relK;
    env[i] = e;
    n = i + 1;
    if (e < 1e-4) break;
  }
  return { env, n };
}

interface VoiceSpec {
  ratio: number;
  pan: number;
  gain: number;
  lfoPhase: number;
  phase: number;
}

/** Render wavetable voices with per-voice detune, pan, vibrato LFO phase and optional pitch slide. */
function renderVoices(
  n: number,
  sr: number,
  table: Float32Array,
  freq: number,
  voices: VoiceSpec[],
  vibAmount: number,
  vibRate: number,
  vibDelay: number,
  vibRamp: number,
  slide: Float32Array | null,
): [Float32Array, Float32Array] {
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const baseInc = freq / sr;
  const invSr = 1 / sr;
  const hasVib = vibAmount > 0.0002 && vibRamp > 0;
  for (let vi = 0; vi < voices.length; vi++) {
    const v = voices[vi]!;
    const theta = ((v.pan + 1) * Math.PI) / 4;
    const gl = v.gain * Math.cos(theta) * Math.SQRT2;
    const gr = v.gain * Math.sin(theta) * Math.SQRT2;
    const incBase = baseInc * v.ratio;
    let phase = v.phase - Math.floor(v.phase);
    if (!hasVib) {
      for (let i = 0; i < n; i++) {
        const p = phase * TS;
        const idx = p | 0;
        const a = table[idx]!;
        const s = a + (table[idx + 1]! - a) * (p - idx);
        left[i] += s * gl;
        right[i] += s * gr;
        phase += slide !== null ? incBase * slide[i]! : incBase;
        if (phase >= 1) phase -= 1;
      }
    } else {
      let t = 0;
      let lfoPh = v.lfoPhase;
      const lfoInc = vibRate * invSr;
      const vibEnd = vibDelay + vibRamp;
      for (let i = 0; i < n; i++) {
        const p = phase * TS;
        const idx = p | 0;
        const a = table[idx]!;
        const s = a + (table[idx + 1]! - a) * (p - idx);
        left[i] += s * gl;
        right[i] += s * gr;
        let inc = slide !== null ? incBase * slide[i]! : incBase;
        if (t > vibDelay) {
          let ve: number;
          if (t >= vibEnd) ve = 1;
          else {
            const u = (t - vibDelay) * (1 / vibRamp);
            ve = u * u * (3 - 2 * u);
          }
          inc *= 1 + vibAmount * ve * lfo(lfoPh);
        }
        phase += inc;
        if (phase >= 1) phase -= 1;
        lfoPh += lfoInc;
        t += invSr;
      }
    }
  }
  return [left, right];
}

interface ViolaArt {
  slopeAdd: number;
  attack: number;
  release: number;
  vibDelay: number;
  vibDepthMul: number;
  vibRateAdd: number;
  bowNoiseMul: number;
  bowPos: number;
  gainMul: number;
  percussiveTau?: number;
  tremoloRate?: number;
  accent?: number;
  rolloff?: number;
  nasal?: boolean;
  pizz?: boolean;
  noiseAdd?: number;
}

const ARTICULATIONS: Record<string, ViolaArt> = {
  arco: { slopeAdd: 0, attack: 0.082, release: 0.16, vibDelay: 0.3, vibDepthMul: 1, vibRateAdd: 0, bowNoiseMul: 1, bowPos: 0.13, gainMul: 1 },
  legato: { slopeAdd: -0.08, attack: 0.05, release: 0.15, vibDelay: 0.14, vibDepthMul: 1.15, vibRateAdd: -0.15, bowNoiseMul: 0.72, bowPos: 0.115, gainMul: 1 },
  marcato: { slopeAdd: -0.22, attack: 0.02, release: 0.1, vibDelay: 0.24, vibDepthMul: 0.8, vibRateAdd: 0, bowNoiseMul: 1.9, accent: 0.7, bowPos: 0.1, gainMul: 1.02 },
  spiccato: { slopeAdd: -0.12, attack: 0.006, release: 0.06, vibDelay: 99, vibDepthMul: 0.1, vibRateAdd: 0, bowNoiseMul: 1.7, percussiveTau: 0.072, bowPos: 0.085, gainMul: 1.12 },
  tremolo: { slopeAdd: -0.1, attack: 0.13, release: 0.15, vibDelay: 0.45, vibDepthMul: 0.7, vibRateAdd: 0, bowNoiseMul: 1.3, tremoloRate: 12.5, bowPos: 0.1, gainMul: 0.95 },
  pizzicato: { slopeAdd: 0, attack: 0.004, release: 0.08, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 0.25, bowPos: 0.15, gainMul: 1.05, pizz: true },
  flautando: { slopeAdd: 0.85, attack: 0.1, release: 0.22, vibDelay: 0.4, vibDepthMul: 0.85, vibRateAdd: -0.25, bowNoiseMul: 2.8, rolloff: 0.105, bowPos: 0.21, gainMul: 0.9, noiseAdd: 500 },
  sordino: { slopeAdd: 0.34, attack: 0.08, release: 0.16, vibDelay: 0.3, vibDepthMul: 0.9, vibRateAdd: 0, bowNoiseMul: 0.7, rolloff: 0.045, nasal: true, bowPos: 0.13, gainMul: 0.9 },
};

const DEFAULT_ART = ARTICULATIONS.arco!;

function renderViolaPizz(ctx: VoiceContext, vel: number, brightness: number, bodyAmt: number, warmth: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 24, sr * 0.42);
  const ring = Math.min(ctx.duration, Math.max(0.45, ctx.gate + 0.35 + 0.5 * brightness));
  const decayT60 = (1.3 + 0.9 * brightness) * clamp(Math.pow(185 / f, 0.3), 0.45, 1.7) * (0.8 + 0.4 * warmth);
  const ks = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: ring,
    decay: decayT60,
    damping: clamp(0.62 - 0.24 * brightness - 0.05 * vel, 0.2, 0.95),
    brightness: clamp01(0.15 + 0.7 * brightness + 0.15 * vel),
    pickPosition: 0.27,
    excitationGain: 1,
    rng: ctx.rng,
  });
  const n = Math.min(ks.length, ctx.samples);
  const hp = new Biquad(sr, 'highpass', clamp(130 - 45 * warmth, 55, 300), 0.7);
  const p1 = new Biquad(sr, 'peak', 215, 1.2, 2 + 3.6 * bodyAmt + 2.4 * warmth);
  const p2 = new Biquad(sr, 'peak', 390, 1.5, 1 + 2.6 * bodyAmt);
  const p3 = new Biquad(sr, 'peak', 850, 1.8, 1.8 * bodyAmt);
  const p4 = new Biquad(sr, 'peak', 2150, 1.5, 3.2 * brightness);
  const lp = new Biquad(sr, 'lowpass', clamp(2500 + brightness * 3600 + warmth * 500, 500, sr * 0.45), 0.62);
  const work = ctx.work;
  for (let i = 0; i < n; i++) {
    let x = hp.process(ks[i]!);
    x = p1.process(x);
    x = p2.process(x);
    x = p3.process(x);
    x = p4.process(x);
    work[i] = lp.process(x);
  }
  const fadeN = Math.min(n, Math.floor(0.06 * sr));
  for (let i = 0; i < fadeN; i++) work[n - 1 - i] *= i / fadeN;
  const pan = clamp((ctx.note - 62) / 160, -0.2, 0.2);
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.15)) * 0.78;
  ctx.mix(work, { gain: velGain, pan, length: n });

  const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1100 + brightness * 1500, 400, 6000), 1.0);
  for (let i = 0; i < clickLen; i++) {
    const t = i / sr;
    work[i] = bp.process(noise.next()) * Math.exp(-t / 0.003) * (1 - Math.exp(-t / 0.0003));
  }
  ctx.mix(work, { gain: 0.09 * (0.4 + 0.6 * vel) * (0.6 + 0.4 * brightness), pan, length: clickLen });
}

function renderViola(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005 || ctx.samples <= 4) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 24, sr * 0.42);
  const brightness = clamp01(ctx.p('brightness', 0.34));
  const warmth = clamp01(ctx.p('warmth', 0.5));
  const bodyAmt = clamp01(ctx.p('body', 0.78));
  const rosin = clamp01(ctx.p('rosin', 0.29));
  const vibRate = clamp(ctx.p('vibratoRate', 5.4), 4, 9);
  const vibCents = clamp(ctx.p('vibratoDepth', 22), 0, 80);

  if (art.pizz) {
    renderViolaPizz(ctx, vel, brightness, bodyAmt, warmth);
    return;
  }

  // Velocity opens up the timbre as well as the volume.
  const effBright = clamp01(brightness + (vel - 0.6) * 0.24);
  const slope = 2.12 - effBright * 1.12 - warmth * 0.28 + art.slopeAdd;
  const maxN = Math.min(36, Math.max(1, Math.floor((sr * 0.45) / (f * 1.06))));
  const amps = new Float32Array(maxN + 1);
  const roll = art.rolloff ?? 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    const curve = violaBody(fn, warmth);
    const shape = 1 - bodyAmt + bodyAmt * (0.22 + 0.82 * curve);
    let amp = raw * shape;
    if (roll > 0) amp *= Math.exp(-(n - 1) * roll);
    if (art.nasal) {
      const x = (fn - 1000) / 330;
      amp *= 1 + 0.85 * Math.exp(-x * x);
      if (fn > 2500) amp *= 0.4;
    }
    amps[n] = amp;
  }
  const table = buildTable(amps, maxN);

  const { env, n } = buildEnv(sr, ctx.samples, ctx.gate, {
    attack: art.attack * (1 - .73 * connection(ctx)),
    release: art.release,
    percussiveTau: art.percussiveTau,
    accent: art.accent,
    tremoloRate: art.tremoloRate,
  });
  if (n <= 2) return;

  const vibAmount = Math.pow(2, (vibCents * art.vibDepthMul) / 1200) - 1;
  const rate = clamp(vibRate + art.vibRateAdd, 3.2, 9.5);
  const voices: VoiceSpec[] = [
    { ratio: 0.9985, pan: -0.24, gain: 0.54, lfoPhase: 0, phase: ctx.rng.range(0, 1) },
    { ratio: 1.0015, pan: 0.24, gain: 0.46, lfoPhase: 0.36, phase: ctx.rng.range(0, 1) },
  ];
  const built = renderVoices(n, sr, table, f, voices, vibAmount, rate, art.vibDelay, 0.28, null);
  const L = built[0];
  const R = built[1];
  bowStroke(ctx, L, R);

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.25)) * art.gainMul * 0.52;
  const pg = panGains(clamp((ctx.note - 62) / 160, -0.2, 0.2));
  const gL = pg[0];
  const gR = pg[1];
  const noiseGain = (0.02 + 0.085 * rosin * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(2000 + effBright * 1900 + (art.noiseAdd ?? 0), 700, 7000), 0.85);
  const outL = ctx.out.left;
  const outR = ctx.out.right;
  for (let i = 0; i < n; i++) {
    const e = env[i]!;
    const nz = bp.process(noise.next()) * noiseGain * e;
    const g = e * velGain;
    outL[i] += L[i]! * g * gL + nz;
    outR[i] += R[i]! * g * gR + nz;
  }
}

const demoStudy: NoteEvent[] = [
  { note: 'C4', at: 0, duration: 1, velocity: 0.62, articulation: 'legato' },
  { note: 'E4', at: 1, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'F4', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'G4', at: 2, duration: 1.5, velocity: 0.76, articulation: 'arco' },
  { note: 'E4', at: 3.5, duration: 0.5, velocity: 0.62, articulation: 'spiccato' },
  { note: 'A4', at: 4, duration: 1, velocity: 0.74, articulation: 'legato' },
  { note: 'G4', at: 5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'F4', at: 5.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'E4', at: 6, duration: 1.25, velocity: 0.82, articulation: 'marcato' },
  { note: 'D4', at: 7.25, duration: 0.75, velocity: 0.62, articulation: 'legato' },
  { note: 'F4', at: 8, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A4', at: 8.5, duration: 1, velocity: 0.78, articulation: 'arco' },
  { note: 'B4', at: 9.5, duration: 0.5, velocity: 0.66, articulation: 'spiccato' },
  { note: 'C5', at: 10, duration: 1.5, velocity: 0.88, articulation: 'marcato' },
  { note: 'B4', at: 11.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'A4', at: 12, duration: 1, velocity: 0.74, articulation: 'tremolo' },
  { note: 'G4', at: 13, duration: 1, velocity: 0.7, articulation: 'tremolo' },
  { note: 'F4', at: 14, duration: 1, velocity: 0.64, articulation: 'flautando' },
  { note: 'E4', at: 15, duration: 2, velocity: 0.6, articulation: 'flautando' },
  { note: 'C4', at: 17, duration: 2, velocity: 0.6, articulation: 'sordino' },
];

const demoDance: NoteEvent[] = [
  { note: 'A3', at: 0, duration: 0.5, velocity: 0.84, articulation: 'marcato' },
  { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.66, articulation: 'spiccato' },
  { note: 'A4', at: 1, duration: 0.5, velocity: 0.8, articulation: 'arco' },
  { note: 'G4', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'spiccato' },
  { note: 'E4', at: 2, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'D4', at: 2.5, duration: 0.5, velocity: 0.64, articulation: 'spiccato' },
  { note: 'E4', at: 3, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'F4', at: 3.5, duration: 0.25, velocity: 0.66, articulation: 'spiccato' },
  { note: 'G4', at: 3.75, duration: 0.25, velocity: 0.68, articulation: 'spiccato' },
  { note: 'A4', at: 4, duration: 0.5, velocity: 0.8, articulation: 'arco' },
  { note: 'B4', at: 4.5, duration: 0.5, velocity: 0.82, articulation: 'marcato' },
  { note: 'C5', at: 5, duration: 0.5, velocity: 0.76, articulation: 'spiccato' },
  { note: 'A4', at: 5.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'G4', at: 6, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'E4', at: 6.5, duration: 0.5, velocity: 0.66, articulation: 'spiccato' },
  { note: 'D4', at: 7, duration: 1, velocity: 0.74, articulation: 'arco' },
  { note: 'A3', at: 9, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'E4', at: 10, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A4', at: 10.5, duration: 0.5, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'A3', at: 11, duration: 2, velocity: 0.88, articulation: 'pizzicato' },
];

export const viola = defineInstrument({
  id: 'viola',
  name: 'Solo Viola',
  family: 'strings',
  description:
    'The warm, slightly nasal alto voice of the string family: a wooden body with rich low modes, expressive delayed vibrato, bow-hair rosin and eight techniques from singing legato and biting marcato to bouncing spiccato, plucked pizzicato, trembling tremolo, airy flautando and muted sordino.',
  tags: ['acoustic', 'orchestral', 'classical', 'alto', 'warm', 'bowed'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.34,
      step: 0.01,
      description: 'Bow pressure and upper-harmonic energy — from dark, velvety lows (0) to a focused nasal edge (1)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 8.5,
      default: 5.4,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the expressive left-hand vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 22,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the vibrato in cents (0 = straight, still tone)',
    },
    {
      key: 'rosin',
      label: 'Rosin / Bow Noise',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of bow-hair hiss and bite riding on the bowed tone',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.78,
      step: 0.01,
      description: 'How strongly the viola body modes (225 Hz air, 385 Hz wood, 2.1 kHz bridge hill) colour the strings',
    },
    {
      key: 'warmth',
      label: 'Low Warmth',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Weight of the low body and low harmonics — thick and chocolatey (1) versus lean and clear (0)',
    },
  ],
  articulations: [
    { id: 'arco', label: 'Arco', description: 'Sustained, singing bowed tone with delayed vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected bowing with a softer start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Strong accented bow attack with a bright, biting front' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short bouncing bow stroke — crisp attack, quick decay' },
    { id: 'pizzicato', label: 'Pizzicato', description: 'Plucked string with a woody, resonant snap' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid bowed tremolo — pulsing, tense and shimmering' },
    { id: 'flautando', label: 'Flautando', description: 'Airy, flute-like bow over the fingerboard: soft, breathy and pure' },
    { id: 'sordino', label: 'Con Sordino', description: 'With a practice mute: veiled, nasal and intimate' },
  ],
  defaultArticulation: 'arco',
  tail: 2.0,
  gain: 0.95,
  demos: [
    { name: 'Lyrical alto étude', bpm: 80, environment: 'chamber', events: demoStudy },
    { name: 'Folk dance', bpm: 126, environment: 'studio', events: demoDance },
  ],
  render: renderViola,
});
