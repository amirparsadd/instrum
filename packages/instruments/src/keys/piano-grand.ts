import { impact } from '../percussion/impact';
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
} from '@instrum-music/core';

/**
 * Concert grand piano.
 *
 * A compressible felt hammer excites a bank of stiff-string modes.
 * Each unison has up to three strings with two polarizations per string.
 * The key mechanism and string bridge both drive the wooden case.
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
  const inharmonicity = 0.00018 * Math.pow(2, (note - 60) / 17);
  // Velocity and the brightness variable jointly control hammer hardness.
  const effBright = clamp01(brightness * 0.85 + 0.38 * (vel - 0.55) + art.bright);
  const contact = impact(ctx, f0, effBright, .74 * clamp((220 / f0) ** .34, .41, 1.65));
  const tilt = .72 + (1 - tone) * .54;
  const strikePosition = .121 - .044 * clamp01((note - 63) / 32);

  // Decay of the fundamental: low notes ring much longer than high notes.
  const baseDecay = clamp(8.8 * Math.pow(2, -(note - 36) / 25), 0.7, 14) * (0.72 + 0.58 * sustain) * art.decayMul;
  const partialDecaySlope = .035 + .04 * effBright;

  interface Partial {
    freq: number;
    amp: number;
    decay: number;
  }
  const partials: Partial[] = [];
  let ampSum = 0;
  const maxPartials = 44;
  for (let n = 1; n <= maxPartials; n++) {
    const freq = n * f0 * Math.sqrt(1 + inharmonicity * n * n);
    if (freq > nyquist * 0.9) break;
    const strikeComb = Math.sin(Math.PI * n * strikePosition);
    // Bridge force changes sign at the hammer nodes. Low bass strings
    // radiate inefficiently until the upper modes reach the soundboard.
    const radiation = .43 + .57 * freq / Math.hypot(freq, 95);
    const fundamental = n === 1 ? 1.1 + 3.2 * clamp01((note - 27) / 25) : 1;
    // The bridge radiates the highest modes efficiently at the start
    // of a hard strike. Retain the first group above the hammer notch.
    const brilliance = 1 + (1.3 + effBright) * Math.exp(-(((n - 7) / 1.27) ** 2));
    const amp = strikeComb * fundamental * radiation * contact.weight(freq) * brilliance
      / (n ** tilt * (1 + (freq / (2250 + effBright * 5000)) ** 2));
    if (Math.abs(amp) < 1e-4) continue;
    const decay = clamp(baseDecay / (1 + (n - 1) * partialDecaySlope + (freq / 2450) ** 2), 0.05, 15);
    partials.push({ freq, amp, decay });
    ampSum += amp * amp;
  }
  if (partials.length === 0 || ampSum <= 0) return;

  ampSum = 1.66 * Math.sqrt(ampSum);

  // One wound bass string, then bichords and trichords in higher registers.
  const unison = note >= 31 && detune > 0.02;
  const stringDefs: Array<{ cents: number; gain: number; pan: number; phase: number }> = [];
  const centerPan = clamp((note - 62) / 75, -0.32, 0.32) * (0.3 + width * 0.9);
  if (unison) {
    const spread = (.035 + detune * .12) * width;
    const dA = -detune * (3.4 + .67 * Math.sin(note * 2.1));
    const dB = detune * (2.9 + .55 * Math.cos(note * 1.7));
    stringDefs.push({ cents: dA, gain: 0.56, pan: clamp(centerPan - spread, -1, 1), phase: ctx.rng.range(-0.2, 0.2) });
    stringDefs.push({ cents: dB, gain: 0.44, pan: clamp(centerPan + spread, -1, 1), phase: ctx.rng.range(-0.2, 0.2) });
    if (note >= 44) {
      for (const str of stringDefs) str.gain *= .64;
      stringDefs.push({ cents: 0, gain: .36, pan: centerPan, phase: 0 });
    }
  } else {
    stringDefs.push({ cents: 0, gain: 1, pan: centerPan, phase: ctx.rng.range(-0.2, 0.2) });
  }

  const duration = ctx.duration;
  const attack = contact.duration + .0013 + (1 - vel) * .003 + art.attackExtra;

  // Release: dampers fall when the key is released unless the pedal is down.
  const releaseRate =
    art.releaseRate ?? (art.pedal ? 0.1 : (12 + 19 * (1 - sustain)) * clamp(f0 / 220, .48, 1.4));

  const velGain = (.1 + .9 * vel ** 1.14) * (1 - .09 * contact.rebound);
  const lowpass = 1400 + Math.pow(tone, 1.5) * 14500;

  for (const str of stringDefs) {
    const ratio = Math.pow(2, str.cents / 1200);
    const modal = new ModalSynth(sr, attack);
    for (const partial of partials) {
      // Vertical bridge motion loses energy quickly. A quieter transverse
      // component feeds the aftersound through the same soundboard.
      const level = partial.amp / ampSum * str.gain;
      // Group delay through the felt plus a fixed, frequency-dependent
      // soundboard phase. Repeating a key preserves its spectral signature.
      const phase = str.phase - Math.PI * contact.duration * partial.freq
        + .86 * Math.sin(partial.freq * .018) + ctx.rng.range(-.08,.08);
      const fundamental = partial === partials[0];
      const direct = fundamental ? .78 : .51;
      modal.add(partial.freq * ratio, level * direct, partial.decay * .29, phase);
      // Shared bridge motion gradually locks the longer-lived component.
      modal.add(partial.freq * (1.00027 + (ratio-1)*.36), level * (1.08-direct), partial.decay * 1.57, phase + .6);
    }
    const buf = modal.render(duration, { attack });
    // Tone filter.
    const lp = new Biquad(sr, 'lowpass', lowpass, 0.55);
    const board = new Biquad(sr, 'peak', 523, 1.7, 2.4);
    const bridge = new Biquad(sr, 'peak', 2450, 1.2, 2.2 * effBright);
    for (let i = 0; i < buf.length; i++) buf[i] = lp.process(board.process(bridge.process(buf[i]!)));
    // Damper release after the gate.
    if (!art.pedal && note < 89) {
      const gateSample = Math.floor(ctx.gate * sr);
      for (let i = gateSample; i < buf.length; i++) {
        buf[i]! *= Math.exp(-((i - gateSample) / sr) * releaseRate);
      }
    }
    fadeOutTail(buf, sr, Math.min(0.35, ctx.gate + 0.2));
    ctx.mix(buf, { gain: velGain, pan: str.pan });
  }

  // Key bed, hammer assembly and returning damper excite different
  // combinations of the same wooden case modes. Short filtered impacts
  // drive the case rather than adding a fixed bass oscillator to every note.
  if (hammerAmt > .001) {
    const noise = new Noise('white', ctx.rng.fork());
    const pressure = new Biquad(sr, 'lowpass', .84 / contact.duration, .71);
    const caseModes = [93, 147, 226, 319, 468, 671, 988, 1710].map((freq, i) =>
      new Biquad(sr, 'bandpass', freq, 5 + i * 1.4));
    const transient = (at: number, strength: number, release: boolean) => {
      const offset = Math.floor(at * sr);
      const length = Math.min(ctx.samples - offset, Math.ceil(.139 * sr));
      if (length <= 0) return;
      pressure.reset();
      for (const mode of caseModes) mode.reset();
      const width = Math.max(.0007,contact.duration) * (release ? 2.8 : 1.35);
      for (let i=0; i<length; i++) {
        const t = i/sr;
        const force = t < width ? Math.sin(Math.PI * t / width) ** 2 : 0;
        const friction = pressure.process(noise.next() * Math.exp(-t / (release ? .008 : .011)));
        const source = force + friction * .83;
        let caseSound = 0;
        for (const mode of caseModes) caseSound += mode.process(source);
        ctx.work[i] = (caseSound + (release ? .08 : .25) * friction) * Math.min(1,(length-i)/(.012*sr));
      }
      ctx.mix(ctx.work,{offset,length,gain:strength*hammerAmt,pan:centerPan*.6});
    };
    if (ctx.pedalDown) transient(.013, .21 * velGain, true);
    transient(0, .81 * velGain * art.hammerMul, false);
    // The bottoming key follows hammer escapement sooner for a fast stroke.
    transient(.006 + .011 * (1-vel), .34 * velGain * art.hammerMul, true);
    if (!art.pedal && note < 89) transient(ctx.gate+.009, .105 * velGain, true);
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
      default: 1,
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
      default: 0.05,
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
