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
 * Solo cello.
 *
 * A rich, singing tenor–baritone voice. The bowed tone is an additive harmonic
 * series (up to 40 partials) shaped by the cello's body: strong air/wood modes
 * around 98 Hz, 176 Hz and 258 Hz, a warm midrange and a bridge hill near
 * 1.95 kHz. The spectrum is baked into a wavetable and played by two detuned
 * stereo voices with expressive delayed vibrato; bow-hair noise follows the
 * bow. Harder bowing drives a tanh "growl" stage whose amount is controlled by
 * the Growl variable and velocity. Pizzicato is a deep Karplus–Strong pluck
 * through a cello body EQ; spiccato is a short percussive bowed stroke.
 */

const TS = 2048;
const SINE_SIZE = 2048;
const SINE_LUT = (() => {
  const t = new Float32Array(SINE_SIZE);
  for (let i = 0; i < SINE_SIZE; i++) t[i] = Math.sin((TAU * i) / SINE_SIZE);
  return t;
})();

function lfo(cycles: number): number {
  return SINE_LUT[Math.floor(cycles * SINE_SIZE) & (SINE_SIZE - 1)]!;
}

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Magnitude response of the cello body: big low modes and a warm hill. */
function celloBody(freq: number): number {
  return (
    0.3 +
    gauss(freq, 98, 34, 1.0) +
    gauss(freq, 176, 50, 0.82) +
    gauss(freq, 258, 58, 0.48) +
    gauss(freq, 400, 90, 0.34) +
    gauss(freq, 640, 140, 0.24) +
    gauss(freq, 950, 220, 0.22) +
    gauss(freq, 1950, 420, 0.55) +
    gauss(freq, 3150, 650, 0.3)
  );
}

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

/** Amplitude envelope, trimmed to the audible part so tails are never wasted. */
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
  ctx: VoiceContext,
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
        if (ctx.gesture && vi===0 && i===Math.floor(ctx.gate*sr)) {
          ctx.gesture.phase = phase;
          ctx.gesture.vibrato = v.lfoPhase + i*vibRate/sr;
        }
        const p = phase * TS;
        const idx = p | 0;
        const a = table[idx]!;
        const s = a + (table[idx + 1]! - a) * (p - idx);
        left[i] += s * gl;
        right[i] += s * gr;
        phase += incBase;
        if (phase >= 1) phase -= 1;
      }
    } else {
      let t = 0;
      let lfoPh = v.lfoPhase;
      const lfoInc = vibRate * invSr;
      const vibEnd = vibDelay + vibRamp;
      for (let i = 0; i < n; i++) {
        if (ctx.gesture && vi===0 && i===Math.floor(ctx.gate*sr)) {
          ctx.gesture.phase = phase;
          ctx.gesture.vibrato = v.lfoPhase + i*vibRate/sr;
        }
        const p = phase * TS;
        const idx = p | 0;
        const a = table[idx]!;
        const s = a + (table[idx + 1]! - a) * (p - idx);
        left[i] += s * gl;
        right[i] += s * gr;
        let inc = incBase;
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

interface CelloArt {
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

const ARTICULATIONS: Record<string, CelloArt> = {
  arco: { slopeAdd: 0, attack: 0.1, release: 0.18, vibDelay: 0.32, vibDepthMul: 1, vibRateAdd: 0, bowNoiseMul: 1, bowPos: 0.115, gainMul: 1 },
  legato: { slopeAdd: -0.08, attack: 0.06, release: 0.16, vibDelay: 0.16, vibDepthMul: 1.15, vibRateAdd: -0.15, bowNoiseMul: 0.7, bowPos: 0.11, gainMul: 1 },
  marcato: { slopeAdd: -0.2, attack: 0.024, release: 0.11, vibDelay: 0.26, vibDepthMul: 0.8, vibRateAdd: 0, bowNoiseMul: 1.8, accent: 0.72, bowPos: 0.09, gainMul: 1.02 },
  spiccato: { slopeAdd: -0.1, attack: 0.008, release: 0.07, vibDelay: 99, vibDepthMul: 0.1, vibRateAdd: 0, bowNoiseMul: 1.7, percussiveTau: 0.085, bowPos: 0.085, gainMul: 1.12 },
  pizzicato: { slopeAdd: 0, attack: 0.004, release: 0.08, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 0.25, bowPos: 0.15, gainMul: 1.05, pizz: true },
  tremolo: { slopeAdd: -0.1, attack: 0.15, release: 0.16, vibDelay: 0.45, vibDepthMul: 0.65, vibRateAdd: 0, bowNoiseMul: 1.3, tremoloRate: 11.5, bowPos: 0.095, gainMul: 0.95 },
  flautando: { slopeAdd: 0.85, attack: 0.12, release: 0.24, vibDelay: 0.42, vibDepthMul: 0.85, vibRateAdd: -0.3, bowNoiseMul: 2.8, rolloff: 0.11, bowPos: 0.21, gainMul: 0.9, noiseAdd: 400 },
  sordino: { slopeAdd: 0.36, attack: 0.09, release: 0.18, vibDelay: 0.32, vibDepthMul: 0.9, vibRateAdd: 0, bowNoiseMul: 0.65, rolloff: 0.045, nasal: true, bowPos: 0.125, gainMul: 0.9 },
};

const DEFAULT_ART = ARTICULATIONS.arco!;

function renderCelloPizz(ctx: VoiceContext, vel: number, brightness: number, bodyAmt: number, growl: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 20, sr * 0.42);
  const ring = Math.min(ctx.duration, Math.max(0.5, ctx.gate + 0.3 + 0.6 * brightness));
  const decayT60 = (1.55 + 0.95 * brightness) * clamp(Math.pow(131 / f, 0.3), 0.45, 1.8);
  const ks = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: ring,
    decay: decayT60,
    damping: clamp(0.68 - 0.25 * brightness - 0.05 * vel, 0.2, 0.95),
    brightness: clamp01(0.12 + 0.68 * brightness + 0.16 * vel),
    pickPosition: 0.25,
    excitationGain: 1,
    rng: ctx.rng,
  });
  const n = Math.min(ks.length, ctx.samples);
  const hp = new Biquad(sr, 'highpass', 48, 0.7);
  const p1 = new Biquad(sr, 'peak', 98, 1.15, 2 + 4 * bodyAmt);
  const p2 = new Biquad(sr, 'peak', 178, 1.2, 1.5 + 3 * bodyAmt);
  const p3 = new Biquad(sr, 'peak', 265, 1.4, 2.2 * bodyAmt);
  const p4 = new Biquad(sr, 'peak', 860, 1.8, 1.6 * bodyAmt);
  const p5 = new Biquad(sr, 'peak', 1950, 1.4, 3.2 * brightness);
  const lp = new Biquad(sr, 'lowpass', clamp(2300 + brightness * 3800, 500, sr * 0.45), 0.62);
  const work = ctx.work;
  const drive = 1 + growl * 1.5;
  const invNorm = 1 / Math.tanh(drive);
  for (let i = 0; i < n; i++) {
    let x = hp.process(ks[i]!);
    x = p1.process(x);
    x = p2.process(x);
    x = p3.process(x);
    x = p4.process(x);
    x = p5.process(x);
    x = lp.process(x);
    work[i] = Math.tanh(x * drive) * invNorm;
  }
  const fadeN = Math.min(n, Math.floor(0.07 * sr));
  for (let i = 0; i < fadeN; i++) work[n - 1 - i] *= i / fadeN;
  const pan = clamp((ctx.note - 50) / 150, -0.2, 0.2);
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.15)) * 0.74;
  ctx.mix(work, { gain: velGain, pan, length: n });

  const clickLen = Math.min(ctx.samples, Math.floor(0.035 * sr));
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(800 + brightness * 1400, 350, 6000), 0.95);
  for (let i = 0; i < clickLen; i++) {
    const t = i / sr;
    work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0032) * (1 - Math.exp(-t / 0.0003));
  }
  ctx.mix(work, { gain: 0.1 * (0.4 + 0.6 * vel) * (0.6 + 0.4 * brightness), pan, length: clickLen });
}

function renderCello(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005 || ctx.samples <= 4) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 20, sr * 0.42);
  const brightness = clamp01(ctx.p('brightness', 0.34));
  const bodyAmt = clamp01(ctx.p('body', 0.8));
  const rosin = clamp01(ctx.p('rosin', 0.32));
  const growl = clamp01(ctx.p('growl', 0.22));
  const vibRate = clamp(ctx.p('vibratoRate', 5.2), 4, 9);
  const vibCents = clamp(ctx.p('vibratoDepth', 24), 0, 80);

  if (art.pizz) {
    renderCelloPizz(ctx, vel, brightness, bodyAmt, growl);
    return;
  }

  const effBright = clamp01(brightness + (vel - 0.6) * 0.25);
  const slope = 2.06 - effBright * 1.16 + art.slopeAdd;
  const maxN = Math.min(40, Math.max(1, Math.floor((sr * 0.45) / (f * 1.06))));
  const amps = new Float32Array(maxN + 1);
  const roll = art.rolloff ?? 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    const shape = 1 - bodyAmt + bodyAmt * (0.22 + 0.82 * celloBody(fn));
    let amp = raw * shape;
    if (roll > 0) amp *= Math.exp(-(n - 1) * roll);
    if (art.nasal) {
      const x = (fn - 780) / 270;
      amp *= 1 + 0.85 * Math.exp(-x * x);
      if (fn > 2100) amp *= 0.4;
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
  const carry = connection(ctx);
  const prior = carry ? ctx.previousNote?.gesture : undefined;
  const phase = prior?.phase ?? ctx.rng.range(0,1);
  const vibrato = prior?.vibrato ?? ctx.rng.range(0,1);
  const voices: VoiceSpec[] = [
    { ratio: 1, pan: -0.09, gain: 0.78, lfoPhase: vibrato, phase },
    { ratio: 1.00035, pan: 0.31, gain: 0.22, lfoPhase: vibrato, phase: phase+.035 },
  ];
  const built = renderVoices(n, sr, table, f, voices, vibAmount, rate, art.vibDelay*(1-carry), 0.3*(1-.8*carry), ctx);
  const L = built[0];
  const R = built[1];
  bowStroke(ctx, L, R);

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.25)) * art.gainMul * 0.44;
  const pg = panGains(clamp((ctx.note - 50) / 150, -0.18, 0.18));
  const gL = pg[0];
  const gR = pg[1];
  const noiseGain = (0.02 + 0.085 * rosin * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1600 + effBright * 1800 + (art.noiseAdd ?? 0), 600, 6500), 0.85);

  // Growl: tanh saturation that grows with bow force (velocity); hard bowing drives it into a resonant rasp.
  const drive = 1 + growl * (0.7 + 2.4 * vel);
  const invNorm = 1 / Math.tanh(drive);
  const outL = ctx.out.left;
  const outR = ctx.out.right;
  for (let i = 0; i < n; i++) {
    const e = env[i]!;
    const nz = bp.process(noise.next()) * noiseGain * e;
    const g = e * velGain * drive;
    outL[i] += Math.tanh(L[i]! * g * gL) * invNorm + nz;
    outR[i] += Math.tanh(R[i]! * g * gR) * invNorm + nz;
  }
}

const demoPrelude: NoteEvent[] = [
  { note: 'G2', at: 0, duration: 1.5, velocity: 0.7, articulation: 'legato' },
  { note: 'D3', at: 1, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'B3', at: 1.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'D4', at: 2, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'G4', at: 2.5, duration: 1.5, velocity: 0.8, articulation: 'arco' },
  { note: 'D4', at: 4, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'A3', at: 4.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'F#3', at: 5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'D3', at: 5.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A3', at: 6, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'D4', at: 6.5, duration: 1.25, velocity: 0.78, articulation: 'arco' },
  { note: 'B3', at: 8, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G3', at: 8.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'E3', at: 9, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'C4', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'E4', at: 10, duration: 1.75, velocity: 0.82, articulation: 'tremolo' },
  { note: 'C4', at: 12, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A3', at: 12.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'D4', at: 13, duration: 1, velocity: 0.84, articulation: 'marcato' },
  { note: 'D2', at: 14, duration: 2, velocity: 0.68, articulation: 'sordino' },
];

const demoPizz: NoteEvent[] = [
  { note: 'D2', at: 0, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'D3', at: 1, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'F3', at: 1.5, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'A3', at: 2, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'F3', at: 2.5, duration: 0.5, velocity: 0.76, articulation: 'pizzicato' },
  { note: 'D3', at: 3, duration: 0.5, velocity: 0.76, articulation: 'pizzicato' },
  { note: 'A2', at: 3.5, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'G2', at: 4, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'D3', at: 5, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'G3', at: 5.5, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'B3', at: 6, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'G3', at: 6.5, duration: 0.5, velocity: 0.76, articulation: 'pizzicato' },
  { note: 'A2', at: 7, duration: 1, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'D2', at: 8, duration: 1, velocity: 0.88, articulation: 'pizzicato' },
  { note: 'A2', at: 9, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'D3', at: 9.5, duration: 0.5, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'F3', at: 10, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A3', at: 10.5, duration: 0.5, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'D4', at: 11, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'D2', at: 14, duration: 2, velocity: 0.9, articulation: 'pizzicato' },
];

export const cello = defineInstrument({
  id: 'cello',
  name: 'Solo Cello',
  family: 'strings',
  description:
    'A rich, singing solo cello with a deep wooden body, strong low resonances around 100–260 Hz, expressive delayed vibrato, rosin bow noise and a resonant growl when bowed hard. Eight techniques span arco, legato, marcato, spiccato, pizzicato, tremolo, flautando and sordino.',
  tags: ['acoustic', 'orchestral', 'classical', 'baritone', 'bowed', 'expressive'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Bow pressure and upper-harmonic energy — dark and woody (0) to bright and intense (1)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 8.5,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the expressive left-hand vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 70,
      default: 7,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the vibrato in cents (0 = straight, still tone)',
    },
    {
      key: 'rosin',
      label: 'Rosin / Bow Noise',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Amount of bow-hair noise and bite under the bowed tone',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.8,
      step: 0.01,
      description: 'Strength of the cello body modes (98 Hz air, 176/258 Hz wood modes, 1.95 kHz bridge hill)',
    },
    {
      key: 'growl',
      label: 'Growl',
      min: 0,
      max: 1,
      default: 0.57,
      step: 0.01,
      description: 'Resonant rasp from hard bowing: warm saturation that intensifies with bow force and velocity',
    },
  ],
  articulations: [
    { id: 'arco', label: 'Arco', description: 'Sustained, singing bowed tone with delayed vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected bowing with a softer start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Strong accented bow attack with a bright, resonant front' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short bouncing bow stroke — crisp attack, fast woody decay' },
    { id: 'pizzicato', label: 'Pizzicato', description: 'Deep plucked string with a round, resonant thump' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid bowed tremolo — pulsing, tense and dramatic' },
    { id: 'flautando', label: 'Flautando', description: 'Airy, flute-like bow over the fingerboard: soft, breathy and pure' },
    { id: 'sordino', label: 'Con Sordino', description: 'With a practice mute: veiled, dark and intimate' },
  ],
  defaultArticulation: 'arco',
  tail: 2.2,
  gain: 0.95,
  demos: [
    { name: 'Prelude in G', bpm: 66, environment: 'chamber', events: demoPrelude },
    { name: 'Pizzicato bass line', bpm: 104, environment: 'hall', events: demoPizz },
  ],
  render: renderCello,
});
