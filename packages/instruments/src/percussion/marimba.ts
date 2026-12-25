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
 * Concert marimba.
 *
 * Rosewood bars are modelled with the classic tuned-bar partial series
 * (1 : 3.98 : 9.9, plus weak 2nd and 6th modes): a warm fundamental, the
 * characteristic 4th-harmonic "woody" ring and the 10th-harmonic sparkle.
 * Two slightly detuned bar layers give stereo width, a resonant peak at the
 * bar pitch stands in for the tuned resonator tube, and each articulation
 * swaps mallet hardness, overtone content, decay and attack noise.
 */

interface MarimbaArt {
  /** Added to the hardness mix (negative = softer, darker mallet). */
  brightAdd: number;
  /** Multiplies the tuned 4th / 10th partials. */
  overtoneMul: number;
  /** Multiplies the ringing decay. */
  decayMul: number;
  /** Fixed short T60 (seconds at mid register) for damped strokes. */
  mutedSeconds?: number;
  /** Multiplies mallet click / thud noise. */
  clickMul: number;
  /** Multiplies the low wooden thump. */
  thumpMul: number;
  /** Amount of edge / stick click layer (slap articulation). */
  edge: number;
  /** Extra ring shortening for edge strokes. */
  edgeDecayMul: number;
  /** Overall level trim. */
  gainMul: number;
  /** Tail fade length in seconds. */
  fadeOut: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
}

const ARTICULATIONS: Record<string, MarimbaArt> = {
  natural: {
    brightAdd: 0,
    overtoneMul: 1,
    decayMul: 1,
    clickMul: 1,
    thumpMul: 1,
    edge: 0,
    edgeDecayMul: 1,
    gainMul: 1,
    fadeOut: 0.2,
    toneMul: 1,
  },
  soft: {
    brightAdd: -0.3,
    overtoneMul: 0.3,
    decayMul: 1.08,
    clickMul: 0.45,
    thumpMul: 1.25,
    edge: 0,
    edgeDecayMul: 1,
    gainMul: 0.96,
    fadeOut: 0.25,
    toneMul: 0.5,
  },
  bright: {
    brightAdd: 0.32,
    overtoneMul: 1.7,
    decayMul: 0.92,
    clickMul: 1.55,
    thumpMul: 0.8,
    edge: 0,
    edgeDecayMul: 1,
    gainMul: 1,
    fadeOut: 0.18,
    toneMul: 1.35,
  },
  muted: {
    brightAdd: -0.14,
    overtoneMul: 0.42,
    decayMul: 1,
    mutedSeconds: 0.2,
    clickMul: 0.6,
    thumpMul: 1.5,
    edge: 0,
    edgeDecayMul: 1,
    gainMul: 0.94,
    fadeOut: 0.04,
    toneMul: 0.78,
  },
  slap: {
    brightAdd: 0.2,
    overtoneMul: 0.5,
    decayMul: 0.55,
    clickMul: 0.7,
    thumpMul: 2.3,
    edge: 1,
    edgeDecayMul: 0.4,
    gainMul: 0.92,
    fadeOut: 0.16,
    toneMul: 1.1,
  },
};

const DEFAULT_ART: MarimbaArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderMarimba(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const hardness = clamp01(ctx.p('hardness', 0.34));
  const decay = clamp01(ctx.p('decay', 0.71));
  const overtone = clamp01(ctx.p('overtone', 0.5));
  const resonator = clamp01(ctx.p('resonator', 0.71));
  const mallet = clamp01(ctx.p('mallet', 0.45));
  const width = clamp01(ctx.p('width', 0.45));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 22, sr * 0.42);
  // Velocity and the hardness variable both drive mallet hardness.
  const effHard = clamp01(hardness * 0.78 + (vel - 0.55) * 0.5 + art.brightAdd + 0.06);
  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.22)) * art.gainMul;

  // Ring time: low bars ring much longer than high ones.
  const baseT60 = clamp(1.3 * Math.pow(2, -(note - 60) / 26), 0.45, 3.0);
  const mutedFactor = clamp(Math.pow(2, -(note - 60) / 36), 0.65, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * decay)
      : baseT60 * (0.48 + 0.95 * decay) * art.decayMul * art.edgeDecayMul * (1 + 0.24 * resonator);
  const ringSeconds = Math.min(ctx.duration, t60 * 1.3 + 0.12);
  if (ringSeconds <= 0.002) return;

  // Tuned-bar partials: fundamental, weak 2nd, tuned 4th, weak 6th, tuned 10th.
  const ratios = [1, 2.01, 3.98, 6.3, 9.9];
  const resDuck = 1 - 0.24 * resonator;
  const amps = [
    1,
    0.07 * (0.35 + effHard) * resDuck,
    0.5 * overtone * (0.22 + 1.15 * effHard) * art.overtoneMul * resDuck,
    0.06 * overtone * (0.12 + effHard) * art.overtoneMul * resDuck,
    0.22 * overtone * (0.08 + 1.35 * Math.pow(effHard, 1.2)) * art.overtoneMul * resDuck,
  ];
  const decaySlope = 0.06 + 0.15 * (1 - effHard) + (art.mutedSeconds !== undefined ? 0.4 : 0);
  const phases = ratios.map(() => ctx.rng.range(-0.35, 0.35));

  // Only include modes below Nyquist when normalising.
  let ampSum = 0;
  const contact = impact(ctx, f0, effHard, 0.83);
  const modeFreqs: number[] = [];
  const modeAmps: number[] = [];
  const modeDecays: number[] = [];
  for (let m = 0; m < ratios.length; m++) {
    const r = ratios[m]!;
    const freq = f0 * r;
    const amp = amps[m]!;
    if (freq > sr * 0.46 || amp < 1e-4) {
      modeFreqs.push(0);
      modeAmps.push(0);
      modeDecays.push(0.1);
      continue;
    }
    const d = Math.max(0.02, t60 / (1 + decaySlope * (r - 1)));
    modeFreqs.push(freq);
    const struck = amp * contact.weight(freq);
    modeAmps.push(struck);
    modeDecays.push(d);
    ampSum += struck;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;

  const attack = 0.0015 + (1 - vel) * 0.0015 + (art.brightAdd < -0.2 ? 0.003 : 0);
  const lpCut = clamp((700 + effHard * 7200 + f0 * 3.4) * art.toneMul, 500, sr * 0.45);
  const resQ = 1.1 + 2.6 * resonator;
  const resDb = 1.2 + 6.2 * resonator;

  // Two slightly detuned bar layers for width; at width = 0 they are identical
  // and centred, summing to a solid mono tone.
  const detuneCents = 0.5 + 3.4 * width;
  const spread = width * 0.8;
  const layers = [
    { cents: detuneCents * 0.5, gain: 0.57, pan: -spread },
    { cents: -detuneCents * 0.5, gain: 0.45, pan: spread },
  ];
  const layerTrim = 1 / (1 + 0.38 * resonator);

  for (const layer of layers) {
    const pitch = Math.pow(2, layer.cents / 1200);
    const modal = new ModalSynth(sr, attack);
    for (let m = 0; m < ratios.length; m++) {
      const freq = modeFreqs[m]!;
      if (freq <= 0) continue;
      modal.add(freq * pitch, modeAmps[m]! * norm * layer.gain, modeDecays[m]!, phases[m]!);
    }
    const buf = modal.render(ringSeconds, { attack });
    // Resonator tube: resonant peak at the bar pitch + gentle tone shaping.
    const hp = new Biquad(sr, 'highpass', 42, 0.7);
    const pk = new Biquad(sr, 'peak', clamp(f0, 40, sr * 0.4), resQ, resDb);
    const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
    for (let i = 0; i < buf.length; i++) {
      let x = hp.process(buf[i]!);
      x = pk.process(x);
      x = lp.process(x);
      buf[i] = x;
    }
    fadeTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain * layerTrim, pan: clamp(layer.pan, -1, 1) });
  }

  const panCenter = 0;
  // Mallet click: short band-passed noise burst whose colour follows hardness.
  const clickLevel = mallet * (0.28 + 0.72 * Math.pow(vel, 1.3)) * art.clickMul;
  const clickLen = Math.min(ctx.samples, Math.floor(0.04 * sr));
  if (clickLevel > 0.002 && clickLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1100 + effHard * 3200 + f0 * 0.6, 400, 9000), 0.9);
    const tau = 0.0072 - 0.0034 * effHard;
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0004));
      click[i] = bp.process(noise.next()) * env;
    }
    ctx.mix(click, { gain: clickLevel * 1.1, pan: panCenter });
  }

  // Low wooden thump (bar + frame) on every stroke, louder on slap strokes.
  const thumpLevel = mallet * 0.5 * art.thumpMul * (0.2 + 0.8 * Math.pow(vel, 1.5));
  const thumpLen = Math.min(ctx.samples, Math.floor(0.09 * sr));
  if (thumpLevel > 0.002 && thumpLen > 4) {
    const thump = new Float32Array(thumpLen);
    const tf = clamp(150 + f0 * 0.25, 110, 320);
    for (let i = 0; i < thumpLen; i++) {
      const t = i / sr;
      thump[i] =
        Math.sin(TAU * tf * t) * Math.exp(-t / (0.017 + 0.008 * mallet)) * (1 - Math.exp(-t / 0.0012));
    }
    ctx.mix(thump, { gain: thumpLevel * 0.8, pan: panCenter });
  }

  // Edge / stick click: bright knock plus a short inharmonic stick "tick".
  if (art.edge > 0.001) {
    const edgeLen = Math.min(ctx.samples, Math.floor(0.05 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(f0 * 5.2 + 900, 1800, 9000), 2.2);
    const edge = new Float32Array(edgeLen);
    for (let i = 0; i < edgeLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.0075) * (1 - Math.exp(-t / 0.0003));
      const tick = Math.sin(TAU * clamp(f0 * 11.3, 900, 12000) * t) * Math.exp(-t / 0.005);
      edge[i] = (bp.process(noise.next()) + 0.55 * tick) * env;
    }
    ctx.mix(edge, { gain: art.edge * (0.4 + 0.6 * vel) * 0.5, pan: panCenter });
  }
}

const demoSunny: NoteEvent[] = [
  // 4 bars of bouncy C-major marimba: bass notes in the left hand, melody on top.
  { note: 'C3', at: 0, duration: 1.2, velocity: 0.64, pan: -0.25 },
  { note: 'E4', at: 0, duration: 0.5, velocity: 0.7 },
  { note: 'G4', at: 0.5, duration: 0.5, velocity: 0.72 },
  { note: 'C5', at: 1, duration: 0.5, velocity: 0.84, articulation: 'bright' },
  { note: 'B4', at: 1.5, duration: 0.5, velocity: 0.64, articulation: 'soft' },
  { note: 'C4', at: 2.5, duration: 0.35, velocity: 0.62, articulation: 'muted' },
  { note: 'A2', at: 4, duration: 1.2, velocity: 0.66, pan: -0.22 },
  { note: 'A4', at: 4, duration: 0.5, velocity: 0.72 },
  { note: 'C5', at: 4.5, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'E5', at: 5, duration: 0.5, velocity: 0.84, articulation: 'bright' },
  { note: 'D5', at: 5.5, duration: 0.3, velocity: 0.66, articulation: 'slap' },
  { note: 'F2', at: 8, duration: 1.2, velocity: 0.68, pan: -0.2 },
  { note: 'F4', at: 8, duration: 0.5, velocity: 0.72 },
  { note: 'A4', at: 8.5, duration: 0.5, velocity: 0.74 },
  { note: 'C5', at: 9, duration: 0.5, velocity: 0.82, articulation: 'bright' },
  { note: 'G2', at: 12, duration: 1.2, velocity: 0.68, pan: -0.2 },
  { note: 'B4', at: 13, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D5', at: 13.5, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'C5', at: 14, duration: 0.5, velocity: 0.74, articulation: 'soft' },
  { note: 'C5', at: 15, duration: 1, velocity: 0.8 },
];

const demoRain: NoteEvent[] = [
  // D minor study at a slower tempo, using parameter overrides to colour the bars.
  { note: 'D3', at: 0, duration: 1.4, velocity: 0.62, pan: -0.2 },
  { note: 'A3', at: 0, duration: 0.5, velocity: 0.62, articulation: 'soft', params: { hardness: 0.22, resonator: 0.85 } },
  { note: 'D4', at: 0.5, duration: 0.5, velocity: 0.66, params: { resonator: 0.85 } },
  { note: 'F4', at: 1, duration: 0.5, velocity: 0.72 },
  { note: 'E4', at: 1.5, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'Bb2', at: 4, duration: 1.4, velocity: 0.62, pan: -0.18 },
  { note: 'F3', at: 4, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'Bb3', at: 4.5, duration: 0.5, velocity: 0.66 },
  { note: 'D4', at: 5, duration: 0.5, velocity: 0.7 },
  { note: 'C4', at: 5.5, duration: 0.35, velocity: 0.6, articulation: 'muted' },
  { note: 'F2', at: 8, duration: 1.4, velocity: 0.64, pan: -0.15 },
  { note: 'C4', at: 8, duration: 0.5, velocity: 0.68 },
  { note: 'F4', at: 8.5, duration: 0.5, velocity: 0.72 },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.78, articulation: 'bright', params: { overtone: 0.8, hardness: 0.72 } },
  { note: 'A4', at: 9.5, duration: 0.5, velocity: 0.62, articulation: 'soft' },
  { note: 'A2', at: 12, duration: 1.4, velocity: 0.64, pan: -0.12 },
  { note: 'D4', at: 12, duration: 0.5, velocity: 0.66, articulation: 'soft' },
  { note: 'A4', at: 12.5, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'D4', at: 13.5, duration: 0.3, velocity: 0.6, articulation: 'muted' },
  { note: 'D4', at: 14.5, duration: 0.3, velocity: 0.62, articulation: 'slap', params: { mallet: 0.7 } },
];

export const marimba = defineInstrument({
  id: 'marimba',
  name: 'Marimba',
  family: 'percussion',
  description:
    'Warm rosewood concert marimba with tuned bar partials (1 : 3.98 : 9.9), resonant tube bloom at the bar pitch, two detuned stereo bar layers and soft-to-hard mallet attacks. Five hand techniques from yarn-soft warmth to damped and edge-slap strokes.',
  tags: ['acoustic', 'mallets', 'warm', 'wooden', 'melodic', 'world'],
  params: [
    {
      key: 'hardness',
      label: 'Mallet Hardness',
      min: 0,
      max: 1,
      default: 0.34,
      step: 0.01,
      description: 'Harder mallets excite more of the 4th and 10th bar partials and sharpen the click',
    },
    {
      key: 'decay',
      label: 'Ring / Decay',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How long the rosewood bar rings before fading',
    },
    {
      key: 'overtone',
      label: 'Overtone Amount',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Level of the tuned 4th-harmonic warmth and 10th-harmonic sparkle',
    },
    {
      key: 'resonator',
      label: 'Resonator Tubes',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Resonant bloom at the bar pitch and extra fundamental sustain from the tubes',
    },
    {
      key: 'mallet',
      label: 'Mallet Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Amount of mallet click and low wooden thump on the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Detuning and stereo spread between the two bar layers',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Medium yarn mallets: balanced warm fundamental with a woody ring' },
    { id: 'soft', label: 'Soft Yarn', description: 'Soft yarn mallets: dark, round and fundamental-heavy' },
    { id: 'bright', label: 'Hard Mallet', description: 'Hard rubber or wooden mallets: bright 4th and 10th partials with a crisp click' },
    { id: 'muted', label: 'Muted', description: 'Hand damped: short dark thud with the bar ringing barely a quarter second' },
    { id: 'slap', label: 'Edge Slap', description: 'Stick / edge stroke: wooden knock, inharmonic tick and a shortened ring' },
  ],
  defaultArticulation: 'natural',
  tail: 3.2,
  gain: 0.95,
  demos: [
    { name: 'Sunny marimba', bpm: 108, environment: 'room', events: demoSunny },
    { name: 'Rain on rosewood', bpm: 92, environment: 'studio', events: demoRain },
  ],
  render: renderMarimba,
});
