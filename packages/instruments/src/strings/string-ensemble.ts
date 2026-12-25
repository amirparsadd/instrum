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
 * String ensemble.
 *
 * A lush orchestral string section. Each note is a six-voice section built
 * from a single band-limited harmonic wavetable (up to 32 partials) shaped by
 * a blended violin–viola–cello body: the voices are detuned against each other
 * (the "ensemble" variable controls the detune spread), each has its own
 * vibrato LFO phase, and they are spread across the stereo field (the "width"
 * variable) so the section sounds thick and wide instead of like a solo
 * instrument. Swells, marcato, spiccato, tremolo, legato and a three-pluck
 * section pizzicato round out the movements.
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

/** Blended section body: low viola/cello warmth, string mids, broad bridge hill. */
function ensembleBody(freq: number): number {
  return (
    0.34 +
    gauss(freq, 190, 62, 0.7) +
    gauss(freq, 285, 74, 0.62) +
    gauss(freq, 465, 100, 0.46) +
    gauss(freq, 720, 170, 0.3) +
    gauss(freq, 1120, 250, 0.26) +
    gauss(freq, 2350, 560, 0.68) +
    gauss(freq, 3700, 800, 0.38)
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

function buildEnv(sr: number, maxSamples: number, gate: number, spec: EnvSpec): { env: Float32Array; n: number } {
  const safeMax = Math.max(1, maxSamples);
  const gateSamples = clamp(Math.round(gate * sr), 1, safeMax);
  const attackSamples = Math.max(1, Math.round(spec.attack * sr));
  const invSr = 1 / sr;
  const accent = spec.accent ?? 0;
  const accentK = Math.exp(-(spec.accentRate ?? 9) * invSr);
  const tremoloRate = spec.tremoloRate ?? 0;
  const swell = spec.swell ?? 0;

  if (spec.percussiveTau !== undefined) {
    const tauS = Math.max(8, spec.percussiveTau * sr);
    const k = Math.exp(-1 / tauS);
    const len = Math.min(safeMax, attackSamples + Math.ceil(tauS * 10) + 2);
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
  const swellSpan = Math.max(1, gateSamples * 0.95);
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
        phase += incBase;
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

interface EnsArt {
  slopeAdd: number;
  attack: number;
  /** How much the Attack variable moves this articulation (1 = fully, 0 = barely). */
  attackScale: number;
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
  accentRate?: number;
  swell?: number;
  pizz?: boolean;
}

const ARTICULATIONS: Record<string, EnsArt> = {
  sustain: { slopeAdd: 0, attack: 0.13, attackScale: 1, release: 0.55, vibDelay: 0.24, vibDepthMul: 1, vibRateAdd: 0, bowNoiseMul: 1, bowPos: 0.12, gainMul: 1 },
  legato: { slopeAdd: -0.08, attack: 0.065, attackScale: 0.8, release: 0.5, vibDelay: 0.08, vibDepthMul: 1.15, vibRateAdd: -0.12, bowNoiseMul: 0.7, bowPos: 0.115, gainMul: 1 },
  marcato: { slopeAdd: -0.24, attack: 0.022, attackScale: 0.35, release: 0.26, vibDelay: 0.2, vibDepthMul: 0.75, vibRateAdd: 0, bowNoiseMul: 1.7, accent: 0.75, accentRate: 7, bowPos: 0.095, gainMul: 1.06 },
  spiccato: { slopeAdd: -0.12, attack: 0.007, attackScale: 0.1, release: 0.1, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 1.7, percussiveTau: 0.09, bowPos: 0.085, gainMul: 1.1 },
  pizzicato: { slopeAdd: 0, attack: 0.004, attackScale: 0, release: 0.08, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 0.3, bowPos: 0.15, gainMul: 1.05, pizz: true },
  tremolo: { slopeAdd: -0.1, attack: 0.15, attackScale: 0.8, release: 0.35, vibDelay: 0.45, vibDepthMul: 0.6, vibRateAdd: 0, bowNoiseMul: 1.3, tremoloRate: 12, bowPos: 0.1, gainMul: 0.94 },
  swell: { slopeAdd: 0.04, attack: 0.12, attackScale: 0.9, release: 0.45, vibDelay: 0.3, vibDepthMul: 0.9, vibRateAdd: 0, bowNoiseMul: 1.35, swell: 0.93, bowPos: 0.13, gainMul: 1.02 },
};

const DEFAULT_ART = ARTICULATIONS.sustain!;

/** Six section players: detune offsets (× spread), stereo seat positions and gains. */
const SECTION_DETUNE = [-1.0, -0.58, -0.22, 0.18, 0.52, 1.06];
const SECTION_PANS = [-0.9, 0.78, -0.42, 0.92, -0.66, 0.38];
const SECTION_GAINS = [0.2, 0.15, 0.18, 0.15, 0.17, 0.15];

function renderEnsemblePizz(ctx: VoiceContext, vel: number, brightness: number, ensemble: number, width: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 24, sr * 0.42);
  const ring = Math.min(ctx.duration, Math.max(0.5, ctx.gate + 0.65));
  const decayT60 = (1.15 + 0.8 * brightness) * clamp(Math.pow(220 / f, 0.3), 0.5, 1.7);
  const n = Math.min(ctx.samples, Math.max(1, Math.ceil(ring * sr)));
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const cents = [-(3 + 5 * ensemble), 0.6, 3 + 5 * ensemble];
  const pans = [-0.55 * width, 0, 0.55 * width];
  const gains = [0.9, 1, 0.85];
  for (let v = 0; v < 3; v++) {
    const ratio = Math.pow(2, cents[v]! / 1200);
    const ks = karplusStrong({
      sampleRate: sr,
      frequency: f * ratio,
      duration: ring + 0.02,
      decay: decayT60,
      damping: clamp(0.62 - 0.25 * brightness - 0.05 * vel, 0.2, 0.95),
      brightness: clamp01(0.18 + 0.68 * brightness + 0.15 * vel),
      pickPosition: 0.26 + 0.03 * v,
      excitationGain: 1,
      rng: ctx.rng,
    });
    const len = Math.min(n, ks.length);
    const theta = ((pans[v]! + 1) * Math.PI) / 4;
    const gl = gains[v]! * Math.cos(theta) * Math.SQRT2;
    const gr = gains[v]! * Math.sin(theta) * Math.SQRT2;
    for (let i = 0; i < len; i++) {
      const s = ks[i]!;
      L[i] += s * gl;
      R[i] += s * gr;
    }
  }
  const lpHz = clamp(2700 + brightness * 3700, 600, sr * 0.45);
  const mkFilters = (): Biquad[] => [
    new Biquad(sr, 'highpass', 68, 0.7),
    new Biquad(sr, 'peak', 230, 1.2, 3.8),
    new Biquad(sr, 'peak', 430, 1.4, 2.6),
    new Biquad(sr, 'peak', 1100, 1.6, 2.2),
    new Biquad(sr, 'peak', 2500, 1.4, 2.6 * brightness),
    new Biquad(sr, 'lowpass', lpHz, 0.62),
  ];
  const fl = mkFilters();
  const fr = mkFilters();
  for (let i = 0; i < n; i++) {
    let xl = L[i]!;
    let xr = R[i]!;
    for (let k = 0; k < fl.length; k++) {
      xl = fl[k]!.process(xl);
      xr = fr[k]!.process(xr);
    }
    L[i] = xl;
    R[i] = xr;
  }
  const fadeN = Math.min(n, Math.max(1, Math.floor(0.06 * sr)));
  for (let i = 0; i < fadeN; i++) {
    const g = i / fadeN;
    L[n - 1 - i] *= g;
    R[n - 1 - i] *= g;
  }
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.15)) * 0.5;
  const pg = panGains(clamp((ctx.note - 62) / 170, -0.15, 0.15));
  const outL = ctx.out.left;
  const outR = ctx.out.right;
  for (let i = 0; i < n; i++) {
    outL[i] += L[i]! * velGain * pg[0];
    outR[i] += R[i]! * velGain * pg[1];
  }

  // Section snap: a soft, slightly wider pluck noise.
  const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1200 + brightness * 1500, 400, 6000), 0.9);
  const work = ctx.work;
  for (let i = 0; i < clickLen; i++) {
    const t = i / sr;
    work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0035) * (1 - Math.exp(-t / 0.0004));
  }
  ctx.mix(work, { gain: 0.085 * (0.4 + 0.6 * vel) * (0.6 + 0.4 * brightness), pan: 0, length: clickLen });
}

function renderEnsemble(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005 || ctx.samples <= 4) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 24, sr * 0.42);
  const brightness = clamp01(ctx.p('brightness', 0.5));
  const ensemble = clamp01(ctx.p('ensemble', 0.6));
  const vibCents = clamp(ctx.p('vibratoDepth', 12), 0, 40);
  const bowNoise = clamp01(ctx.p('bowNoise', 0.19));
  const attackParam = clamp(ctx.p('attack', 0.18), 0.02, 0.4);
  const width = clamp01(ctx.p('width', 0.75));

  if (art.pizz) {
    renderEnsemblePizz(ctx, vel, brightness, ensemble, width);
    return;
  }

  const effBright = clamp01(brightness + (vel - 0.6) * 0.22);
  const slope = 1.9 - effBright * 1.05 + art.slopeAdd;
  const maxN = Math.min(32, Math.max(1, Math.floor((sr * 0.45) / (f * 1.08))));
  const amps = new Float32Array(maxN + 1);
  const bodyAmt = 0.66;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    const shape = 1 - bodyAmt + bodyAmt * (0.22 + 0.82 * ensembleBody(fn));
    amps[n] = raw * shape;
  }
  const table = buildTable(amps, maxN);

  const attackSec = clamp(art.attack + (attackParam - 0.12) * art.attackScale, 0.004, 0.7);
  const { env, n } = buildEnv(sr, ctx.samples, ctx.gate, {
    attack: attackSec * (1 - .73 * connection(ctx)),
    release: art.release,
    percussiveTau: art.percussiveTau,
    accent: art.accent,
    accentRate: art.accentRate,
    tremoloRate: art.tremoloRate,
    swell: art.swell,
  });
  if (n <= 2) return;

  // Build the section: detuned chairs with slightly scattered vibrato phases and seat pans.
  const spreadCents = 1 + 22 * ensemble;
  const panSpread = width * (0.5 + 0.5 * ensemble);
  const voices: VoiceSpec[] = [];
  for (let i = 0; i < SECTION_DETUNE.length; i++) {
    voices.push({
      ratio: Math.pow(2, (SECTION_DETUNE[i]! * spreadCents) / 1200),
      pan: SECTION_PANS[i]! * panSpread,
      gain: SECTION_GAINS[i]!,
      lfoPhase: 0.03 * i + ctx.rng.range(-0.09, 0.09) + 1,
      phase: ctx.rng.range(0, 1),
    });
  }
  const vibAmount = Math.pow(2, (vibCents * art.vibDepthMul) / 1200) - 1;
  const rate = clamp(5.3 + art.vibRateAdd, 3.5, 8.5);
  const built = renderVoices(n, sr, table, f, voices, vibAmount, rate, art.vibDelay, 0.35);
  const L = built[0];
  const R = built[1];
  bowStroke(ctx, L, R);

  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.25)) * art.gainMul * 0.66;
  const pg = panGains(clamp((ctx.note - 62) / 170, -0.15, 0.15));
  const gL = pg[0];
  const gR = pg[1];
  const noiseGain = (0.015 + 0.07 * bowNoise * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1900 + effBright * 2000, 700, 7000), 0.75);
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

const demoSilverScreen: NoteEvent[] = [
  // Bars 1–2: Am, swelling in
  { note: 'A2', at: 0, duration: 7.5, velocity: 0.62, articulation: 'swell' },
  { note: 'E3', at: 0, duration: 7.5, velocity: 0.58, articulation: 'swell' },
  { note: 'C4', at: 0, duration: 7.5, velocity: 0.56, articulation: 'swell' },
  { note: 'E4', at: 0, duration: 7.5, velocity: 0.58, articulation: 'swell' },
  { note: 'E4', at: 4, duration: 2, velocity: 0.72, articulation: 'legato' },
  // Bars 3–4: F
  { note: 'F2', at: 8, duration: 7.5, velocity: 0.66, articulation: 'sustain' },
  { note: 'C3', at: 8, duration: 7.5, velocity: 0.6, articulation: 'sustain' },
  { note: 'F3', at: 8, duration: 7.5, velocity: 0.58, articulation: 'sustain' },
  { note: 'A3', at: 8, duration: 7.5, velocity: 0.56, articulation: 'sustain' },
  { note: 'A4', at: 12, duration: 2, velocity: 0.74, articulation: 'legato' },
  // Bars 5–6: C
  { note: 'C3', at: 16, duration: 7.5, velocity: 0.64, articulation: 'sustain' },
  { note: 'G3', at: 16, duration: 7.5, velocity: 0.6, articulation: 'sustain' },
  { note: 'E4', at: 16, duration: 7.5, velocity: 0.58, articulation: 'sustain' },
  { note: 'G4', at: 16, duration: 7.5, velocity: 0.56, articulation: 'sustain' },
  { note: 'G4', at: 20, duration: 2, velocity: 0.74, articulation: 'legato' },
  // Bars 7–8: G, final swell
  { note: 'G2', at: 24, duration: 7.5, velocity: 0.68, articulation: 'swell' },
  { note: 'D3', at: 24, duration: 7.5, velocity: 0.62, articulation: 'swell' },
  { note: 'B3', at: 24, duration: 7.5, velocity: 0.6, articulation: 'swell' },
  { note: 'D4', at: 24, duration: 7.5, velocity: 0.58, articulation: 'swell' },
  { note: 'D5', at: 26, duration: 3.5, velocity: 0.82, articulation: 'marcato' },
];

const demoBaroquePulse: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 0.75, velocity: 0.86, articulation: 'marcato' },
  { note: 'A3', at: 0, duration: 0.75, velocity: 0.82, articulation: 'marcato' },
  { note: 'D4', at: 0.75, duration: 0.25, velocity: 0.74, articulation: 'spiccato' },
  { note: 'F4', at: 1, duration: 0.25, velocity: 0.74, articulation: 'spiccato' },
  { note: 'A4', at: 1.25, duration: 0.25, velocity: 0.78, articulation: 'spiccato' },
  { note: 'G4', at: 1.5, duration: 0.25, velocity: 0.74, articulation: 'spiccato' },
  { note: 'F4', at: 1.75, duration: 0.75, velocity: 0.74, articulation: 'legato' },
  { note: 'E4', at: 2.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'D4', at: 3, duration: 1, velocity: 0.76, articulation: 'legato' },
  { note: 'A3', at: 3, duration: 1, velocity: 0.66, articulation: 'legato' },
  { note: 'A2', at: 4, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'E3', at: 5, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A3', at: 5.5, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'C#4', at: 6, duration: 0.5, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'E4', at: 6.5, duration: 1.5, velocity: 0.78, articulation: 'legato' },
  { note: 'A3', at: 8, duration: 1.75, velocity: 0.78, articulation: 'tremolo' },
  { note: 'E4', at: 8, duration: 1.75, velocity: 0.74, articulation: 'tremolo' },
  { note: 'D3', at: 10, duration: 1.75, velocity: 0.86, articulation: 'marcato' },
  { note: 'D4', at: 10, duration: 1.75, velocity: 0.8, articulation: 'marcato' },
  { note: 'D3', at: 12, duration: 4, velocity: 0.86, articulation: 'swell' },
];

export const stringEnsemble = defineInstrument({
  id: 'string-ensemble',
  name: 'String Ensemble',
  family: 'strings',
  description:
    'A lush orchestral string section: six detuned players share a blended violin–viola–cello body and sing with independent vibratos across a wide stereo stage. From slow cinematic swells and silky legato to biting marcato, bouncing spiccato, tremolo, section pizzicato and a sweeping crescendo.',
  tags: ['orchestral', 'cinematic', 'ensemble', 'lush', 'pad', 'strings'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.68,
      step: 0.01,
      description: 'Ensemble bow pressure and upper-harmonic energy — dark, velvety strings (0) to bright and brilliant (1)',
    },
    {
      key: 'ensemble',
      label: 'Section Detune',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Detuning and stereo scatter between the six players — tight, unified unison (0) to a thick, chorusing, wide section (1)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 40,
      default: 12,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the section vibrato in cents (0 = straight, glassy section)',
    },
    {
      key: 'bowNoise',
      label: 'Bow Noise',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of collective bow-hair hiss and air around the section',
    },
    {
      key: 'attack',
      label: 'Attack / Response',
      min: 0.02,
      max: 0.4,
      default: 0.38,
      step: 0.005,
      unit: 's',
      description: 'How quickly the section speaks — crisp, immediate bow onset (0.02 s) to a slow, blooming attack (0.4 s)',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.75,
      step: 0.01,
      description: 'Spread of the players from left to right (in combination with Section Detune) — centered (0) to a wide concert stage (1)',
    },
  ],
  articulations: [
    { id: 'sustain', label: 'Sustain', description: 'Full, even sustained section tone with gentle vibrato' },
    { id: 'legato', label: 'Legato', description: 'Soft, connected bow change with an earlier bloom and silky vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Strong accented section attack with a bright bow bite' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short off-the-string stroke: crisp ensemble attack and quick decay' },
    { id: 'pizzicato', label: 'Pizzicato', description: 'Section pluck: three slightly detuned players with a woody snap' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid ensemble tremolo — shimmering, pulsing suspense' },
    { id: 'swell', label: 'Swell', description: 'Slow crescendo blooming from a whisper to a full bow over the length of the note' },
  ],
  defaultArticulation: 'sustain',
  tail: 2.5,
  gain: 0.95,
  demos: [
    { name: 'Silver screen strings', bpm: 76, environment: 'hall', events: demoSilverScreen },
    { name: 'Baroque pulse', bpm: 96, environment: 'chamber', events: demoBaroquePulse },
  ],
  render: renderEnsemble,
});
