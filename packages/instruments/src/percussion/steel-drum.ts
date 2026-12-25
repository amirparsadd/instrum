import { impact } from './impact';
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
 * Steel drum (steelpan).
 *
 * Each note is a hammered concave basin of sheet steel whose partials are tuned
 * to the octave (2×) and twelfth (3×) with higher metallic modes above them.
 * A bright rubber-mallet attack sits over a warm body, and two slightly
 * detuned pan layers reproduce the chorus shimmer of neighbouring notes
 * coupling across the pan. Five techniques: natural, soft, hard, muted and rim.
 */

interface SteelDrumArt {
  /** Added to the effective mallet hardness. */
  brightAdd: number;
  /** Multiplies the octave / twelfth / upper partial amplitudes. */
  harmMul: number;
  /** Multiplies the ringing decay. */
  decayMul: number;
  /** Multiplies the fundamental level (rim strokes barely excite it). */
  fundMul: number;
  /** Fixed short T60 (seconds at mid register) for damped strokes. */
  mutedSeconds?: number;
  /** Multiplies mallet click and rubber thud. */
  clickMul: number;
  /** Extra edge / rim click and inharmonic rim ring. */
  edge: number;
  /** Multiplies the shimmer detune and second-layer level. */
  shimmerMul: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, SteelDrumArt> = {
  natural: {
    brightAdd: 0,
    harmMul: 1,
    decayMul: 1,
    fundMul: 1,
    clickMul: 1,
    edge: 0,
    shimmerMul: 1,
    attackExtra: 0,
    toneMul: 1,
    gainMul: 1,
    fadeOut: 0.22,
  },
  soft: {
    brightAdd: -0.32,
    harmMul: 0.24,
    decayMul: 1.06,
    fundMul: 1.05,
    clickMul: 0.3,
    edge: 0,
    shimmerMul: 0.6,
    attackExtra: 0.0022,
    toneMul: 0.42,
    gainMul: 0.96,
    fadeOut: 0.28,
  },
  hard: {
    brightAdd: 0.34,
    harmMul: 2.1,
    decayMul: 1.12,
    fundMul: 0.95,
    clickMul: 1.8,
    edge: 0,
    shimmerMul: 1.25,
    attackExtra: 0,
    toneMul: 1.5,
    gainMul: 1,
    fadeOut: 0.24,
  },
  muted: {
    brightAdd: -0.12,
    harmMul: 0.5,
    decayMul: 1,
    fundMul: 0.9,
    mutedSeconds: 0.23,
    clickMul: 0.7,
    edge: 0,
    shimmerMul: 0.15,
    attackExtra: 0.0006,
    toneMul: 0.8,
    gainMul: 0.94,
    fadeOut: 0.04,
  },
  rim: {
    brightAdd: 0.2,
    harmMul: 0.7,
    decayMul: 0.42,
    fundMul: 0.32,
    clickMul: 0.7,
    edge: 1,
    shimmerMul: 0.35,
    attackExtra: 0,
    toneMul: 1.15,
    gainMul: 0.92,
    fadeOut: 0.12,
  },
};

const DEFAULT_ART: SteelDrumArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderSteelDrum(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.71));
  const decay = clamp01(ctx.p('decay', 0.34));
  const harmonics = clamp01(ctx.p('harmonics', 0.55));
  const shimmer = clamp01(ctx.p('shimmer', 0.45));
  const mallet = clamp01(ctx.p('mallet', 0.45));
  const width = clamp01(ctx.p('width', 0.5));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 60, sr * 0.42);
  const effBright = clamp01(brightness * 0.74 + (vel - 0.55) * 0.5 + art.brightAdd + 0.04);
  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.22)) * art.gainMul;

  // Pans in the middle register ring longest; extremes are shorter.
  const baseT60 = clamp(1.75 * Math.pow(2, -(note - 70) / 26), 0.55, 3.0);
  const mutedFactor = clamp(Math.pow(2, -(note - 72) / 38), 0.72, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * decay)
      : baseT60 * (0.48 + 0.95 * decay) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.35 + 0.12, 4.5);
  if (ringSeconds <= 0.002) return;

  // Tuned steelpan partials: fundamental, octave, twelfth, then metallic modes.
  const ratios = [1, 2.0, 3.0, 4.02, 5.05, 6.12, 7.3];
  const baseAmps = [1, 0.56, 0.42, 0.2, 0.12, 0.065, 0.035];
  const harmShape = (0.24 + 1.14 * harmonics) * art.harmMul * (1 - 0.12 * shimmer);
  const hiShape = 0.25 + 1.05 * effBright;
  const decaySlope = 0.11 + 0.16 * (1 - effBright) + (art.mutedSeconds !== undefined ? 0.45 : 0);

  let ampSum = 0;
  const contact = impact(ctx, f0, effBright, 0.66);
  const modeFreqs: number[] = [];
  const modeAmps: number[] = [];
  const modeDecays: number[] = [];
  for (let m = 0; m < ratios.length; m++) {
    const r = ratios[m]!;
    const freq = f0 * r;
    let amp: number;
    if (m === 0) amp = art.fundMul;
    else if (m <= 2) amp = baseAmps[m]! * harmShape;
    else amp = baseAmps[m]! * harmShape * hiShape;
    if (freq > sr * 0.46 || amp < 1e-4) {
      modeFreqs.push(0);
      modeAmps.push(0);
      modeDecays.push(0.05);
      continue;
    }
    modeFreqs.push(freq);
    const struck = amp * contact.weight(freq);
    modeAmps.push(struck);
    modeDecays.push(Math.max(0.03, t60 / (1 + decaySlope * (r - 1) * 0.48)));
    ampSum += struck;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;
  const phases = ratios.map(() => ctx.rng.range(-0.4, 0.4));

  const attack = clamp(0.0016 + (1 - vel) * 0.002 + art.attackExtra, 0.001, 0.02);
  const lpCut = clamp((900 + 7200 * effBright + f0 * 2.6) * art.toneMul, 600, sr * 0.45);

  // Two pan layers detuned by `shimmer` (neighbouring-note coupling beating).
  const detuneCents = 8.0 * shimmer * art.shimmerMul + 0.5 * width;
  const spread = width * 0.8;
  const secondGain = clamp01((0.44 + 0.14 * shimmer) * (0.55 + 0.45 * art.shimmerMul));
  const layers = [
    { cents: detuneCents * 0.5, gain: 0.56, pan: -spread },
    { cents: -detuneCents * 0.5, gain: secondGain, pan: spread },
  ];

  for (const layer of layers) {
    const pitch = Math.pow(2, layer.cents / 1200);
    const modal = new ModalSynth(sr, attack);
    for (let m = 0; m < ratios.length; m++) {
      const freq = modeFreqs[m]!;
      if (freq <= 0) continue;
      modal.add(freq * pitch, modeAmps[m]! * norm * layer.gain, modeDecays[m]!, phases[m]!);
    }
    const buf = modal.render(ringSeconds, { attack });
    const hp = new Biquad(sr, 'highpass', 95, 0.7);
    const pk = new Biquad(sr, 'peak', clamp(f0 * 2, 150, sr * 0.4), 1.4, 1 + 3.5 * harmonics);
    const pkLow = new Biquad(sr, 'peak', clamp(f0, 80, sr * 0.4), 1.1, 1.2 + 2.2 * (1 - shimmer * 0.4));
    const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
    for (let i = 0; i < buf.length; i++) {
      let x = hp.process(buf[i]!);
      x = pkLow.process(x);
      x = pk.process(x);
      buf[i] = lp.process(x);
    }
    fadeTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: clamp(layer.pan, -1, 1) });
  }

  // Rubber mallet click + soft bounce thud.
  const clickLevel = mallet * (0.25 + 0.75 * Math.pow(vel, 1.25)) * art.clickMul;
  const clickLen = Math.min(ctx.samples, Math.floor(0.045 * sr));
  if (clickLevel > 0.002 && clickLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1200 + 3200 * effBright + f0 * 0.8, 600, 9000), 0.8);
    const tau = 0.0056 - 0.0028 * effBright;
    const thudF = clamp(170 + f0 * 0.12, 140, 320);
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const burst = bp.process(noise.next()) * Math.exp(-t / tau);
      const thud = Math.sin(TAU * thudF * t) * Math.exp(-t / 0.016) * 0.55;
      click[i] = (burst + thud) * (1 - Math.exp(-t / 0.0005));
    }
    ctx.mix(click, { gain: clickLevel * 1.15, pan: 0 });
  }

  // Rim / edge stroke: sharp stick click plus short inharmonic rim ring.
  if (art.edge > 0.001) {
    const rimLen = Math.min(ctx.samples, Math.floor(0.5 * sr));
    if (rimLen > 8) {
      const noise = new Noise('white', ctx.rng.fork());
      const bp = new Biquad(sr, 'bandpass', clamp(2600 + 1500 * effBright, 1800, 7000), 1.4);
      const rim = new Float32Array(rimLen);
      for (let i = 0; i < rimLen; i++) {
        const t = i / sr;
        const click = bp.process(noise.next()) * Math.exp(-t / 0.008);
        const r1 = Math.sin(TAU * clamp(f0 * 5.1, 600, 9000) * t) * Math.exp(-t / 0.055);
        const r2 = Math.sin(TAU * clamp(f0 * 7.4, 800, 11000) * t + 0.7) * Math.exp(-t / 0.038);
        const r3 = Math.sin(TAU * clamp(f0 * 9.6, 1000, 12000) * t + 1.9) * Math.exp(-t / 0.026);
        rim[i] = (click + 0.34 * (r1 + 0.7 * r2 + 0.5 * r3)) * (1 - Math.exp(-t / 0.0004));
      }
      fadeTail(rim, sr, 0.02);
      ctx.mix(rim, { gain: art.edge * (0.4 + 0.6 * vel) * 0.62, pan: 0 });
    }
  }
}

const demoIsland: NoteEvent[] = [
  // 4 bars of sunny calypso melody in C: bright runs answered by soft and rim strokes.
  { note: 'C5', at: 0, duration: 0.5, velocity: 0.78 },
  { note: 'G5', at: 1, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'E5', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'soft' },
  { note: 'D5', at: 2, duration: 0.5, velocity: 0.74 },
  { note: 'C5', at: 3.5, duration: 0.3, velocity: 0.8, articulation: 'rim' },
  { note: 'G4', at: 4, duration: 1, velocity: 0.66, pan: -0.22 },
  { note: 'E5', at: 4.5, duration: 0.5, velocity: 0.74 },
  { note: 'G5', at: 5, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'A5', at: 5.5, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'E5', at: 6.5, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'D5', at: 7, duration: 0.3, velocity: 0.72, articulation: 'muted' },
  { note: 'F4', at: 8, duration: 1, velocity: 0.66, pan: -0.22 },
  { note: 'F5', at: 9.5, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'E5', at: 10, duration: 0.5, velocity: 0.72 },
  { note: 'G4', at: 12, duration: 1, velocity: 0.68, pan: -0.22 },
  { note: 'G5', at: 13, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'E5', at: 13.5, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'D5', at: 14, duration: 0.5, velocity: 0.72 },
  { note: 'C4', at: 14.5, duration: 1, velocity: 0.66, pan: -0.25 },
  { note: 'C5', at: 15, duration: 1.5, velocity: 0.82 },
];

const demoPanYard: NoteEvent[] = [
  // 4-bar syncopated pan-yard riff with wide shimmer and strong octave/twelfth tuning.
  { note: 'A4', at: 0, duration: 0.5, velocity: 0.74, params: { shimmer: 0.8, harmonics: 0.75 } },
  { note: 'C5', at: 0.5, duration: 0.5, velocity: 0.72 },
  { note: 'E5', at: 0.75, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'D5', at: 1.5, duration: 0.3, velocity: 0.7, articulation: 'muted' },
  { note: 'A5', at: 2.5, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'E5', at: 3, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'D4', at: 4, duration: 1, velocity: 0.68, pan: -0.25 },
  { note: 'A4', at: 4.5, duration: 0.5, velocity: 0.72 },
  { note: 'D5', at: 4.75, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'F5', at: 5.5, duration: 0.5, velocity: 0.8, articulation: 'hard' },
  { note: 'E5', at: 6, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'G4', at: 7, duration: 1, velocity: 0.68, pan: -0.2 },
  { note: 'G5', at: 7.5, duration: 0.5, velocity: 0.82, articulation: 'hard' },
  { note: 'E5', at: 8.5, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'D5', at: 9.5, duration: 0.5, velocity: 0.72 },
  { note: 'C4', at: 10.5, duration: 1.5, velocity: 0.68, pan: -0.25 },
  { note: 'C5', at: 11, duration: 0.5, velocity: 0.76 },
  { note: 'G5', at: 13, duration: 0.5, velocity: 0.84, articulation: 'hard' },
  { note: 'E5', at: 14, duration: 0.5, velocity: 0.68, articulation: 'soft' },
  { note: 'C5', at: 15, duration: 1.5, velocity: 0.82 },
];

export const steelDrum = defineInstrument({
  id: 'steel-drum',
  name: 'Steel Drum',
  family: 'percussion',
  description:
    'Caribbean steelpan with hammered basins tuned to the octave and twelfth: a bright rubber-mallet attack, warm body, medium ring and a shimmering chorus from two slightly detuned pan layers. Five techniques — natural, soft, hard, muted and an edge rim stroke.',
  tags: ['acoustic', 'caribbean', 'metallic', 'bright', 'tropical', 'melodic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.92,
      step: 0.01,
      description: 'Mallet hardness and energy in the high metallic pan partials',
    },
    {
      key: 'decay',
      label: 'Ring / Decay',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'How long the pan rings after the stroke',
    },
    {
      key: 'harmonics',
      label: 'Octave & Twelfth',
      min: 0,
      max: 1,
      default: 0.64,
      step: 0.01,
      description: 'Strength of the tuned 2× (octave) and 3× (twelfth) pan partials',
    },
    {
      key: 'shimmer',
      label: 'Chorus Shimmer',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Detuned double-pan beating that mimics neighbouring notes coupling',
    },
    {
      key: 'mallet',
      label: 'Mallet Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Rubber mallet click and low bounce thud on the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread between the two detuned pan layers',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced rubber mallets: bright ping over a warm ringing pan' },
    { id: 'soft', label: 'Soft Mallets', description: 'Soft rubber: mellow, fundamental-heavy and round' },
    { id: 'hard', label: 'Hard Mallets', description: 'Hard mallets: brilliant attack, strong octave/twelfth and longer ring' },
    { id: 'muted', label: 'Muted', description: 'Hand damped: short dry ping with a soft thud' },
    { id: 'rim', label: 'Rim Stroke', description: 'Edge of the pan: sharp stick click with a short inharmonic metallic ring' },
  ],
  defaultArticulation: 'natural',
  tail: 3.5,
  gain: 0.95,
  demos: [
    { name: 'Island time', bpm: 112, environment: 'outdoor', events: demoIsland },
    { name: 'Pan yard riff', bpm: 120, environment: 'room', events: demoPanYard },
  ],
  render: renderSteelDrum,
});
