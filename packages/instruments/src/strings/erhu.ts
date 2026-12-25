import { connection } from '../air-column';
import { bowStroke } from './bow';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  panGains,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Erhu (Chinese two-string spike fiddle).
 *
 * A singing, nasal, vocal-like bowed tone from a small snakeskin resonator.
 * The harmonic series (up to 36 partials) is shaped by the erhu body — a strong
 * nasal cluster around 1.0–1.8 kHz, the 2.65 kHz snakeskin edge and a thin low
 * body — baked into a wavetable and played by two slightly detuned voices.
 * Portamento articulations ("slide-up" / "slide-down") are real per-sample
 * phase-increment slides: the pitch glides ~2 semitones into the target over
 * the Slide Time variable. "Wide-vibrato" opens an immediate, deep vibrato
 * with no delay; "harmonic" is a soft, airy flageolet; "staccato" is a short
 * plucked bow stroke.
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

/** Magnitude response of the erhu's small hexagonal snakeskin resonator. */
function erhuBody(freq: number): number {
  return (
    0.28 +
    gauss(freq, 330, 95, 0.46) +
    gauss(freq, 720, 170, 0.4) +
    gauss(freq, 1150, 230, 0.95) +
    gauss(freq, 1750, 330, 0.8) +
    gauss(freq, 2650, 460, 0.6) +
    gauss(freq, 3700, 650, 0.34)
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

/**
 * Render wavetable voices. `slide` is an optional per-sample pitch-ratio array
 * (used by the erhu portamento articulations) multiplying the phase increment.
 */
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

interface ErhuArt {
  slopeAdd: number;
  attack: number;
  release: number;
  vibDelay: number;
  vibDepthMul: number;
  vibRateAdd: number;
  bowNoiseMul: number;
  bowPos: number;
  gainMul: number;
  vibRamp?: number;
  vibAddCents?: number;
  percussiveTau?: number;
  rolloff?: number;
  noiseAdd?: number;
  /** -1 = slide up into the note from below, +1 = slide down into it from above. */
  slideDir?: -1 | 1;
  slideSemis?: number;
  slideMul?: number;
}

const ARTICULATIONS: Record<string, ErhuArt> = {
  natural: { slopeAdd: 0, attack: 0.055, release: 0.16, vibDelay: 0.22, vibDepthMul: 1, vibRateAdd: 0, bowNoiseMul: 1, bowPos: 0.1, gainMul: 1 },
  'slide-up': { slopeAdd: -0.05, attack: 0.05, release: 0.16, vibDelay: 0.26, vibDepthMul: 0.95, vibRateAdd: 0, bowNoiseMul: 1.05, bowPos: 0.1, gainMul: 1.02, slideDir: -1, slideSemis: 2.2, slideMul: 1 },
  'slide-down': { slopeAdd: -0.05, attack: 0.045, release: 0.16, vibDelay: 0.26, vibDepthMul: 0.95, vibRateAdd: 0, bowNoiseMul: 1.05, bowPos: 0.1, gainMul: 1.02, slideDir: 1, slideSemis: 2.1, slideMul: 1.15 },
  staccato: { slopeAdd: -0.1, attack: 0.012, release: 0.06, vibDelay: 99, vibDepthMul: 0.1, vibRateAdd: 0, bowNoiseMul: 1.7, bowPos: 0.085, gainMul: 1.32, percussiveTau: 0.068 },
  'wide-vibrato': { slopeAdd: -0.03, attack: 0.055, release: 0.17, vibDelay: 0, vibRamp: 0.07, vibAddCents: 20, vibDepthMul: 1.3, vibRateAdd: 0.35, bowNoiseMul: 0.9, bowPos: 0.105, gainMul: 1 },
  harmonic: { slopeAdd: 1.1, attack: 0.085, release: 0.2, vibDelay: 0.32, vibDepthMul: 0.65, vibRateAdd: 0, bowNoiseMul: 1.9, bowPos: 0.25, gainMul: 0.95, rolloff: 0.3, noiseAdd: 1100 },
};

const DEFAULT_ART = ARTICULATIONS.natural!;

function renderErhu(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005 || ctx.samples <= 4) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 24, sr * 0.42);
  const brightness = clamp01(ctx.p('brightness', 0.34));
  const vibRate = clamp(ctx.p('vibratoRate', 6), 4, 8.5);
  const vibCents = clamp(ctx.p('vibratoDepth', 28), 0, 70);
  const bowNoise = clamp01(ctx.p('bowNoise', 0.24));
  const resonance = clamp01(ctx.p('resonance', 0.76));
  const slideTime = clamp(ctx.p('slideTime', 0.11), 0.03, 0.3);

  // Velocity drives bow pressure: louder = brighter and more nasal.
  const effBright = clamp01(brightness + (vel - 0.6) * 0.22);
  const slope = 1.74 - effBright * 1.05 + art.slopeAdd - resonance * 0.08;
  const fMax = f * (art.slideDir !== undefined ? 1.2 : 1.07);
  const maxN = Math.min(36, Math.max(1, Math.floor((sr * 0.45) / fMax)));
  const amps = new Float32Array(maxN + 1);
  const bodyAmt = 0.25 + 0.75 * resonance;
  const roll = art.rolloff ?? 0;
  const nasalGain = 0.5 * resonance;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    const shape = 1 - bodyAmt + bodyAmt * (0.22 + 0.82 * erhuBody(fn));
    let amp = raw * shape;
    if (nasalGain > 0) {
      const x = (fn - 1150) / 380;
      amp *= 1 + nasalGain * Math.exp(-x * x);
    }
    if (fn > 5200) amp *= 1 - 0.35 * resonance;
    if (roll > 0) amp *= Math.exp(-(n - 1) * roll);
    amps[n] = amp;
  }
  const table = buildTable(amps, maxN);

  const { env, n } = buildEnv(sr, ctx.samples, ctx.gate, {
    attack: art.attack * (1 - .73 * connection(ctx)),
    release: art.release,
    percussiveTau: art.percussiveTau,
  });
  if (n <= 2) return;

  // Portamento: per-sample pitch-ratio envelope gliding into the target pitch.
  let slide: Float32Array | null = null;
  if (art.slideDir !== undefined) {
    const glideSamples = clamp(Math.ceil(slideTime * (art.slideMul ?? 1) * sr), 1, Math.max(1, n - 1));
    const dir = art.slideDir;
    const logStart = Math.log(Math.pow(2, (dir * (art.slideSemis ?? 2)) / 12));
    slide = new Float32Array(n);
    slide.fill(1);
    const span = Math.max(1, glideSamples);
    for (let i = 0; i < glideSamples && i < n; i++) {
      const u = i / span;
      const s = u * u * (3 - 2 * u);
      slide[i] = Math.exp(logStart * (1 - s));
    }
  }

  const cents = clamp(vibCents + (art.vibAddCents ?? 0), 0, 150) * art.vibDepthMul;
  const vibAmount = Math.pow(2, cents / 1200) - 1;
  const rate = clamp(vibRate + art.vibRateAdd, 3.2, 9.5);
  const vibRamp = art.vibRamp ?? 0.3;
  const voices: VoiceSpec[] = [
    { ratio: 0.9987, pan: -0.16, gain: 0.55, lfoPhase: 0, phase: ctx.rng.range(0, 1) },
    { ratio: 1.0013, pan: 0.16, gain: 0.45, lfoPhase: 0.38, phase: ctx.rng.range(0, 1) },
  ];
  const built = renderVoices(n, sr, table, f, voices, vibAmount, rate, art.vibDelay, vibRamp, slide);
  const L = built[0];
  const R = built[1];
  bowStroke(ctx, L, R);

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.25)) * art.gainMul * 0.5;
  const pg = panGains(clamp((ctx.note - 72) / 160, -0.15, 0.15));
  const gL = pg[0];
  const gR = pg[1];
  const noiseGain = (0.016 + 0.085 * bowNoise * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(2400 + effBright * 2200 + (art.noiseAdd ?? 0), 800, 7500), 0.8);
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

const demoLament: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 1.5, velocity: 0.68, articulation: 'natural' },
  { note: 'F4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'slide-up' },
  { note: 'G4', at: 2, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'A4', at: 3, duration: 1, velocity: 0.8, articulation: 'wide-vibrato' },
  { note: 'C5', at: 4, duration: 1.5, velocity: 0.8, articulation: 'natural' },
  { note: 'A4', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 6, duration: 0.5, velocity: 0.72, articulation: 'slide-down' },
  { note: 'F4', at: 6.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 7, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'F4', at: 8, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'G4', at: 8.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'A4', at: 9, duration: 1, velocity: 0.78, articulation: 'slide-up' },
  { note: 'C5', at: 10, duration: 1, velocity: 0.82, articulation: 'natural' },
  { note: 'D5', at: 11, duration: 1, velocity: 0.86, articulation: 'wide-vibrato' },
  { note: 'F5', at: 12, duration: 1.5, velocity: 0.86, articulation: 'wide-vibrato' },
  { note: 'D5', at: 13.5, duration: 0.5, velocity: 0.8, articulation: 'slide-down' },
  { note: 'C5', at: 14, duration: 1, velocity: 0.76, articulation: 'natural' },
  { note: 'A4', at: 15, duration: 1, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 16, duration: 1, velocity: 0.68, articulation: 'harmonic' },
  { note: 'D4', at: 17, duration: 2.5, velocity: 0.64, articulation: 'harmonic' },
];

const demoDance: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.5, velocity: 0.8, articulation: 'natural' },
  { note: 'A4', at: 0.5, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'A4', at: 0.75, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'B4', at: 1, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'A4', at: 1.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'F#4', at: 2, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'E4', at: 2.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'A4', at: 3, duration: 1, velocity: 0.82, articulation: 'wide-vibrato' },
  { note: 'D5', at: 4, duration: 0.5, velocity: 0.84, articulation: 'slide-up' },
  { note: 'B4', at: 4.5, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'A4', at: 5, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'F#4', at: 5.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'E4', at: 6, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'F#4', at: 6.5, duration: 0.5, velocity: 0.76, articulation: 'natural' },
  { note: 'A4', at: 7, duration: 1, velocity: 0.82, articulation: 'wide-vibrato' },
  { note: 'B4', at: 8, duration: 0.5, velocity: 0.8, articulation: 'natural' },
  { note: 'D5', at: 8.5, duration: 0.5, velocity: 0.8, articulation: 'slide-down' },
  { note: 'E5', at: 9, duration: 1, velocity: 0.86, articulation: 'slide-up' },
  { note: 'D5', at: 10, duration: 1.25, velocity: 0.84, articulation: 'wide-vibrato' },
  { note: 'A5', at: 12.5, duration: 3.5, velocity: 0.7, articulation: 'harmonic' },
];

export const erhu = defineInstrument({
  id: 'erhu',
  name: 'Erhu',
  family: 'strings',
  description:
    'The Chinese two-string spike fiddle: a singing, nasal, vocal-like bowed voice from a small snakeskin resonator, with characteristic portamento slides into notes, wide expressive vibrato, a short staccato bow stroke and a soft airy harmonic — mournful or dancing on a dime.',
  tags: ['acoustic', 'chinese', 'folk', 'bowed', 'expressive', 'solo'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.09,
      step: 0.01,
      description: 'Bow pressure and upper-harmonic energy — mellow and reedy (0) to sharp, buzzing and brilliant (1)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 8.5,
      default: 6.45,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the left-hand vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 70,
      default: 18,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the vibrato in cents (the Wide Vibrato articulation adds an extra amount on top)',
    },
    {
      key: 'bowNoise',
      label: 'Bow Noise',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of bow-hair hiss and breathy bow bite around the tone',
    },
    {
      key: 'resonance',
      label: 'Snakeskin Resonance',
      min: 0,
      max: 1,
      default: 0.41,
      step: 0.01,
      description: 'Strength of the small resonator and its nasal 1.1–1.8 kHz cluster — thin and open (0) to honky and vocal (1)',
    },
    {
      key: 'slideTime',
      label: 'Slide Time',
      min: 0.03,
      max: 0.3,
      default: 0.11,
      step: 0.005,
      unit: 's',
      description: 'How long the portamento takes to glide ~2 semitones into the note on Slide Up / Slide Down',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Singing bowed erhu tone with delayed expressive vibrato' },
    { id: 'slide-up', label: 'Slide Up', description: 'Portamento from about 2 semitones below, gliding up into the note with a smooth bow' },
    { id: 'slide-down', label: 'Slide Down', description: 'Portamento from about 2 semitones above, gliding down into the note' },
    { id: 'staccato', label: 'Staccato', description: 'Short, detached plucked-bow stroke with a quick crisp decay' },
    { id: 'wide-vibrato', label: 'Wide Vibrato', description: 'Immediate, deep and fast vocal-style vibrato from the very start of the note' },
    { id: 'harmonic', label: 'Harmonic', description: 'Soft, airy flageolet: almost pure fundamental with breathy bow noise' },
  ],
  defaultArticulation: 'natural',
  tail: 2.0,
  gain: 0.95,
  demos: [
    { name: 'Moonlit lament', bpm: 54, environment: 'chamber', events: demoLament },
    { name: 'Harvest dance', bpm: 116, environment: 'room', events: demoDance },
  ],
  render: renderErhu,
});
