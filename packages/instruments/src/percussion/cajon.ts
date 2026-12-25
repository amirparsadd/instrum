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
 * Cajon — the wooden box drum played from a seated position.
 *
 * Bass is a deep, pitch-swept box thump from the heel, tone is a woody modal
 * mid from the flat of the hand, slap combines palm smack and buzzing snare
 * wires mounted against the tapa, ghost is a fingertip tap and mute is a
 * tight, damped palm "tuk".
 */

type Rng = VoiceContext['rng'];

interface VoiceMeta {
  pan: number;
  gain: number;
}

const VOICES: Record<string, VoiceMeta> = {
  bass: { pan: -0.02, gain: 1 },
  tone: { pan: 0.06, gain: 0.8 },
  slap: { pan: 0.08, gain: 0.9 },
  ghost: { pan: 0.06, gain: 0.46 },
  mute: { pan: 0.02, gain: 0.62 },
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
// Bass — deep box thump from the heel
// ---------------------------------------------------------------------------

function bassLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  body: number,
  handNoise: number,
  rng: Rng,
): Float32Array {
  const tau = 0.08 * decay * (0.86 + 0.26 * body);
  const ring = Math.min(0.68, tau * 5 + 0.1);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 73 * pitch;
  const depth = 0.62;
  const swD = Math.exp(-1 / (0.017 * sr));
  const eD = Math.exp(-1 / (tau * sr));
  const e2D = Math.exp(-1 / (tau * 0.36 * sr));
  const e3D = Math.exp(-1 / (tau * 0.3 * sr));
  const noise = new Noise('white', rng);
  const lp = new Biquad(sr, 'lowpass', clamp(190 + 230 * body + 300 * (vel - 0.5), 100, 1400), 1.0);
  const bp = new Biquad(sr, 'bandpass', clamp((520 + 620 * body) * Math.sqrt(pitch) + 150 * (vel - 0.5), 180, 3000), 0.9);
  const dT = Math.exp(-1 / (0.023 * sr));
  const dK = Math.exp(-1 / (0.006 * sr));
  const thumpAmt = handNoise * (0.5 + 0.36 * vel);
  const knockAmt = handNoise * (0.15 + 0.22 * body) * (0.6 + 0.4 * vel);
  const attN = 18;
  let sw = 1;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  let et = 1;
  let ek = 1;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const wood = Math.sin(ph) * e1 + 0.26 * Math.sin(1.59 * ph) * e2 + 0.08 * Math.sin(2.14 * ph) * e3 + 0.13 * Math.sin(1.72 * ph) * e3;
    const x = noise.next();
    const hand = lp.process(x) * et * thumpAmt + bp.process(x) * ek * knockAmt;
    buf[i] = (Math.tanh(wood * (0.9 + 0.5 * vel) * 1.25) * 0.92 + hand) * (i < attN ? i / attN : 1);
    sw *= swD;
    e1 *= eD;
    e2 *= e2D;
    e3 *= e3D;
    et *= dT;
    ek *= dK;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Tone — woody box mid
// ---------------------------------------------------------------------------

function toneLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  body: number,
  handNoise: number,
  rng: Rng,
): Float32Array {
  const ring = Math.min(0.75, 0.42 + 0.18 * decay);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 178 * pitch;
  const hi = 0.45 + 0.95 * body;
  const modal = new ModalSynth(sr, 0.0008);
  modal.add(f0, 0.6, 0.3 * decay, rng.range(0, TAU));
  modal.add(f0 * 1.63, 0.42 * hi, 0.22 * decay, rng.range(0, TAU));
  modal.add(f0 * 2.49, 0.3 * hi, 0.15 * decay, rng.range(0, TAU));
  modal.add(f0 * 3.44, 0.2 * hi, 0.1 * decay, rng.range(0, TAU));
  modal.add(f0 * 4.62, 0.12 * hi, 0.07 * decay, rng.range(0, TAU));
  // Box air / cavity support.
  modal.add(f0 * 0.55, 0.28 * (0.55 + 0.45 * body), 0.2 * decay, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0008 }), 0.66);

  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((950 + 950 * body) * Math.sqrt(pitch), 300, 5000), 1.0);
  const hp = new Biquad(sr, 'highpass', 2200, 0.7);
  const d1 = Math.exp(-1 / ((0.007 + 0.003 * body) * sr));
  const d2 = Math.exp(-1 / (0.003 * sr));
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  const nGain = handNoise * (0.42 + 0.35 * vel) * (0.7 + 0.5 * body);
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * e1 + hp.process(x) * e2 * (0.2 + 0.4 * body)) * nGain * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.1) * 0.88;
  return buf;
}

// ---------------------------------------------------------------------------
// Slap — palm smack with buzzing snare wires
// ---------------------------------------------------------------------------

function slapLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  snare: number,
  body: number,
  decay: number,
  handNoise: number,
  wireBright: number,
  bright: number,
  rng: Rng,
): Float32Array {
  const ring = Math.min(0.7, 0.28 + 0.14 * decay);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const wb = clamp01(wireBright + (vel - 0.6) * 0.2);
  const f0 = 232 * pitch;
  const t60 = 0.115 * decay;
  const hi = 0.45 + 0.95 * body;
  const modal = new ModalSynth(sr, 0.0005);
  modal.add(f0, 0.54, t60, rng.range(0, TAU));
  modal.add(f0 * 1.67, 0.4 * hi, t60 * 0.72, rng.range(0, TAU));
  modal.add(f0 * 2.61, 0.32 * hi, t60 * 0.5, rng.range(0, TAU));
  modal.add(f0 * 3.48, 0.22 * hi, t60 * 0.36, rng.range(0, TAU));
  modal.add(f0 * 0.4, 0.36, 0.08 * decay, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0005 }), 0.6);

  const noise = new Noise('white', rng);
  // Palm smack.
  const smack = new Biquad(sr, 'bandpass', clamp((1150 + 950 * body) * Math.sqrt(pitch), 300, 5000), 0.9);
  // Snare wires: resonant band + airy high-passed buzz.
  const wireBp = new Biquad(sr, 'bandpass', clamp((1950 + 1700 * wb) * Math.sqrt(pitch), 600, sr * 0.44), 0.8);
  const wireHp = new Biquad(sr, 'highpass', clamp((1350 + 1250 * wb) * Math.sqrt(pitch), 400, sr * 0.44), 0.7);
  const tauS = 0.01;
  const tauW = 0.03 + 0.024 * wb + 0.012 * decay;
  const dS = Math.exp(-1 / (tauS * sr));
  const dW = Math.exp(-1 / (tauW * sr));
  const wireAmt = (0.1 + 0.9 * snare) * (0.8 + 0.35 * handNoise) * (0.62 + 0.45 * vel);
  const smackAmt = (0.35 + 0.5 * handNoise) * (0.65 + 0.45 * vel);
  const buzzInc = (TAU * (124 + 28 * bright)) / sr;
  const attN = Math.max(1, Math.floor(0.0004 * sr));
  let es = 1;
  let ew = 1;
  let buzzPh = 0;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buzzPh += buzzInc;
    const buzz = 0.74 + 0.26 * Math.sin(buzzPh);
    const smk = smack.process(x) * es * smackAmt;
    const wires = (wireBp.process(x) * 0.95 + wireHp.process(x) * (0.34 + 0.32 * wb)) * ew * buzz * wireAmt;
    buf[i]! += (smk + wires) * 0.66 * (i < attN ? i / attN : 1);
    es *= dS;
    ew *= dW;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.12) * 0.9;
  return buf;
}

// ---------------------------------------------------------------------------
// Ghost — soft fingertip tap
// ---------------------------------------------------------------------------

function ghostLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  snare: number,
  body: number,
  decay: number,
  handNoise: number,
  wireBright: number,
  rng: Rng,
): Float32Array {
  const ring = 0.18;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 252 * pitch;
  const modal = new ModalSynth(sr, 0.0008);
  modal.add(f0, 0.5, 0.075 * decay, rng.range(0, TAU));
  modal.add(f0 * 1.68, 0.3 * (0.45 + 0.8 * body), 0.05 * decay, rng.range(0, TAU));
  modal.add(f0 * 0.52, 0.38, 0.055 * decay, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0008 }), 0.6);

  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((1020 + 720 * body) * Math.sqrt(pitch), 350, 5000), 1.0);
  const wire = new Biquad(sr, 'bandpass', clamp((2350 + 1600 * wireBright) * Math.sqrt(pitch), 700, sr * 0.44), 0.9);
  const d1 = Math.exp(-1 / (0.012 * sr));
  const d2 = Math.exp(-1 / (0.017 * sr));
  const attN = Math.max(1, Math.floor(0.0006 * sr));
  const g = 0.35 + 0.4 * handNoise;
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * e1 * 0.8 + wire.process(x) * e2 * (0.12 + 0.65 * snare)) * g * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.1) * 0.88;
  return buf;
}

// ---------------------------------------------------------------------------
// Mute — damped palm "tuk"
// ---------------------------------------------------------------------------

function muteLayer(
  sr: number,
  maxN: number,
  vel: number,
  pitch: number,
  decay: number,
  body: number,
  handNoise: number,
  rng: Rng,
): Float32Array {
  const ring = Math.min(0.24, 0.14 + 0.05 * decay);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 146 * pitch;
  const modal = new ModalSynth(sr, 0.0008);
  modal.add(f0, 0.62, 0.095 * decay, rng.range(0, TAU));
  modal.add(f0 * 1.66, 0.42, 0.065 * decay, rng.range(0, TAU));
  modal.add(f0 * 2.72, 0.24 * (0.5 + 0.8 * body), 0.042 * decay, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0008 }), 0.64);

  const noise = new Noise('white', rng);
  const lp = new Biquad(sr, 'lowpass', clamp(620 + 620 * body, 250, 4000), 1.1);
  const bp = new Biquad(sr, 'bandpass', clamp(1150 * Math.sqrt(pitch), 350, 4000), 1.0);
  const d1 = Math.exp(-1 / (0.011 * sr));
  const d2 = Math.exp(-1 / (0.006 * sr));
  const attN = Math.max(1, Math.floor(0.0006 * sr));
  const g = handNoise * (0.5 + 0.35 * vel) * (0.8 + 0.4 * body);
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (lp.process(x) * e1 * 0.9 + bp.process(x) * e2 * 0.45) * g * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.15) * 0.88;
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function renderCajon(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const voice = VOICES[art] ? art : 'bass';
  const meta = VOICES[voice] ?? DEFAULT_VOICE;

  const pitch = Math.pow(2, (clamp(ctx.p('pitch', 1), 0.6, 1.7) - 1) * 1.2) * ctx.rng.range(.988, 1.012);
  const snare = clamp01(ctx.p('snare', 0.44));
  const body = clamp01(ctx.p('body', 0.39) + (vel - 0.6) * 0.2);
  const decay = Math.pow(2, (clamp(ctx.p('decay', 0.81), 0.4, 1.8) - 1) * 1.4);
  const handNoise = clamp01(ctx.p('handNoise', 0.5));
  const wireBright = clamp01(ctx.p('wireBright', 0.55) + (vel - 0.6) * 0.25);

  const velGain = 0.15 + 0.85 * Math.pow(vel, 1.22);
  const rng = ctx.rng;
  const maxN = ctx.samples;
  let buf: Float32Array;

  switch (voice) {
    case 'tone':
      buf = toneLayer(sr, maxN, vel, pitch, decay, body, handNoise, rng);
      break;
    case 'slap':
      buf = slapLayer(sr, maxN, vel, pitch, snare, body, decay, handNoise, wireBright, body, rng);
      break;
    case 'ghost':
      buf = ghostLayer(sr, maxN, vel, pitch, snare, body, decay, handNoise, wireBright, rng);
      break;
    case 'mute':
      buf = muteLayer(sr, maxN, vel, pitch, decay, body, handNoise, rng);
      break;
    case 'bass':
    default:
      buf = bassLayer(sr, maxN, vel, pitch, decay, body, handNoise, rng);
      break;
  }

  fadeTail(buf, sr, 0.012);
  ctx.mix(buf, { gain: meta.gain * velGain * (0.72 + 0.36 * vel), pan: meta.pan });
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoRumba: NoteEvent[] = [
  // Bar 1 (beats 0-4): rumba clave feel with bass heel, tone and wire slap.
  { note: 60, at: 0, velocity: 0.95, articulation: 'bass' },
  { note: 60, at: 0.5, velocity: 0.66, articulation: 'tone' },
  { note: 60, at: 1, velocity: 0.9, articulation: 'slap', params: { snare: 0.72 } },
  { note: 60, at: 1.25, velocity: 0.45, articulation: 'ghost' },
  { note: 60, at: 1.5, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 1.75, velocity: 0.8, articulation: 'bass' },
  { note: 60, at: 2, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 2.5, velocity: 0.86, articulation: 'slap' },
  { note: 60, at: 2.75, velocity: 0.44, articulation: 'ghost' },
  { note: 60, at: 3, velocity: 0.9, articulation: 'bass' },
  { note: 60, at: 3.5, velocity: 0.66, articulation: 'tone' },
  { note: 60, at: 3.75, velocity: 0.82, articulation: 'slap' },
  // Bar 2 (beats 4-8): adds muted palm-tuk and a busier slap/ghost pattern.
  { note: 60, at: 4, velocity: 0.95, articulation: 'bass' },
  { note: 60, at: 4.5, velocity: 0.66, articulation: 'tone' },
  { note: 60, at: 5, velocity: 0.9, articulation: 'slap', params: { snare: 0.72 } },
  { note: 60, at: 5.25, velocity: 0.55, articulation: 'mute' },
  { note: 60, at: 5.5, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 5.75, velocity: 0.82, articulation: 'bass' },
  { note: 60, at: 6, velocity: 0.68, articulation: 'tone' },
  { note: 60, at: 6.5, velocity: 0.88, articulation: 'slap', params: { wireBright: 0.8 } },
  { note: 60, at: 6.75, velocity: 0.46, articulation: 'ghost' },
  { note: 60, at: 7, velocity: 0.92, articulation: 'bass' },
  { note: 60, at: 7.25, velocity: 0.64, articulation: 'tone' },
  { note: 60, at: 7.5, velocity: 0.92, articulation: 'slap' },
];

const demoPop: NoteEvent[] = [
  // Bar 1 (beats 0-4): acoustic pop pattern — bass, tone answers, backbeat slaps.
  { note: 60, at: 0, velocity: 0.92, articulation: 'bass', params: { body: 0.65 } },
  { note: 60, at: 0.5, velocity: 0.62, articulation: 'tone' },
  { note: 60, at: 1, velocity: 0.88, articulation: 'slap' },
  { note: 60, at: 1.5, velocity: 0.42, articulation: 'ghost' },
  { note: 60, at: 1.75, velocity: 0.78, articulation: 'bass' },
  { note: 60, at: 2, velocity: 0.64, articulation: 'tone' },
  { note: 60, at: 2.5, velocity: 0.86, articulation: 'slap' },
  { note: 60, at: 3, velocity: 0.9, articulation: 'bass' },
  { note: 60, at: 3.25, velocity: 0.44, articulation: 'ghost' },
  { note: 60, at: 3.5, velocity: 0.62, articulation: 'tone' },
  { note: 60, at: 3.75, velocity: 0.84, articulation: 'slap' },
  // Bar 2 (beats 4-8): driving second bar with a muted pickup into the final slap.
  { note: 60, at: 4, velocity: 0.94, articulation: 'bass' },
  { note: 60, at: 4.5, velocity: 0.64, articulation: 'tone' },
  { note: 60, at: 5, velocity: 0.9, articulation: 'slap', params: { snare: 0.8 } },
  { note: 60, at: 5.5, velocity: 0.5, articulation: 'mute', params: { handNoise: 0.8 } },
  { note: 60, at: 5.75, velocity: 0.8, articulation: 'bass' },
  { note: 60, at: 6, velocity: 0.62, articulation: 'tone' },
  { note: 60, at: 6.5, velocity: 0.88, articulation: 'slap' },
  { note: 60, at: 7, velocity: 0.92, articulation: 'bass' },
  { note: 60, at: 7.25, velocity: 0.42, articulation: 'ghost' },
  { note: 60, at: 7.5, velocity: 0.92, articulation: 'slap', params: { wireBright: 0.8 } },
];

export const cajon = defineInstrument({
  id: 'cajon',
  name: 'Cajon',
  family: 'percussion',
  description:
    'A wooden box drum played from the seat: deep heel bass thumps, woody palm tones, wire-buzzing slaps, soft finger ghosts and damped palm mutes — a full acoustic drum kit in a box for flamenco, rumba and pop.',
  tags: ['acoustic', 'wooden', 'box-drum', 'flamenco', 'rumba', 'pop'],
  params: [
    {
      key: 'pitch',
      label: 'Box Pitch',
      min: 0.8,
      max: 1.3,
      default: 1.12,
      step: 0.01,
      description: 'Tuning of the box cavity — larger, lower pitched (0.8) to small and tight (1.3)',
    },
    {
      key: 'snare',
      label: 'Snare Wires',
      min: 0,
      max: 1,
      default: 0.34,
      step: 0.01,
      description: 'Amount of buzzing snare wires against the tapa in slaps and ghosts',
    },
    {
      key: 'body',
      label: 'Box Body / Tone',
      min: 0,
      max: 1,
      default: 0.39,
      step: 0.01,
      description: 'Woody resonance and mid-range presence of the box',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0.4,
      max: 1.6,
      default: 0.69,
      step: 0.01,
      description: 'How long bass thumps, tones and wire buzz ring',
    },
    {
      key: 'handNoise',
      label: 'Hand Noise',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Amount of palm and finger slap noise on the front plate',
    },
    {
      key: 'wireBright',
      label: 'Wire Brightness',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'High-frequency sizzle of the snare wires — dark and sandy (0) to bright and hissy (1)',
    },
  ],
  articulations: [
    { id: 'bass', label: 'Bass', description: 'Deep heel thump into the box: low, round and punchy' },
    { id: 'tone', label: 'Tone', description: 'Woody mid stroke with the flat of the hand, resonant and pitched' },
    { id: 'slap', label: 'Slap', description: 'Loose finger slap with buzzing snare wires and palm smack' },
    { id: 'ghost', label: 'Ghost', description: 'Soft fingertip tap for subtle ghost-note patterns' },
    { id: 'mute', label: 'Mute', description: 'Tight, damped palm "tuk" with almost no sustain' },
  ],
  defaultArticulation: 'bass',
  tail: 1.2,
  gain: 0.92,
  demos: [
    { name: 'Rumba cajon', bpm: 112, environment: 'room', events: demoRumba },
    { name: 'Acoustic pop', bpm: 112, environment: 'studio', events: demoPop },
  ],
  render: renderCajon,
});
