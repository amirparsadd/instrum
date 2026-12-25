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
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Guzheng — Chinese plucked zither.
 *
 * Steel strings over a paulownia soundboard with movable bridges. Compared
 * with the koto it is brighter, longer-ringing and more resonant: a main
 * Karplus–Strong string is doubled by a slightly fast "sympathetic" layer that
 * beats and shimmers like a second string. Left-hand pressing is rendered as a
 * per-sample playback-rate envelope (bends, delayed vibrato), fanyin harmonics
 * are glassy modal chimes, and muted notes are short and dark.
 */

interface GuzhengArt {
  kind: 'pluck' | 'bend' | 'vibrato' | 'harmonic';
  brightAdd: number;
  dampAdd: number;
  decayMul: number;
  fixedT60?: number;
  noiseMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, GuzhengArt> = {
  natural: { kind: 'pluck', brightAdd: 0, dampAdd: 0, decayMul: 1, noiseMul: 1, gainMul: 1, fadeOut: 0.32 },
  vibrato: { kind: 'vibrato', brightAdd: 0, dampAdd: 0.02, decayMul: 1.06, noiseMul: 1, gainMul: 1, fadeOut: 0.34 },
  'bend-up': { kind: 'bend', brightAdd: 0.02, dampAdd: -0.02, decayMul: 1.04, noiseMul: 1, gainMul: 1, fadeOut: 0.32 },
  harmonic: { kind: 'harmonic', brightAdd: 0.08, dampAdd: 0.1, decayMul: 1, noiseMul: 0.28, gainMul: 0.74, fadeOut: 0.36 },
  bright: { kind: 'pluck', brightAdd: 0.2, dampAdd: -0.08, decayMul: 0.94, noiseMul: 1.75, gainMul: 0.98, fadeOut: 0.3 },
  muted: {
    kind: 'pluck',
    brightAdd: -0.24,
    dampAdd: 0.32,
    decayMul: 1,
    fixedT60: 0.2,
    noiseMul: 0.9,
    gainMul: 0.93,
    fadeOut: 0.05,
  },
};

const DEFAULT_ART: GuzhengArt = ARTICULATIONS.natural!;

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

/** Bright, resonant paulownia soundboard voicing. */
function applyGuzhengBody(buf: Float32Array, sr: number, resonance: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 78, 0.7),
    new Biquad(sr, 'peak', 190, 1.3, 3.8 * resonance),
    new Biquad(sr, 'peak', 360, 1.9, 2.6 * resonance),
    new Biquad(sr, 'peak', 680, 2.0, 2.3 * resonance),
    new Biquad(sr, 'peak', 1500, 1.5, 1.4 * resonance),
    new Biquad(sr, 'peak', 3200, 1.0, 2.6 * (0.3 + 0.7 * brightness) * resonance),
    new Biquad(sr, 'highshelf', 5000, 0.7, -2.5 + 7.5 * brightness),
    new Biquad(sr, 'lowpass', 6800 + 7500 * brightness, 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of filters) x = f.process(x);
    buf[i] = x;
  }
}

/** Finger-pick (fake nail) noise: crisp hiss plus a tiny brittle chirp. */
function addPickNoise(ctx: VoiceContext, level: number, pan: number, brightness: number): void {
  if (level <= 0.002) return;
  const sr = ctx.sampleRate;
  const len = Math.min(ctx.samples, Math.floor(0.02 * sr));
  if (len <= 2) return;
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(2900 + brightness * 2700, 1200, sr * 0.42), 0.9);
  const tau = 0.0009 + 0.001 * (1 - brightness);
  const chirpF = 3400 + brightness * 1800;
  const work = ctx.work;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const raw =
      (bp.process(noise.next()) * Math.exp(-t / tau) +
        Math.sin(TAU * chirpF * t) * Math.exp(-t / 0.0012) * 0.22) *
      (1 - Math.exp(-t / 0.00015));
    work[i] = raw;
    const a = Math.abs(raw);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return;
  // Normalised burst: `level` is the peak amplitude the pick noise adds.
  ctx.mix(work, { gain: level / peak, pan, length: len });
}

function renderGuzheng(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // Every declared variable is read on every render (per-note overrides).
  const brightnessVar = clamp01(ctx.p('brightness', 0.68));
  const sustain = clamp01(ctx.p('sustain', 0.62));
  const resonance = clamp01(ctx.p('resonance', 0.6));
  const pluckNoise = clamp01(ctx.p('pluckNoise', 0.45));
  const bendDepth = clamp(ctx.p('bendDepth', 2), 0, 3);
  const shimmer = clamp01(ctx.p('shimmer', 0.45));

  const f = clamp(ctx.frequency, 50, sr * 0.4);
  const effBright = clamp01(brightnessVar + (vel - 0.6) * 0.26 + art.brightAdd);
  const pitchDecay = clamp(Math.pow(330 / f, 0.24), 0.5, 1.5);
  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.1)) * art.gainMul;
  const centerPan = clamp((ctx.note - 62) / 140, -0.18, 0.18);
  const useShimmer = shimmer > 0.02;
  const shimRatio = Math.pow(2, (shimmer * 9) / 1200);

  // ---- Fanyin: glassy octave harmonic, transparent and bell-like. ----
  if (art.kind === 'harmonic') {
    const activeH = Math.max(
      1,
      Math.min(ctx.samples, Math.ceil((ctx.gate + 1.8 + sustain * 2.2) * sr)),
    );
    const hf = Math.min(f * 2, sr * 0.4);
    const baseT60 = (1.4 + 2.3 * sustain) * clamp(Math.pow(440 / hf, 0.22), 0.5, 1.5);
    const modal = new ModalSynth(sr, 0.003);
    const ratios = [1, 2.003, 3.007, 4.012, 5.018, 6.025];
    const amps = [1, 0.3, 0.12, 0.055, 0.028, 0.012];
    const decs = [1, 0.5, 0.35, 0.25, 0.18, 0.13];
    for (let i = 0; i < ratios.length; i++) {
      modal.add(hf * ratios[i]!, amps[i]! * 0.4, baseT60 * decs[i]!, ctx.rng.range(0, TAU));
    }
    const raw = modal.render(activeH / sr + 0.03);
    applyGuzhengBody(raw, sr, resonance * 0.6, clamp01(effBright + 0.06));
    const primary = pitchWarp(raw, activeH, sr, () => 1);
    fadeOutTail(primary, sr, 0.36);
    ctx.mix(primary, { gain: velGain, pan: clamp(centerPan - 0.15 * shimmer, -1, 1) });
    if (useShimmer) {
      const second = pitchWarp(raw, activeH, sr, () => shimRatio);
      fadeOutTail(second, sr, 0.36);
      ctx.mix(second, {
        gain: velGain * 0.5 * shimmer,
        pan: clamp(centerPan + 0.12 + 0.25 * shimmer, -1, 1),
      });
    }
    addPickNoise(
      ctx,
      pluckNoise * art.noiseMul * (0.05 + 0.15 * Math.pow(vel, 1.2)),
      centerPan,
      effBright,
    );
    return;
  }

  // ---- Plucked steel string (+ bend / vibrato pitch envelope). ----
  const active = Math.max(
    1,
    Math.min(ctx.samples, Math.ceil((ctx.gate + 3.3 + sustain * 1.5) * sr)),
  );
  const decayT60 =
    art.fixedT60 !== undefined
      ? art.fixedT60 * clamp(Math.pow(196 / f, 0.15), 0.6, 1.4)
      : (1.5 + 3.2 * sustain) * pitchDecay * art.decayMul;
  const damping = clamp01(0.16 + (1 - effBright) * 0.3 + 0.06 * (1 - resonance) + art.dampAdd);

  let factor = 1.03;
  let rateAt: (t: number) => number = () => 1;

  if (art.kind === 'bend') {
    // Pluck, then press to slide the pitch up, with a gentle held vibrato.
    const glide = 0.22;
    rateAt = (t) => {
      const slide = bendDepth * smoothstep(0.03, glide, t);
      const vib =
        bendDepth *
        0.05 *
        smoothstep(0.32, 0.6, t) *
        Math.sin(TAU * 5.2 * (t - 0.32));
      return Math.pow(2, (slide + vib) / 12);
    };
    factor = Math.pow(2, bendDepth / 12) * 1.04;
  } else if (art.kind === 'vibrato') {
    const depth = bendDepth * 0.24;
    factor = 1.08;
    if (depth > 0.004) {
      rateAt = (t) => {
        const env = smoothstep(0.18, 0.44, t);
        const semis = depth * env * Math.sin(TAU * 5.4 * (t - 0.18));
        return Math.pow(2, semis / 12);
      };
    }
  }

  const totalFactor = factor * (useShimmer ? shimRatio : 1);
  const raw = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: Math.ceil(active * totalFactor) / sr,
    decay: decayT60,
    damping,
    brightness: clamp01(effBright),
    pickPosition: 0.12,
    excitationGain: 0.8,
    rng: ctx.rng,
  });
  applyGuzhengBody(raw, sr, resonance, effBright);

  const primary = pitchWarp(raw, active, sr, rateAt);
  fadeOutTail(primary, sr, art.fadeOut);
  ctx.mix(primary, { gain: velGain, pan: clamp(centerPan - 0.15 * shimmer, -1, 1) });

  // Sympathetic second-string shimmer: slightly sharp, opposite side of the stereo field.
  if (useShimmer) {
    const second = pitchWarp(raw, active, sr, (t) => rateAt(t) * shimRatio);
    fadeOutTail(second, sr, art.fadeOut);
    ctx.mix(second, {
      gain: velGain * 0.5 * shimmer,
      pan: clamp(centerPan + 0.12 + 0.25 * shimmer, -1, 1),
    });
  }

  addPickNoise(
    ctx,
    pluckNoise * art.noiseMul * (0.14 + 0.42 * Math.pow(vel, 1.2)),
    centerPan,
    effBright,
  );
}

// D major pentatonic (D E F# A B): flowing arpeggios, a bend, a fanyin
// harmonic, a muted ghost note and a singing held vibrato.
const demoFlow: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 0.75, velocity: 0.7, articulation: 'natural' },
  { note: 'A3', at: 0.25, duration: 0.75, velocity: 0.58, articulation: 'natural' },
  { note: 'D4', at: 0.5, duration: 0.75, velocity: 0.64, articulation: 'natural' },
  { note: 'E4', at: 0.75, duration: 0.75, velocity: 0.6, articulation: 'natural' },
  { note: 'F#4', at: 1, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'A4', at: 1.5, duration: 1, velocity: 0.78, articulation: 'bright' },
  { note: 'B4', at: 2, duration: 0.75, velocity: 0.72, articulation: 'natural' },
  { note: 'A4', at: 2.75, duration: 0.75, velocity: 0.66, articulation: 'bend-up' },
  { note: 'F#4', at: 3.5, duration: 0.75, velocity: 0.62, articulation: 'natural' },
  { note: 'E4', at: 4, duration: 0.75, velocity: 0.64, articulation: 'natural' },
  { note: 'D4', at: 4.5, duration: 0.75, velocity: 0.68, articulation: 'vibrato' },
  { note: 'B3', at: 6, duration: 1, velocity: 0.64, articulation: 'natural' },
  { note: 'D4', at: 6.75, duration: 0.5, velocity: 0.62, articulation: 'natural' },
  { note: 'E4', at: 7.25, duration: 0.5, velocity: 0.64, articulation: 'natural' },
  { note: 'F#4', at: 7.75, duration: 1, velocity: 0.72, articulation: 'bright' },
  { note: 'A4', at: 8.75, duration: 1, velocity: 0.78, articulation: 'vibrato' },
  { note: 'D5', at: 9.75, duration: 0.5, velocity: 0.76, articulation: 'bright' },
  { note: 'D4', at: 10.25, duration: 2, velocity: 0.68, articulation: 'harmonic' },
  { note: 'E4', at: 12.25, duration: 0.3, velocity: 0.52, articulation: 'muted' },
  { note: 'D5', at: 12.75, duration: 2.5, velocity: 0.84, articulation: 'vibrato' },
];

// G major pentatonic (G A B D E) with a low drone, bends, harmonics and sweeps.
const demoMoonlit: NoteEvent[] = [
  { note: 'G2', at: 0, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'D3', at: 0.25, duration: 0.75, velocity: 0.58, articulation: 'natural' },
  { note: 'G3', at: 0.5, duration: 0.75, velocity: 0.64, articulation: 'natural' },
  { note: 'A3', at: 0.75, duration: 0.75, velocity: 0.6, articulation: 'natural' },
  { note: 'B3', at: 1, duration: 1, velocity: 0.68, articulation: 'vibrato' },
  { note: 'D4', at: 2, duration: 0.75, velocity: 0.78, articulation: 'bright' },
  { note: 'B3', at: 2.75, duration: 0.5, velocity: 0.68, articulation: 'bend-up' },
  { note: 'A3', at: 3.25, duration: 0.75, velocity: 0.62, articulation: 'natural' },
  { note: 'G3', at: 4, duration: 0.75, velocity: 0.66, articulation: 'vibrato' },
  { note: 'E3', at: 4.75, duration: 0.75, velocity: 0.6, articulation: 'natural' },
  { note: 'D3', at: 5.5, duration: 0.5, velocity: 0.62, articulation: 'natural' },
  { note: 'G2', at: 6, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'B2', at: 6.75, duration: 0.5, velocity: 0.58, articulation: 'muted' },
  { note: 'D3', at: 7.25, duration: 0.75, velocity: 0.66, articulation: 'natural' },
  { note: 'G3', at: 8, duration: 0.5, velocity: 0.68, articulation: 'bend-up' },
  { note: 'B3', at: 8.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'D4', at: 9, duration: 0.75, velocity: 0.8, articulation: 'bright' },
  { note: 'G4', at: 9.75, duration: 2, velocity: 0.68, articulation: 'harmonic' },
  { note: 'D4', at: 12.25, duration: 0.5, velocity: 0.74, articulation: 'bright' },
  { note: 'G3', at: 13, duration: 2.5, velocity: 0.76, articulation: 'vibrato' },
];

export const guzheng = defineInstrument({
  id: 'guzheng',
  name: 'Guzheng',
  family: 'plucked',
  description:
    'A brilliant, resonant Chinese zither of steel strings over a paulownia soundboard. Singing and glassy, with sweeping bends, delayed left-hand vibrato, fanyin bell harmonics, strong finger-pick strikes and damped notes.',
  tags: ['acoustic', 'chinese', 'zither', 'world', 'traditional', 'pentatonic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.68,
      step: 0.01,
      description: 'Steel-string brilliance and top-end sheen — warm and rounded (0) to sparkling (1)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.62,
      step: 0.01,
      description: 'How long the strings ring after the pluck',
    },
    {
      key: 'resonance',
      label: 'Soundboard Resonance',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Strength of the paulownia board resonances around 190–1500 Hz',
    },
    {
      key: 'pluckNoise',
      label: 'Pluck Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Finger-pick hiss and brittle nail click at the attack',
    },
    {
      key: 'bendDepth',
      label: 'Bend / Vibrato Depth',
      min: 0,
      max: 3,
      default: 2,
      step: 0.1,
      unit: 'st',
      description: 'Pitch rise of bend-up slides and how wide the left-hand vibrato presses',
    },
    {
      key: 'shimmer',
      label: 'String Shimmer',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Detuned second-string layer that adds chorus beating and stereo shimmer',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced, singing pluck with a woody board and long ring' },
    { id: 'vibrato', label: 'Left-Hand Vibrato', description: 'Delayed pressing vibrato that makes the note bloom and sing' },
    { id: 'bend-up', label: 'Bend Up', description: 'Pluck then press to slide the pitch up about a tone, with a gentle held vibrato' },
    { id: 'harmonic', label: 'Fanyin Harmonic', description: 'Lightly touched octave harmonic: transparent, glassy and bell-like' },
    { id: 'bright', label: 'Bright Strike', description: 'Strong finger-pick strike — louder, snappier and more brilliant' },
    { id: 'muted', label: 'Muted', description: 'Soundboard damped by the hand: short, dark and wooden' },
  ],
  defaultArticulation: 'natural',
  tail: 4.5,
  gain: 0.9,
  demos: [
    { name: 'Flowing waters', bpm: 92, environment: 'hall', events: demoFlow },
    { name: 'Moonlit zheng', bpm: 80, environment: 'chamber', events: demoMoonlit },
  ],
  render: renderGuzheng,
});
