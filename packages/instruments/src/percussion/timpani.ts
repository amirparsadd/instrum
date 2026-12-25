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
 * Orchestral timpani.
 *
 * The kettle drum is a tensioned membrane: circular-membrane mode ratios
 * (1 : 1.504 : 1.99 : 2.44 : 2.90 : 3.44 : 4.02 : 4.68 : 5.35) are combined
 * with a deep air/body boom, a felt mallet thud and a short downward pitch
 * "bloom" at the strike. Five techniques: natural felt, very soft felt, hard
 * wooden/brass, an undulating 17 Hz roll with a long crescendo, and hand-muted.
 */

interface TimpaniArt {
  /** Added to the effective mallet hardness. */
  brightAdd: number;
  /** Multiplies the upper membrane modes. */
  modeMul: number;
  /** Multiplies the ringing decay. */
  decayMul: number;
  /** Fixed short T60 (seconds) for hand-damped strokes. */
  mutedSeconds?: number;
  /** Multiplies the felt thud / mallet noise. */
  malletMul: number;
  /** Extra bright stick click layer. */
  click: number;
  /** Multiplies the deep boom / body resonance. */
  boomMul: number;
  /** Multiplies the attack pitch glide. */
  glideMul: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  /** Rapid tremolo roll with a swelling envelope. */
  roll: boolean;
  /** Overall level trim. */
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, TimpaniArt> = {
  natural: {
    brightAdd: 0,
    modeMul: 1,
    decayMul: 1,
    malletMul: 1,
    click: 0,
    boomMul: 1,
    glideMul: 1,
    attackExtra: 0,
    toneMul: 1,
    roll: false,
    gainMul: 1,
    fadeOut: 0.4,
  },
  soft: {
    brightAdd: -0.3,
    modeMul: 0.34,
    decayMul: 1.08,
    malletMul: 1.25,
    click: 0,
    boomMul: 1.35,
    glideMul: 0.8,
    attackExtra: 0.0025,
    toneMul: 0.55,
    roll: false,
    gainMul: 0.97,
    fadeOut: 0.45,
  },
  hard: {
    brightAdd: 0.32,
    modeMul: 1.85,
    decayMul: 0.94,
    malletMul: 0.9,
    click: 1,
    boomMul: 0.72,
    glideMul: 1.05,
    attackExtra: 0,
    toneMul: 1.35,
    roll: false,
    gainMul: 1,
    fadeOut: 0.35,
  },
  roll: {
    brightAdd: -0.16,
    modeMul: 0.62,
    decayMul: 1.05,
    malletMul: 1.1,
    click: 0,
    boomMul: 0.85,
    glideMul: 0.5,
    attackExtra: 0.002,
    toneMul: 0.8,
    roll: true,
    gainMul: 0.92,
    fadeOut: 0.35,
  },
  muted: {
    brightAdd: -0.1,
    modeMul: 0.5,
    decayMul: 1,
    mutedSeconds: 0.3,
    malletMul: 1.25,
    click: 0,
    boomMul: 1.1,
    glideMul: 0.7,
    attackExtra: 0.001,
    toneMul: 0.8,
    roll: false,
    gainMul: 0.95,
    fadeOut: 0.04,
  },
};

const DEFAULT_ART: TimpaniArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Mix a mono buffer with a subtle cross-fed early-reflection pair for width. */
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
  const dL = Math.floor((0.005 + 0.003 * w) * sr);
  const dR = dL + Math.floor((0.002 + 0.004 * w) * sr);
  const wet = 0.52 * w;
  const dry = 1 - 0.07 * w;
  for (let i = 0; i < n; i++) {
    const v = buf[i]! * gain;
    L[i]! += v * dry + (i >= dR ? buf[i - dR]! * gain * wet : 0);
    R[i]! += v * dry + (i >= dL ? buf[i - dL]! * gain * wet : 0);
  }
}

function renderTimpani(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const hardness = clamp01(ctx.p('hardness', 0.66));
  const sustain = clamp01(ctx.p('sustain', 0.39));
  const resonance = clamp01(ctx.p('resonance', 0.39));
  const mallet = clamp01(ctx.p('mallet', 0.45));
  const glide = clamp01(ctx.p('glide', 0.35));
  const width = clamp01(ctx.p('width', 0.45));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 28, sr * 0.4);
  const effHard = clamp01(hardness * 0.76 + (vel - 0.55) * 0.5 + art.brightAdd + 0.06);
  const velGain = (0.15 + 0.85 * Math.pow(vel, 1.18)) * art.gainMul;

  // Large low drums ring longest.
  const baseT60 = clamp(3.2 * Math.pow(2, -(note - 43) / 24), 1.3, 5.2);
  const mutedFactor = clamp(Math.pow(2, -(note - 45) / 36), 0.72, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * sustain)
      : baseT60 * (0.45 + 0.85 * sustain) * art.decayMul * (1 + 0.26 * resonance);
  const ringSeconds = Math.min(ctx.duration, t60 * 1.32 + 0.15, 9);
  if (ringSeconds <= 0.004) return;

  // Circular membrane mode series.
  const ratios = [1, 1.504, 1.99, 2.44, 2.9, 3.44, 4.02, 4.68, 5.35];
  const baseAmps = [1, 0.52, 0.34, 0.21, 0.14, 0.095, 0.065, 0.042, 0.026];
  const modalShape = 0.3 + 1.12 * effHard;
  const ringGuard = 1 - 0.16 * resonance;
  const decaySlope = 0.2 + 0.22 * (1 - effHard) + (art.mutedSeconds !== undefined ? 0.5 : 0);

  let ampSum = 0;
  const contact = impact(ctx, f0, effHard, 1.72);
  const modeFreqs: number[] = [];
  const modeAmps: number[] = [];
  const modeDecays: number[] = [];
  for (let m = 0; m < ratios.length; m++) {
    const r = ratios[m]!;
    const freq = f0 * r;
    const amp = baseAmps[m]! * (m === 0 ? 1 : modalShape * art.modeMul) * (m === 0 ? 1 : ringGuard);
    if (freq > sr * 0.46 || amp < 1e-4) {
      modeFreqs.push(0);
      modeAmps.push(0);
      modeDecays.push(0.05);
      continue;
    }
    modeFreqs.push(freq);
    const struck = amp * contact.weight(freq);
    modeAmps.push(struck);
    modeDecays.push(Math.max(0.03, t60 / (1 + decaySlope * (r - 1) * 0.6)));
    ampSum += struck;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;
  const phases = ratios.map(() => ctx.rng.range(-0.4, 0.4));

  const attack = clamp(
    (art.roll ? 0.012 : 0.0026) + (1 - vel) * 0.0025 + art.attackExtra + (art.mutedSeconds !== undefined ? -0.0008 : 0),
    0.0012,
    0.03,
  );
  const modal = new ModalSynth(sr, attack);
  for (let m = 0; m < ratios.length; m++) {
    const freq = modeFreqs[m]!;
    if (freq <= 0) continue;
    modal.add(freq, modeAmps[m]! * norm, modeDecays[m]!, phases[m]!);
  }
  let buf = modal.render(ringSeconds, { attack });

  // Tone shaping: remove rumble, lift the principal tone and add body.
  const hp = new Biquad(sr, 'highpass', 32, 0.7);
  const pk = new Biquad(sr, 'peak', clamp(f0, 45, sr * 0.4), 1.4, 1.5 + 4.5 * resonance);
  const ls = new Biquad(sr, 'lowshelf', 150, 0.7, 1 + 4.5 * resonance);
  const lpCut = clamp((500 + 2800 * effHard + f0 * 6) * art.toneMul, 300, sr * 0.45);
  const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
  for (let i = 0; i < buf.length; i++) {
    let x = hp.process(buf[i]!);
    x = pk.process(x);
    x = ls.process(x);
    buf[i] = lp.process(x);
  }

  // Attack pitch bloom: read the modal buffer slightly faster at first so the
  // head starts sharp and settles onto the tuned pitch within ~150 ms.
  const glideAmt = (art.roll ? 0 : glide * art.glideMul * 0.11);
  if (glideAmt > 0.0015) {
    const src = buf;
    const warped = new Float32Array(src.length);
    const tau = 0.07;
    let pos = 0;
    for (let i = 0; i < src.length; i++) {
      const t = i / sr;
      const j = Math.floor(pos);
      if (j + 1 >= src.length) break;
      const frac = pos - j;
      warped[i] = src[j]! * (1 - frac) + src[j + 1]! * frac;
      pos += 1 + glideAmt * Math.exp(-t / tau);
    }
    buf = warped;
  }

  // Roll: rapid soft strokes (17 Hz tremolo) with a long crescendo across the gate.
  if (art.roll) {
    const gateSamples = Math.min(buf.length, Math.max(1, Math.floor(ctx.gate * sr)));
    const rollRate = 15.5 + 4.5 * vel;
    const wRate = (TAU * rollRate) / sr;
    const rise = Math.max(2, Math.floor(0.05 * gateSamples));
    const fall = Math.max(2, gateSamples - Math.floor(0.03 * gateSamples));
    const releaseTau = 0.13 + 0.12 * sustain;
    const endT = gateSamples / sr;
    // Swell level reached at the end of the roll (keeps the release continuous).
    const endSwell = 0.36 + 0.64 * smoothstep(rise, Math.max(rise + 1, fall), gateSamples);
    const endMod = 0.6 + 0.4 * Math.cos(wRate * gateSamples);
    const endGain = endSwell * endMod;
    for (let i = 0; i < buf.length; i++) {
      let g: number;
      if (i < gateSamples) {
        const swell = 0.36 + 0.64 * smoothstep(rise, Math.max(rise + 1, fall), i);
        const mod = 0.6 + 0.4 * Math.cos(wRate * i);
        g = swell * mod;
      } else {
        g = endGain * Math.exp(-((i / sr) - endT) / releaseTau);
      }
      buf[i]! *= g;
    }
  }

  fadeTail(buf, sr, art.fadeOut);
  mixWide(ctx, buf, velGain, width);

  // Deep boom / air thump under the tuned membrane.
  const boomLevel = (0.22 + 0.78 * Math.pow(vel, 1.25)) * (0.2 + 0.8 * resonance) * art.boomMul;
  const boomLen = Math.min(ctx.samples, Math.floor(0.55 * sr));
  if (boomLevel > 0.003 && boomLen > 8) {
    const boom = new Float32Array(boomLen);
    const bf = clamp(56 + 12 * resonance + f0 * 0.1, 48, 95);
    const bTau = 0.06 + 0.1 * resonance;
    for (let i = 0; i < boomLen; i++) {
      const t = i / sr;
      boom[i] =
        (Math.sin(TAU * bf * t) + 0.35 * Math.sin(TAU * bf * 1.52 * t)) *
        Math.exp(-t / bTau) *
        (1 - Math.exp(-t / 0.002));
    }
    ctx.mix(boom, { gain: boomLevel * 0.42 });
  }

  // Felt mallet thud / stick noise.
  const malletLevel = mallet * (0.25 + 0.75 * Math.pow(vel, 1.25)) * art.malletMul;
  const thudLen = Math.min(ctx.samples, Math.floor(0.08 * sr));
  if (malletLevel > 0.003 && thudLen > 8) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(130 + f0 * 1.4 + effHard * 520, 90, 1400), 0.75);
    const tau = 0.032 - 0.013 * effHard;
    const thud = new Float32Array(thudLen);
    for (let i = 0; i < thudLen; i++) {
      const t = i / sr;
      thud[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0008));
    }
    ctx.mix(thud, { gain: malletLevel * 1.5 });
  }

  // Hard stick / wooden click for the hard-mallet technique.
  if (art.click > 0.001) {
    const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1100 + 1800 * effHard + f0 * 2, 800, 5000), 1.1);
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      click[i] = bp.process(noise.next()) * Math.exp(-t / 0.005) * (1 - Math.exp(-t / 0.0003));
    }
    ctx.mix(click, { gain: art.click * (0.35 + 0.65 * vel) * 0.6 });
  }
}

const demoKettle: NoteEvent[] = [
  // Dramatic 4-bar figure in D: hits, answers, roll crescendo and finale.
  { note: 'D2', at: 0, duration: 1, velocity: 0.75 },
  { note: 'D2', at: 1, duration: 0.5, velocity: 0.6, articulation: 'hard' },
  { note: 'A2', at: 1.5, duration: 0.5, velocity: 0.66 },
  { note: 'D2', at: 2, duration: 1, velocity: 0.55, articulation: 'soft' },
  { note: 'A2', at: 3, duration: 0.5, velocity: 0.72, articulation: 'hard' },
  { note: 'D2', at: 4, duration: 4, velocity: 0.72, articulation: 'roll' },
  { note: 'A2', at: 8, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'D2', at: 8.5, duration: 0.5, velocity: 0.7 },
  { note: 'A2', at: 9, duration: 0.3, velocity: 0.7, articulation: 'muted' },
  { note: 'D2', at: 9.5, duration: 0.3, velocity: 0.72, articulation: 'muted' },
  { note: 'D2', at: 10, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'A2', at: 11, duration: 0.5, velocity: 0.66 },
  { note: 'D2', at: 12, duration: 3, velocity: 0.78, articulation: 'roll', params: { sustain: 0.7 } },
  { note: 'D2', at: 15.5, duration: 1, velocity: 0.86 },
];

const demoFinale: NoteEvent[] = [
  // G → D cadence with softening hits, a swelling roll and the final tonic.
  { note: 'G2', at: 0, duration: 0.5, velocity: 0.56, articulation: 'soft' },
  { note: 'D2', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'hard' },
  { note: 'G2', at: 1, duration: 1, velocity: 0.62, pan: -0.15 },
  { note: 'D2', at: 1.5, duration: 0.3, velocity: 0.64, articulation: 'muted', pan: 0.15 },
  { note: 'G2', at: 2, duration: 2.5, velocity: 0.7, articulation: 'roll' },
  { note: 'D2', at: 4.5, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'A2', at: 6, duration: 1, velocity: 0.68 },
  { note: 'D2', at: 8, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'D2', at: 8.5, duration: 0.5, velocity: 0.74, articulation: 'hard', params: { resonance: 0.75 } },
  { note: 'D2', at: 9, duration: 4, velocity: 0.78, articulation: 'roll', params: { sustain: 0.68 } },
  { note: 'A2', at: 13, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'D2', at: 14, duration: 2, velocity: 0.86 },
];

export const timpani = defineInstrument({
  id: 'timpani',
  name: 'Timpani',
  family: 'percussion',
  description:
    'Orchestral kettle drums built from circular-membrane mode ratios, a deep air boom, felt mallet thud and an attack pitch bloom that settles onto the tuned note. Five techniques include a soft felt stroke, hard wooden mallets, a swelling 17 Hz roll and hand-muted thuds.',
  tags: ['acoustic', 'orchestral', 'drums', 'low', 'dramatic', 'cinematic'],
  params: [
    {
      key: 'hardness',
      label: 'Mallet Hardness',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Felt-to-wood mallet hardness: higher modes and a sharper strike',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.78,
      step: 0.01,
      description: 'How long the head and kettle ring after the stroke',
    },
    {
      key: 'resonance',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.78,
      step: 0.01,
      description: 'Deep air boom, low-shelf body weight and extra principal-tone ring',
    },
    {
      key: 'mallet',
      label: 'Mallet Thud',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Felt mallet thump and contact noise',
    },
    {
      key: 'glide',
      label: 'Attack Pitch Bloom',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'How far the pitch starts sharp and settles after the strike',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Stereo spread of the kettle from cross-fed early reflections',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural Felt', description: 'Medium felt mallets: round, resonant boom with steady tuned pitch' },
    { id: 'soft', label: 'Very Soft Felt', description: 'Softer, darker stroke dominated by the fundamental and deep boom' },
    { id: 'hard', label: 'Hard Mallet', description: 'Wooden or brass mallets: sharp stick click and bright upper membrane modes' },
    { id: 'roll', label: 'Roll', description: 'Rapid 17 Hz drum roll swelling to a crescendo across the note length, then releasing' },
    { id: 'muted', label: 'Muted', description: 'Hand pressed on the head: short low thud with almost no ring' },
  ],
  defaultArticulation: 'natural',
  tail: 5,
  gain: 0.95,
  demos: [
    { name: 'Kettle drums in D', bpm: 96, environment: 'hall', events: demoKettle },
    { name: 'Roll into finale', bpm: 104, environment: 'hall', events: demoFinale },
  ],
  render: renderTimpani,
});
