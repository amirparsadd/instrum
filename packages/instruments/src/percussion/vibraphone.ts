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
 * Vibraphone.
 *
 * Aluminium bars tuned to 1 : 4 : 10 with a weak 2nd and 6.9th partial, ringing
 * far longer than a marimba. Two slightly detuned bar layers feed the stereo
 * field, and the motor-driven rotating discs in the resonator tubes are modelled
 * as a sinusoidal amplitude tremolo at `motorRate` whose sidebands give the
 * signature shimmering, slightly pitch-shifting wobble. Articulations cover
 * motor on/off, mallet hardness, bowed vibes and hand damping.
 */

interface VibesArt {
  /** Multiplies the motor tremolo depth (0 = motor off / still bars). */
  motorMul: number;
  /** Added to mallet hardness. */
  brightAdd: number;
  /** Multiplies the tuned 4th / 10th partial amplitudes. */
  overtoneMul: number;
  /** Multiplies the long sustain. */
  decayMul: number;
  /** Fixed short T60 (seconds at mid register) for damped notes. */
  mutedSeconds?: number;
  /** Multiplies mallet click noise. */
  clickMul: number;
  /** Added attack smoothing in seconds (0 = hard mallet contact). */
  attackExtra: number;
  /** When true, the attack is a smooth bowed swell of `bowAttack` seconds. */
  bowed: boolean;
  /** Bowed swell duration before velocity scaling. */
  bowAttack: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  /** Overall level trim. */
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, VibesArt> = {
  natural: {
    motorMul: 1,
    brightAdd: 0,
    overtoneMul: 1,
    decayMul: 1,
    clickMul: 1,
    attackExtra: 0,
    bowed: false,
    bowAttack: 0,
    toneMul: 1,
    gainMul: 1,
    fadeOut: 0.3,
  },
  'no-motor': {
    motorMul: 0,
    brightAdd: 0.02,
    overtoneMul: 1,
    decayMul: 1,
    clickMul: 1,
    attackExtra: 0,
    bowed: false,
    bowAttack: 0,
    toneMul: 1.05,
    gainMul: 1,
    fadeOut: 0.3,
  },
  hard: {
    motorMul: 1,
    brightAdd: 0.34,
    overtoneMul: 1.75,
    decayMul: 0.94,
    clickMul: 1.7,
    attackExtra: 0,
    bowed: false,
    bowAttack: 0,
    toneMul: 1.4,
    gainMul: 1,
    fadeOut: 0.26,
  },
  soft: {
    motorMul: 1,
    brightAdd: -0.32,
    overtoneMul: 0.26,
    decayMul: 1.05,
    clickMul: 0.4,
    attackExtra: 0.003,
    bowed: false,
    bowAttack: 0,
    toneMul: 0.48,
    gainMul: 0.96,
    fadeOut: 0.35,
  },
  bow: {
    motorMul: 0.85,
    brightAdd: -0.2,
    overtoneMul: 0.12,
    decayMul: 1.18,
    clickMul: 0.04,
    attackExtra: 0,
    bowed: true,
    bowAttack: 0.34,
    toneMul: 0.7,
    gainMul: 0.95,
    fadeOut: 0.45,
  },
  muted: {
    motorMul: 0,
    brightAdd: -0.12,
    overtoneMul: 0.45,
    decayMul: 1,
    mutedSeconds: 0.3,
    clickMul: 0.7,
    attackExtra: 0.001,
    bowed: false,
    bowAttack: 0,
    toneMul: 0.82,
    gainMul: 0.95,
    fadeOut: 0.05,
  },
};

const DEFAULT_ART: VibesArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderVibraphone(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const motorRate = clamp(ctx.p('motorRate', 5.2), 0.5, 12);
  const tremoloDepth = clamp01(ctx.p('tremoloDepth', 0.55));
  const hardness = clamp01(ctx.p('hardness', 0.34));
  const sustain = clamp01(ctx.p('sustain', 0.71));
  const overtone = clamp01(ctx.p('overtone', 0.5));
  const mallet = clamp01(ctx.p('mallet', 0.4));
  const width = clamp01(ctx.p('width', 0.55));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 30, sr * 0.42);
  const effHard = clamp01(hardness * 0.76 + (vel - 0.55) * 0.5 + art.brightAdd + 0.06);
  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.22)) * art.gainMul;

  // Silver bars ring for many seconds; low notes ring longest.
  const baseT60 = clamp(7.0 * Math.pow(2, -(note - 60) / 30), 2.2, 11);
  const mutedFactor = clamp(Math.pow(2, -(note - 60) / 38), 0.7, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * sustain)
      : baseT60 * (0.45 + 0.8 * sustain) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.4 + 0.15, 12.5);
  if (ringSeconds <= 0.002) return;

  const bowAttack = art.bowed ? clamp(art.bowAttack * (1.25 - 0.55 * vel), 0.12, 0.95) : 0;
  const attack = art.bowed ? 0.001 : clamp(0.0018 + (1 - vel) * 0.002 + art.attackExtra, 0.001, 0.02);

  // Tuned bar partials: fundamental, 2nd, tuned 4th, 6.9th, tuned 10th.
  const ratios = [1, 2.0, 4.0, 6.9, 10.0];
  const resDuck = 1 - 0.14 * overtone;
  const amps = [
    1,
    0.05 * (0.4 + effHard) * resDuck,
    0.42 * overtone * (0.24 + 1.05 * effHard) * art.overtoneMul * resDuck,
    0.05 * overtone * (0.15 + effHard) * art.overtoneMul * resDuck,
    0.18 * overtone * (0.08 + 1.25 * Math.pow(effHard, 1.25)) * art.overtoneMul * resDuck,
  ];
  const decaySlope = 0.11 + 0.16 * (1 - effHard) + (art.mutedSeconds !== undefined ? 0.45 : 0);
  const phases = ratios.map(() => ctx.rng.range(-0.4, 0.4));

  let ampSum = 0;
  const contact = art.bowed ? undefined : impact(ctx, f0, effHard, 0.57);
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
    modeFreqs.push(freq);
    const struck = amp * (contact?.weight(freq) ?? 1);
    modeAmps.push(struck);
    modeDecays.push(Math.max(0.03, t60 / (1 + decaySlope * (r - 1) * 0.32)));
    ampSum += struck;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;

  const lpCut = clamp((1100 + effHard * 7400 + f0 * 2.2) * art.toneMul, 600, sr * 0.45);
  // Motor tremolo depth (the motor switch is part of each articulation).
  const depth = clamp01(tremoloDepth) * art.motorMul * 0.96;
  const lfoW = (TAU * motorRate) / sr;

  const detuneCents = 0.4 + 2.8 * width;
  const spread = width * 0.72;
  const layers = [
    { cents: detuneCents * 0.5, gain: 0.57, pan: -spread, lfoPhase: 0 },
    { cents: -detuneCents * 0.5, gain: 0.45, pan: spread, lfoPhase: 0.23 * TAU },
  ];

  for (const layer of layers) {
    const pitch = Math.pow(2, layer.cents / 1200);
    const modal = new ModalSynth(sr, attack);
    for (let m = 0; m < ratios.length; m++) {
      const freq = modeFreqs[m]!;
      if (freq <= 0) continue;
      modal.add(freq * pitch, modeAmps[m]! * norm * layer.gain, modeDecays[m]!, phases[m]!);
    }
    let buf = modal.render(ringSeconds, { attack });
    const hp = new Biquad(sr, 'highpass', 90, 0.7);
    const pk = new Biquad(sr, 'peak', clamp(f0, 60, sr * 0.4), 1.1, 1.2 + 2.5 * overtone);
    const lp = new Biquad(sr, 'lowpass', lpCut, 0.6);
    const bowSamples = Math.floor(bowAttack * sr);
    // The spinning motor also drags the pitch a hair (a few cents at motor rate).
    const pitchDepth = depth * 0.0026;
    const warped = pitchDepth > 0.0008 ? new Float32Array(buf.length) : null;
    let readPos = 0;
    for (let i = 0; i < buf.length; i++) {
      let src: number;
      if (warped) {
        const j = Math.floor(readPos);
        if (j + 1 >= buf.length) break;
        const frac = readPos - j;
        src = buf[j]! * (1 - frac) + buf[j + 1]! * frac;
        readPos += 1 + pitchDepth * Math.sin(lfoW * i + layer.lfoPhase);
      } else {
        src = buf[i]!;
      }
      let x = hp.process(src);
      x = pk.process(x);
      x = lp.process(x);
      if (art.bowed && i < bowSamples) x *= smoothstep(0, bowSamples, i);
      if (depth > 0.001) {
        // Tremolo starts at full level and dips to (1 - depth).
        const g = 1 - depth * 0.5 * (1 - Math.cos(lfoW * i + layer.lfoPhase));
        x *= g;
      }
      if (warped) warped[i] = x;
      else buf[i] = x;
    }
    const layerBuf = warped ?? buf;
    fadeTail(layerBuf, sr, art.fadeOut);
    ctx.mix(layerBuf, { gain: velGain, pan: clamp(layer.pan, -1, 1) });
  }

  // Mallet click.
  const clickLevel = mallet * (0.25 + 0.75 * Math.pow(vel, 1.3)) * art.clickMul;
  const clickLen = Math.min(ctx.samples, Math.floor(0.035 * sr));
  if (clickLevel > 0.002 && clickLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(900 + effHard * 3300 + f0 * 0.5, 450, 8500), 0.7);
    const tau = 0.0064 - 0.0032 * effHard;
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      click[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0004));
    }
    ctx.mix(click, { gain: clickLevel * 1.7, pan: 0 });
  }
}

const demoMotorLounge: NoteEvent[] = [
  // Am7 → Dm7 → G7 → Cmaj: rolled four-note chords under a lazy melody.
  { note: 'A3', at: 0, duration: 2, velocity: 0.56 },
  { note: 'E4', at: 0.06, duration: 2, velocity: 0.5 },
  { note: 'G4', at: 0.12, duration: 2, velocity: 0.53 },
  { note: 'C5', at: 0.18, duration: 2, velocity: 0.58 },
  { note: 'B4', at: 1.5, duration: 0.5, velocity: 0.62, articulation: 'soft' },
  { note: 'A4', at: 2, duration: 0.5, velocity: 0.66 },
  { note: 'D4', at: 4, duration: 2, velocity: 0.6 },
  { note: 'F4', at: 4.06, duration: 2, velocity: 0.5 },
  { note: 'C5', at: 4.12, duration: 2, velocity: 0.56 },
  { note: 'E5', at: 5, duration: 1, velocity: 0.7, articulation: 'hard' },
  { note: 'D5', at: 5.5, duration: 0.5, velocity: 0.62 },
  { note: 'G3', at: 8, duration: 2, velocity: 0.64 },
  { note: 'B4', at: 8.06, duration: 2, velocity: 0.54 },
  { note: 'F5', at: 8.12, duration: 2, velocity: 0.58 },
  { note: 'E5', at: 9.5, duration: 0.5, velocity: 0.68, articulation: 'no-motor' },
  { note: 'D5', at: 10, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'C4', at: 12, duration: 3, velocity: 0.62 },
  { note: 'E4', at: 12.06, duration: 3, velocity: 0.52 },
  { note: 'D5', at: 12.5, duration: 2, velocity: 0.68, articulation: 'bow' },
  { note: 'B4', at: 14, duration: 0.5, velocity: 0.62, articulation: 'muted' },
];

const demoBowedGlass: NoteEvent[] = [
  // Slow bowed chords with sparse mallet answers.
  { note: 'C3', at: 0, duration: 2, velocity: 0.6, articulation: 'bow' },
  { note: 'G3', at: 0.1, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'E4', at: 0.2, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'D5', at: 2, duration: 2, velocity: 0.62 },
  { note: 'B4', at: 3, duration: 1, velocity: 0.55, articulation: 'no-motor' },
  { note: 'Bb3', at: 4, duration: 2, velocity: 0.62, articulation: 'bow' },
  { note: 'F3', at: 4.1, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'D4', at: 4.2, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'G4', at: 6, duration: 1, velocity: 0.6 },
  { note: 'F4', at: 7, duration: 1, velocity: 0.55, articulation: 'soft' },
  { note: 'F3', at: 8, duration: 2, velocity: 0.62, articulation: 'bow' },
  { note: 'C4', at: 8.1, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'A4', at: 8.2, duration: 2, velocity: 0.55, articulation: 'bow' },
  { note: 'C5', at: 10, duration: 2, velocity: 0.62 },
  { note: 'E5', at: 11, duration: 0.5, velocity: 0.68, articulation: 'hard' },
  { note: 'A4', at: 11.5, duration: 0.5, velocity: 0.55, articulation: 'soft' },
  { note: 'C5', at: 12, duration: 1, velocity: 0.62, articulation: 'no-motor' },
  { note: 'C5', at: 13, duration: 2, velocity: 0.66, articulation: 'bow' },
];

export const vibraphone = defineInstrument({
  id: 'vibraphone',
  name: 'Vibraphone',
  family: 'percussion',
  description:
    'Silvery aluminium vibraphone bars tuned to 1 : 4 : 10 with a long shimmering sustain, detuned stereo bar layers and the motor-driven rotating-disc tremolo at adjustable rate and depth. Six techniques span motor on/off, soft and hard mallets, a glassy bowed swell and hand damping.',
  tags: ['acoustic', 'mallets', 'metallic', 'jazz', 'dreamy', 'melodic'],
  params: [
    {
      key: 'motorRate',
      label: 'Motor Rate',
      min: 0.8,
      max: 10,
      default: 5.2,
      step: 0.1,
      unit: 'Hz',
      description: 'Speed of the rotating resonator discs — from a slow sweep to a fast flutter',
    },
    {
      key: 'tremoloDepth',
      label: 'Tremolo Depth',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How deeply the motor pulses the sustain (0 = discs stopped)',
    },
    {
      key: 'hardness',
      label: 'Mallet Hardness',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Harder mallets excite the 4th and 10th bar partials and sharpen the strike',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Length of the glowing metallic ring',
    },
    {
      key: 'overtone',
      label: 'Overtone Amount',
      min: 0,
      max: 1,
      default: 0.11,
      step: 0.01,
      description: 'Level of the tuned 4th and 10th partials above the fundamental',
    },
    {
      key: 'mallet',
      label: 'Mallet Noise',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Attack click of mallet on metal',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Detuning and stereo spread between the two bar layers',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Motor On', description: 'Default motor tremolo with medium-hard mallets and full sustain' },
    { id: 'no-motor', label: 'No Motor', description: 'Discs stopped: a still, pure, steady ringing bar' },
    { id: 'hard', label: 'Hard Mallets', description: 'Brilliant attack with strong 4th and 10th partials over the motor' },
    { id: 'soft', label: 'Soft Mallets', description: 'Dark, round, fundamental-heavy tone with a gentle click' },
    { id: 'bow', label: 'Bowed', description: 'Slow bowed swell: glassy sustained fundamental without a strike click' },
    { id: 'muted', label: 'Muted', description: 'Hand pressed on the bar: short thump with almost no ring' },
  ],
  defaultArticulation: 'natural',
  tail: 6,
  gain: 0.92,
  demos: [
    { name: 'Motor lounge', bpm: 84, environment: 'studio', events: demoMotorLounge },
    { name: 'Bowed glass', bpm: 72, environment: 'ethereal', events: demoBowedGlass },
  ],
  render: renderVibraphone,
});
