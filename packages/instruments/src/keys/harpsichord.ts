import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Harpsichord.
 *
 * Every note is a Karplus–Strong metal string plucked by a quill: a crisp,
 * bright excitation near the nut, a wooden soundboard EQ and a short jack/quill
 * click. Articulations switch choirs (8', 4', plenum), nasal lute-stop leather
 * and the buzzy buff-stop.
 */

interface HarpArt {
  /** Multiplies the base T60. */
  decayMul: number;
  /** Added to string damping. */
  dampingAdd: number;
  /** Added to pluck brightness. */
  brightAdd: number;
  /** Scales the quill/jack click. */
  quillMul: number;
  /** Scales the buzz amount (global buzz variable × this). */
  buzzMul: number;
  /** Extra 4-foot (octave) choir gain. */
  fourFootGain: number;
  /** Second 8' choir gain (coupling; scaled by stereo width). */
  eightFoot2Gain: number;
  /** Nasal leather-lute colour. */
  nasal: boolean;
  /** Overrides the decay rate after key release (1/s). */
  releaseRate: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, HarpArt> = {
  natural: {
    decayMul: 1,
    dampingAdd: 0,
    brightAdd: 0,
    quillMul: 1,
    buzzMul: 0.35,
    fourFootGain: 0,
    eightFoot2Gain: 1,
    nasal: false,
    releaseRate: 26,
    gainMul: 1,
  },
  'lute-stop': {
    decayMul: 0.52,
    dampingAdd: 0.2,
    brightAdd: -0.14,
    quillMul: 0.85,
    buzzMul: 0.2,
    fourFootGain: 0,
    eightFoot2Gain: 0.6,
    nasal: true,
    releaseRate: 36,
    gainMul: 1.2,
  },
  '4-foot': {
    decayMul: 0.88,
    dampingAdd: -0.05,
    brightAdd: 0.1,
    quillMul: 1.15,
    buzzMul: 0.3,
    fourFootGain: 0.68,
    eightFoot2Gain: 0.7,
    nasal: false,
    releaseRate: 28,
    gainMul: 0.9,
  },
  'buff-stop': {
    decayMul: 0.4,
    dampingAdd: 0.32,
    brightAdd: -0.16,
    quillMul: 1.35,
    buzzMul: 1.05,
    fourFootGain: 0,
    eightFoot2Gain: 0,
    nasal: true,
    releaseRate: 44,
    gainMul: 1.02,
  },
  plenum: {
    decayMul: 1.06,
    dampingAdd: 0,
    brightAdd: 0.08,
    quillMul: 1.25,
    buzzMul: 0.35,
    fourFootGain: 0.54,
    eightFoot2Gain: 1.25,
    nasal: false,
    releaseRate: 24,
    gainMul: 1.05,
  },
};

const DEFAULT_ART: HarpArt = ARTICULATIONS.natural!;

/** Shape one plucked string buffer: release damping, buzz, soundboard EQ, tail fade. */
function shapeString(
  buf: Float32Array,
  sr: number,
  gate: number,
  f0: number,
  bright: number,
  body: number,
  buzzAmt: number,
  nasal: boolean,
  releaseRate: number,
  fadeSeconds: number,
): void {
  const n = buf.length;

  // Key release: the jack's felt damper stops the string.
  const gateSample = Math.min(n, Math.max(0, Math.floor(gate * sr)));
  if (gateSample < n) {
    const relMult = Math.exp(-releaseRate / sr);
    let rel = 1;
    for (let i = gateSample; i < n; i++) {
      rel *= relMult;
      buf[i]! *= rel;
    }
  }

  // Buff-stop / buzz: ragged half-frequency amplitude modulation + soft clipping.
  if (buzzAmt > 0.004) {
    const rate = clamp(f0 * 0.5, 28, 1400);
    const w = (TAU * rate) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let s = 0;
    let c = 1;
    const depth = clamp01(buzzAmt);
    const drive = 1 + 2.3 * depth;
    const invTanh = 1 / Math.tanh(drive);
    for (let i = 0; i < n; i++) {
      const x = buf[i]!;
      const mod = x * (1 - 0.72 * depth + 0.72 * depth * s);
      buf[i] = Math.tanh(mod * drive) * invTanh * (1 + 0.12 * depth);
      const ns = s * cw + c * sw;
      c = c * cw - s * sw;
      s = ns;
    }
  }

  // Wooden soundboard / case colour.
  const filters: Biquad[] = [
    new Biquad(sr, 'highpass', nasal ? 165 : 68, 0.72),
    new Biquad(sr, 'lowshelf', 170, 0.7, -4 + 9 * body),
    new Biquad(sr, 'peak', 270, 1.25, 3.8 * body),
    new Biquad(sr, 'peak', 560, 1.7, 3.2 * body),
    new Biquad(sr, 'peak', 1500, 1.1, (0.5 + 2.4 * bright) * (0.5 + 0.5 * body)),
    new Biquad(sr, 'peak', 2850, 1.45, 1.5 + 4.8 * bright),
    new Biquad(sr, 'highshelf', 5800, 0.7, -3 + 6 * bright),
    new Biquad(sr, 'lowpass', clamp(5200 + 9500 * bright, 2400, sr * 0.45), 0.62),
  ];
  if (nasal) {
    filters.push(new Biquad(sr, 'peak', 880, 2.2, 7));
    filters.push(new Biquad(sr, 'peak', 1950, 2.0, 4.5));
    filters.push(new Biquad(sr, 'highshelf', 4200, 0.7, -6));
  }
  for (let i = 0; i < n; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x;
  }

  // Fade the end so nothing clicks when the buffer is truncated.
  const fade = Math.min(n, Math.floor(fadeSeconds * sr));
  for (let i = 0; i < fade; i++) {
    buf[n - fade + i]! *= 1 - (i + 1) / (fade + 1);
  }
}

function pluckLayer(
  ctx: VoiceContext,
  freq: number,
  t60: number,
  damping: number,
  brightness: number,
  pickPos: number,
): Float32Array {
  const sr = ctx.sampleRate;
  const ring = clamp(t60 * 1.12, 0.12, 4.2);
  const dur = Math.min(ctx.duration, ctx.gate + ring + 0.08);
  return karplusStrong({
    sampleRate: sr,
    frequency: clamp(freq, 24, sr * 0.45),
    duration: Math.max(0.05, dur),
    decay: clamp(t60, 0.05, 9),
    damping,
    brightness,
    pickPosition: pickPos,
    excitationGain: 1,
    rng: ctx.rng,
  });
}

function renderHarpsichord(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.62));
  const decayP = clamp01(ctx.p('decay', 0.5));
  const quill = clamp01(ctx.p('quill', 0.45));
  const buzzP = clamp01(ctx.p('buzz', 0.3));
  const body = clamp01(ctx.p('body', 0.55));
  const width = clamp01(ctx.p('width', 0.5));

  const f = clamp(ctx.frequency, 30, sr * 0.42);
  const bright = clamp01(brightness + (vel - 0.55) * 0.22 + art.brightAdd);
  const pitchFactor = clamp(Math.pow(220 / f, 0.3), 0.42, 1.75);
  const t60Base = Math.max(0.08, (1.3 + 3.3 * decayP) * pitchFactor * art.decayMul);
  const damping = clamp01(0.34 - 0.2 * bright + art.dampingAdd - (vel - 0.55) * 0.1);
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.12)) * art.gainMul;
  const centerPan = clamp((ctx.note - 58) / 100, -0.2, 0.2);
  const buzzAmt = clamp01(buzzP * art.buzzMul);
  const pickPos = 0.085 + 0.05 * (1 - bright);
  const fadeSec = 0.2;

  // Main 8' choir.
  {
    const buf = pluckLayer(ctx, f, t60Base, damping, bright, pickPos);
    shapeString(buf, sr, ctx.gate, f, bright, body, buzzAmt, art.nasal, art.releaseRate, fadeSec);
    ctx.mix(buf, { gain: velGain * 0.62, pan: centerPan - 0.25 * width, length: buf.length });
  }

  // Second 8' choir, slightly sharp and spread to the right (gives width & beating).
  if (width > 0.03 && art.eightFoot2Gain > 0.01 && f * 1.01 < sr * 0.44) {
    const cents = 2 + 4.5 * width;
    const f2 = f * Math.pow(2, cents / 1200);
    const buf = pluckLayer(ctx, f2, t60Base * 0.95, damping + 0.02, bright * 0.96, pickPos + 0.015);
    shapeString(buf, sr, ctx.gate, f2, bright, body * 0.9, buzzAmt * 0.7, art.nasal, art.releaseRate, fadeSec);
    const g = 0.38 * width * art.eightFoot2Gain;
    ctx.mix(buf, { gain: velGain * g * 0.62, pan: clamp(centerPan + 0.6 * width, -1, 1), length: buf.length });
  }

  // 4' choir (octave doubling).
  if (art.fourFootGain > 0.01 && f * 2 < sr * 0.42) {
    const f4 = f * 2 * Math.pow(2, 1.5 / 1200);
    const buf = pluckLayer(ctx, f4, t60Base * 0.74, damping + 0.04, clamp01(bright + 0.04), pickPos * 0.9);
    shapeString(buf, sr, ctx.gate, f4, bright, body * 0.85, buzzAmt * 0.8, art.nasal, art.releaseRate, fadeSec);
    const g = art.fourFootGain * (0.42 + 0.5 * bright);
    ctx.mix(buf, { gain: velGain * g * 0.62, pan: clamp(centerPan - 0.65 * width, -1, 1), length: buf.length });
  }

  // Quill pluck + jack thunk.
  const clickLevel = quill * art.quillMul * (0.06 + 0.3 * Math.pow(vel, 1.3));
  if (clickLevel > 0.0015) {
    const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const hp = new Biquad(sr, 'highpass', clamp(1700 + 1400 * bright, 800, 7000), 0.8);
    const bp = new Biquad(sr, 'bandpass', clamp(3200 + 2400 * bright, 1200, 8000), 1.15);
    const thunkLp = new Biquad(sr, 'lowpass', 420, 0.9);
    const work = ctx.work;
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const n = noise.next();
      const quillEnv = Math.exp(-t / 0.0022) * (1 - Math.exp(-t / 0.00025));
      const thunkEnv = Math.exp(-t / 0.011) * (1 - Math.exp(-t / 0.0008));
      work[i] = hp.process(bp.process(n)) * quillEnv * 0.9 + thunkLp.process(n) * thunkEnv * 0.6;
    }
    ctx.mix(work, { gain: clickLevel, pan: centerPan, length: clickLen });
  }
}

const demoInvention: NoteEvent[] = [
  // 4-bar baroque invention in D minor: Dm | F | Gm | A7 → Dm
  // Bar 1 — D minor
  { note: 'D3', at: 0, duration: 3.7, velocity: 0.56, articulation: 'natural' },
  { note: 'A4', at: 0, duration: 0.9, velocity: 0.7, articulation: 'natural' },
  { note: 'D5', at: 1, duration: 0.9, velocity: 0.72, articulation: 'natural' },
  { note: 'F5', at: 2, duration: 0.9, velocity: 0.78, articulation: 'natural' },
  { note: 'E5', at: 3, duration: 0.9, velocity: 0.68, articulation: 'natural' },
  // Bar 2 — F major with lute-stop echo
  { note: 'F3', at: 4, duration: 3.7, velocity: 0.56, articulation: 'natural' },
  { note: 'A4', at: 4, duration: 0.9, velocity: 0.7, articulation: 'lute-stop' },
  { note: 'C5', at: 5, duration: 0.9, velocity: 0.68, articulation: 'lute-stop' },
  { note: 'D5', at: 6, duration: 0.9, velocity: 0.74, articulation: '4-foot' },
  { note: 'E5', at: 7, duration: 0.9, velocity: 0.7, articulation: 'natural' },
  // Bar 3 — G minor with buff-stop
  { note: 'G3', at: 8, duration: 3.7, velocity: 0.58, articulation: 'natural' },
  { note: 'Bb4', at: 8, duration: 0.9, velocity: 0.72, articulation: 'natural' },
  { note: 'D5', at: 9, duration: 0.9, velocity: 0.74, articulation: '4-foot' },
  { note: 'C5', at: 10, duration: 0.45, velocity: 0.72, articulation: 'buff-stop' },
  { note: 'Bb4', at: 10.5, duration: 0.45, velocity: 0.68, articulation: 'buff-stop' },
  // Bar 4 — A7 cadence into a full plenum D
  { note: 'A3', at: 12, duration: 3.5, velocity: 0.58, articulation: 'natural' },
  { note: 'C#5', at: 12, duration: 0.9, velocity: 0.74, articulation: 'buff-stop' },
  { note: 'E5', at: 13, duration: 0.9, velocity: 0.72, articulation: 'natural' },
  { note: 'C#5', at: 14, duration: 0.9, velocity: 0.7, articulation: 'natural' },
  { note: 'D5', at: 15, duration: 1.7, velocity: 0.84, articulation: 'plenum' },
];

export const harpsichord = defineInstrument({
  id: 'harpsichord',
  name: 'Harpsichord',
  family: 'keys',
  description:
    'A bright, crisp baroque harpsichord: quill-plucked metal strings over a wooden soundboard, with a sharp pluck transient, clear chime at the attack and a crisp jack release. Switch choirs between 8′, 4′, lute-stop, buff-stop and full plenum.',
  tags: ['baroque', 'acoustic', 'plucked', 'polyphonic', 'classical', 'solo'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.97,
      step: 0.01,
      description: 'Quill hardness and upper-partial sparkle of the strings',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 0.94,
      step: 0.01,
      description: 'How long the strings ring — dry and clipped (0) to resonant and long (1)',
    },
    {
      key: 'quill',
      label: 'Quill Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Pluck click of the quill and the wooden jack thunk',
    },
    {
      key: 'buzz',
      label: 'Buzz',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Ragged buzz and growl; full buzz turns the buff-stop into a buzzing jangle',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.94,
      step: 0.01,
      description: 'Amount of wooden soundboard colour and warmth',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Spread between the paired 8′ choirs and the 4′ octave choir',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural 8′', description: 'Single 8′ choir: bright, crisp and even baroque pluck' },
    { id: 'lute-stop', label: 'Lute Stop', description: 'Leather pads near the nut: nasal, muted and soft-spoken' },
    { id: '4-foot', label: '4′ Octave', description: 'Adds the octave choir for a thinner, sparkling bright register' },
    { id: 'buff-stop', label: 'Buff Stop', description: 'Felt pads damp the strings into a short, buzzy percussive thunk' },
    { id: 'plenum', label: 'Plenum', description: 'Full 8′ + 4′ coupled choirs at full volume: rich and brilliant' },
  ],
  defaultArticulation: 'natural',
  tail: 4.2,
  gain: 0.92,
  demos: [{ name: 'Invention in D minor', bpm: 96, environment: 'chamber', events: demoInvention }],
  render: renderHarpsichord,
});
