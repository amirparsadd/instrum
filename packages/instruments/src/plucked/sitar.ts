import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  smoothstep,
  type NoteEvent,
  type Rng,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Sitar.
 *
 * A bright Karplus–Strong main string is layered with an additive "jawari"
 * bridge-buzz bank (upper harmonics stretched slightly sharp by bridge
 * stiffness), shaped by a gourd/tabli body EQ, then haloed by detuned pairs of
 * sympathetic "taraf" strings. Meend is rendered by resampling the source-domain
 * string + buzz with a downward pitch curve and a settling kan vibrato.
 */

interface SitarArt {
  /** Added to the pluck-excitation brightness. */
  excAdd: number;
  /** Added to overall brightness. */
  brightAdd: number;
  /** Scales the wire (mizrab) click. */
  noiseMul: number;
  /** Multiplies the string decay time. */
  decayMul: number;
  /** Multiplies the jawari buzz amount. */
  buzzMul: number;
  /** Multiplies the jawari buzz decay time. */
  buzzDecayMul: number;
  /** Multiplies the sympathetic taraf layer. */
  sympMul: number;
  /** Attack smoothing (seconds) of the sympathetic strings. */
  sympAttack: number;
  /** Muted thump level. */
  thump: number;
  gainMul: number;
  fadeOut: number;
  /** Fixed T60 (seconds) for choked notes. */
  fixedDecay?: (sustain: number) => number;
  /** Meend: glide down from this many semitones above the target pitch. */
  glideSemitones?: number;
  /** Kan vibrato depth in cents after the glide settles. */
  vibCents?: number;
}

const ARTICULATIONS: Record<string, SitarArt> = {
  natural: {
    excAdd: 0,
    brightAdd: 0,
    noiseMul: 1.0,
    decayMul: 1.0,
    buzzMul: 1.0,
    buzzDecayMul: 1.0,
    sympMul: 1.0,
    sympAttack: 0.02,
    thump: 0,
    gainMul: 1.0,
    fadeOut: 0.32,
  },
  meend: {
    excAdd: 0.02,
    brightAdd: 0.02,
    noiseMul: 0.9,
    decayMul: 1.05,
    buzzMul: 0.95,
    buzzDecayMul: 1.0,
    sympMul: 1.15,
    sympAttack: 0.028,
    thump: 0,
    gainMul: 0.82,
    fadeOut: 0.32,
    glideSemitones: 3,
    vibCents: 9,
  },
  taraf: {
    excAdd: -0.04,
    brightAdd: -0.03,
    noiseMul: 0.7,
    decayMul: 1.08,
    buzzMul: 0.8,
    buzzDecayMul: 1.05,
    sympMul: 2.0,
    sympAttack: 0.035,
    thump: 0,
    gainMul: 0.94,
    fadeOut: 0.38,
  },
  muted: {
    excAdd: -0.14,
    brightAdd: -0.15,
    noiseMul: 0.5,
    decayMul: 1,
    buzzMul: 0.3,
    buzzDecayMul: 0.45,
    sympMul: 0.25,
    sympAttack: 0.01,
    thump: 0.72,
    gainMul: 0.88,
    fadeOut: 0.06,
    fixedDecay: (s) => 0.15 + 0.12 * s,
  },
  bright: {
    excAdd: 0.28,
    brightAdd: 0.2,
    noiseMul: 1.6,
    decayMul: 0.74,
    buzzMul: 1.4,
    buzzDecayMul: 0.85,
    sympMul: 0.6,
    sympAttack: 0.016,
    thump: 0,
    gainMul: 0.92,
    fadeOut: 0.2,
  },
};

const DEFAULT_ART: SitarArt = ARTICULATIONS.natural!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Pluck excitation for one string period: comb-filtered noise shaped by a one-pole low-pass. */
function makeExcitation(
  sr: number,
  frequency: number,
  pickPosition: number,
  cutoffHz: number,
  rng: () => number,
): Float32Array {
  const period = sr / frequency;
  const len = Math.max(2, Math.ceil(period));
  const pickDelay = Math.max(1, Math.round(pickPosition * period));
  const raw = new Float32Array(len);
  for (let i = 0; i < len; i++) raw[i] = rng() * 2 - 1;
  const out = new Float32Array(len);
  const coef = clamp(1 - Math.exp((-TAU * cutoffHz) / sr), 0.001, 1);
  let lp = 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const combed = raw[i]! - (i >= pickDelay ? raw[i - pickDelay]! : 0);
    lp += coef * (combed - lp);
    out[i] = lp;
    sum += lp;
  }
  const dc = sum / len;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const v = out[i]! - dc;
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 1e-9) {
    const scale = 1 / peak;
    for (let i = 0; i < len; i++) out[i]! *= scale;
  }
  return out;
}

/**
 * Jawari bridge buzz: an additive harmonic bank of the main string starting at
 * the 2nd harmonic, emphasised around the bridge formant and decaying faster
 * for higher harmonics. Bridge stiffness stretches the harmonics slightly
 * sharp, controlled by `detune`. Peak-normalised to `peakLevel`.
 */
function renderJawari(
  sr: number,
  f: number,
  seconds: number,
  amount: number,
  brightness: number,
  detune: number,
  buzzT60: number,
  peakLevel: number,
  rng: Rng,
): Float32Array | null {
  if (amount <= 0.01) return null;
  const nyq = sr * 0.45;
  const maxN = Math.min(30, Math.floor(nyq / f));
  if (maxN < 3) return null;
  const stretch = (0.15 + 2.2 * detune) * 1e-4;
  const formantF = 1450 + 1650 * brightness;
  const formantW = 1200 + 800 * brightness;
  const modal = new ModalSynth(sr, 0.0012);
  for (let n = 2; n <= maxN; n++) {
    const fn = n * f * Math.sqrt(1 + stretch * n * n);
    if (fn > nyq) break;
    const d = (fn - formantF) / formantW;
    const formant = 0.22 + Math.exp(-d * d);
    const lowRoll = n === 2 ? 0.5 : n === 3 ? 0.68 : 1;
    const amp = (formant * lowRoll) / Math.pow(n, 0.42);
    if (amp < 1e-3) continue;
    const dec = buzzT60 / (1 + 0.1 * (n - 2));
    modal.add(fn, amp, dec, rng.range(0, TAU));
  }
  if (modal.modeCount === 0) return null;
  const buzz = modal.render(seconds);
  let peak = 0;
  for (let i = 0; i < buzz.length; i++) {
    const a = Math.abs(buzz[i]!);
    if (a > peak) peak = a;
  }
  if (peak < 1e-9) return null;
  const scale = peakLevel / peak;
  for (let i = 0; i < buzz.length; i++) buzz[i]! *= scale;
  return buzz;
}

/** Gourd (tumba) + tabli soundboard EQ, in place. */
function shapeSitar(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 88, 0.7),
    new Biquad(sr, 'peak', 230, 1.2, 1.0 + 5.0 * body),
    new Biquad(sr, 'peak', 430, 1.5, 0.6 + 4.0 * body),
    new Biquad(sr, 'peak', 820, 1.6, 0.4 + 3.2 * body),
    new Biquad(sr, 'peak', 1600, 1.3, 0.4 + 2.6 * body),
    new Biquad(sr, 'peak', 3100, 1.0, 0.4 + 3.4 * brightness),
    new Biquad(sr, 'highshelf', 5000, 0.7, -5 + 9 * brightness),
    new Biquad(sr, 'lowpass', clamp(2800 + 6500 * brightness, 2000, 13000), 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x * 0.52;
  }
}

function renderSitar(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const jawari = clamp01(ctx.p('jawari', 0.55));
  const resonance = clamp01(ctx.p('resonance', 0.34));
  const brightnessParam = clamp01(ctx.p('brightness', 0.39));
  const sustain = clamp01(ctx.p('sustain', 0.6));
  const detune = clamp01(ctx.p('detune', 0.4));
  const body = clamp01(ctx.p('body', 0.5));
  const width = clamp01(ctx.p('width', 0.5));

  // Target pitch. Leave headroom for the +3 semitone meend start.
  const f = clamp(ctx.frequency, 70, sr * 0.35);
  const velGain = (0.22 + 0.78 * Math.pow(vel, 1.15)) * art.gainMul;
  const bright = clamp01(brightnessParam + (vel - 0.6) * 0.3 + art.brightAdd);
  const centerPan = clamp((ctx.note - 56) / 150, -0.16, 0.16);
  const choked = art.fixedDecay !== undefined;
  const pitchDecay = clamp(Math.pow(220 / f, 0.3), 0.45, 1.65);
  const decay = choked
    ? art.fixedDecay!(sustain) * clamp(Math.pow(220 / f, 0.22), 0.55, 1.55)
    : (2.4 + 4.8 * sustain) * art.decayMul * pitchDecay;
  const glideSemis = art.glideSemitones ?? 0;
  const rateStart = glideSemis > 0 ? Math.pow(2, glideSemis / 12) : 1;
  const srcSeconds = glideSemis > 0 ? ctx.duration * rateStart + 0.03 : ctx.duration;
  const outSamples = ctx.samples;

  // --- 1. Main string (Karplus–Strong) in source domain. ---
  const ksDamping = choked ? 0.9 : clamp01(0.16 + 0.22 * (1 - bright));
  const pickPos = clamp(0.1 + 0.05 * (1 - bright) + 0.03 * (vel - 0.6), 0.05, 0.26);
  const excEff = clamp01(brightnessParam * 0.75 + (vel - 0.6) * 0.45 + art.excAdd);
  const cutoff = clamp(480 * Math.pow(2, excEff * 4.0), 140, sr * 0.42);
  const src = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: srcSeconds,
    decay,
    damping: ksDamping,
    pickPosition: pickPos,
    excitation: makeExcitation(sr, f, pickPos, cutoff, ctx.rng),
    excitationGain: 1,
    rng: ctx.rng,
  });

  // --- 2. Jawari bridge buzz added in source domain so it glides with meend. ---
  const buzzAmt = clamp01(jawari * art.buzzMul) * (0.55 + 0.55 * vel);
  const buzzT60 =
    (0.65 + 1.7 * sustain) * art.buzzDecayMul * clamp(Math.pow(330 / f, 0.25), 0.5, 1.5);
  const buzz = renderJawari(sr, f, srcSeconds, buzzAmt, bright, detune, buzzT60, 1.3, ctx.rng);
  if (buzz) {
    const n = Math.min(src.length, buzz.length);
    for (let i = 0; i < n; i++) src[i]! += buzz[i]!;
  }

  // --- 3. Meend: resample the source string with a pitch glide + kan vibrato. ---
  let dry: Float32Array;
  if (glideSemis > 0) {
    dry = new Float32Array(outSamples);
    const hold = 0.025;
    const glideT = clamp(0.2 + ctx.gate * 0.22, 0.2, 0.42);
    const vibCents = art.vibCents ?? 8;
    const vibAmt = Math.pow(2, vibCents / 1200) - 1;
    const vibRate = 5.4;
    let pos = 0;
    const last = src.length - 2;
    for (let i = 0; i < outSamples; i++) {
      const t = i / sr;
      const g = 1 - smoothstep(hold, hold + glideT, t);
      let r = 1 + (rateStart - 1) * g;
      const vibEnv = smoothstep(hold + glideT, hold + glideT + 0.2, t);
      r *= 1 + vibAmt * vibEnv * Math.sin(TAU * vibRate * t);
      const i0 = Math.floor(pos);
      if (i0 < last) {
        const fr = pos - i0;
        dry[i] = src[i0]! * (1 - fr) + src[i0 + 1]! * fr;
      }
      pos += r;
    }
  } else {
    dry = src.length > outSamples ? src.slice(0, outSamples) : src.slice();
    if (dry.length < outSamples) {
      const padded = new Float32Array(outSamples);
      padded.set(dry);
      dry = padded;
    }
  }

  shapeSitar(dry, sr, body, bright);
  fadeOutTail(dry, sr, art.fadeOut);
  ctx.mix(dry, { gain: velGain, pan: centerPan });

  // --- 4. Sympathetic taraf strings: detuned ringing pairs at the target pitch. ---
  const symp = resonance * art.sympMul * (0.3 + 0.55 * vel);
  if (symp > 0.02) {
    const delta = 3 + 15 * detune;
    const tarafBase = decay * 0.92;
    const ratios = [1, 2.002, 3.004, 4.007, 5.01];
    const amps = [1, 0.72, 0.46, 0.28, 0.16];
    const decs = [1, 0.72, 0.54, 0.42, 0.33];
    const spread = 0.14 + 0.55 * width;
    for (const side of [-1, 1] as const) {
      const ratio = Math.pow(2, (side * delta) / 1200);
      const modal = new ModalSynth(sr, art.sympAttack);
      for (let i = 0; i < ratios.length; i++) {
        const fn = f * ratio * ratios[i]!;
        if (fn > sr * 0.46) continue;
        modal.add(fn, amps[i]! / 2.62, tarafBase * decs[i]!, ctx.rng.range(0, TAU));
      }
      const buf = modal.render(ctx.duration);
      const hp = new Biquad(sr, 'highpass', 130, 0.7);
      const lp = new Biquad(sr, 'lowpass', clamp(2600 + 3600 * bright, 2000, 7000), 0.62);
      for (let i = 0; i < buf.length; i++) buf[i] = lp.process(hp.process(buf[i]!));
      fadeOutTail(buf, sr, art.fadeOut);
      ctx.mix(buf, {
        gain: velGain * symp * 0.9,
        pan: clamp(centerPan + side * spread, -0.8, 0.8),
      });
    }
  }

  // --- 5. Mizrab (wire pick) click. ---
  const clickLevel = art.noiseMul * (0.04 + 0.13 * Math.pow(vel, 1.2));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.018 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2200 + bright * 2400, 1200, 8000), 0.9);
    const tau = 0.0008 + 0.0014 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00018));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // --- 6. Muted thump. ---
  const thumpLevel = art.thump * 0.32 * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.08 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 380, 1.0);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.022) * (1 - Math.exp(-t / 0.0008));
      ctx.work[i] = lp.process(noise.next() * 0.4 + Math.sin(TAU * 150 * t) * 0.8) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoRaga: NoteEvent[] = [
  // Slow Kirwani-flavoured phrase in D: drone Sa, meend glides, taraf shimmer and a bright taar.
  { note: 'D3', at: 0, duration: 4, velocity: 0.82, articulation: 'natural' },
  { note: 'D4', at: 0.5, duration: 0.5, velocity: 0.76, articulation: 'natural' },
  { note: 'E4', at: 1, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'F4', at: 1.5, duration: 0.75, velocity: 0.78, articulation: 'natural' },
  { note: 'E4', at: 2.25, duration: 0.75, velocity: 0.78, articulation: 'meend' },
  { note: 'D4', at: 3, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'G4', at: 3.5, duration: 0.75, velocity: 0.8, articulation: 'natural' },
  { note: 'A4', at: 4.25, duration: 1, velocity: 0.82, articulation: 'meend', params: { sustain: 0.75 } },
  { note: 'G4', at: 5.25, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'F4', at: 5.75, duration: 0.5, velocity: 0.78, articulation: 'taraf', params: { resonance: 0.9 } },
  { note: 'E4', at: 6.25, duration: 0.75, velocity: 0.76, articulation: 'natural' },
  { note: 'D4', at: 7, duration: 0.75, velocity: 0.8, articulation: 'taraf' },
  { note: 'D3', at: 8, duration: 5, velocity: 0.78, articulation: 'natural' },
  { note: 'D5', at: 8.25, duration: 0.5, velocity: 0.82, articulation: 'bright', params: { jawari: 0.85 } },
  { note: 'C#5', at: 8.75, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'Bb4', at: 9.25, duration: 0.75, velocity: 0.78, articulation: 'taraf', params: { resonance: 0.9 } },
  { note: 'A4', at: 10, duration: 1, velocity: 0.8, articulation: 'meend' },
  { note: 'G4', at: 11, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'F4', at: 11.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'D4', at: 13, duration: 3, velocity: 0.84, articulation: 'taraf' },
];

const demoDrut: NoteEvent[] = [
  // Fast drut-style bol pattern: bright taar plucks, choked mutes, taraf accents and an open Sa.
  { note: 'D3', at: 0, duration: 1, velocity: 0.84, articulation: 'natural' },
  { note: 'D4', at: 0.5, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'D4', at: 0.75, duration: 0.25, velocity: 0.66, articulation: 'muted' },
  { note: 'E4', at: 1, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D4', at: 1.5, duration: 0.25, velocity: 0.66, articulation: 'muted' },
  { note: 'F4', at: 1.75, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'E4', at: 2.25, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'D4', at: 2.75, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D4', at: 3.25, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'G4', at: 4, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'F4', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'E4', at: 5, duration: 0.5, velocity: 0.78, articulation: 'taraf' },
  { note: 'D4', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D4', at: 5.75, duration: 0.25, velocity: 0.66, articulation: 'muted' },
  { note: 'A4', at: 6.5, duration: 0.5, velocity: 0.82, articulation: 'bright' },
  { note: 'D5', at: 7, duration: 0.5, velocity: 0.84, articulation: 'taraf' },
  { note: 'D4', at: 8, duration: 2, velocity: 0.82, articulation: 'meend' },
  { note: 'A4', at: 10.5, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'D3', at: 13, duration: 3, velocity: 0.84, articulation: 'natural' },
];

export const sitar = defineInstrument({
  id: 'sitar',
  name: 'Sitar',
  family: 'plucked',
  description:
    'A North-Indian concert sitar with a buzzing jawari bridge, long ringing overtones, detuned sympathetic taraf strings and expressive meend pitch glides. Raw, nasal, shimmering and unmistakable — with five techniques covering natural plucks, meend, taraf, choked mutes and fast bright bol strokes.',
  tags: ['indian', 'raga', 'drone', 'buzz', 'world', 'strings'],
  params: [
    {
      key: 'jawari',
      label: 'Jawari Buzz',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Amount of buzzing bridge harmonics layered over the string — from clean (0) to roaring (1)',
    },
    {
      key: 'resonance',
      label: 'Sympathetic Resonance',
      min: 0,
      max: 1,
      default: 0.49,
      step: 0.01,
      description: 'How strongly the sympathetic taraf strings ring along with each note',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Pluck brightness, buzz formant and top-end sheen',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.99,
      step: 0.01,
      description: 'How long the main string, taraf halo and buzz ring out',
    },
    {
      key: 'detune',
      label: 'Detune / String Spread',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Detunes the sympathetic pairs for slow beating and stretches the jawari harmonics sharp',
    },
    {
      key: 'body',
      label: 'Gourd Body',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Resonance of the dried-gourd tumba and wooden tabli around 230–1600 Hz',
    },
    {
      key: 'width',
      label: 'Taraf Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread of the two detuned sets of sympathetic strings',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced sitar pluck with jawari buzz, long ring and a moderate taraf halo' },
    { id: 'meend', label: 'Meend', description: 'Expressive glide: the note slides down from three semitones above with a gentle kan vibrato' },
    { id: 'taraf', label: 'Taraf Shimmer', description: 'Sympathetic strings pushed forward — a wide, buzzing, chorused bloom of overtones' },
    { id: 'muted', label: 'Choked', description: 'String damped by the hand: short, thumpy and barely buzzing' },
    { id: 'bright', label: 'Bright Bol', description: 'Fast, crisp bol-style stroke with extra jawari bark and a shorter decay' },
  ],
  defaultArticulation: 'natural',
  tail: 4.75,
  gain: 0.88,
  demos: [
    { name: 'Kirwani raga in D', bpm: 84, environment: 'chamber', events: demoRaga },
    { name: 'Drut bol pattern', bpm: 112, environment: 'chamber', events: demoDrut },
  ],
  render: renderSitar,
});
