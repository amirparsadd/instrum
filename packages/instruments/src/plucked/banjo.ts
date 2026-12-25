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
} from '@instrum-music/core';

/**
 * Five-string banjo.
 *
 * A tight, bright Karplus–Strong string with a built-in bridge-ward pluck,
 * voiced through a resonator-pot EQ (270 Hz cavity, nasal 1.2 kHz honk, 2.4 kHz
 * and 4.2 kHz head shimmer). On top sits an inharmonic modal "head ring" that
 * gives the pot its metallic zing. Clawhammer, Scruggs-style pick, muted,
 * harmonic and snappy pull-off articulations.
 */

interface BanjoArt {
  kind: 'string' | 'harmonic';
  excAdd: number;
  brightAdd: number;
  noiseMul: number;
  /** Extra high snap click (pull-off / bridge snap). */
  snap: number;
  /** Body thump level. */
  thump: number;
  /** Head-ring amount multiplier. */
  headMul: number;
  /** Head-ring decay multiplier. */
  headDecayMul: number;
  decayMul: number;
  gainMul: number;
  fadeOut: number;
  /** Fixed T60 (seconds) for muted / snap sounds. */
  fixedDecay?: (decay: number) => number;
}

const ARTICULATIONS: Record<string, BanjoArt> = {
  clawhammer: {
    kind: 'string',
    excAdd: -0.15,
    brightAdd: -0.12,
    noiseMul: 0.55,
    snap: 0.1,
    thump: 0.42,
    headMul: 0.7,
    headDecayMul: 0.9,
    decayMul: 1.14,
    gainMul: 1.0,
    fadeOut: 0.24,
  },
  pick: {
    kind: 'string',
    excAdd: 0.06,
    brightAdd: 0.06,
    noiseMul: 1.2,
    snap: 0.35,
    thump: 0,
    headMul: 1.0,
    headDecayMul: 1.0,
    decayMul: 0.96,
    gainMul: 0.94,
    fadeOut: 0.22,
  },
  muted: {
    kind: 'string',
    excAdd: -0.2,
    brightAdd: -0.2,
    noiseMul: 0.6,
    snap: 0,
    thump: 0.7,
    headMul: 0.3,
    headDecayMul: 0.5,
    decayMul: 1,
    gainMul: 0.88,
    fadeOut: 0.05,
    fixedDecay: (s) => 0.11 + 0.08 * s,
  },
  harmonic: {
    kind: 'harmonic',
    excAdd: 0,
    brightAdd: 0,
    noiseMul: 0.2,
    snap: 0,
    thump: 0,
    headMul: 0.6,
    headDecayMul: 1.0,
    decayMul: 1,
    gainMul: 0.84,
    fadeOut: 0.3,
  },
  snap: {
    kind: 'string',
    excAdd: 0.3,
    brightAdd: 0.24,
    noiseMul: 1.5,
    snap: 1.0,
    thump: 0.05,
    headMul: 2.0,
    headDecayMul: 1.15,
    decayMul: 1,
    gainMul: 0.88,
    fadeOut: 0.08,
    fixedDecay: (s) => 0.15 + 0.14 * s,
  },
};

const DEFAULT_ART: BanjoArt = ARTICULATIONS.pick!;

/** Inharmonic pot/head modes [Hz, relative amp, relative decay]. */
const HEAD_MODES: Array<[number, number, number]> = [
  [847, 0.55, 1.0],
  [1283, 0.6, 0.85],
  [1931, 0.66, 0.68],
  [2687, 0.56, 0.54],
  [3607, 0.42, 0.43],
  [4729, 0.3, 0.34],
];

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

/** Resonator-pot and banjo-head EQ, in place. */
function shapeBanjo(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 165, 0.7),
    new Biquad(sr, 'peak', 270, 1.4, 1.0 + 4.2 * body),
    new Biquad(sr, 'peak', 620, 1.8, 1.0 + 3.6 * body),
    new Biquad(sr, 'peak', 1180, 2.2, 1.6 + 4.8 * brightness),
    new Biquad(sr, 'peak', 2400, 1.4, 1.2 + 4.6 * brightness),
    new Biquad(sr, 'peak', 4200, 1.6, 0.6 + 4.2 * brightness),
    new Biquad(sr, 'highshelf', 5200, 0.7, -3.5 + 7.5 * brightness),
    new Biquad(sr, 'lowpass', clamp(4300 + 6500 * brightness, 2800, 14000), 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x * 0.5;
  }
}

function renderBanjo(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.49));
  const decayParam = clamp01(ctx.p('decay', 0.29));
  const pickNoise = clamp01(ctx.p('pickNoise', 0.5));
  const metallic = clamp01(ctx.p('metallic', 0.55));
  const body = clamp01(ctx.p('body', 0.5));

  const f = clamp(ctx.frequency, 90, sr * 0.42);
  const velGain = (0.22 + 0.78 * Math.pow(vel, 1.15)) * art.gainMul;
  const bright = clamp01(brightness + (vel - 0.6) * 0.3 + art.brightAdd);
  const centerPan = clamp((ctx.note - 62) / 140, -0.16, 0.16);

  if (art.kind === 'harmonic') {
    // Chiming natural harmonic an octave above the written note.
    const hf = clamp(f * 2, 180, sr * 0.4);
    const base = (0.75 + 1.25 * decayParam) * clamp(Math.pow(500 / hf, 0.25), 0.55, 1.35);
    const ratios = [1, 2.005, 3.011, 4.02, 5.032, 6.047];
    const amps = [1, 0.3, 0.13, 0.06, 0.03, 0.012];
    const decays = [1, 0.65, 0.45, 0.33, 0.25, 0.2];
    const modal = new ModalSynth(sr, 0.0018);
    for (let i = 0; i < ratios.length; i++) {
      modal.add(hf * ratios[i]!, amps[i]!, base * decays[i]!, ctx.rng.range(0, TAU));
    }
    const buf = modal.render(ctx.duration);
    shapeBanjo(buf, sr, body * 0.55, Math.max(0.6, bright));
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
  } else {
    const choked = art.fixedDecay !== undefined;
    const pitchDecay = clamp(Math.pow(392 / f, 0.35), 0.48, 1.45);
    const decay = choked
      ? art.fixedDecay!(decayParam) * clamp(Math.pow(392 / f, 0.2), 0.6, 1.4)
      : (0.6 + 1.7 * decayParam) * art.decayMul * pitchDecay;
    const ksDamping = choked ? 0.88 : clamp01(0.22 + 0.25 * (1 - bright) - (vel - 0.6) * 0.1);
    const pickPos = clamp(0.13 + 0.07 * (1 - bright) + 0.03 * (vel - 0.6), 0.05, 0.32);
    const excEff = clamp01(brightness * 0.78 + (vel - 0.6) * 0.45 + art.excAdd);
    const cutoff = clamp(620 * Math.pow(2, excEff * 4.0), 160, sr * 0.42);

    const buf = karplusStrong({
      sampleRate: sr,
      frequency: f,
      duration: ctx.duration,
      decay,
      damping: ksDamping,
      pickPosition: pickPos,
      excitation: makeExcitation(sr, f, pickPos, cutoff, ctx.rng),
      excitationGain: 1,
      rng: ctx.rng,
    });
    shapeBanjo(buf, sr, body, bright);
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
  }

  // --- Inharmonic metallic head ring (pot zing). ---
  const headAmt = metallic * art.headMul * (0.42 + 0.5 * vel) * (0.5 + 0.5 * bright);
  if (headAmt > 0.003) {
    const headT60 = (0.22 + 0.55 * decayParam) * art.headDecayMul * (0.75 + 0.5 * bright);
    const modal = new ModalSynth(sr, 0.0015);
    let ampSum = 0;
    const pitchScale = 1 + 0.035 * (bright - 0.65);
    for (const [hz, amp, decayMul] of HEAD_MODES) {
      modal.add(hz * pitchScale, amp, headT60 * decayMul, ctx.rng.range(0, TAU));
      ampSum += amp;
    }
    const head = modal.render(ctx.duration);
    const hp = new Biquad(sr, 'highpass', 520, 0.7);
    const lp = new Biquad(sr, 'lowpass', clamp(7000 + 5000 * bright, 5000, 14000), 0.62);
    const norm = 0.95 / ampSum;
    for (let i = 0; i < head.length; i++) head[i] = lp.process(hp.process(head[i]! * norm));
    fadeOutTail(head, sr, Math.min(0.25, art.fadeOut + 0.05));
    ctx.mix(head, {
      gain: velGain * headAmt,
      pan: clamp(centerPan + (ctx.note % 2 === 0 ? 0.07 : -0.07), -0.3, 0.3),
    });
  }

  // --- Fingernail / plectrum click. ---
  const clickLevel = pickNoise * art.noiseMul * (0.05 + 0.16 * Math.pow(vel, 1.2));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.016 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2300 + bright * 2600, 1200, 8000), 0.85);
    const tau = 0.0007 + 0.0013 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00018));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // --- High snap click for pull-offs / bridge snaps. ---
  const snapLevel = art.snap * 0.13 * Math.pow(vel, 1.3);
  if (snapLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.012 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(3600 + bright * 1800, 2400, 7500), 1.1);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0011) * (1 - Math.exp(-t / 0.00015));
    }
    ctx.mix(ctx.work, { gain: snapLevel, pan: centerPan, length: burstLen });
  }

  // --- Head knock / thump (clawhammer thumb, muted notes). ---
  const thumpLevel = art.thump * 0.34 * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.07 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 460, 1.0);
    const thumpHz = 190 + 80 * body;
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.019) * (1 - Math.exp(-t / 0.0007));
      ctx.work[i] = lp.process(noise.next() * 0.45 + Math.sin(TAU * thumpHz * t) * 0.8) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoRoll: NoteEvent[] = [
  // Scruggs-style forward roll over G–C–D, with clawhammer warmth, mute, snap and harmonic.
  { note: 'G3', at: 0, duration: 0.5, velocity: 0.86, articulation: 'pick' },
  { note: 'D4', at: 0.5, duration: 0.5, velocity: 0.74, articulation: 'pick' },
  { note: 'G4', at: 1, duration: 0.5, velocity: 0.78, articulation: 'pick' },
  { note: 'B4', at: 1.5, duration: 1, velocity: 0.76, articulation: 'clawhammer' },
  { note: 'G3', at: 4, duration: 0.5, velocity: 0.86, articulation: 'pick' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'pick' },
  { note: 'G4', at: 5, duration: 0.5, velocity: 0.78, articulation: 'pick' },
  { note: 'G4', at: 5.5, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'B4', at: 6, duration: 0.5, velocity: 0.76, articulation: 'clawhammer' },
  { note: 'D5', at: 6.5, duration: 0.5, velocity: 0.84, articulation: 'snap', params: { metallic: 0.9 }, pan: 0.15 },
  { note: 'C4', at: 8, duration: 0.5, velocity: 0.84, articulation: 'pick' },
  { note: 'G4', at: 8.5, duration: 0.5, velocity: 0.74, articulation: 'pick' },
  { note: 'C5', at: 9, duration: 0.5, velocity: 0.8, articulation: 'pick' },
  { note: 'E5', at: 9.5, duration: 1, velocity: 0.76, articulation: 'clawhammer' },
  { note: 'G5', at: 10.5, duration: 0.5, velocity: 0.84, articulation: 'snap' },
  { note: 'D4', at: 12, duration: 0.5, velocity: 0.84, articulation: 'pick' },
  { note: 'A4', at: 12.5, duration: 0.5, velocity: 0.74, articulation: 'pick' },
  { note: 'D5', at: 13, duration: 0.5, velocity: 0.78, articulation: 'clawhammer' },
  { note: 'F#5', at: 13.5, duration: 0.5, velocity: 0.8, articulation: 'pick' },
  { note: 'G5', at: 15, duration: 1, velocity: 0.84, articulation: 'harmonic' },
];

const demoClawhammer: NoteEvent[] = [
  // Old-time clawhammer tune in G major (bum-ditty feel) across four bars.
  { note: 'G4', at: 0, duration: 1, velocity: 0.86, articulation: 'clawhammer' },
  { note: 'D4', at: 1, duration: 0.5, velocity: 0.74, articulation: 'clawhammer' },
  { note: 'G4', at: 2, duration: 1, velocity: 0.84, articulation: 'clawhammer' },
  { note: 'G4', at: 3, duration: 0.5, velocity: 0.7, articulation: 'clawhammer' },
  { note: 'B4', at: 4, duration: 0.5, velocity: 0.78, articulation: 'pick' },
  { note: 'D5', at: 4.5, duration: 1, velocity: 0.86, articulation: 'clawhammer' },
  { note: 'D5', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'clawhammer' },
  { note: 'B4', at: 6, duration: 0.5, velocity: 0.76, articulation: 'clawhammer' },
  { note: 'A4', at: 6.5, duration: 0.5, velocity: 0.74, articulation: 'clawhammer' },
  { note: 'G4', at: 7, duration: 1, velocity: 0.82, articulation: 'clawhammer' },
  { note: 'C5', at: 8, duration: 0.5, velocity: 0.84, articulation: 'pick' },
  { note: 'G4', at: 8.5, duration: 0.5, velocity: 0.74, articulation: 'clawhammer' },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.76, articulation: 'clawhammer' },
  { note: 'C5', at: 10, duration: 1, velocity: 0.84, articulation: 'clawhammer' },
  { note: 'D5', at: 11, duration: 0.5, velocity: 0.8, articulation: 'pick' },
  { note: 'G4', at: 12, duration: 1, velocity: 0.86, articulation: 'clawhammer' },
  { note: 'G4', at: 13, duration: 0.25, velocity: 0.66, articulation: 'muted' },
  { note: 'G4', at: 14, duration: 1, velocity: 0.84, articulation: 'clawhammer' },
  { note: 'G4', at: 15, duration: 1, velocity: 0.86, articulation: 'snap', params: { decay: 0.7 } },
];

export const banjo = defineInstrument({
  id: 'banjo',
  name: 'Banjo',
  family: 'plucked',
  description:
    'A snappy five-string banjo with a tight, fast-decaying string, a nasal resonator-pot EQ and an inharmonic metallic head ring that zings on every pluck. Clawhammer warmth, Scruggs-style bright rolls, dead mutes, chiming harmonics and snapping pull-offs — bluegrass in your browser.',
  tags: ['acoustic', 'bluegrass', 'folk', 'bright', 'twang', 'americana'],
  params: [
    {
      key: 'brightness',
      label: 'Head Tension / Brightness',
      min: 0,
      max: 1,
      default: 0.1,
      step: 0.01,
      description: 'Head tightness and pluck brightness — loose and plunky (0) to tight and cutting (1)',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 0.04,
      step: 0.01,
      description: 'How long the string and head ring before fading — short and snappy (0) to lingering (1)',
    },
    {
      key: 'pickNoise',
      label: 'Pick / Nail Noise',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Fingernail click at the attack',
    },
    {
      key: 'metallic',
      label: 'Metallic Head Ring',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Amount of inharmonic pot/head zing and metallic shimmer on the attack',
    },
    {
      key: 'body',
      label: 'Resonator Body',
      min: 0,
      max: 1,
      default: 0.89,
      step: 0.01,
      description: 'Wooden resonator and pot cavity resonance around 270–620 Hz',
    },
  ],
  articulations: [
    { id: 'clawhammer', label: 'Clawhammer', description: 'Warm down-stroke with the back of the fingernail and a little head knock' },
    { id: 'pick', label: 'Scruggs Pick', description: 'Bright, snappy three-finger roll note with a crisp nail click' },
    { id: 'muted', label: 'Muted', description: 'Damped dead note: short, plunky and thumpy' },
    { id: 'harmonic', label: 'Natural Harmonic', description: 'Chiming octave harmonic with a touch of head shimmer' },
    { id: 'snap', label: 'Snap / Pull-off', description: 'Bright, short bridge snap with an extra metallic zing' },
  ],
  defaultArticulation: 'pick',
  tail: 3,
  gain: 0.92,
  demos: [
    { name: 'Bluegrass roll in G', bpm: 116, environment: 'room', events: demoRoll },
    { name: 'Clawhammer tune', bpm: 108, environment: 'room', events: demoClawhammer },
  ],
  render: renderBanjo,
});
