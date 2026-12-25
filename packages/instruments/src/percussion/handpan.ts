import { impact } from './impact';
import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Handpan (hang).
 *
 * Hammered steel tongues around a central "ding": a warm fundamental with
 * octave, fifth and upper partials, each partial paired with a slightly
 * detuned partner for the gentle, meditative beating of two neighbouring
 * tongues. A soft hand-slap attack replaces a hard mallet; five techniques
 * cover the centre ding, lower tone fields, metallic edge stroke, hand damping
 * and a pressed downward pitch bend applied by resampling the ringing buffer.
 */

interface HandpanArt {
  /** Added to the effective brightness. */
  brightAdd: number;
  /** Multiplies the octave / fifth / upper partials. */
  upperMul: number;
  /** Multiplies the long sustain. */
  decayMul: number;
  /** Fixed short T60 (seconds) for damped notes. */
  mutedSeconds?: number;
  /** Multiplies the soft hand slap / thump. */
  slapMul: number;
  /** Metallic edge click layer (edge stroke). */
  edgeClick: number;
  /** Downward pitch press amount (0 = none, 1 = full ~1 semitone drop). */
  bend: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, HandpanArt> = {
  ding: {
    brightAdd: 0,
    upperMul: 1,
    decayMul: 1,
    slapMul: 1,
    edgeClick: 0,
    bend: 0,
    attackExtra: 0,
    toneMul: 1,
    gainMul: 1,
    fadeOut: 0.35,
  },
  tone: {
    brightAdd: -0.24,
    upperMul: 0.48,
    decayMul: 1.06,
    slapMul: 0.62,
    edgeClick: 0,
    bend: 0,
    attackExtra: 0.0025,
    toneMul: 0.58,
    gainMul: 0.97,
    fadeOut: 0.4,
  },
  edge: {
    brightAdd: 0.3,
    upperMul: 1.7,
    decayMul: 0.78,
    slapMul: 1.1,
    edgeClick: 1,
    bend: 0,
    attackExtra: 0,
    toneMul: 1.32,
    gainMul: 0.95,
    fadeOut: 0.25,
  },
  muted: {
    brightAdd: -0.1,
    upperMul: 0.5,
    decayMul: 1,
    mutedSeconds: 0.25,
    slapMul: 1.2,
    edgeClick: 0,
    bend: 0,
    attackExtra: 0.0008,
    toneMul: 0.8,
    gainMul: 0.94,
    fadeOut: 0.04,
  },
  bend: {
    brightAdd: -0.04,
    upperMul: 0.85,
    decayMul: 1.02,
    slapMul: 0.9,
    edgeClick: 0,
    bend: 1,
    attackExtra: 0,
    toneMul: 0.95,
    gainMul: 1,
    fadeOut: 0.35,
  },
};

const DEFAULT_ART: HandpanArt = ARTICULATIONS.ding!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Mix a mono buffer with a cross-fed early-reflection pair for stereo width. */
function mixWide(ctx: VoiceContext, buf: Float32Array, gain: number, width: number): void {
  const sr = ctx.sampleRate;
  const w = clamp01(width);
  const L = ctx.out.left;
  const R = ctx.out.right;
  const n = Math.min(buf.length, L.length);
  if (w <= 0.001) {
    for (let i = 0; i < n; i++) {
      const v = buf[i]! * gain;
      L[i]! += v;
      R[i]! += v;
    }
    return;
  }
  const dL = Math.floor((0.004 + 0.003 * w) * sr);
  const dR = dL + Math.floor((0.003 + 0.005 * w) * sr);
  const wet = 0.52 * w;
  const dry = 1 - 0.07 * w;
  for (let i = 0; i < n; i++) {
    const v = buf[i]! * gain;
    L[i]! += v * dry + (i >= dR ? buf[i - dR]! * gain * wet : 0);
    R[i]! += v * dry + (i >= dL ? buf[i - dL]! * gain * wet : 0);
  }
}

function renderHandpan(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.34));
  const sustain = clamp01(ctx.p('sustain', 0.39));
  const beating = clamp01(ctx.p('beating', 0.45));
  const overtone = clamp01(ctx.p('overtone', 0.5));
  const slap = clamp01(ctx.p('slap', 0.45));
  const width = clamp01(ctx.p('width', 0.5));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 40, sr * 0.4);
  const effBright = clamp01(brightness * 0.74 + (vel - 0.55) * 0.5 + art.brightAdd + 0.04);
  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.2)) * art.gainMul;

  // Low dings ring longest; upper tone fields are a little shorter.
  const baseT60 = clamp(5.9 * Math.pow(2, -(note - 60) / 28), 2.2, 8.0);
  const mutedFactor = clamp(Math.pow(2, -(note - 60) / 36), 0.72, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * sustain)
      : baseT60 * (0.5 + 0.78 * sustain) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.32 + 0.2, 11);
  if (ringSeconds <= 0.002) return;

  // Handpan partials: fundamental, octave, fifth+ (≈3×), double octave, and
  // two faint upper tongue modes.
  const ratios = [1, 2.0, 3.0, 4.02, 5.04, 6.1];
  const baseAmps = [1, 0.42, 0.3, 0.15, 0.08, 0.045];
  const upperShape = (0.24 + 1.1 * overtone) * art.upperMul * (1 - 0.14 * overtone);
  const decaySlope = 0.12 + 0.12 * (1 - effBright) + (art.mutedSeconds !== undefined ? 0.6 : 0);

  interface ModeDef {
    freq: number;
    amp: number;
    t60: number;
    phase: number;
  }
  const contact = impact(ctx, f0, effBright, 1.25);
  const modes: ModeDef[] = [];
  let ampSum = 0;
  for (let j = 0; j < ratios.length; j++) {
    const r = ratios[j]!;
    const freq = f0 * r;
    if (freq > sr * 0.46) continue;
    const hardShape = j === 1 ? 0.55 + 0.5 * effBright : 0.2 + 1.15 * effBright;
    const amp = contact.weight(freq) * baseAmps[j]! * (j === 0 ? 1 : upperShape * hardShape);
    if (amp < 1e-4) continue;
    const d = Math.max(0.03, t60 / (1 + decaySlope * (r - 1) * 0.55));
    const phase = ctx.rng.range(-0.4, 0.4);
    // Second tongue of the pair: beats slowly against the first.
    const sideAmp = amp * 0.36;
    const beatHz = beating * (1.1 + 0.75 * j);
    ampSum += amp + sideAmp;
    modes.push({ freq, amp, t60: d, phase });
    if (beatHz > 0.0005) {
      modes.push({ freq: freq + beatHz, amp: sideAmp, t60: d * 0.96, phase: ctx.rng.range(-0.4, 0.4) + 1.3 });
    } else {
      // No beating: add the partner in phase as a static level boost.
      modes[modes.length - 1]!.amp += sideAmp;
      modes[modes.length - 1]!.phase = phase;
      ampSum -= sideAmp;
    }
  }
  if (ampSum <= 0 || modes.length === 0) return;
  const norm = 1 / ampSum;

  const attack = clamp(0.002 + (1 - vel) * 0.0024 + art.attackExtra, 0.0014, 0.02);
  const modal = new ModalSynth(sr, attack);
  for (const md of modes) modal.add(md.freq, md.amp * norm, md.t60, md.phase);
  let buf = modal.render(ringSeconds, { attack });

  const hp = new Biquad(sr, 'highpass', 45, 0.7);
  const pk = new Biquad(sr, 'peak', clamp(f0, 55, sr * 0.4), 1.1, 1.4 + 2.2 * (1 - effBright * 0.5));
  const lpCut = clamp((900 + 6200 * effBright + f0 * 2.4) * art.toneMul, 600, sr * 0.45);
  const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
  for (let i = 0; i < buf.length; i++) {
    let x = hp.process(buf[i]!);
    x = pk.process(x);
    buf[i] = lp.process(x);
  }

  // Pressed bend: resample with a gradually slowing read rate, so the pitch
  // glides down by up to about a semitone after the strike and stays there.
  if (art.bend > 0.001) {
    const src = buf;
    const dropped = new Float32Array(src.length);
    const depth = art.bend * (0.05 + 0.03 * clamp01(brightness * 0.5 + 0.5));
    const start = 0.09 * sr;
    const end = 0.62 * sr;
    let pos = 0;
    for (let i = 0; i < src.length; i++) {
      const j = Math.floor(pos);
      if (j + 1 >= src.length) break;
      const frac = pos - j;
      dropped[i] = src[j]! * (1 - frac) + src[j + 1]! * frac;
      const press = smoothstep(start, end, i);
      pos += 1 - depth * press;
    }
    buf = dropped;
  }

  fadeTail(buf, sr, art.fadeOut);
  mixWide(ctx, buf, velGain, width);

  // Soft hand slap: low body thump plus a short skin/slap noise band.
  const slapLevel = slap * (0.28 + 0.72 * Math.pow(vel, 1.2)) * art.slapMul;
  const slapLen = Math.min(ctx.samples, Math.floor(0.07 * sr));
  if (slapLevel > 0.002 && slapLen > 8) {
    const noise = new Noise('white', ctx.rng.fork());
    const bpLow = new Biquad(sr, 'bandpass', clamp(160 + f0 * 0.5, 120, 460), 0.85);
    const bpMid = new Biquad(sr, 'bandpass', clamp(640 + 560 * effBright, 450, 1800), 1.0);
    const thumpF = clamp(108 + f0 * 0.36, 95, 250);
    const slapBuf = new Float32Array(slapLen);
    for (let i = 0; i < slapLen; i++) {
      const t = i / sr;
      const n = noise.next();
      const thump = Math.sin(TAU * thumpF * t) * Math.exp(-t / (0.026 + 0.008 * slap)) * 0.9;
      const low = bpLow.process(n) * Math.exp(-t / (0.022 + 0.008 * slap)) * 1.5;
      const mid = bpMid.process(n) * Math.exp(-t / 0.01) * (0.35 + 0.6 * effBright);
      slapBuf[i] = (thump + low + mid) * (1 - Math.exp(-t / 0.0009));
    }
    ctx.mix(slapBuf, { gain: slapLevel * 1.25 });
  }

  // Edge stroke: brighter metallic tick.
  if (art.edgeClick > 0.001) {
    const edgeLen = Math.min(ctx.samples, Math.floor(0.04 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2400 + 1600 * effBright + f0 * 1.8, 1800, 8500), 1.3);
    const edge = new Float32Array(edgeLen);
    for (let i = 0; i < edgeLen; i++) {
      const t = i / sr;
      const tick = Math.sin(TAU * clamp(f0 * 7.9, 900, 10000) * t) * Math.exp(-t / 0.009) * 0.35;
      edge[i] = (bp.process(noise.next()) * Math.exp(-t / 0.007) + tick) * (1 - Math.exp(-t / 0.0003));
    }
    ctx.mix(edge, { gain: art.edgeClick * (0.35 + 0.65 * vel) * 0.75 });
  }
}

const demoDing: NoteEvent[] = [
  // D-minor handpan phrase: long ringing dings, soft tone fields, an edge
  // stroke, a damped note and a pressed bend at the end of the phrase.
  { note: 'D3', at: 0, duration: 2, velocity: 0.7, pan: -0.1 },
  { note: 'A3', at: 0.5, duration: 1.5, velocity: 0.62, articulation: 'tone', pan: 0.15 },
  { note: 'D4', at: 1, duration: 1, velocity: 0.66 },
  { note: 'F4', at: 1.5, duration: 1, velocity: 0.7 },
  { note: 'E4', at: 2, duration: 1, velocity: 0.62, articulation: 'tone', pan: 0.15 },
  { note: 'D4', at: 2.5, duration: 1, velocity: 0.6, articulation: 'edge', pan: -0.15 },
  { note: 'A3', at: 3, duration: 1, velocity: 0.58, articulation: 'muted' },
  { note: 'G3', at: 4, duration: 2, velocity: 0.68, pan: -0.1 },
  { note: 'D4', at: 4.5, duration: 1, velocity: 0.64 },
  { note: 'G4', at: 5, duration: 1, velocity: 0.68 },
  { note: 'F4', at: 6, duration: 1, velocity: 0.64, articulation: 'tone', pan: 0.15 },
  { note: 'C4', at: 6.5, duration: 1, velocity: 0.64, articulation: 'bend' },
  { note: 'D3', at: 8, duration: 3, velocity: 0.72, pan: -0.1 },
  { note: 'A3', at: 8.5, duration: 1.5, velocity: 0.6, articulation: 'tone', pan: 0.15 },
  { note: 'D4', at: 9, duration: 1, velocity: 0.64 },
  { note: 'F4', at: 9.5, duration: 1, velocity: 0.68 },
  { note: 'A4', at: 10, duration: 1, velocity: 0.72 },
  { note: 'G4', at: 11, duration: 1, velocity: 0.62, articulation: 'edge', pan: -0.15 },
  { note: 'D4', at: 11.5, duration: 0.5, velocity: 0.58, articulation: 'muted' },
  { note: 'D3', at: 12, duration: 3, velocity: 0.7, params: { sustain: 0.7 } },
];

const demoEdge: NoteEvent[] = [
  // Slower musing with pressed bends on F4 and C4 and a resonant A3/E4 answer.
  { note: 'D3', at: 0, duration: 2, velocity: 0.68, pan: -0.08 },
  { note: 'A4', at: 0.75, duration: 1, velocity: 0.64, articulation: 'edge', pan: 0.2 },
  { note: 'F4', at: 1.5, duration: 0.5, velocity: 0.68, articulation: 'bend' },
  { note: 'E4', at: 2.25, duration: 1, velocity: 0.62, articulation: 'tone', pan: 0.14 },
  { note: 'D4', at: 3, duration: 1, velocity: 0.64 },
  { note: 'C4', at: 4, duration: 1.5, velocity: 0.66, articulation: 'bend', params: { brightness: 0.65 } },
  { note: 'G3', at: 4.5, duration: 2, velocity: 0.66, pan: -0.1 },
  { note: 'D4', at: 5.25, duration: 1, velocity: 0.62 },
  { note: 'A3', at: 6, duration: 2, velocity: 0.68, pan: -0.08 },
  { note: 'A4', at: 6, duration: 1, velocity: 0.7, articulation: 'edge', pan: 0.2 },
  { note: 'F4', at: 6.75, duration: 0.4, velocity: 0.6, articulation: 'muted' },
  { note: 'G3', at: 8, duration: 2, velocity: 0.66, pan: -0.1 },
  { note: 'D4', at: 9, duration: 1, velocity: 0.64 },
  { note: 'G4', at: 10, duration: 1, velocity: 0.66, articulation: 'tone', pan: 0.15 },
  { note: 'A4', at: 11, duration: 1, velocity: 0.68, articulation: 'edge', pan: 0.2 },
  { note: 'D3', at: 12, duration: 3, velocity: 0.72, pan: -0.05 },
  { note: 'A3', at: 12.05, duration: 3, velocity: 0.62, pan: 0.1 },
  { note: 'D4', at: 12.1, duration: 3, velocity: 0.64, articulation: 'tone', pan: 0.18 },
];

export const handpan = defineInstrument({
  id: 'handpan',
  name: 'Handpan',
  family: 'percussion',
  description:
    'Meditative handpan of hammered steel tongues: a warm ringing ding with octave, fifth and upper partials, each paired with a slightly detuned tongue for slow gentle beating, and a soft hand-slap attack. Five techniques — ding, tone field, metallic edge, muted and a pressed pitch bend.',
  tags: ['acoustic', 'metallic', 'meditative', 'ambient', 'warm', 'melodic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.23,
      step: 0.01,
      description: 'Attack hardness and energy in the upper steel-tongue partials',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.08,
      step: 0.01,
      description: 'How long the tongues ring after the strike',
    },
    {
      key: 'beating',
      label: 'Beating',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Detuning between paired tongues — from still to slow, liquid beating',
    },
    {
      key: 'overtone',
      label: 'Octave & Fifth',
      min: 0,
      max: 1,
      default: 0.89,
      step: 0.01,
      description: 'Strength of the octave, fifth and upper partials around the fundamental',
    },
    {
      key: 'slap',
      label: 'Hand Slap',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Soft low hand thump and skin noise on the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread from cross-fed early reflections around the shell',
    },
  ],
  articulations: [
    { id: 'ding', label: 'Ding', description: 'Centre note: clear fundamental with octave and fifth, ringing long' },
    { id: 'tone', label: 'Tone Field', description: 'Lower ring tongue: rounder, darker, fundamental-heavy' },
    { id: 'edge', label: 'Edge Strike', description: 'Metallic edge hit: brighter partials, sharper tick and shorter ring' },
    { id: 'muted', label: 'Muted', description: 'Hand pressed flat right after the strike: short soft thud' },
    { id: 'bend', label: 'Pressed Bend', description: 'Strike then press the tongue: the pitch glides gently down about a semitone' },
  ],
  defaultArticulation: 'ding',
  tail: 7,
  gain: 0.92,
  demos: [
    { name: 'Ding in D minor', bpm: 72, environment: 'ethereal', events: demoDing },
    { name: 'Edge of morning', bpm: 66, environment: 'hall', events: demoEdge },
  ],
  render: renderHandpan,
});
