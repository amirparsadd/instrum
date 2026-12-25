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
 * Djembe.
 *
 * A West African goblet drum played entirely by hand. The bass is a pitch-
 * swept membrane fundamental with a low hand thump, the tone is a bank of
 * inharmonic head modes plus palm noise, the slap is a bright crack of high
 * skin modes and band-passed noise, the flam stacks a soft grace tone under a
 * slap, and the muted stroke is a damped, closed "tup".
 */

type Rng = VoiceContext['rng'];

interface VoiceMeta {
  pan: number;
  gain: number;
}

const VOICES: Record<string, VoiceMeta> = {
  bass: { pan: -0.02, gain: 1 },
  tone: { pan: 0.06, gain: 0.86 },
  slap: { pan: 0.12, gain: 0.9 },
  flam: { pan: 0.08, gain: 0.95 },
  muted: { pan: 0.04, gain: 0.62 },
};

const DEFAULT_VOICE: VoiceMeta = VOICES.bass!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function addInto(dst: Float32Array, src: Float32Array, gain: number, offset = 0): void {
  const n = Math.min(src.length, dst.length - offset);
  for (let i = 0; i < n; i++) dst[offset + i]! += src[i]! * gain;
}

// ---------------------------------------------------------------------------
// Bass — deep resonant boom
// ---------------------------------------------------------------------------

function bassLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  resonance: number,
  handNoise: number,
  skinBright: number,
  rng: Rng,
): Float32Array {
  const tau = 0.19 * decay * (0.82 + 0.34 * resonance);
  const ring = Math.min(1.55, tau * 5 + 0.1);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 69 * pitch;
  const depth = (.48 + .32 * vel) * rng.range(.87, 1.12);
  const swD = Math.exp(-1 / (0.034 * sr));
  const eD = Math.exp(-1 / (tau * sr));
  const e2D = Math.exp(-1 / ((tau * 0.35 + 0.015) * sr));
  const e3D = Math.exp(-1 / ((tau * 0.2 + 0.01) * sr));
  const attN = Math.floor((0.0015 + 0.001 * (1 - vel)) * sr);
  const noise = new Noise('white', rng);
  const lp = new Biquad(sr, 'lowpass', clamp(360 * pitch, 120, 1400), 1.0);
  const bp = new Biquad(sr, 'bandpass', clamp((520 + 500 * skinBright) * pitch, 200, 3000), 0.9);
  const thumpD = Math.exp(-1 / (0.022 * sr));
  const tickD = Math.exp(-1 / ((0.008 + 0.006 * skinBright) * sr));
  const thumpAmt = handNoise * (0.42 + 0.34 * vel);
  const tickAmt = handNoise * (0.1 + 0.16 * skinBright) * (0.5 + 0.5 * vel);
  let sw = 1;
  let e = 1;
  let e2 = 1;
  let e3 = 1;
  let th = 1;
  let tk = 1;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const body =
      Math.sin(ph) * e +
      0.26 * Math.sin(1.59 * ph) * e2 +
      0.08 * Math.sin(2.14 * ph) * e3 +
      0.2 * resonance * Math.sin(ph * 1.593) * e3;
    const x = noise.next();
    const hand = lp.process(x) * th * thumpAmt + bp.process(x) * tk * tickAmt;
    buf[i] = (Math.tanh(body * 1.2) * 0.9 + hand) * (i < attN ? i / attN : 1);
    sw *= swD;
    e *= eD;
    e2 *= e2D;
    e3 *= e3D;
    th *= thumpD;
    tk *= tickD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Tone — open ringing mid stroke
// ---------------------------------------------------------------------------

function toneLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  resonance: number,
  brightness: number,
  handNoise: number,
  rng: Rng,
): Float32Array {
  const baseT60 = (0.4 + 0.38 * resonance) * decay;
  const ring = Math.min(1.6, baseT60 * 1.5 + 0.06);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 256 * pitch;
  const b = brightness;

  // Inharmonic skin modes; higher modes fade quicker and follow skinBright.
  const modal = new ModalSynth(sr, 0.0012);
  const ratios = [1, 1.59, 2.14, 2.65, 3.17, 3.83, 4.5];
  const amps = [
    0.78,
    0.3 + 0.26 * b,
    0.18 + 0.22 * b,
    0.11 + 0.18 * b,
    0.07 + 0.13 * b,
    0.04 + 0.1 * b,
    0.02 + 0.07 * b,
  ];
  for (let i = 0; i < ratios.length; i++) {
    modal.add(
      f0 * ratios[i]! * (1 + rng.range(-0.006, 0.006)),
      amps[i]!,
      baseT60 / (1 + 0.55 * i),
      rng.range(0, TAU),
    );
  }
  // Goblet body / thumb pop underneath the head.
  modal.add(f0 * 0.56, 0.16 * (0.5 + 0.5 * resonance), baseT60 * 0.3, rng.range(0, TAU));
  const bank = modal.render(ring, { attack: 0.0012 });
  addInto(buf, bank, 0.72);

  // Palm / finger transient.
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((700 + 1500 * b) * Math.sqrt(pitch), 250, 5000), 1.0);
  const hp = new Biquad(sr, 'highpass', 1800, 0.7);
  const tauN = 0.011 + 0.008 * b;
  const dN = Math.exp(-1 / (tauN * sr));
  const dH = Math.exp(-1 / (tauN * 0.45 * sr));
  const attN = Math.max(1, Math.floor(0.0007 * sr));
  const nGain = handNoise * (0.4 + 0.42 * vel) * (0.7 + 0.6 * b);
  let en = 1;
  let eh = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * en + hp.process(x) * eh * (0.25 + 0.5 * b)) * nGain * (i < attN ? i / attN : 1);
    en *= dN;
    eh *= dH;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Slap — sharp bright crack
// ---------------------------------------------------------------------------

function slapLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  slapBright: number,
  skinBright: number,
  handNoise: number,
  rng: Rng,
): Float32Array {
  const ring = Math.min(0.42, 0.3 * Math.sqrt(decay));
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const sb = clamp01(slapBright + (vel - 0.6) * 0.3);
  const b = clamp01(skinBright);
  const bp = 0.5 + 0.5 * b;

  // Short, bright skin modes around the "tok" of the slap.
  const f0 = 352 * pitch;
  const modal = new ModalSynth(sr, 0.0006);
  const ratios = [1, 1.51, 2.29, 3.06, 4.14, 5.32];
  const amps = [0.34, 0.32, 0.36 * bp + 0.08, 0.3 * bp + 0.06, 0.26 * bp + 0.04, 0.2 * bp + 0.03];
  for (let i = 0; i < ratios.length; i++) {
    modal.add(f0 * ratios[i]! * (1 + rng.range(-0.01, 0.01)), amps[i]!, (0.19 * decay) / (1 + 0.4 * i), rng.range(0, TAU));
  }
  modal.add(f0 * 0.5, 0.2, 0.014, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0006 }), 0.72);

  // Crack: high-passed and band-passed noise burst.
  const noise = new Noise('white', rng);
  const hp = new Biquad(sr, 'highpass', clamp((1500 + 3000 * sb) * Math.sqrt(pitch), 500, sr * 0.44), 0.75);
  const bpF = new Biquad(sr, 'bandpass', clamp((3000 + 2800 * sb) * Math.sqrt(pitch), 800, sr * 0.44), 0.9);
  const lpF = new Biquad(sr, 'lowpass', clamp((5000 + 6000 * sb) * Math.sqrt(pitch), 1500, sr * 0.44), 0.7);
  const tauCrack = 0.014 + 0.012 * (1 - sb) + 0.006 * decay;
  const dC = Math.exp(-1 / (tauCrack * sr));
  const dC2 = Math.exp(-1 / (tauCrack * 1.8 * sr));
  const attN = Math.max(1, Math.floor(0.0004 * sr));
  const nGain = handNoise * (0.75 + 0.6 * vel) * (0.65 + 0.75 * sb);
  let ec = 1;
  let ec2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    const w = lpF.process(hp.process(x) * 0.72 + bpF.process(x) * 0.55 * (0.5 + 0.5 * sb)) * (ec * 0.72 + ec2 * 0.38);
    buf[i]! += w * nGain * (i < attN ? i / attN : 1);
    ec *= dC;
    ec2 *= dC2;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Muted — damped closed stroke
// ---------------------------------------------------------------------------

function mutedLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  resonance: number,
  handNoise: number,
  skinBright: number,
  rng: Rng,
): Float32Array {
  const ring = Math.min(0.34, 0.2 + 0.07 * decay);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 232 * pitch;
  const modal = new ModalSynth(sr, 0.0012);
  const d = 0.13 * decay;
  modal.add(f0, 0.6, d, rng.range(0, TAU));
  modal.add(f0 * 1.62, 0.34, d * 0.62, rng.range(0, TAU));
  modal.add(f0 * 2.25, 0.2 + 0.14 * skinBright, d * 0.42, rng.range(0, TAU));
  modal.add(f0 * 0.52, 0.3 * (0.6 + 0.4 * resonance), d * 0.7, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0012 }), 0.72);

  // Damped palm "tup": darker noise with very fast decay.
  const noise = new Noise('white', rng);
  const lp = new Biquad(sr, 'lowpass', clamp((700 + 900 * skinBright) * Math.sqrt(pitch), 250, 5000), 1.1);
  const bp = new Biquad(sr, 'bandpass', clamp(420 * pitch, 150, 1500), 1.0);
  const dN = Math.exp(-1 / ((0.009 + 0.004 * skinBright) * sr));
  const dL = Math.exp(-1 / (0.018 * sr));
  const attN = Math.max(1, Math.floor(0.0008 * sr));
  const nGain = handNoise * (0.55 + 0.4 * vel) * (0.8 + 0.5 * skinBright);
  let en = 1;
  let el = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (lp.process(x) * en + bp.process(x) * el * 0.8) * nGain * (i < attN ? i / attN : 1);
    en *= dN;
    el *= dL;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function renderDjembe(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const voice = VOICES[art] ? art : 'bass';
  const meta = VOICES[voice] ?? DEFAULT_VOICE;

  const pitch = clamp(ctx.p('pitch', 1), 0.6, 1.8) * ctx.rng.range(.988, 1.012);
  const skinBright = clamp01(ctx.p('skinBright', 0.5) + (vel - 0.6) * 0.28);
  const slapBright = clamp01(ctx.p('slapBright', 0.6) + (vel - 0.6) * 0.3);
  const decay = Math.pow(2, (clamp(ctx.p('decay', 1), 0.4, 2) - 1) * 1.5);
  const handNoise = clamp01(ctx.p('handNoise', 0.5));
  const resonance = clamp01(ctx.p('resonance', 0.55));

  const velGain = 0.15 + 0.85 * Math.pow(vel, 1.25);
  const rng = ctx.rng;
  const maxN = ctx.samples;
  let buf: Float32Array;

  switch (voice) {
    case 'bass':
      buf = bassLayer(sr, maxN, vel, pitch, decay, resonance, handNoise, skinBright, rng);
      break;
    case 'tone':
      buf = toneLayer(sr, maxN, vel, pitch, decay, resonance, skinBright, handNoise, rng);
      break;
    case 'muted':
      buf = mutedLayer(sr, maxN, vel, pitch, decay, resonance, handNoise, skinBright, rng);
      break;
    case 'flam': {
      // Soft grace tone, then a full slap a hand-width later.
      const off = Math.floor((0.026 + rng.range(-0.002, 0.002)) * sr);
      const grace = toneLayer(
        sr,
        Math.min(maxN, Math.floor(0.4 * sr)),
        vel,
        pitch * 0.97,
        decay * 0.55,
        resonance,
        skinBright * 0.8,
        handNoise,
        rng,
      );
      const slap = slapLayer(sr, maxN, vel, pitch, decay, slapBright, skinBright, handNoise * (0.8 + 0.3 * vel), rng);
      const n = Math.min(maxN, off + Math.max(grace.length, slap.length) + 1);
      buf = new Float32Array(n);
      addInto(buf, grace, 0.52, 0);
      addInto(buf, slap, 1.0, off);
      break;
    }
    case 'slap':
    default:
      buf = slapLayer(sr, maxN, vel, pitch, decay, slapBright, skinBright, handNoise, rng);
      break;
  }

  fadeTail(buf, sr, 0.015);
  ctx.mix(buf, { gain: meta.gain * velGain * (0.74 + 0.32 * vel), pan: meta.pan });
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoPolyrhythm: NoteEvent[] = [
  // Bar 1 (beats 0-4): bass anchors the pulse with tones, slaps and muted answers.
  { note: 60, at: 0, velocity: 0.95, articulation: 'bass' },
  { note: 60, at: 0.5, velocity: 0.72, articulation: 'tone' },
  { note: 60, at: 1, velocity: 0.9, articulation: 'slap' },
  { note: 60, at: 1.25, velocity: 0.5, articulation: 'muted' },
  { note: 60, at: 1.5, velocity: 0.7, articulation: 'tone' },
  { note: 60, at: 1.75, velocity: 0.82, articulation: 'bass' },
  { note: 60, at: 2, velocity: 0.74, articulation: 'tone' },
  { note: 60, at: 2.5, velocity: 0.86, articulation: 'slap' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'flam' },
  { note: 60, at: 3.25, velocity: 0.66, articulation: 'tone' },
  { note: 60, at: 3.5, velocity: 0.55, articulation: 'muted' },
  { note: 60, at: 3.75, velocity: 0.8, articulation: 'slap' },
  // Bar 2 (beats 4-8): variation with an earlier flam and a rolling 16th run.
  { note: 60, at: 4, velocity: 0.95, articulation: 'bass', params: { decay: 1.15 } },
  { note: 60, at: 4.5, velocity: 0.72, articulation: 'tone' },
  { note: 60, at: 5, velocity: 0.9, articulation: 'slap', params: { slapBright: 0.8 } },
  { note: 60, at: 5.25, velocity: 0.8, articulation: 'bass' },
  { note: 60, at: 5.5, velocity: 0.7, articulation: 'tone' },
  { note: 60, at: 5.75, velocity: 0.5, articulation: 'muted' },
  { note: 60, at: 6, velocity: 0.9, articulation: 'flam' },
  { note: 60, at: 6.5, velocity: 0.74, articulation: 'tone' },
  { note: 60, at: 6.75, velocity: 0.84, articulation: 'slap' },
  { note: 60, at: 7, velocity: 0.92, articulation: 'bass' },
  { note: 60, at: 7.25, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 7.5, velocity: 0.95, articulation: 'flam', params: { slapBright: 0.9 } },
];

const demoCallAnswer: NoteEvent[] = [
  // Bar 1 (beats 0-4): sparse call phrase.
  { note: 60, at: 0, velocity: 0.94, articulation: 'bass' },
  { note: 60, at: 0.5, velocity: 0.7, articulation: 'tone' },
  { note: 60, at: 0.75, velocity: 0.85, articulation: 'slap' },
  { note: 60, at: 1, velocity: 0.68, articulation: 'tone', params: { skinBright: 0.3 } },
  { note: 60, at: 1.5, velocity: 0.48, articulation: 'muted', params: { handNoise: 0.85 } },
  { note: 60, at: 2, velocity: 0.93, articulation: 'bass' },
  { note: 60, at: 2.5, velocity: 0.72, articulation: 'tone' },
  { note: 60, at: 2.75, velocity: 0.86, articulation: 'slap' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'flam' },
  { note: 60, at: 3.5, velocity: 0.52, articulation: 'muted' },
  // Bar 2 (beats 4-8): busier answer phrase ending on a flam -> slap cadence.
  { note: 60, at: 4, velocity: 0.88, articulation: 'slap' },
  { note: 60, at: 4.5, velocity: 0.72, articulation: 'tone' },
  { note: 60, at: 4.75, velocity: 0.82, articulation: 'bass' },
  { note: 60, at: 5, velocity: 0.7, articulation: 'tone' },
  { note: 60, at: 5.25, velocity: 0.85, articulation: 'slap' },
  { note: 60, at: 5.5, velocity: 0.5, articulation: 'muted' },
  { note: 60, at: 6, velocity: 0.92, articulation: 'flam' },
  { note: 60, at: 6.25, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 6.5, velocity: 0.86, articulation: 'slap' },
  { note: 60, at: 6.75, velocity: 0.84, articulation: 'bass' },
  { note: 60, at: 7, velocity: 0.72, articulation: 'tone', params: { resonance: 0.8 } },
  { note: 60, at: 7.25, velocity: 0.9, articulation: 'flam' },
  { note: 60, at: 7.5, velocity: 0.95, articulation: 'slap', params: { slapBright: 0.95 } },
];

export const djembe = defineInstrument({
  id: 'djembe',
  name: 'Djembe',
  family: 'percussion',
  description:
    'A hand-carved West African goblet drum: resonant bass booms, singing open tones, cracking slaps, two-hand flams and damped muted strokes — all built from swept head modes, skin resonances and hand noise.',
  tags: ['acoustic', 'african', 'hand-drum', 'world', 'percussion', 'ensemble'],
  params: [
    {
      key: 'pitch',
      label: 'Drum Pitch / Size',
      min: 0.8,
      max: 1.3,
      default: 1.0,
      step: 0.01,
      description: 'Overall head tuning and drum size — lower is a bigger, deeper djembe',
    },
    {
      key: 'skinBright',
      label: 'Skin Brightness',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Energy in the upper skin modes; sharpens tones and the ring of slaps',
    },
    {
      key: 'slapBright',
      label: 'Slap Crack',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Brightness and intensity of the slap and flam noise crack',
    },
    {
      key: 'decay',
      label: 'Ring',
      min: 0.5,
      max: 1.6,
      default: 1.0,
      step: 0.01,
      description: 'How long bass booms and open tones ring after the hand lifts',
    },
    {
      key: 'handNoise',
      label: 'Hand Noise',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Amount of skin thump and finger noise in the attack',
    },
    {
      key: 'resonance',
      label: 'Goblet Resonance',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Air-cavity body resonance that gives the drum its woody bloom',
    },
  ],
  articulations: [
    { id: 'bass', label: 'Bass', description: 'Deep resonant boom from a flat, centred palm strike' },
    { id: 'tone', label: 'Tone', description: 'Open, ringing mid stroke from fingers on the drum head edge' },
    { id: 'slap', label: 'Slap', description: 'Sharp, bright crack of loose fingers whipping the head' },
    { id: 'flam', label: 'Flam', description: 'Soft grace tone followed instantly by a full slap' },
    { id: 'muted', label: 'Muted', description: 'Damped, closed "tup" with the hand resting on the skin' },
  ],
  defaultArticulation: 'bass',
  tail: 1.6,
  gain: 0.93,
  demos: [
    { name: 'Djembe polyrhythm', bpm: 108, environment: 'outdoor', events: demoPolyrhythm },
    { name: 'Call & response', bpm: 112, environment: 'room', events: demoCallAnswer },
  ],
  render: renderDjembe,
});
