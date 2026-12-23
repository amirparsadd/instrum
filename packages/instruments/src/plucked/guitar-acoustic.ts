import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  type NoteEvent,
  type VoiceContext,
} from '@instrum/core';

/**
 * Steel-string acoustic guitar.
 *
 * Six-string fingerpicking and strumming are not separate instruments here:
 * every note is a Karplus–Strong string with a spruce/mahogany body EQ, pick
 * click, and six articulations covering fingerstyle, plectrum, palm mute,
 * natural harmonics, percussive slap and a muted "chuck".
 */

interface GuitarArt {
  decayMul: number;
  damping: number;
  brightnessAdd: number;
  pickNoise: number;
  thump: number;
  /** Fixed T60 in seconds (overrides decayMul) for muted sounds. */
  fixedDecay?: (sustain: number) => number;
  harmonic?: boolean;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, GuitarArt> = {
  finger: { decayMul: 1, damping: 0.42, brightnessAdd: -0.04, pickNoise: 0.3, thump: 0.2, gainMul: 1, fadeOut: 0.2 },
  pick: { decayMul: 0.94, damping: 0.3, brightnessAdd: 0.14, pickNoise: 1, thump: 0.32, gainMul: 1, fadeOut: 0.2 },
  muted: {
    decayMul: 1,
    damping: 0.9,
    brightnessAdd: -0.24,
    pickNoise: 0.45,
    thump: 0.55,
    fixedDecay: (s) => 0.16 + 0.16 * s,
    gainMul: 0.95,
    fadeOut: 0.05,
  },
  harmonic: { decayMul: 1, damping: 0.2, brightnessAdd: 0.1, pickNoise: 0.15, thump: 0, harmonic: true, gainMul: 0.72, fadeOut: 0.25 },
  slap: {
    decayMul: 1,
    damping: 0.88,
    brightnessAdd: -0.08,
    pickNoise: 1.25,
    thump: 1,
    fixedDecay: (s) => 0.085 + 0.06 * s,
    gainMul: 0.95,
    fadeOut: 0.04,
  },
  chuck: {
    decayMul: 1,
    damping: 0.95,
    brightnessAdd: -0.3,
    pickNoise: 0.8,
    thump: 0.5,
    fixedDecay: (s) => 0.07 + 0.05 * s,
    gainMul: 0.8,
    fadeOut: 0.03,
  },
};

const DEFAULT_ART: GuitarArt = ARTICULATIONS.finger!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function applyBody(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 68, 0.7),
    new Biquad(sr, 'peak', 98, 1.1, 3.6 * body),
    new Biquad(sr, 'peak', 205, 1.6, 2.3 * body),
    new Biquad(sr, 'peak', 430, 2.0, 1.4 * body),
    new Biquad(sr, 'peak', 2550, 1.2, 2.2 * (0.35 + 0.65 * brightness) * body),
    new Biquad(sr, 'highshelf', 4800, 0.7, -3 + 5 * brightness),
    new Biquad(sr, 'lowpass', 7200 + brightness * 7000, 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of filters) x = f.process(x);
    buf[i] = x;
  }
}

function renderGuitar(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const body = clamp01(ctx.p('body', 0.55));
  const brightness = clamp01(ctx.p('brightness', 0.62) + (vel - 0.6) * 0.25 + art.brightnessAdd);
  const sustain = clamp01(ctx.p('sustain', 0.55));
  const pickPosition = 0.08 + clamp01(ctx.p('pickPosition', 0.5)) * 0.36;
  const pickNoiseAmt = clamp01(ctx.p('pickNoise', 0.45));
  const baseDamping = clamp01(ctx.p('damping', 0.42) - (vel - 0.6) * 0.12);

  const f = clamp(ctx.frequency, 30, sr * 0.42);
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.15)) * art.gainMul;
  const centerPan = clamp((ctx.note - 55) / 120, -0.22, 0.22);
  const pitchDecay = clamp(Math.pow(220 / f, 0.28), 0.35, 1.8);

  if (art.harmonic) {
    // 12th-fret natural harmonic: pure octave chiming partials.
    const hf = f * 2;
    const base = (2.3 + 3.4 * sustain) * clamp(Math.pow(261 / hf, 0.25), 0.5, 1.5);
    const modal = new ModalSynth(sr, 0.004);
    const ratios = [1, 2.004, 3.01, 4.02, 5.03];
    const amps = [1, 0.22, 0.085, 0.04, 0.018];
    const decays = [1, 0.62, 0.4, 0.28, 0.2];
    for (let i = 0; i < ratios.length; i++) {
      modal.add(hf * ratios[i]!, amps[i]!, base * decays[i]!, ctx.rng.range(0, TAU));
    }
    const buf = modal.render(ctx.duration);
    applyBody(buf, sr, body * 0.5, 0.75);
    fadeOutTail(buf, sr, 0.3);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
    return;
  }

  const decay = art.fixedDecay
    ? art.fixedDecay(sustain) * clamp(Math.pow(196 / f, 0.15), 0.6, 1.5)
    : (2.4 + 6.4 * sustain) * art.decayMul * pitchDecay;
  const damping = clamp01(art.fixedDecay ? art.damping : baseDamping + art.damping * 0.35);

  const buf = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: ctx.duration,
    decay,
    damping,
    brightness: clamp01(brightness),
    pickPosition,
    excitationGain: 1,
    rng: ctx.rng,
  });

  applyBody(buf, sr, body, brightness);
  fadeOutTail(buf, sr, art.fadeOut);
  ctx.mix(buf, { gain: velGain, pan: centerPan });

  // Plectrum / nail click.
  const clickLevel = pickNoiseAmt * art.pickNoise * (0.04 + 0.16 * Math.pow(vel, 1.2));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.016 * sr));
    const noise = new Noise('white', ctx.rng);
    const bp = new Biquad(sr, 'bandpass', clamp(1500 + brightness * 2800, 700, 6000), 0.9);
    const tau = 0.0009 + 0.0022 * (1 - brightness);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0002));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // Thumb / body thump for percussive articulations.
  const thumpLevel = art.thump * 0.4 * Math.pow(vel, 1.6);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.07 * sr));
    const noise = new Noise('white', ctx.rng);
    const lp = new Biquad(sr, 'lowpass', 420 + body * 380, 1.1);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.02) * (1 - Math.exp(-t / 0.0008));
      ctx.work[i] = lp.process(noise.next() * 0.5 + Math.sin(TAU * 96 * t) * 0.8) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

// Chord strums: each string enters 0.03 beats after the previous one.
function strum(
  notes: Array<number | string>,
  at: number,
  duration: number,
  velocity: number,
  articulation: string,
  spread = 0.035,
): NoteEvent[] {
  return notes.map((note, i) => ({
    note,
    at: at + i * spread,
    duration,
    velocity: velocity + (i % 2 === 0 ? 0.03 : -0.02),
    articulation,
  }));
}

const demoTravis: NoteEvent[] = [
  { note: 'G2', at: 0, duration: 1, velocity: 0.82, articulation: 'finger' },
  { note: 'D3', at: 0.5, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'G3', at: 1, duration: 0.5, velocity: 0.66, articulation: 'finger' },
  { note: 'D4', at: 1.5, duration: 0.5, velocity: 0.7, articulation: 'pick' },
  { note: 'B3', at: 2, duration: 0.5, velocity: 0.64, articulation: 'finger' },
  { note: 'D4', at: 2.5, duration: 0.5, velocity: 0.68, articulation: 'pick' },
  { note: 'G3', at: 3, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'D3', at: 3.5, duration: 0.5, velocity: 0.58, articulation: 'muted' },
  { note: 'C3', at: 4, duration: 1, velocity: 0.8, articulation: 'finger' },
  { note: 'E3', at: 4.5, duration: 0.5, velocity: 0.6, articulation: 'finger' },
  { note: 'G3', at: 5, duration: 0.5, velocity: 0.64, articulation: 'finger' },
  { note: 'C4', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'pick' },
  { note: 'E4', at: 6, duration: 0.5, velocity: 0.74, articulation: 'pick' },
  { note: 'C4', at: 6.5, duration: 0.5, velocity: 0.64, articulation: 'finger' },
  { note: 'G3', at: 7, duration: 0.5, velocity: 0.6, articulation: 'finger' },
  { note: 'E3', at: 7.5, duration: 0.5, velocity: 0.56, articulation: 'muted' },
  { note: 'D2', at: 8, duration: 1, velocity: 0.84, articulation: 'finger' },
  { note: 'A2', at: 8.5, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'D3', at: 9, duration: 0.5, velocity: 0.66, articulation: 'finger' },
  { note: 'F#4', at: 9.5, duration: 0.5, velocity: 0.72, articulation: 'pick' },
  { note: 'A3', at: 10, duration: 0.5, velocity: 0.64, articulation: 'finger' },
  { note: 'F#4', at: 10.5, duration: 0.5, velocity: 0.7, articulation: 'pick' },
  { note: 'D3', at: 11, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'A2', at: 11.5, duration: 0.5, velocity: 0.58, articulation: 'finger' },
  { note: 'G2', at: 12, duration: 0.5, velocity: 0.82, articulation: 'finger' },
  { note: 'G3', at: 12, duration: 0.5, velocity: 0.6, articulation: 'finger' },
  { note: 'B3', at: 12.05, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'D4', at: 12.1, duration: 2, velocity: 0.74, articulation: 'pick' },
  { note: 'G4', at: 12.18, duration: 2, velocity: 0.78, articulation: 'pick' },
  { note: 'B4', at: 12.26, duration: 2, velocity: 0.7, articulation: 'pick' },
  { note: 'G2', at: 14, duration: 1.5, velocity: 0.8, articulation: 'finger' },
  { note: 'D3', at: 14.5, duration: 0.5, velocity: 0.6, articulation: 'finger' },
  { note: 'G3', at: 15, duration: 0.5, velocity: 0.62, articulation: 'finger' },
  { note: 'D4', at: 15.5, duration: 0.5, velocity: 0.68, articulation: 'pick' },
];

const demoStrum: NoteEvent[] = [
  ...strum(['G2', 'D3', 'G3', 'B3', 'D4', 'G4'], 0, 1.5, 0.78, 'pick'),
  { note: 'G2', at: 1.75, duration: 0.25, velocity: 0.62, articulation: 'chuck' },
  ...strum(['E2', 'B2', 'E3', 'G3', 'B3', 'E4'], 2, 1.5, 0.74, 'pick'),
  { note: 'E2', at: 3.75, duration: 0.25, velocity: 0.6, articulation: 'chuck' },
  ...strum(['C3', 'G3', 'C4', 'E4', 'G4', 'C5'], 4, 1.5, 0.76, 'pick'),
  { note: 'C3', at: 5.75, duration: 0.25, velocity: 0.62, articulation: 'chuck' },
  ...strum(['D3', 'A3', 'D4', 'F#4', 'A4', 'D5'], 6, 1.75, 0.8, 'pick'),
  { note: 'D3', at: 6, duration: 1.75, velocity: 0.86, articulation: 'finger' },
  { note: 'D3', at: 7.5, duration: 0.25, velocity: 0.64, articulation: 'chuck' },
  { note: 'D3', at: 7.75, duration: 0.25, velocity: 0.7, articulation: 'chuck' },
  { note: 'G2', at: 8, duration: 2, velocity: 0.84, articulation: 'finger' },
  { note: 'D3', at: 8.05, duration: 2, velocity: 0.68, articulation: 'pick' },
  { note: 'G3', at: 8.1, duration: 2, velocity: 0.7, articulation: 'pick' },
  { note: 'B3', at: 8.15, duration: 2, velocity: 0.72, articulation: 'pick' },
  { note: 'D4', at: 8.2, duration: 2, velocity: 0.74, articulation: 'pick' },
  { note: 'G4', at: 8.25, duration: 2, velocity: 0.8, articulation: 'pick' },
  { note: 'G4', at: 9, duration: 1, velocity: 0.72, articulation: 'harmonic' },
  { note: 'G3', at: 9, duration: 1, velocity: 0.64, articulation: 'harmonic' },
];

export const guitarAcoustic = defineInstrument({
  id: 'guitar-acoustic',
  name: 'Steel-String Acoustic Guitar',
  family: 'plucked',
  description:
    'A warm, lively steel-string acoustic with a spruce top body EQ, pick click, palm mutes, natural harmonics and percussive slaps. Fingerpick, strum or chuck — it responds to every touch.',
  tags: ['acoustic', 'folk', 'singer-songwriter', 'country', 'pop', 'strum', 'fingerstyle'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.62,
      step: 0.01,
      description: 'String and pick brightness — spruce-new (1) to mellower (0)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How long the strings ring before decaying',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Amount of wooden air-body resonance around 100–400 Hz',
    },
    {
      key: 'pickPosition',
      label: 'Pick Position',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Pluck position along the string — near the bridge (1) is thinner and twangier',
    },
    {
      key: 'pickNoise',
      label: 'Pick / Nail Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Attack click from a plectrum or fingernails',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0.42,
      step: 0.01,
      description: 'High-frequency damping in the string',
    },
  ],
  articulations: [
    { id: 'finger', label: 'Fingerstyle', description: 'Warm, round thumb-and-fingers attack' },
    { id: 'pick', label: 'Plectrum', description: 'Bright, snappy pick attack' },
    { id: 'muted', label: 'Palm Mute', description: 'Palm resting on the bridge: short, thumpy and damped' },
    { id: 'harmonic', label: 'Natural Harmonic', description: 'Chiming 12th-fret harmonic, sounds an octave above the written note' },
    { id: 'slap', label: 'Percussive Slap', description: 'Thumb slap on the strings — snappy, percussive body hit' },
    { id: 'chuck', label: 'Chuck', description: 'Muted rhythmic strum/chuck used between chords' },
  ],
  defaultArticulation: 'finger',
  tail: 4.5,
  gain: 0.92,
  demos: [
    { name: 'Travis pick in G', bpm: 92, environment: 'room', events: demoTravis },
    { name: 'Campfire strum', bpm: 104, environment: 'studio', events: demoStrum },
  ],
  render: renderGuitar,
});
