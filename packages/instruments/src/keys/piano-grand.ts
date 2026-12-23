import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum/core';

/**
 * Concert grand piano.
 *
 * A modal/additive piano: up to ~28 inharmonic partials per note, two slightly
 * detuned unison strings for beating and width, velocity-dependent hammer
 * brightness, hammer noise, a soft body "thump" and damper behaviour after key
 * release. No samples — every note is computed from physics-inspired rules.
 */

interface ArticulationPreset {
  /** Added to the brightness variable. */
  bright: number;
  /** Multiplies the base decay time. */
  decayMul: number;
  /** Release rate in 1/s (higher = faster damping after the gate). */
  releaseRate: number | null;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Scales hammer noise. */
  hammerMul: number;
  /** Ignores key release (sustain pedal). */
  pedal: boolean;
}

const ARTICULATIONS: Record<string, ArticulationPreset> = {
  natural: { bright: 0, decayMul: 1, releaseRate: null, attackExtra: 0, hammerMul: 1, pedal: false },
  soft: { bright: -0.22, decayMul: 1.08, releaseRate: null, attackExtra: 0.003, hammerMul: 0.5, pedal: false },
  bright: { bright: 0.22, decayMul: 0.95, releaseRate: null, attackExtra: 0, hammerMul: 1.35, pedal: false },
  pedal: { bright: 0.02, decayMul: 1.05, releaseRate: 0.1, attackExtra: 0, hammerMul: 1, pedal: true },
  staccato: { bright: 0.02, decayMul: 0.85, releaseRate: 34, attackExtra: 0, hammerMul: 1.1, pedal: false },
};

const DEFAULT_ARTICULATION: ArticulationPreset = ARTICULATIONS.natural!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) {
    buf[buf.length - n + i]! *= 1 - i / n;
  }
}

function renderPiano(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const f0 = ctx.frequency;
  const note = ctx.note;
  const vel = clamp01(ctx.velocity);
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ARTICULATION;

  const brightness = clamp01(ctx.p('brightness', 0.5));
  const sustain = clamp01(ctx.p('sustain', 0.58));
  const tone = clamp01(ctx.p('tone', 0.55));
  const detune = clamp01(ctx.p('detune', 0.35));
  const hammerAmt = clamp01(ctx.p('hammer', 0.45));
  const width = clamp01(ctx.p('width', 0.55));

  if (vel <= 0.0005) return;

  const nyquist = sr * 0.5;
  const inharmonicity = 0.00035 * Math.pow(2, (note - 60) / 22);
  // Velocity and the brightness variable jointly control hammer hardness.
  const effBright = clamp01(brightness * 0.85 + 0.38 * (vel - 0.55) + art.bright);
  const harmonicLimit = 2.5 + effBright * 24;
  const tilt = 0.78 + (1 - tone) * 0.5;
  const strikePosition = 0.105 + ctx.rng.range(-0.02, 0.015);

  // Decay of the fundamental: low notes ring much longer than high notes.
  const baseDecay = clamp(8.8 * Math.pow(2, -(note - 36) / 25), 0.7, 14) * (0.72 + 0.58 * sustain) * art.decayMul;
  const partialDecaySlope = 0.16 + 0.28 * effBright;

  interface Partial {
    freq: number;
    amp: number;
    decay: number;
  }
  const partials: Partial[] = [];
  let ampSum = 0;
  const maxPartials = 28;
  for (let n = 1; n <= maxPartials; n++) {
    const freq = n * f0 * Math.sqrt(1 + inharmonicity * n * n);
    if (freq > nyquist * 0.9) break;
    const strikeComb = Math.abs(Math.sin(Math.PI * n * strikePosition));
    const fundamentalLift = n === 1 ? 0.3 : 0;
    const rolloff = Math.exp(-(n - 1) / harmonicLimit);
    const amp = ((strikeComb + fundamentalLift) * rolloff) / Math.pow(n, tilt);
    if (amp < 1e-4) continue;
    const decay = clamp(baseDecay / (1 + (n - 1) * partialDecaySlope), 0.05, 15);
    partials.push({ freq, amp, decay });
    ampSum += amp;
  }
  if (partials.length === 0 || ampSum <= 0) return;

  // Two unison strings (slightly detuned) unless the detune variable is zero.
  const useTwoStrings = detune > 0.02;
  const stringDefs: Array<{ cents: number; gain: number; pan: number; phase: number }> = [];
  const centerPan = clamp((note - 62) / 75, -0.32, 0.32) * (0.3 + width * 0.9);
  if (useTwoStrings) {
    const spread = (0.1 + detune * 0.34) * (0.35 + width);
    const dA = -detune * 5.2 - 0.6 + ctx.rng.range(-0.35, 0.35);
    const dB = detune * 4.6 + 0.8 + ctx.rng.range(-0.35, 0.35);
    stringDefs.push({ cents: dA, gain: 0.56, pan: clamp(centerPan - spread, -1, 1), phase: ctx.rng.range(-0.2, 0.2) });
    stringDefs.push({ cents: dB, gain: 0.44, pan: clamp(centerPan + spread, -1, 1), phase: ctx.rng.range(-0.2, 0.2) });
  } else {
    stringDefs.push({ cents: 0, gain: 1, pan: centerPan, phase: ctx.rng.range(-0.2, 0.2) });
  }

  const duration = ctx.duration;
  const attack = clamp(0.0016 + (1 - vel) * 0.0045 + art.attackExtra, 0.0012, 0.02);

  // Release: dampers fall when the key is released unless the pedal is down.
  const releaseRate =
    art.releaseRate ?? (art.pedal ? 0.1 : 0.35 + 12.5 * Math.pow(1 - sustain, 2.2));

  const velGain = 0.18 + 0.82 * Math.pow(vel, 1.25);
  const lowpass = 1400 + Math.pow(tone, 1.5) * 14500;

  for (const str of stringDefs) {
    const ratio = Math.pow(2, str.cents / 1200);
    const modal = new ModalSynth(sr, attack);
    for (const partial of partials) {
      modal.add(partial.freq * ratio, (partial.amp / ampSum) * str.gain, partial.decay, str.phase + ctx.rng.range(-0.15, 0.15));
    }
    const buf = modal.render(duration, { attack });
    // Tone filter.
    const lp = new Biquad(sr, 'lowpass', lowpass, 0.55);
    for (let i = 0; i < buf.length; i++) buf[i] = lp.process(buf[i]!);
    // Damper release after the gate.
    if (!art.pedal) {
      const gateSample = Math.floor(ctx.gate * sr);
      for (let i = gateSample; i < buf.length; i++) {
        buf[i]! *= Math.exp(-((i - gateSample) / sr) * releaseRate);
      }
    }
    fadeOutTail(buf, sr, Math.min(0.35, ctx.gate + 0.2));
    ctx.mix(buf, { gain: velGain, pan: str.pan });
  }

  // Hammer / felt noise burst.
  const hammerLevel = hammerAmt * art.hammerMul * (0.12 + 0.32 * Math.pow(vel, 1.4));
  if (hammerLevel > 0.001) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.035 * sr));
    const noise = new Noise('white', ctx.rng);
    const bp = new Biquad(sr, 'bandpass', clamp(900 + effBright * 2600 + f0 * 0.8, 500, 7000), 0.85);
    const tau = 0.0025 + 0.004 * (1 - effBright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00035));
      ctx.work[i] = bp.process(noise.next()) * env;
    }
    // ctx.work has length ctx.samples; only the first burstLen samples are used.
    ctx.mix(ctx.work, { gain: hammerLevel, pan: centerPan * 0.6, length: burstLen });
  }

  // Warm body thump on louder strikes.
  const thumpLevel = hammerAmt * 0.32 * Math.pow(vel, 1.8);
  if (thumpLevel > 0.002 && f0 > 55) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.06 * sr));
    const thump = ctx.work;
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      thump[i] = Math.sin(TAU * 82 * t) * Math.exp(-t / 0.018) * (1 - Math.exp(-t / 0.001));
    }
    for (let i = burstLen; i < ctx.samples; i++) thump[i] = 0;
    ctx.mix(thump, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoNocturne: NoteEvent[] = [
  // Arpeggiated Cmaj7 → Am7 → Fmaj7 → G7 with a simple top-line melody.
  { note: 'C3', at: 0, duration: 2, velocity: 0.55, articulation: 'pedal' },
  { note: 'G3', at: 0.5, duration: 1.5, velocity: 0.48, articulation: 'pedal' },
  { note: 'B3', at: 1, duration: 1.25, velocity: 0.5, articulation: 'pedal' },
  { note: 'E4', at: 1.5, duration: 1, velocity: 0.62, articulation: 'pedal' },
  { note: 'G4', at: 2, duration: 1.5, velocity: 0.7 },
  { note: 'E4', at: 2.5, duration: 0.5, velocity: 0.55 },
  { note: 'A2', at: 3, duration: 2, velocity: 0.55, articulation: 'pedal' },
  { note: 'E3', at: 3.5, duration: 1.5, velocity: 0.48, articulation: 'pedal' },
  { note: 'G3', at: 4, duration: 1.25, velocity: 0.5, articulation: 'pedal' },
  { note: 'C4', at: 4.5, duration: 1, velocity: 0.6, articulation: 'pedal' },
  { note: 'E4', at: 5, duration: 1.5, velocity: 0.72 },
  { note: 'C4', at: 5.5, duration: 0.5, velocity: 0.52 },
  { note: 'F2', at: 6, duration: 2, velocity: 0.58, articulation: 'pedal' },
  { note: 'C3', at: 6.5, duration: 1.5, velocity: 0.48, articulation: 'pedal' },
  { note: 'A3', at: 7, duration: 1.25, velocity: 0.52, articulation: 'pedal' },
  { note: 'E4', at: 7.5, duration: 1, velocity: 0.64, articulation: 'pedal' },
  { note: 'A4', at: 8, duration: 1, velocity: 0.78 },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.6 },
  { note: 'F4', at: 9.5, duration: 0.5, velocity: 0.55 },
  { note: 'G2', at: 10, duration: 2, velocity: 0.58, articulation: 'pedal' },
  { note: 'D3', at: 10.5, duration: 1.5, velocity: 0.48, articulation: 'pedal' },
  { note: 'B3', at: 11, duration: 1, velocity: 0.52, articulation: 'pedal' },
  { note: 'F4', at: 11.5, duration: 0.5, velocity: 0.6 },
  { note: 'D4', at: 12, duration: 2, velocity: 0.66, articulation: 'pedal' },
  { note: 'C5', at: 12, duration: 0.25, velocity: 0.7, articulation: 'staccato' },
  { note: 'B4', at: 12.5, duration: 0.25, velocity: 0.6, articulation: 'staccato' },
  { note: 'C5', at: 13, duration: 3, velocity: 0.8, articulation: 'pedal' },
];

const demoStride: NoteEvent[] = [
  { note: 'C3', at: 0, duration: 0.5, velocity: 0.75, articulation: 'bright' },
  { note: 'E3', at: 0, duration: 0.5, velocity: 0.6, articulation: 'bright' },
  { note: 'G3', at: 0, duration: 0.5, velocity: 0.65, articulation: 'bright' },
  { note: 'C4', at: 0, duration: 0.5, velocity: 0.7, articulation: 'bright' },
  { note: 'E4', at: 0.5, duration: 0.25, velocity: 0.62, articulation: 'staccato' },
  { note: 'G3', at: 0.75, duration: 0.25, velocity: 0.5, articulation: 'soft' },
  { note: 'F3', at: 1, duration: 0.5, velocity: 0.68 },
  { note: 'A3', at: 1, duration: 0.5, velocity: 0.6 },
  { note: 'C4', at: 1, duration: 0.5, velocity: 0.62 },
  { note: 'F4', at: 1, duration: 0.6, velocity: 0.72 },
  { note: 'A4', at: 1.5, duration: 0.25, velocity: 0.65, articulation: 'staccato' },
  { note: 'G3', at: 1.75, duration: 0.25, velocity: 0.5, articulation: 'soft' },
  { note: 'G3', at: 2, duration: 0.5, velocity: 0.7, articulation: 'bright' },
  { note: 'B3', at: 2, duration: 0.5, velocity: 0.6, articulation: 'bright' },
  { note: 'D4', at: 2, duration: 0.5, velocity: 0.62, articulation: 'bright' },
  { note: 'G4', at: 2, duration: 0.5, velocity: 0.74, articulation: 'bright' },
  { note: 'B4', at: 2.5, duration: 0.25, velocity: 0.66, articulation: 'staccato' },
  { note: 'G4', at: 2.75, duration: 0.25, velocity: 0.55, articulation: 'soft' },
  { note: 'C4', at: 3, duration: 0.25, velocity: 0.7, articulation: 'bright' },
  { note: 'C5', at: 3, duration: 0.5, velocity: 0.82, articulation: 'bright' },
  { note: 'G3', at: 3.25, duration: 0.25, velocity: 0.52, articulation: 'soft' },
  { note: 'E4', at: 3.5, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'C4', at: 3.75, duration: 0.25, velocity: 0.5, articulation: 'soft' },
];

export const pianoGrand = defineInstrument({
  id: 'piano-grand',
  name: 'Concert Grand Piano',
  family: 'keys',
  description:
    'A full-bodied concert grand built from inharmonic modal strings, paired detuned unisons, velocity-reactive hammer noise and realistic damper behaviour. Nine-foot concert sound, zero samples.',
  tags: ['acoustic', 'polyphonic', 'expressive', 'classical', 'jazz', 'pop', 'solo'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Hammer hardness and upper-partial energy',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.58,
      step: 0.01,
      description: 'How long notes ring and how gently they damp after release',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Overall tone — from dark and mellow (0) to open and brilliant (1)',
    },
    {
      key: 'detune',
      label: 'Unison Detune',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Detuning between the paired strings; adds slow beating and width',
    },
    {
      key: 'hammer',
      label: 'Hammer Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Felt/hammer attack noise and low body thump',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How widely the strings are spread across the stereo field',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced concert touch for any dynamic' },
    { id: 'soft', label: 'Soft / Una Corda', description: 'Felt-soft, dark and intimate whisper' },
    { id: 'bright', label: 'Bright / Forte', description: 'Hard hammer, brilliant and projecting' },
    { id: 'pedal', label: 'Sustain Pedal', description: 'Damper pedal held: notes ring freely past their key release' },
    { id: 'staccato', label: 'Staccato', description: 'Crisp, immediately damped short note' },
  ],
  defaultArticulation: 'natural',
  tail: 7,
  gain: 0.9,
  demos: [
    { name: 'Nocturne in C', bpm: 82, environment: 'hall', events: demoNocturne },
    { name: 'Stride practice', bpm: 116, environment: 'studio', events: demoStride },
  ],
  render: renderPiano,
});
