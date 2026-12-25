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
 * Double bass.
 *
 * A deep, dark, woody upright bass. Pizzicato (the default) is a Karplus–Strong
 * string through a big-body EQ with a finger thump and a short string snap;
 * slap adds a bright barstool-crack transient and low thump; bowed techniques
 * (arco, spiccato, tremolo, sordino) use an additive harmonic wavetable (up to
 * 48 partials) shaped by the bass body's low modes around 50–230 Hz, two
 * detuned stereo voices, slow delayed vibrato, bow noise and a tanh growl
 * stage for hard bowing.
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

/** Magnitude response of the double-bass body: woody lows, soft upper hill. */
function bassBody(freq: number): number {
  return (
    0.3 +
    gauss(freq, 52, 20, 0.92) +
    gauss(freq, 96, 28, 0.78) +
    gauss(freq, 150, 36, 0.52) +
    gauss(freq, 230, 55, 0.38) +
    gauss(freq, 360, 80, 0.3) +
    gauss(freq, 580, 130, 0.22) +
    gauss(freq, 850, 200, 0.2) +
    gauss(freq, 1500, 380, 0.42) +
    gauss(freq, 2500, 600, 0.26)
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

interface CbArt {
  mode: 'pizz' | 'slap' | 'bowed';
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
}

const ARTICULATIONS: Record<string, CbArt> = {
  pizzicato: { mode: 'pizz', slopeAdd: 0, attack: 0.004, release: 0.1, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 0.3, bowPos: 0.14, gainMul: 1 },
  arco: { mode: 'bowed', slopeAdd: 0, attack: 0.14, release: 0.22, vibDelay: 0.42, vibDepthMul: 1, vibRateAdd: -0.5, bowNoiseMul: 1.1, bowPos: 0.14, gainMul: 1 },
  slap: { mode: 'slap', slopeAdd: 0, attack: 0.003, release: 0.08, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 0.4, bowPos: 0.11, gainMul: 1.05 },
  spiccato: { mode: 'bowed', slopeAdd: -0.08, attack: 0.008, release: 0.1, vibDelay: 99, vibDepthMul: 0, vibRateAdd: 0, bowNoiseMul: 1.8, percussiveTau: 0.09, accent: 0.35, bowPos: 0.09, gainMul: 1.12 },
  tremolo: { mode: 'bowed', slopeAdd: -0.1, attack: 0.16, release: 0.2, vibDelay: 0.5, vibDepthMul: 0.6, vibRateAdd: 0, bowNoiseMul: 1.35, tremoloRate: 11.5, bowPos: 0.1, gainMul: 0.95 },
  sordino: { mode: 'bowed', slopeAdd: 0.3, attack: 0.12, release: 0.22, vibDelay: 0.42, vibDepthMul: 0.9, vibRateAdd: 0, bowNoiseMul: 0.65, rolloff: 0.04, nasal: true, bowPos: 0.13, gainMul: 0.9 },
};

const DEFAULT_ART = ARTICULATIONS.pizzicato!;

interface PluckCfg {
  ring: number;
  decayT60: number;
  damping: number;
  excBright: number;
  pick: number;
  hp: number;
  peaks: number[];
  lp: number;
  drive: number;
  gain: number;
  pan: number;
  clickFreq: number;
  clickTau: number;
  clickGain: number;
  thumpFreq: number;
  thumpDrop: number;
  thumpTau: number;
  thumpGain: number;
  /** Delayed left-hand vibrato depth in samples (peak time displacement). */
  vibDepth: number;
}

/** Karplus pluck + body EQ + saturation + snap click + low thump. */
function renderPluck(ctx: VoiceContext, vel: number, cfg: PluckCfg): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 22, sr * 0.42);
  const lenSec = clamp(cfg.ring, 0.08, ctx.duration);
  const ks = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: lenSec,
    decay: Math.max(0.05, cfg.decayT60),
    damping: clamp(cfg.damping, 0.05, 0.97),
    brightness: clamp01(cfg.excBright),
    pickPosition: clamp(cfg.pick, 0.02, 0.5),
    excitationGain: 1,
    rng: ctx.rng,
  });
  const n = Math.min(ks.length, ctx.samples);
  const work = ctx.work;
  const hp = new Biquad(sr, 'highpass', clamp(cfg.hp, 15, sr * 0.45), 0.7);
  const filters: Biquad[] = [];
  for (let i = 0; i + 2 < cfg.peaks.length; i += 3) {
    filters.push(new Biquad(sr, 'peak', clamp(cfg.peaks[i]!, 20, sr * 0.45), clamp(cfg.peaks[i + 1]!, 0.2, 12), clamp(cfg.peaks[i + 2]!, -24, 24)));
  }
  const lp = new Biquad(sr, 'lowpass', clamp(cfg.lp, 200, sr * 0.45), 0.62);
  const drive = Math.max(1, cfg.drive);
  const invNorm = 1 / Math.tanh(drive);
  const vibAmp = cfg.vibDepth > 0.01 && n > 2048 ? cfg.vibDepth : 0;
  const invSr = 1 / sr;
  for (let i = 0; i < n; i++) {
    let raw: number;
    if (vibAmp > 0 && i > 0.12 * sr) {
      // Left-hand vibrato on the ringing pluck: read the string with a delayed, modulated offset.
      const t = i * invSr;
      let u = (t - 0.12) / 0.3;
      if (u > 1) u = 1;
      const j = i + vibAmp * u * u * (3 - 2 * u) * lfo(0.25 + t * 5.0);
      const j0 = j | 0;
      const fr = j - j0;
      const a = ks[j0 < 0 ? 0 : j0 > n - 1 ? n - 1 : j0]!;
      const b = ks[j0 + 1 < 0 ? 0 : j0 + 1 > n - 1 ? n - 1 : j0 + 1]!;
      raw = a + (b - a) * fr;
    } else {
      raw = ks[i]!;
    }
    let x = hp.process(raw);
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    x = lp.process(x);
    work[i] = Math.tanh(x * drive) * invNorm;
  }
  const fadeN = Math.min(n, Math.max(1, Math.floor(0.05 * sr)));
  for (let i = 0; i < fadeN; i++) work[n - 1 - i] *= i / fadeN;
  ctx.mix(work, { gain: cfg.gain * (0.2 + 0.8 * Math.pow(vel, 1.15)), pan: cfg.pan, length: n });

  // Snap / finger click.
  if (cfg.clickGain > 0) {
    const clickLen = Math.min(ctx.samples, Math.max(8, Math.ceil(cfg.clickTau * 8.5 * sr)));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(cfg.clickFreq, 150, sr * 0.45), 1.0);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / cfg.clickTau) * (1 - Math.exp(-t / 0.0003));
      work[i] = bp.process(noise.next()) * env;
    }
    ctx.mix(work, { gain: cfg.clickGain * (0.4 + 0.6 * vel), pan: cfg.pan, length: clickLen });
  }

  // Low body thump with a quick downward pitch sweep.
  if (cfg.thumpGain > 0) {
    const thumpLen = Math.min(ctx.samples, Math.max(8, Math.ceil(cfg.thumpTau * 8 * sr)));
    const drop = Math.max(0, cfg.thumpDrop - 1);
    let ph = 0;
    for (let i = 0; i < thumpLen; i++) {
      const t = i / sr;
      const fr = cfg.thumpFreq * (1 + drop * Math.exp(-t / (cfg.thumpTau * 0.5)));
      ph += fr / sr;
      if (ph >= 1) ph -= 1;
      const env = Math.exp(-t / cfg.thumpTau) * (1 - Math.exp(-t / 0.001));
      work[i] = Math.sin(TAU * ph) * env;
    }
    ctx.mix(work, { gain: cfg.thumpGain * (0.45 + 0.55 * vel), pan: cfg.pan, length: thumpLen });
  }
}

function renderBowedBass(
  ctx: VoiceContext,
  art: CbArt,
  vel: number,
  brightness: number,
  bodyAmt: number,
  rosin: number,
  growl: number,
  vibCents: number,
): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 22, sr * 0.42);
  const effBright = clamp01(brightness + (vel - 0.6) * 0.25);
  const slope = 2.3 - effBright * 1.25 + art.slopeAdd;
  const maxN = Math.min(48, Math.max(1, Math.floor((sr * 0.45) / (f * 1.05))));
  const amps = new Float32Array(maxN + 1);
  const roll = art.rolloff ?? 0;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    const shape = 1 - bodyAmt + bodyAmt * (0.22 + 0.82 * bassBody(fn));
    let amp = raw * shape;
    if (roll > 0) amp *= Math.exp(-(n - 1) * roll);
    if (art.nasal) {
      const x = (fn - 620) / 250;
      amp *= 1 + 0.85 * Math.exp(-x * x);
      if (fn > 1700) amp *= 0.4;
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
  const rate = clamp(5.2 + art.vibRateAdd, 3.2, 8.5);
  const voices: VoiceSpec[] = [
    { ratio: 0.9986, pan: -0.18, gain: 0.54, lfoPhase: 0, phase: ctx.rng.range(0, 1) },
    { ratio: 1.0014, pan: 0.18, gain: 0.46, lfoPhase: 0.43, phase: ctx.rng.range(0, 1) },
  ];
  const built = renderVoices(n, sr, table, f, voices, vibAmount, rate, art.vibDelay, 0.34);
  const L = built[0];
  const R = built[1];
  bowStroke(ctx, L, R);

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.25)) * art.gainMul * 0.5;
  const pg = panGains(clamp((ctx.note - 40) / 160, -0.15, 0.15));
  const gL = pg[0];
  const gR = pg[1];
  const noiseGain = (0.02 + 0.085 * rosin * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(900 + effBright * 1700, 400, 6000), 0.85);
  const drive = 1 + growl * (0.6 + 2.3 * vel);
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

function renderContrabass(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005 || ctx.samples <= 4) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 22, sr * 0.42);
  const brightness = clamp01(ctx.p('brightness', 0.61));
  const bodyAmt = clamp01(ctx.p('body', 0.49));
  const vibCents = clamp(ctx.p('vibratoDepth', 10), 0, 50);
  const rosin = clamp01(ctx.p('rosin', 0.24));
  const decay = clamp01(ctx.p('decay', 0.55));
  const growl = clamp01(ctx.p('growl', 0.2));
  const pan = clamp((ctx.note - 40) / 160, -0.18, 0.18);
  const drive = 1 + growl * 1.4;
  // Left-hand vibrato depth (in samples) for ringing plucks; gentle factor keeps pizz round.
  const vibSamples = (Math.pow(2, (vibCents * 0.75) / 1200) - 1) * (sr / (TAU * 5.0));
  const rosinK = 0.4 + 0.6 * rosin;

  if (art.mode === 'pizz') {
    renderPluck(ctx, vel, {
      ring: ctx.gate + 0.15 + 0.7 * decay + 0.2 * vel,
      decayT60: (1.55 + 1.35 * brightness) * (0.45 + 1.15 * decay) * clamp(Math.pow(82 / f, 0.35), 0.4, 2.2),
      damping: 0.74 - 0.3 * brightness - 0.05 * vel,
      excBright: 0.08 + 0.7 * brightness + 0.16 * vel - 0.12 * rosin,
      pick: 0.26,
      hp: 28,
      peaks: [
        58, 1.1, 2 + 4 * bodyAmt,
        100, 1.2, 1.5 + 3 * bodyAmt,
        170, 1.4, 2.4 * bodyAmt,
        700, 1.6, 1 + 1.5 * bodyAmt,
        1500, 1.3, 2.8 * brightness + 3 * rosin,
      ],
      lp: 1500 + 3600 * brightness + 900 * rosin,
      drive,
      gain: 0.72 * art.gainMul,
      pan,
      clickFreq: 700 + 900 * brightness + 500 * rosin,
      clickTau: 0.0028,
      clickGain: 0.1 * rosinK,
      thumpFreq: 58 + 20 * (1 - brightness),
      thumpDrop: 1.7,
      thumpTau: 0.022,
      thumpGain: 0.08,
      vibDepth: vibSamples,
    });
    return;
  }

  if (art.mode === 'slap') {
    renderPluck(ctx, vel, {
      ring: ctx.gate + 0.12 + 0.3 * decay,
      decayT60: 0.34 + 0.4 * decay,
      damping: 0.34 - 0.12 * brightness,
      excBright: 0.5 + 0.35 * brightness + 0.1 * vel + 0.12 * rosin,
      pick: 0.11,
      hp: 40,
      peaks: [
        62, 1.2, 2 + 3 * bodyAmt,
        110, 1.3, 1 + 2 * bodyAmt,
        900, 1.5, 3 + 3 * brightness,
        2300, 1.3, 2 + 3 * brightness,
      ],
      lp: 4200 + 2500 * brightness,
      drive: drive + 0.6,
      gain: 0.47 * art.gainMul,
      pan,
      clickFreq: 1500 + 1300 * brightness,
      clickTau: 0.004,
      clickGain: 0.25 * rosinK,
      thumpFreq: 86 + 16 * (1 - brightness),
      thumpDrop: 2.7,
      thumpTau: 0.045,
      thumpGain: 0.3,
      vibDepth: 0,
    });
    return;
  }

  renderBowedBass(ctx, art, vel, brightness, bodyAmt, rosin, growl, vibCents);
}

const demoWalking: NoteEvent[] = [
  { note: 'C2', at: 0, duration: 0.6, velocity: 0.86, articulation: 'pizzicato' },
  { note: 'E2', at: 1, duration: 0.6, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'G2', at: 2, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A2', at: 3, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'Bb2', at: 4, duration: 0.6, velocity: 0.84, articulation: 'pizzicato' },
  { note: 'A2', at: 5, duration: 0.6, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'G2', at: 6, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'F2', at: 7, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'E2', at: 8, duration: 0.6, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'G2', at: 9, duration: 0.6, velocity: 0.78, articulation: 'pizzicato' },
  { note: 'A2', at: 10, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'B2', at: 11, duration: 0.6, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'C3', at: 12, duration: 0.6, velocity: 0.88, articulation: 'pizzicato' },
  { note: 'Bb2', at: 13, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A2', at: 14, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'G2', at: 15, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'F2', at: 16, duration: 0.6, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'E2', at: 17, duration: 0.6, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'D2', at: 18, duration: 0.6, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'G2', at: 19, duration: 0.9, velocity: 0.9, articulation: 'slap' },
];

const demoLament: NoteEvent[] = [
  { note: 'E1', at: 0, duration: 2.75, velocity: 0.86, articulation: 'arco' },
  { note: 'B1', at: 2.75, duration: 1.25, velocity: 0.74, articulation: 'arco' },
  { note: 'E2', at: 4, duration: 1.75, velocity: 0.8, articulation: 'arco' },
  { note: 'F#2', at: 5.75, duration: 0.5, velocity: 0.72, articulation: 'spiccato' },
  { note: 'G2', at: 6.25, duration: 1.75, velocity: 0.68, articulation: 'sordino' },
  { note: 'F#2', at: 8, duration: 1, velocity: 0.74, articulation: 'tremolo' },
  { note: 'E2', at: 9, duration: 1.5, velocity: 0.78, articulation: 'arco' },
  { note: 'D2', at: 10.5, duration: 0.5, velocity: 0.7, articulation: 'spiccato' },
  { note: 'C2', at: 11, duration: 1.25, velocity: 0.76, articulation: 'tremolo' },
  { note: 'B1', at: 12.25, duration: 1.25, velocity: 0.68, articulation: 'sordino' },
  { note: 'A1', at: 13.5, duration: 1, velocity: 0.72, articulation: 'arco' },
  { note: 'B1', at: 14.5, duration: 0.5, velocity: 0.72, articulation: 'spiccato' },
  { note: 'D2', at: 15, duration: 1.25, velocity: 0.8, articulation: 'arco' },
  { note: 'C2', at: 16.25, duration: 1.25, velocity: 0.68, articulation: 'sordino' },
  { note: 'B1', at: 17.5, duration: 0.5, velocity: 0.76, articulation: 'spiccato' },
  { note: 'E1', at: 18, duration: 2, velocity: 0.74, articulation: 'sordino' },
];

export const contrabass = defineInstrument({
  id: 'contrabass',
  name: 'Double Bass',
  family: 'strings',
  description:
    'The deep, dark, woody upright bass: a round jazz pizzicato with a finger thump, a cracked barstool slap, and a growling bowed arco with slow vibrato, spiccato, pulsing tremolo and a veiled sordino mute — all built from physical-style models and additive harmonics.',
  tags: ['acoustic', 'jazz', 'orchestral', 'bass', 'pizzicato', 'low'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.52,
      step: 0.01,
      description: 'Dark, felt-like wool (0) to bright, growly string attack and upper harmonics (1)',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.7,
      step: 0.01,
      description: 'Strength of the big wooden body modes around 50–230 Hz',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 50,
      default: 10,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the slow vibrato in cents, applied to bowed notes and as left-hand vibrato on long ringing plucks (0 = straight tone)',
    },
    {
      key: 'rosin',
      label: 'Rosin / String Noise',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of bow-hair noise on bowed notes and dry rosin/string scrape on plucks and slaps',
    },
    {
      key: 'decay',
      label: 'Ring / Sustain',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How long plucked notes ring and how slowly bowed notes release — tight and damped (0) to long and singing (1)',
    },
    {
      key: 'growl',
      label: 'Growl / Drive',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Resonant saturation: adds rasp to hard bowing and grit to hard plucks',
    },
  ],
  articulations: [
    { id: 'pizzicato', label: 'Pizzicato', description: 'Round, woody plucked upright bass with a finger thump — the jazz walking-bass voice' },
    { id: 'arco', label: 'Arco', description: 'Sustained bowed bass with slow vibrato, rosin noise and a resonant growl' },
    { id: 'slap', label: 'Slap', description: 'Hard slapped string: bright snapping attack, short sharp note and a low thump' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short bouncing bowed stroke — woody bite and fast decay' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid bowed tremolo — growling, pulsing and ominous' },
    { id: 'sordino', label: 'Con Sordino', description: 'Muted bowed tone: dark, veiled and soft with a hollow nasal colour' },
  ],
  defaultArticulation: 'pizzicato',
  tail: 2.2,
  gain: 0.98,
  demos: [
    { name: 'Walking the low road', bpm: 116, environment: 'studio', events: demoWalking },
    { name: 'Low bowed lament', bpm: 58, environment: 'hall', events: demoLament },
  ],
  render: renderContrabass,
});
