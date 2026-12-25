import { impact } from '../percussion/impact';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Rhodes electric piano (suitcase / stage).
 *
 * A 2-operator FM body (carrier : modulator = 1 : 1) supplies the warm,
 * bell-tone fundamental, while a set of fast-decaying inharmonic "tine"
 * partials (≈ 5.4× / 10.3× / 14.7×) adds the glassy attack. Velocity and the
 * drive variable push the FM index and a tanh preamp for the classic bark.
 * The suitcase stereo tremolo is modelled as a constant-power auto-pan LFO.
 */

interface RhodesArt {
  /** Tine partial level multiplier. */
  tineMul: number;
  /** Body FM level multiplier. */
  bodyMul: number;
  /** Added to the attack FM index (bark / softness). */
  indexAdd: number;
  /** Added to the drive variable. */
  driveAdd: number;
  /** Multiplies the base T60. */
  decayMul: number;
  /** Damper rate after key release (1/s). */
  releaseRate: number;
  /** Multiplies the tine T60 (bell rings far longer). */
  tineDecayMul: number;
  /** Multiplies the tremoloDepth variable (1 = full auto-pan). */
  tremoloMul: number;
  /** Attack smoothing multiplier. */
  attackMul: number;
  /** Attack clack level multiplier. */
  clickMul: number;
  /** Output level trim for the articulation. */
  gainMul: number;
}

const ARTICULATIONS: Record<string, RhodesArt> = {
  natural: {
    tineMul: 1,
    bodyMul: 1,
    indexAdd: 0,
    driveAdd: 0,
    decayMul: 1,
    releaseRate: 13,
    tineDecayMul: 1,
    tremoloMul: 0.5,
    attackMul: 1,
    clickMul: 1,
    gainMul: 1,
  },
  soft: {
    tineMul: 0.42,
    bodyMul: 0.96,
    indexAdd: -0.45,
    driveAdd: -0.08,
    decayMul: 1.12,
    releaseRate: 10,
    tineDecayMul: 0.8,
    tremoloMul: 0.65,
    attackMul: 1.6,
    clickMul: 0.35,
    gainMul: 0.8,
  },
  bark: {
    tineMul: 1.2,
    bodyMul: 1.14,
    indexAdd: 1.3,
    driveAdd: 0.3,
    decayMul: 0.92,
    releaseRate: 17,
    tineDecayMul: 1.15,
    tremoloMul: 0.25,
    attackMul: 0.7,
    clickMul: 1.5,
    gainMul: 0.84,
  },
  bell: {
    tineMul: 2.7,
    bodyMul: 0.55,
    indexAdd: -0.25,
    driveAdd: -0.06,
    decayMul: 1.1,
    releaseRate: 10,
    tineDecayMul: 2.6,
    tremoloMul: 0.4,
    attackMul: 0.8,
    clickMul: 1.2,
    gainMul: 0.92,
  },
  tremolo: {
    tineMul: 1.05,
    bodyMul: 1,
    indexAdd: 0,
    driveAdd: 0,
    decayMul: 1.04,
    releaseRate: 12,
    tineDecayMul: 1,
    tremoloMul: 2.4,
    attackMul: 1,
    clickMul: 1,
    gainMul: 1.0,
  },
  muted: {
    tineMul: 0.7,
    bodyMul: 0.92,
    indexAdd: -0.05,
    driveAdd: 0.02,
    decayMul: 0.26,
    releaseRate: 40,
    tineDecayMul: 0.5,
    tremoloMul: 0.2,
    attackMul: 0.85,
    clickMul: 1.1,
    gainMul: 0.95,
  },
};

const DEFAULT_ART: RhodesArt = ARTICULATIONS.natural!;

/** Inharmonic tine partial ratios (≈ 5.4×, 10.3×, 14.7× the fundamental). */
const TINE_RATIOS = [5.4, 10.3, 14.7] as const;
const TINE_AMPS = [0.5, 0.27, 0.4] as const;
const TINE_T60 = [0.9, 0.42, 0.68] as const;

function renderRhodes(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const bell = clamp01(ctx.p('bell', 0.34));
  const drive = clamp01(ctx.p('drive', 0.3));
  const tone = clamp01(ctx.p('tone', 0.39));
  const decay = clamp01(ctx.p('decay', 0.71));
  const tremRate = clamp(ctx.p('tremoloRate', 4.6), 0.5, 10);
  const tremDepth = clamp01(ctx.p('tremoloDepth', 0.35));
  const width = clamp01(ctx.p('width', 0.5));

  const f = clamp(ctx.frequency, 20, sr * 0.42);
  const inc = f / sr;
  const note = ctx.note;

  // Pitch-dependent T60: bass notes sing much longer than treble.
  const pitchFactor = clamp(Math.pow(261.63 / f, 0.4), 0.42, 1.85);
  const t60 = clamp((0.85 + 3.7 * decay) * pitchFactor * art.decayMul, 0.12, 9);
  const bodyDecay = Math.exp(-6.9078 / (t60 * sr));
  const tineT60 = Math.max(0.05, t60 * 0.34 * art.tineDecayMul);
  const relMult = Math.exp(-art.releaseRate / sr);

  const gateSamples = Math.min(ctx.samples, Math.max(1, Math.floor(ctx.gate * sr)));
  const ring = clamp(t60 * 1.15 + 0.25, 0.3, 5.2);
  const usable = Math.min(ctx.samples, Math.ceil((ctx.gate + ring) * sr));
  if (usable <= 0) return;

  // Attack FM index: velocity + drive create the bark; the index decays quickly.
  const driveAmt = clamp01(drive + art.driveAdd);
  const bodyIndex = clamp(
    0.2 + 1.2 * vel * vel + 2.7 * driveAmt * (0.5 + 0.5 * vel) + art.indexAdd,
    0,
    7,
  ) * art.bodyMul;
  const idxTau = 0.15 + 0.34 * (1 - vel) + 0.2 * driveAmt;
  const idxDecay = Math.exp(-1 / (idxTau * sr));

  // Tine partials (skipped when above Nyquist).
  const contact = impact(ctx, f, bell, .52);
  const tineCount = TINE_RATIOS.length;
  const tineInc = new Float64Array(tineCount);
  const tineAmp = new Float64Array(tineCount);
  const tineDec = new Float64Array(tineCount);
  const tinePhase = new Float64Array(tineCount);
  const tineEnv = new Float64Array(tineCount);
  const tineVel = 0.28 + 0.72 * Math.pow(vel, 1.25);
  const tineGain = art.tineMul * tineVel * (0.3 + 0.95 * bell);
  let activeTines = 0;
  let tineSum = 0;
  for (let k = 0; k < tineCount; k++) {
    const i = inc * TINE_RATIOS[k]!;
    if (i <= 0 || i >= 0.45) continue;
    tineInc[activeTines] = i;
    tineAmp[activeTines] = TINE_AMPS[k]! * tineGain * contact.weight(i * sr);
    tineDec[activeTines] = Math.exp(-6.9078 / (Math.max(0.04, tineT60 * TINE_T60[k]!) * sr));
    tinePhase[activeTines] = ctx.rng.range(0, 1);
    tineEnv[activeTines] = 1;
    tineSum += tineAmp[activeTines]!;
    activeTines++;
  }

  const work = ctx.work;
  const attSamples = Math.max(1, Math.floor((0.0022 + 0.0045 * (1 - vel)) * art.attackMul * sr));
  const IDX_SUSTAIN = 0.24;
  let pc = 0;
  let pm = 0;
  let bodyEnv = 1;
  let idxState = 1 - .15 * contact.rebound;

  for (let i = 0; i < usable; i++) {
    if (i >= gateSamples) bodyEnv *= relMult;
    const ramp = i < attSamples ? i / attSamples : 1;
    const idx = bodyIndex * (IDX_SUSTAIN + (1 - IDX_SUSTAIN) * idxState);
    const body = Math.sin(TAU * pc + idx * Math.sin(TAU * pm));
    let x = body * bodyEnv;
    for (let k = 0; k < activeTines; k++) {
      x += tineAmp[k]! * tineEnv[k]! * Math.sin(TAU * tinePhase[k]!);
      tineEnv[k]! *= tineDec[k]!;
      if (i >= gateSamples) tineEnv[k]! *= relMult;
      let p = tinePhase[k]! + tineInc[k]!;
      if (p >= 1) p -= 1;
      tinePhase[k] = p;
    }
    work[i] = x * ramp;

    bodyEnv *= bodyDecay;
    idxState *= idxDecay;
    pc += inc;
    if (pc >= 1) pc -= 1;
    pm += inc;
    if (pm >= 1) pm -= 1;
  }

  // Hammer / tine clack: a tiny band-passed noise burst folded in before drive.
  const clickLevel = (0.05 + 0.2 * Math.pow(vel, 1.4)) * (0.45 + 0.75 * driveAmt) * bell * art.clickMul;
  if (clickLevel > 0.002) {
    const clickLen = Math.min(usable, Math.floor(0.026 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(
      sr,
      'bandpass',
      clamp(1500 + 2300 * bell + 700 * driveAmt, 600, 6500),
      1.1,
    );
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.003) * (1 - Math.exp(-t / 0.0003));
      work[i]! += bp.process(noise.next()) * env * clickLevel;
    }
  }

  // Pickup colour + tone + drive.
  const pre = 0.62 / (1 + 0.45 * tineSum);
  const driveG = 1 + 6.5 * driveAmt * (0.45 + 0.55 * vel) + Math.max(0, art.driveAdd) * 2.2;
  const invTanh = 1 / Math.tanh(driveG);
  const hp = new Biquad(sr, 'highpass', 55, 0.7);
  const bodyPeak = new Biquad(sr, 'peak', 230, 1.05, 2.2);
  const lp = new Biquad(
    sr,
    'lowpass',
    clamp(700 + 9500 * Math.pow(tone, 1.5) * (0.62 + 0.38 * vel) + 1300 * driveAmt, 400, sr * 0.45),
    0.72,
  );
  for (let i = 0; i < usable; i++) {
    let x = work[i]! * pre;
    x = bodyPeak.process(hp.process(x));
    x = lp.process(x);
    work[i] = Math.tanh(x * driveG) * invTanh;
  }

  // Stereo suitcase auto-pan (constant-power, scaled by width).
  const depth = clamp01(tremDepth * art.tremoloMul) * (0.15 + 0.85 * width);
  const basePan = clamp((note - 64) / 90, -0.22, 0.22) * width;
  const lfoStart = ctx.rng.range(0, TAU);
  const lfoInc = (TAU * tremRate) / sr;
  const fadeS = Math.min(Math.floor(0.22 * sr), Math.floor(usable / 3));
  const fadeStart = usable - fadeS;
  const outGain = 0.46 * art.gainMul * (0.16 + 0.84 * Math.pow(vel, 1.2));
  const left = ctx.out.left;
  const right = ctx.out.right;

  for (let i = 0; i < usable; i++) {
    let fade = 1;
    if (i >= fadeStart) fade = (usable - 1 - i) / (fadeS + 1);
    const ph = lfoStart + lfoInc * i;
    const pan = clamp(basePan + depth * Math.sin(ph), -1, 1);
    const theta = ((pan + 1) * Math.PI) / 4;
    // A touch of double-rate amplitude modulation, like the real suitcase pan circuit.
    const am = 1 - 0.12 * depth * Math.cos(2 * ph);
    const gain = work[i]! * outGain * fade * am;
    left[i]! += gain * Math.cos(theta) * Math.SQRT2;
    right[i]! += gain * Math.sin(theta) * Math.SQRT2;
  }
}

const demoMidnight: NoteEvent[] = [
  // 4 bars of neo-soul chords: Dm9 | G13 | Cmaj9 | Am9 (bass + 4-note voicing)
  { note: 'D2', at: 0, duration: 2.2, velocity: 0.6, articulation: 'soft' },
  { note: 'F3', at: 0.25, duration: 2.1, velocity: 0.5, articulation: 'tremolo' },
  { note: 'A3', at: 0.25, duration: 2.1, velocity: 0.52, articulation: 'tremolo', pan: -0.2 },
  { note: 'C4', at: 0.25, duration: 2.1, velocity: 0.56, articulation: 'tremolo', pan: 0.1 },
  { note: 'E4', at: 0.25, duration: 2.1, velocity: 0.62, articulation: 'tremolo', pan: 0.25 },

  { note: 'G2', at: 4, duration: 1.8, velocity: 0.78, articulation: 'bark' },
  { note: 'F3', at: 4.25, duration: 1.7, velocity: 0.52, articulation: 'tremolo', pan: -0.2 },
  { note: 'A3', at: 4.25, duration: 1.7, velocity: 0.54, articulation: 'tremolo' },
  { note: 'B3', at: 4.25, duration: 1.7, velocity: 0.56, articulation: 'tremolo', pan: 0.15 },
  { note: 'E4', at: 4.25, duration: 1.7, velocity: 0.66, articulation: 'tremolo', pan: 0.25 },

  { note: 'C2', at: 8, duration: 2.4, velocity: 0.58, articulation: 'soft' },
  { note: 'E3', at: 8.25, duration: 2.3, velocity: 0.5, articulation: 'tremolo', pan: -0.2 },
  { note: 'G3', at: 8.25, duration: 2.3, velocity: 0.52, articulation: 'tremolo' },
  { note: 'B3', at: 8.25, duration: 2.3, velocity: 0.56, articulation: 'tremolo', pan: 0.15 },
  { note: 'D4', at: 8.25, duration: 2.3, velocity: 0.64, articulation: 'bell', pan: 0.25 },

  { note: 'A1', at: 12, duration: 1.6, velocity: 0.66, articulation: 'muted' },
  { note: 'E3', at: 12.25, duration: 1.6, velocity: 0.5, articulation: 'tremolo', pan: -0.2 },
  { note: 'G3', at: 12.25, duration: 1.6, velocity: 0.52, articulation: 'tremolo' },
  { note: 'B3', at: 12.25, duration: 1.6, velocity: 0.56, articulation: 'tremolo', pan: 0.15 },
  { note: 'C4', at: 12.25, duration: 1.6, velocity: 0.64, articulation: 'bell', pan: 0.25 },
];

export const rhodes = defineInstrument({
  id: 'rhodes',
  name: 'Rhodes Electric Piano',
  family: 'keys',
  description:
    'A warm suitcase electric piano: FM body for the round fundamental, inharmonic tine partials for the glassy bell, and a velocity-reactive bark driven through a soft preamp. Classic stereo auto-pan tremolo included.',
  tags: ['electric', 'jazz', 'neo-soul', 'vintage', 'polyphonic', 'expressive'],
  params: [
    {
      key: 'bell',
      label: 'Tine / Bell',
      min: 0,
      max: 1,
      default: 0.15,
      step: 0.01,
      description: 'Level of the glassy inharmonic tine partials — from mellow body (0) to bright bell (1)',
    },
    {
      key: 'drive',
      label: 'Drive / Bark',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Preamp saturation and FM growl; higher values bark harder on loud notes',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Pickup low-pass — dark and smoky (0) to open and biting (1)',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How long the tines ring before fading — short stabs (0) to long singing chords (1)',
    },
    {
      key: 'tremoloRate',
      label: 'Tremolo Rate',
      min: 0.8,
      max: 8,
      default: 4.6,
      step: 0.1,
      unit: 'Hz',
      description: 'Speed of the suitcase stereo auto-pan',
    },
    {
      key: 'tremoloDepth',
      label: 'Tremolo Depth',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'How wide the auto-pan sweeps between left and right',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread of the auto-pan stage; 0 keeps the piano mono',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced electric piano with a gentle stereo shimmer' },
    { id: 'soft', label: 'Soft', description: 'Feather-light mellow touch: dark, round and barely any tine' },
    { id: 'bark', label: 'Bark', description: 'Hard struck note with driven FM growl and a biting attack' },
    { id: 'bell', label: 'Bell', description: 'Glassy, chime-like tine tone with a long ringing bell partial' },
    { id: 'tremolo', label: 'Stereo Tremolo', description: 'Deep suitcase auto-pan sweeping the note across the stereo field' },
    { id: 'muted', label: 'Muted', description: 'Short damped staccato with the damper pressed right after the attack' },
  ],
  defaultArticulation: 'natural',
  tail: 5.5,
  gain: 0.94,
  demos: [{ name: 'Midnight chords', bpm: 84, environment: 'studio', events: demoMidnight }],
  render: renderRhodes,
});
