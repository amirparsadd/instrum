import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Shamisen — Japanese three-string lute.
 *
 * Sharp, percussive and almost snare-like: a short Karplus–Strong string with
 * quick decay is run through a skin-covered box EQ, a bachi plectrum strike
 * (click + skin thwap) and a sawari buzz. The buzz is modelled by wave-shaping
 * the string and band-passing the resulting grit — it is strongest at the
 * attack, rings briefly and scales with both velocity and the sawari variable.
 */

interface ShamisenArt {
  kind: 'pluck' | 'vibrato';
  brightAdd: number;
  dampAdd: number;
  decayMul: number;
  fixedT60?: number;
  clickMul: number;
  buzzMul: number;
  snapMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, ShamisenArt> = {
  natural: { kind: 'pluck', brightAdd: 0, dampAdd: 0, decayMul: 1, clickMul: 1, buzzMul: 1, snapMul: 0, gainMul: 1, fadeOut: 0.18 },
  hard: { kind: 'pluck', brightAdd: 0.2, dampAdd: -0.08, decayMul: 0.96, clickMul: 1.55, buzzMul: 1.25, snapMul: 0, gainMul: 1.1, fadeOut: 0.18 },
  muted: {
    kind: 'pluck',
    brightAdd: -0.24,
    dampAdd: 0.3,
    decayMul: 1,
    fixedT60: 0.13,
    clickMul: 0.9,
    buzzMul: 0.3,
    snapMul: 0,
    gainMul: 0.95,
    fadeOut: 0.04,
  },
  snap: {
    kind: 'pluck',
    brightAdd: 0.08,
    dampAdd: 0.1,
    decayMul: 1,
    fixedT60: 0.085,
    clickMul: 2.5,
    buzzMul: 0.5,
    snapMul: 1,
    gainMul: 1.02,
    fadeOut: 0.035,
  },
  sawari: { kind: 'pluck', brightAdd: 0.02, dampAdd: -0.02, decayMul: 1.03, clickMul: 1, buzzMul: 2.4, snapMul: 0, gainMul: 1, fadeOut: 0.2 },
  yuri: { kind: 'vibrato', brightAdd: 0, dampAdd: 0, decayMul: 1.08, clickMul: 0.9, buzzMul: 1.1, snapMul: 0, gainMul: 1, fadeOut: 0.22 },
};

const DEFAULT_ART: ShamisenArt = ARTICULATIONS.natural!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  const start = buf.length - n;
  for (let i = 0; i < n; i++) buf[start + i]! *= 1 - i / n;
}

function pitchWarp(src: Float32Array, outLen: number, sr: number, rateAt: (t: number) => number): Float32Array {
  const out = new Float32Array(outLen);
  const maxPos = src.length - 2;
  let pos = 0;
  for (let i = 0; i < outLen; i++) {
    if (pos >= maxPos) break;
    const i0 = pos | 0;
    const frac = pos - i0;
    out[i] = src[i0]! + (src[i0 + 1]! - src[i0]!) * frac;
    pos += rateAt(i / sr);
  }
  return out;
}

/** Skin-covered body (dou): compact lows, strong nasal mids, dry top. */
function applyShamisenBody(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 115, 0.75),
    new Biquad(sr, 'peak', 165, 1.5, 3.8 * body),
    new Biquad(sr, 'peak', 330, 1.8, 3.0 * body),
    new Biquad(sr, 'peak', 640, 2.2, 3.4 * body),
    new Biquad(sr, 'peak', 1250, 1.7, 2.8 * body),
    new Biquad(sr, 'peak', 2450, 1.2, 2.4 * (0.3 + 0.7 * brightness) * body),
    new Biquad(sr, 'highshelf', 4200, 0.7, -5 + 8 * brightness),
    new Biquad(sr, 'lowpass', 4800 + 5800 * brightness, 0.64),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of filters) x = f.process(x);
    buf[i] = x;
  }
}

/**
 * Sawari buzz at the nut: asymmetric wave-shaping generates gritty
 * intermodulation harmonics that are band-passed into a nasal rattle and
 * swell with the string's attack.
 */
function addSawariBuzz(buf: Float32Array, sr: number, amount: number, brightness: number): void {
  if (amount <= 0.01) return;
  const a = Math.min(1.5, amount);
  const drive = 2.2 + 4.8 * a;
  const bp = new Biquad(sr, 'bandpass', clamp(1500 + 900 * brightness, 900, sr * 0.4), 0.62);
  const tau = clamp(0.07 + 0.2 * a, 0.05, 0.45);
  const bias = 0.32;
  const biasOut = Math.tanh(bias);
  const mix = Math.min(0.62, 0.4 * amount);
  for (let i = 0; i < buf.length; i++) {
    const t = i / sr;
    const x = buf[i]! * drive;
    const grit = bp.process(Math.tanh(x + bias) - biasOut);
    const env = 0.22 + 0.78 * Math.exp(-t / tau);
    buf[i]! += grit * env * mix;
  }
}

/** Bachi plectrum strike: sharp click plus a skin "thwap" that follows body resonance. */
function addBachi(
  ctx: VoiceContext,
  level: number,
  pan: number,
  brightness: number,
  body: number,
  offset = 0,
): void {
  if (level <= 0.002) return;
  const sr = ctx.sampleRate;
  const len = Math.min(ctx.samples - offset, Math.floor(0.032 * sr));
  if (len <= 2) return;
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(2100 + brightness * 2500, 900, sr * 0.4), 0.95);
  const tau = 0.0009 + 0.0009 * (1 - brightness);
  const skinF = 240 + 140 * body;
  const work = ctx.work;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const raw =
      (bp.process(noise.next()) * Math.exp(-t / tau) +
        Math.sin(TAU * skinF * t) * Math.exp(-t / 0.008) * (0.35 + 0.4 * body)) *
      (1 - Math.exp(-t / 0.00018));
    work[i] = raw;
    const a = Math.abs(raw);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return;
  // Normalised burst: `level` is the peak amplitude the strike adds to the voice.
  ctx.mix(work, { gain: level / peak, pan, offset, length: len });
}

/** Percussive snap/slap: bright wideband noise + low skin thud + pitched knock. */
function addSnap(ctx: VoiceContext, level: number, pan: number, brightness: number): void {
  if (level <= 0.002) return;
  const sr = ctx.sampleRate;
  const len = Math.min(ctx.samples, Math.floor(0.14 * sr));
  if (len <= 2) return;
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1300 + brightness * 1700, 800, sr * 0.4), 0.55);
  const lp = new Biquad(sr, 'lowpass', 420, 0.7);
  const work = ctx.work;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const n = noise.next();
    const raw =
      (bp.process(n) * Math.exp(-t / 0.006) +
        lp.process(n) * Math.exp(-t / 0.02) * 0.8 +
        Math.sin(TAU * 185 * t) * Math.exp(-t / 0.022) * 0.9) *
      (1 - Math.exp(-t / 0.0002));
    work[i] = raw;
    const a = Math.abs(raw);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return;
  // Normalised burst: `level` is the peak amplitude the slap adds to the voice.
  ctx.mix(work, { gain: level / peak, pan, length: len });
}

function renderShamisen(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // Every declared variable is read on every render (per-note overrides).
  const sawari = clamp01(ctx.p('sawari', 0.29));
  const brightnessVar = clamp01(ctx.p('brightness', 0.76));
  const decayVar = clamp01(ctx.p('decay', 0.58));
  const body = clamp01(ctx.p('body', 0.6));
  const attackAmt = clamp01(ctx.p('attack', 0.55));
  const dampVar = clamp01(ctx.p('damping', 0.5));

  const f = clamp(ctx.frequency, 60, sr * 0.4);
  const effBright = clamp01(brightnessVar + (vel - 0.6) * 0.27 + art.brightAdd);
  const pitchDecay = clamp(Math.pow(330 / f, 0.2), 0.6, 1.4);
  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.15)) * art.gainMul;
  const centerPan = clamp((ctx.note - 60) / 130, -0.2, 0.2);

  const active = Math.max(
    1,
    Math.min(
      ctx.samples,
      Math.ceil((ctx.gate + (art.fixedT60 !== undefined ? 0.35 : 0.9 + decayVar * 1.3)) * sr),
    ),
  );
  const decayT60 =
    art.fixedT60 !== undefined
      ? art.fixedT60 * clamp(Math.pow(196 / f, 0.15), 0.6, 1.4)
      : (0.55 + 1.15 * decayVar) * pitchDecay * art.decayMul;
  const damping = clamp01(0.14 + 0.5 * dampVar + (0.55 - effBright) * 0.22 + art.dampAdd);

  // Yuri: pressing the long neck gives a delayed, fairly quick vibrato.
  let factor = 1.03;
  let rateAt: (t: number) => number = () => 1;
  if (art.kind === 'vibrato') {
    factor = 1.07;
    rateAt = (t) => {
      const env = smoothstep(0.12, 0.34, t);
      const semis = 0.36 * env * Math.sin(TAU * 6.2 * (t - 0.12));
      return Math.pow(2, semis / 12);
    };
  }

  const raw = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: Math.ceil(active * factor) / sr,
    decay: decayT60,
    damping,
    brightness: clamp01(effBright),
    pickPosition: 0.14,
    excitationGain: 0.8,
    rng: ctx.rng,
  });

  // Sawari buzz rides on the string before it is coloured by the body.
  addSawariBuzz(raw, sr, sawari * art.buzzMul * (0.55 + 0.45 * vel), effBright);

  const buf = pitchWarp(raw, active, sr, rateAt);
  applyShamisenBody(buf, sr, body, effBright);
  fadeOutTail(buf, sr, art.fadeOut);
  ctx.mix(buf, { gain: velGain, pan: centerPan });

  addBachi(
    ctx,
    attackAmt * art.clickMul * (0.16 + 0.46 * Math.pow(vel, 1.2)),
    centerPan,
    effBright,
    body,
  );
  if (art.snapMul > 0) {
    addSnap(ctx, art.snapMul * attackAmt * (0.42 + 0.42 * vel), centerPan, effBright);
  }
}

// Driving ostinato in D: hard bachi downbeats, bouncing natural notes, snaps,
// muted ghosts, a buzzing sawari accent and a yuri vibrato.
const demoOstinato: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 0.5, velocity: 0.88, articulation: 'hard' },
  { note: 'A3', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 1, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'E4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'D4', at: 2, duration: 0.25, velocity: 0.7, articulation: 'natural' },
  { note: 'A3', at: 2.25, duration: 0.25, velocity: 0.78, articulation: 'snap' },
  { note: 'A3', at: 2.5, duration: 0.25, velocity: 0.58, articulation: 'muted' },
  { note: 'D3', at: 2.75, duration: 1.25, velocity: 0.86, articulation: 'hard' },
  { note: 'D3', at: 4, duration: 0.5, velocity: 0.88, articulation: 'hard' },
  { note: 'A3', at: 4.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 5, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'F4', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'E4', at: 6, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'D3', at: 6.5, duration: 1.5, velocity: 0.86, articulation: 'hard' },
  { note: 'D4', at: 8, duration: 1.5, velocity: 0.82, articulation: 'sawari' },
  { note: 'A3', at: 9.5, duration: 1.5, velocity: 0.78, articulation: 'yuri' },
  { note: 'D3', at: 12, duration: 0.5, velocity: 0.88, articulation: 'hard' },
  { note: 'A3', at: 12.5, duration: 0.25, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 12.75, duration: 0.25, velocity: 0.74, articulation: 'natural' },
  { note: 'D3', at: 15, duration: 1, velocity: 0.88, articulation: 'hard' },
];

// Faster Tsugaru-style riffing (D E F A pentatonic) with sawari, snap and yuri.
const demoRiffs: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.5, velocity: 0.86, articulation: 'hard' },
  { note: 'D4', at: 0.5, duration: 0.25, velocity: 0.66, articulation: 'natural' },
  { note: 'E4', at: 0.75, duration: 0.25, velocity: 0.68, articulation: 'natural' },
  { note: 'F4', at: 1, duration: 0.25, velocity: 0.72, articulation: 'natural' },
  { note: 'E4', at: 1.25, duration: 0.25, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 1.5, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'A3', at: 2, duration: 0.25, velocity: 0.76, articulation: 'snap' },
  { note: 'D3', at: 2.25, duration: 1.25, velocity: 0.86, articulation: 'hard' },
  { note: 'D4', at: 4, duration: 0.5, velocity: 0.86, articulation: 'hard' },
  { note: 'E4', at: 4.5, duration: 0.25, velocity: 0.68, articulation: 'natural' },
  { note: 'F4', at: 4.75, duration: 0.25, velocity: 0.7, articulation: 'natural' },
  { note: 'A4', at: 5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'F4', at: 5.5, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'E4', at: 6, duration: 0.25, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 6.5, duration: 1.5, velocity: 0.8, articulation: 'sawari' },
  { note: 'D3', at: 8, duration: 0.5, velocity: 0.86, articulation: 'hard' },
  { note: 'A3', at: 8.5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'D4', at: 9, duration: 1.75, velocity: 0.8, articulation: 'yuri' },
  { note: 'A3', at: 12, duration: 0.25, velocity: 0.76, articulation: 'snap' },
  { note: 'D3', at: 15, duration: 1, velocity: 0.88, articulation: 'hard' },
];

export const shamisen = defineInstrument({
  id: 'shamisen',
  name: 'Shamisen',
  family: 'plucked',
  description:
    'A sharp, percussive three-string Japanese lute with a skin-covered box body and a percussive bachi strike. Its short, snappy decay is coloured by sawari buzz at the nut, with snaps, damped notes and pressing yuri vibrato.',
  tags: ['acoustic', 'japanese', 'lute', 'world', 'percussive', 'folk'],
  params: [
    {
      key: 'sawari',
      label: 'Sawari Buzz',
      min: 0,
      max: 1,
      default: 0.29,
      step: 0.01,
      description: 'Amount of buzzing rattle at the nut — clean string (0) to heavy sawari (1)',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'String and plectrum brightness — dark and woody (0) to cutting and sharp (1)',
    },
    {
      key: 'decay',
      label: 'String Decay',
      min: 0,
      max: 1,
      default: 0.97,
      step: 0.01,
      description: 'Length of the string ring — tight and staccato (0) to longer and fuller (1)',
    },
    {
      key: 'body',
      label: 'Skin Body Resonance',
      min: 0,
      max: 1,
      default: 0.9,
      step: 0.01,
      description: 'Strength of the nasal skin-box resonances around 165–1250 Hz',
    },
    {
      key: 'attack',
      label: 'Strike Noise',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Bachi plectrum click and skin thwap at the strike',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0.13,
      step: 0.01,
      description: 'High-frequency damping in the string — more damping is drier and duller',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Crisp bachi pluck with a short snappy string and light sawari rattle' },
    { id: 'hard', label: 'Hard Strike', description: 'Strong, bright bachi hit — louder, sharper, with extra sawari bite' },
    { id: 'muted', label: 'Muted', description: 'Hand damps the string against the skin: a short, dry, dead thunk' },
    { id: 'snap', label: 'Snap / Slap', description: 'Percussive slap of string and plectrum on the skin, with wideband noise and thud' },
    { id: 'sawari', label: 'Sawari', description: 'Full buzzing rattle at the nut with a longer, grittier resonance' },
    { id: 'yuri', label: 'Yuri Vibrato', description: 'Delayed vibrato from pressing the long neck side to side' },
  ],
  defaultArticulation: 'natural',
  tail: 2.4,
  gain: 0.95,
  demos: [
    { name: 'Tsugaru ostinato', bpm: 116, environment: 'room', events: demoOstinato },
    { name: 'Tsugaru riffs', bpm: 126, environment: 'chamber', events: demoRiffs },
  ],
  render: renderShamisen,
});
