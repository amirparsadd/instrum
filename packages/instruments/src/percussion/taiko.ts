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
 * Taiko — huge Japanese ensemble drums (odaiko / chu-daiko).
 *
 * Don is a massive pitch-swept membrane fundamental with a sub-air mode,
 * stacked shell partials, a wooden stick "bachi" whack and soft saturation.
 * Don-soft is the same drum stroked with restraint, ka is a dry stick click on
 * the rim, rim (fuchi) is a ringing strike on the wooden edge, and flam stacks
 * a lighter grace stroke under a full don.
 */

type Rng = VoiceContext['rng'];

interface VoiceMeta {
  pan: number;
  gain: number;
}

const VOICES: Record<string, VoiceMeta> = {
  don: { pan: 0, gain: 1 },
  'don-soft': { pan: 0, gain: 0.86 },
  ka: { pan: 0.26, gain: 0.56 },
  flam: { pan: 0.02, gain: 1 },
  rim: { pan: -0.24, gain: 0.62 },
};

const DEFAULT_VOICE: VoiceMeta = VOICES.don!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function addInto(dst: Float32Array, src: Float32Array, gain: number, offset = 0): void {
  const n = Math.min(src.length, dst.length - offset);
  for (let i = 0; i < n; i++) dst[offset + i]! += src[i]! * gain;
}

// ---------------------------------------------------------------------------
// Don — big membrane boom + bachi (stick) attack
// ---------------------------------------------------------------------------

interface DonShape {
  f0: number;
  /** Fundamental decay tau in seconds. */
  tau: number;
  /** Pitch-drop depth (starts at f0 * (1 + depth)). */
  depth: number;
  tauPitch: number;
  /** Upper shell partial energy. */
  upper: number;
  /** Sub / air-cavity mode energy. */
  sub: number;
  drive: number;
  attackSec: number;
  stick: number;
  stickBright: number;
}

function donLayer(sr: number, maxN: number, shape: DonShape, rng: Rng): Float32Array {
  const ring = Math.min(2.7, shape.tau * 5 + 0.16);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);

  const swD = Math.exp(-1 / (shape.tauPitch * sr));
  const e1D = Math.exp(-1 / (shape.tau * sr));
  const e2D = Math.exp(-1 / (shape.tau * 0.44 * sr));
  const e3D = Math.exp(-1 / (shape.tau * 0.29 * sr));
  const e4D = Math.exp(-1 / (shape.tau * 0.2 * sr));
  const e5D = Math.exp(-1 / (shape.tau * 0.15 * sr));
  const e6D = Math.exp(-1 / (shape.tau * 0.085 * sr));
  const e0D = Math.exp(-1 / (shape.tau * 1.12 * sr));

  const a2 = 0.3 * shape.upper;
  const a3 = 0.21 * shape.upper;
  const a4 = 0.14 * shape.upper;
  const a5 = 0.088 * shape.upper;
  const a6 = 0.11 * shape.upper;
  const a7 = 0.075 * shape.upper;
  const a0 = 0.24 * shape.sub;
  const drive = shape.drive;
  let sw = 1;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  let e4 = 1;
  let e5 = 1;
  let e6 = 1;
  let e0 = 1;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * shape.f0 * (1 + shape.depth * sw)) / sr;
    const body =
      Math.sin(ph) * e1 +
      a2 * Math.sin(1.58 * ph) * e2 +
      a3 * Math.sin(2.12 * ph) * e3 +
      a4 * Math.sin(2.64 * ph) * e4 +
      a5 * Math.sin(3.2 * ph) * e5 +
      a6 * Math.sin(4.3 * ph) * e6 +
      a7 * Math.sin(5.8 * ph) * e6 +
      a0 * Math.sin(0.5 * ph) * e0;
    buf[i] = Math.tanh(body * drive) * 0.88;
    sw *= swD;
    e1 *= e1D;
    e2 *= e2D;
    e3 *= e3D;
    e4 *= e4D;
    e5 *= e5D;
    e6 *= e6D;
    e0 *= e0D;
  }

  // Bachi / stick attack: woody mid knock, bright tick and a soft low thud.
  if (shape.stick > 0.001) {
    const sb = clamp01(shape.stickBright);
    const noise = new Noise('white', rng);
    const knock = new Biquad(sr, 'bandpass', clamp(820 + 2300 * sb, 300, sr * 0.42), 0.85);
    const tick = new Biquad(sr, 'bandpass', clamp(3100 + 2100 * sb, 900, sr * 0.43), 1.05);
    const thud = new Biquad(sr, 'lowpass', 250 + 280 * sb, 1.0);
    const dK = Math.exp(-1 / ((0.0065 + 0.006 * (1 - sb)) * sr));
    const dT = Math.exp(-1 / (0.0038 * sr));
    const dH = Math.exp(-1 / (0.026 * sr));
    const hn = Math.min(n, Math.ceil(0.18 * sr));
    let ek = 1;
    let et = 1;
    let eh = 1;
    for (let i = 0; i < hn; i++) {
      const x = noise.next();
      const w = knock.process(x) * ek * 0.92 + tick.process(x) * et * (0.35 + 0.4 * sb) + thud.process(x) * eh * 0.8;
      buf[i]! += w * shape.stick;
      ek *= dK;
      et *= dT;
      eh *= dH;
    }
  }

  // Attack ramp (also removes any onset discontinuity from the stick layer).
  const attN = Math.min(n, Math.max(1, Math.floor(shape.attackSec * sr)));
  for (let i = 0; i < attN; i++) buf[i]! *= i / attN;
  return buf;
}

// ---------------------------------------------------------------------------
// Ka — dry stick click on the rim
// ---------------------------------------------------------------------------

function kaLayer(sr: number, maxN: number, pitch: number, bright: number, stick: number, rng: Rng): Float32Array {
  const ring = 0.2;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const base = clamp(740 * pitch, 200, sr * 0.35);
  const modal = new ModalSynth(sr, 0.0004);
  const ratios = [1, 1.63, 2.52, 3.58, 4.85];
  const amps = [0.52, 0.44, 0.34, 0.24, 0.15];
  const t60s = [0.075, 0.058, 0.042, 0.032, 0.024];
  const hi = 0.32 + 0.95 * bright;
  for (let i = 0; i < ratios.length; i++) {
    modal.add(base * ratios[i]! * (1 + rng.range(-0.01, 0.01)), amps[i]! * (i === 0 ? 1 : hi), t60s[i]!, rng.range(0, TAU));
  }
  modal.add(base * 0.33, 0.2, 0.045, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0004 }), 0.72);

  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((2300 + 1500 * bright) * Math.sqrt(pitch), 600, sr * 0.43), 1.0);
  const hp = new Biquad(sr, 'highpass', 3200, 0.7);
  const d1 = Math.exp(-1 / (0.0065 * sr));
  const d2 = Math.exp(-1 / (0.003 * sr));
  const attN = Math.max(1, Math.floor(0.0004 * sr));
  let e1 = 1;
  let e2 = 1;
  const nGain = stick * (0.95 + 0.35 * bright);
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * e1 * 0.9 + hp.process(x) * e2 * 0.4) * nGain * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.3) * 0.86;
  return buf;
}

// ---------------------------------------------------------------------------
// Rim (fuchi) — ringing strike on the wooden rim
// ---------------------------------------------------------------------------

function rimLayer(sr: number, maxN: number, pitch: number, decay: number, bright: number, stick: number, rng: Rng): Float32Array {
  const ring = Math.min(0.85, 0.42 + 0.24 * decay);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const base = clamp(420 * pitch, 150, sr * 0.22);
  const modal = new ModalSynth(sr, 0.0005);
  const ratios = [1, 1.62, 2.65, 4.18, 5.75, 7.7];
  const amps = [0.5, 0.46, 0.42, 0.34, 0.26, 0.17];
  const t60Base = [0.4, 0.34, 0.28, 0.22, 0.17, 0.12];
  const hi = 0.36 + 0.95 * bright;
  const ringScale = 0.55 + 0.45 * decay;
  for (let i = 0; i < ratios.length; i++) {
    const fq = base * ratios[i]! * (1 + rng.range(-0.008, 0.008));
    if (fq > sr * 0.45) break;
    modal.add(fq, amps[i]! * (i === 0 ? 1 : hi), t60Base[i]! * ringScale, rng.range(0, TAU));
  }
  addInto(buf, modal.render(ring, { attack: 0.0005 }), 0.74);

  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((1500 + 1700 * bright) * Math.sqrt(pitch), 500, sr * 0.43), 0.95);
  const hp = new Biquad(sr, 'highpass', 3900, 0.7);
  const d1 = Math.exp(-1 / (0.014 * sr));
  const d2 = Math.exp(-1 / (0.005 * sr));
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  let e1 = 1;
  let e2 = 1;
  const nGain = stick * (1.05 + 0.3 * bright);
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * e1 * 0.95 + hp.process(x) * e2 * 0.45) * nGain * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.25) * 0.87;
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function renderTaiko(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const voice = VOICES[art] ? art : 'don';
  const meta = VOICES[voice] ?? DEFAULT_VOICE;

  const pitch = Math.pow(2, (clamp(ctx.p('pitch', 1), 0.6, 1.6) - 1) * 1.2);
  const decay = Math.pow(2, (clamp(ctx.p('decay', 1.21), 0.4, 2) - 1) * 1.6);
  const skinBright = clamp01(ctx.p('skinBright', 0.66));
  const stickAttack = clamp01(ctx.p('stickAttack', 0.6));
  const resonance = clamp01(ctx.p('resonance', 0.76));
  const dynamics = clamp01(ctx.p('dynamics', 0.5));

  // Velocity interacts with the Dynamics variable: harder hits get brighter, woodier and louder.
  const bright = clamp01(skinBright + (vel - 0.5) * 0.9 * (0.15 + 0.85 * dynamics));
  const stickVel = stickAttack * (0.85 - 0.55 * dynamics + 0.95 * dynamics * vel);
  const velGain = (0.15 + 0.85 * Math.pow(vel, 0.7 + 0.9 * dynamics)) * (0.8 + 0.4 * dynamics);
  // Higher dynamics also let loud hits bloom a little longer.
  const tauDyn = 0.88 + 0.24 * dynamics * vel;
  const rng = ctx.rng;
  const maxN = ctx.samples;

  let buf: Float32Array;
  switch (voice) {
    case 'don-soft': {
      buf = donLayer(
        sr,
        maxN,
        {
          f0: 66 * pitch,
          tau: 0.37 * decay * tauDyn * (0.9 + 0.2 * resonance),
          depth: 0.72,
          tauPitch: 0.05,
          upper: 0.42 * (0.45 + 0.85 * bright),
          sub: 0.7 + 0.45 * resonance,
          drive: 1.15,
          attackSec: 0.0045,
          stick: stickVel * 0.34,
          stickBright: 0.2 + 0.35 * bright,
        },
        rng,
      );
      break;
    }
    case 'flam': {
      const off = Math.floor((0.024 + rng.range(-0.002, 0.002)) * sr);
      const graceShape: DonShape = {
        f0: 62 * pitch,
        tau: 0.2 * decay * tauDyn,
        depth: 0.6,
        tauPitch: 0.03,
        upper: 0.34 * (0.4 + 0.8 * bright),
        sub: 0.6 + 0.35 * resonance,
        drive: 1.05,
        attackSec: 0.0015,
        stick: stickVel * 0.55,
        stickBright: 0.15 + 0.4 * bright,
      };
      const mainShape: DonShape = {
        f0: 68 * pitch,
        tau: 0.43 * decay * tauDyn * (0.9 + 0.22 * resonance),
        depth: 0.95 + 0.15 * vel,
        tauPitch: 0.036,
        upper: 0.85 * (0.42 + 0.95 * bright),
        sub: 0.8 + 0.4 * resonance,
        drive: 1.45 + 0.3 * resonance,
        attackSec: 0.0012,
        stick: stickVel * 1.05,
        stickBright: 0.25 + 0.5 * bright,
      };
      const graceN = Math.min(maxN, off + Math.floor(0.42 * sr));
      const grace = donLayer(sr, graceN, graceShape, rng);
      const main = donLayer(sr, maxN, mainShape, rng);
      const n = Math.min(maxN, Math.max(grace.length, off + main.length));
      buf = new Float32Array(n);
      addInto(buf, grace, 0.58, 0);
      addInto(buf, main, 1.0, off);
      break;
    }
    case 'ka':
      buf = kaLayer(sr, maxN, pitch, bright, stickVel, rng);
      break;
    case 'rim':
      buf = rimLayer(sr, maxN, pitch, decay, bright, stickVel, rng);
      break;
    case 'don':
    default:
      buf = donLayer(
        sr,
        maxN,
        {
          f0: 68 * pitch,
          tau: 0.43 * decay * tauDyn * (0.9 + 0.22 * resonance),
          depth: 0.95 + 0.15 * vel,
          tauPitch: 0.036,
          upper: 0.85 * (0.42 + 0.95 * bright),
          sub: 0.8 + 0.4 * resonance,
          drive: 1.45 + 0.3 * resonance,
          attackSec: 0.0012,
          stick: stickVel,
          stickBright: 0.25 + 0.5 * bright,
        },
        rng,
      );
      break;
  }

  fadeTail(buf, sr, 0.03);
  const panShift = (vel - 0.7) * 0.1 * dynamics;
  const trim = voice === 'flam' ? 0.86 : 1;
  ctx.mix(buf, { gain: meta.gain * trim * velGain * (0.72 + 0.4 * vel), pan: clamp(meta.pan + panShift, -0.6, 0.6) });
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoMatsuri: NoteEvent[] = [
  // Bar 1 (beats 0-4): call-and-response between don, soft don, ka and rim.
  { note: 60, at: 0, velocity: 0.95, articulation: 'don' },
  { note: 60, at: 0.5, velocity: 0.62, articulation: 'ka' },
  { note: 60, at: 1, velocity: 0.72, articulation: 'don-soft' },
  { note: 60, at: 1.5, velocity: 0.6, articulation: 'ka', pan: -0.2 },
  { note: 60, at: 2, velocity: 0.9, articulation: 'don' },
  { note: 60, at: 2.25, velocity: 0.78, articulation: 'don', params: { pitch: 1.06 } },
  { note: 60, at: 2.5, velocity: 0.68, articulation: 'rim' },
  { note: 60, at: 2.75, velocity: 0.6, articulation: 'ka' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'don' },
  { note: 60, at: 3.5, velocity: 0.95, articulation: 'flam' },
  // Bar 2 (beats 4-8): building ensemble figure with flams and a rim answer.
  { note: 60, at: 4, velocity: 0.95, articulation: 'don' },
  { note: 60, at: 4.5, velocity: 0.7, articulation: 'don-soft' },
  { note: 60, at: 4.75, velocity: 0.62, articulation: 'ka' },
  { note: 60, at: 5, velocity: 0.88, articulation: 'don' },
  { note: 60, at: 5.5, velocity: 0.7, articulation: 'rim' },
  { note: 60, at: 5.75, velocity: 0.86, articulation: 'flam' },
  { note: 60, at: 6, velocity: 0.92, articulation: 'don' },
  { note: 60, at: 6.5, velocity: 0.6, articulation: 'ka', pan: 0.2 },
  { note: 60, at: 6.75, velocity: 0.8, articulation: 'don', params: { pitch: 1.08 } },
  { note: 60, at: 7, velocity: 0.95, articulation: 'flam' },
  { note: 60, at: 7.5, velocity: 0.98, articulation: 'don', params: { decay: 1.25 } },
];

const demoOdaiko: NoteEvent[] = [
  // Bar 1 (beats 0-4): slow, thunderous odaiko pulse with rim and ka answers.
  { note: 60, at: 0, velocity: 1.0, articulation: 'don', params: { decay: 1.3, pitch: 0.9 } },
  { note: 60, at: 0.75, velocity: 0.65, articulation: 'don-soft' },
  { note: 60, at: 1, velocity: 0.6, articulation: 'ka' },
  { note: 60, at: 1.5, velocity: 0.92, articulation: 'don' },
  { note: 60, at: 2, velocity: 0.95, articulation: 'flam' },
  { note: 60, at: 2.5, velocity: 0.7, articulation: 'rim' },
  { note: 60, at: 2.75, velocity: 0.86, articulation: 'don' },
  { note: 60, at: 3, velocity: 0.62, articulation: 'ka' },
  { note: 60, at: 3.5, velocity: 0.68, articulation: 'don-soft' },
  // Bar 2 (beats 4-8): flams stack up and the last two dons ring longest.
  { note: 60, at: 4, velocity: 0.97, articulation: 'flam', params: { stickAttack: 0.85 } },
  { note: 60, at: 4.5, velocity: 0.9, articulation: 'don' },
  { note: 60, at: 5, velocity: 0.72, articulation: 'rim' },
  { note: 60, at: 5.25, velocity: 0.6, articulation: 'ka' },
  { note: 60, at: 5.5, velocity: 0.95, articulation: 'don' },
  { note: 60, at: 6, velocity: 0.66, articulation: 'don-soft' },
  { note: 60, at: 6.5, velocity: 0.68, articulation: 'rim', pan: 0.18 },
  { note: 60, at: 6.75, velocity: 0.92, articulation: 'flam' },
  { note: 60, at: 7, velocity: 1.0, articulation: 'don' },
  { note: 60, at: 7.5, velocity: 0.98, articulation: 'flam', params: { decay: 1.4 } },
];

export const taiko = defineInstrument({
  id: 'taiko',
  name: 'Taiko',
  family: 'percussion',
  description:
    'A thunderous Japanese taiko ensemble: the huge pitch-swept don boom with bachi stick crack, a restrained don-soft, dry rim click ka, ringing fuchi rim strikes and two-stick flams that fill the hall with low-end power.',
  tags: ['acoustic', 'japanese', 'ensemble', 'world', 'drum', 'powerful'],
  params: [
    {
      key: 'pitch',
      label: 'Drum Pitch / Size',
      min: 0.7,
      max: 1.4,
      default: 0.85,
      step: 0.01,
      description: 'Fundamental pitch of the drums — low is an enormous odaiko, high a tighter chu-daiko',
    },
    {
      key: 'skinBright',
      label: 'Skin Brightness',
      min: 0,
      max: 1,
      default: 0.91,
      step: 0.01,
      description: 'Energy in the upper shell and skin partials for more snap and presence',
    },
    {
      key: 'decay',
      label: 'Resonance Length',
      min: 0.5,
      max: 1.8,
      default: 1.21,
      step: 0.01,
      description: 'How long the massive boom and rim rings sustain',
    },
    {
      key: 'stickAttack',
      label: 'Stick Attack',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Amount of wooden bachi crack and thump on the impact',
    },
    {
      key: 'resonance',
      label: 'Shell / Air Resonance',
      min: 0,
      max: 1,
      default: 0.86,
      step: 0.01,
      description: 'Sub-air cavity mode and barrel resonance that give the drum its enormity',
    },
    {
      key: 'dynamics',
      label: 'Dynamic Response',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'How strongly hit strength changes brightness, stick crack and level',
    },
  ],
  articulations: [
    { id: 'don', label: 'Don', description: 'Full centre strike: massive pitch-dropping boom with bachi crack' },
    { id: 'don-soft', label: 'Don (Soft)', description: 'Restrained centre stroke — rounder, darker and longer to speak' },
    { id: 'ka', label: 'Ka', description: 'Dry, sharp stick click on the rim edge' },
    { id: 'flam', label: 'Flam', description: 'Two sticks in quick succession: a grace stroke under a full don' },
    { id: 'rim', label: 'Rim (Fuchi)', description: 'Strike on the wooden rim — ringing, woody and pitched high' },
  ],
  defaultArticulation: 'don',
  tail: 2.8,
  gain: 0.94,
  demos: [
    { name: 'Matsuri ensemble', bpm: 96, environment: 'arena', events: demoMatsuri },
    { name: 'Odaiko thunder', bpm: 84, environment: 'hall', events: demoOdaiko },
  ],
  render: renderTaiko,
});
