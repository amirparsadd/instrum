import {
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  panGains,
  type NoteEvent,
  type VoiceContext,
} from '@instrum/core';

/**
 * FM Bell — classic 2-op / 4-op phase-modulation bells and chimes.
 *
 * One inharmonic carrier:modulator pair (e.g. 1:1.41) gives the metallic bell
 * core; a second modulator pair adds dense overtones, and an octave/twelfth
 * shimmer carrier supplies the glassy sparkle. Two slightly detuned voices are
 * spread across the stereo field for beating and width. The modulation index
 * falls with time and velocity, so hard strikes are bright and long rings bloom
 * into pure, hollow tones. Everything is phase recurrences + multiplicative
 * decays — cheap enough to ring for many seconds.
 */

interface BellArt {
  /** Multiplies the inharmonic carrier:modulator ratio. */
  ratioMul: number;
  /** Multiplies the modulation index (brightness). */
  indexMul: number;
  /** Multiplies the ring-out time. */
  decayMul: number;
  /** Multiplies the secondary modulator (overtone) depth. */
  overtoneMul: number;
  /** Multiplies the high shimmer layer. */
  shimmerMul: number;
  /** Attack ramp in seconds. */
  attack: number;
  /** Multiplies the modulation-index decay time. */
  idxTauMul: number;
  /** Multiplies the detune spread between the two voices. */
  detuneMul: number;
}

const ARTICULATIONS: Record<string, BellArt> = {
  bell: { ratioMul: 1, indexMul: 1, decayMul: 1, overtoneMul: 1, shimmerMul: 1, attack: 0.002, idxTauMul: 1, detuneMul: 1 },
  glass: { ratioMul: 2.03, indexMul: 0.7, decayMul: 0.85, overtoneMul: 0.3, shimmerMul: 1.7, attack: 0.0012, idxTauMul: 0.7, detuneMul: 1.15 },
  gong: { ratioMul: 0.74, indexMul: 1.45, decayMul: 2.0, overtoneMul: 1.7, shimmerMul: 0.35, attack: 0.012, idxTauMul: 1.9, detuneMul: 0.7 },
  soft: { ratioMul: 0.5, indexMul: 0.52, decayMul: 0.95, overtoneMul: 0.28, shimmerMul: 0.4, attack: 0.009, idxTauMul: 0.8, detuneMul: 0.9 },
  muted: { ratioMul: 1.41, indexMul: 0.95, decayMul: 0.16, overtoneMul: 0.5, shimmerMul: 0.2, attack: 0.0015, idxTauMul: 0.35, detuneMul: 0.5 },
};

const DEFAULT_ART: BellArt = ARTICULATIONS.bell!;

function renderBell(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const f0 = clamp(ctx.frequency, 18, sr * 0.24);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const ratioVar = clamp(ctx.p('ratio', 1.41), 0.25, 8);
  const brightness = clamp01(ctx.p('brightness', 0.39));
  const decay = clamp01(ctx.p('decay', 0.44));
  const detune = clamp01(ctx.p('detune', 0.3));
  const overtone = clamp01(ctx.p('overtone', 0.19));
  const shimmer = clamp01(ctx.p('shimmer', 0.3));
  const width = clamp01(ctx.p('width', 0.6));

  const nyq = sr * 0.5;
  const modRatio = clamp(ratioVar * art.ratioMul, 0.1, Math.max(0.15, (sr * 0.42) / f0));
  const ratio2Raw = modRatio * 2.37 + 0.62;
  const ratio2 = clamp(ratio2Raw, 0.2, Math.max(0.25, (sr * 0.4) / f0));

  // Keep FM sidebands under control: bandwidth ≈ (I + 1) * fmod + fc.
  const maxIdx = Math.max(0.25, (sr * 0.45 - f0) / (modRatio * f0) - 1);
  const maxIdx2 = Math.max(0.2, (sr * 0.44 - f0) / (ratio2 * f0) - 1);
  const velBright = 0.35 + 0.65 * vel;
  const baseIdx = clamp((0.65 + 3.7 * brightness + 1.7 * vel) * art.indexMul * velBright, 0, Math.min(9, maxIdx));
  const baseIdx2 = clamp((0.45 + 2.9 * overtone * (0.4 + 0.6 * brightness)) * art.overtoneMul * (0.5 + 0.5 * vel), 0, Math.min(5, maxIdx2));

  // Ring-out times: low notes and long decay settings ring much longer.
  const pitchScale = clamp(Math.pow(262 / f0, 0.34), 0.32, 2.2);
  const tauAmp = clamp((0.34 + decay * 2.1) * art.decayMul * pitchScale, 0.05, 7);
  const tauIdx = clamp((0.1 + 0.5 * brightness + 0.25 * decay) * art.idxTauMul * Math.sqrt(pitchScale), 0.025, 3.2);
  const tauOv = clamp(tauIdx * 0.55, 0.02, 1.8);
  const tauShim = clamp(tauAmp * 0.42, 0.03, 4);

  const ampStep = Math.exp(-1 / (tauAmp * sr));
  const idxStep = Math.exp(-1 / (tauIdx * sr));
  const ovStep = Math.exp(-1 / (tauOv * sr));
  const shStep = Math.exp(-1 / (tauShim * sr));
  const idxFloor = 0.14;
  const ovFloor = 0.08;

  // Two detuned main voices, spread by stereo width.
  const spreadCents = (1.5 + detune * 20) * art.detuneMul;
  const fA = f0 * Math.pow(2, -spreadCents / 1200);
  const fB = f0 * Math.pow(2, spreadCents / 1200);
  const incA = fA / sr;
  const incB = fB / sr;
  const incM1A = incA * modRatio;
  const incM1B = incB * modRatio;
  const incM2A = incA * ratio2;
  const incM2B = incB * ratio2;

  // Shimmer carrier: twelfth above, falling back to the octave, then off.
  let shimRatio = 3;
  if (f0 * 3 > nyq * 0.82) shimRatio = 2;
  const useShimmer = f0 * shimRatio <= nyq * 0.84;
  const incShim = useShimmer ? (f0 * shimRatio) / sr : 0;
  const shimGain = (0.05 + 0.5 * shimmer) * art.shimmerMul * (0.4 + 0.6 * vel);
  const idxShim = clamp((0.4 + 1.9 * brightness + 0.8 * shimmer) * Math.min(1, 9 / (f0 * shimRatio / 1800)), 0.1, 2.6);

  const [glA, grA] = panGains(-width * 0.95);
  const [glB, grB] = panGains(width * 0.95);

  let pcA = ctx.rng.range(0, 1);
  let pcB = pcA + 0.37 + ctx.rng.range(-0.08, 0.08);
  let pm1A = ctx.rng.range(0, 1);
  let pm1B = pm1A + 0.31;
  let pm2A = ctx.rng.range(0, 1);
  let pm2B = pm2A + 0.53;
  let psh = ctx.rng.range(0, 1);
  pcA -= Math.floor(pcA); pcB -= Math.floor(pcB);
  pm1A -= Math.floor(pm1A); pm1B -= Math.floor(pm1B);
  pm2A -= Math.floor(pm2A); pm2B -= Math.floor(pm2B);
  psh -= Math.floor(psh);

  const attackN = Math.max(1, Math.floor(art.attack * sr));
  const invAttack = 1 / attackN;
  const velGain = 0.15 + 0.85 * Math.pow(vel, 1.2);
  const master = 0.37 * velGain;
  const shimMaster = master * shimGain;

  let ampEnv = 1;
  let idxEnv = 1;
  let ovEnv = 1;
  let shEnv = 1;

  const left = ctx.out.left;
  const right = ctx.out.right;
  const total = ctx.samples;

  for (let i = 0; i < total; i++) {
    const ramp = i < attackN ? i * invAttack : 1;
    const amp = ampEnv * ramp;

    const m1A = Math.sin(TAU * pm1A);
    const m2A = Math.sin(TAU * pm2A);
    const cA = Math.sin(TAU * pcA + (baseIdx * (idxFloor + (1 - idxFloor) * idxEnv)) * m1A + baseIdx2 * (ovFloor + (1 - ovFloor) * ovEnv) * m2A);

    const m1B = Math.sin(TAU * pm1B);
    const m2B = Math.sin(TAU * pm2B);
    const cB = Math.sin(TAU * pcB + (baseIdx * (idxFloor + (1 - idxFloor) * idxEnv)) * m1B + baseIdx2 * (ovFloor + (1 - ovFloor) * ovEnv) * m2B);

    let sh = 0;
    if (useShimmer) {
      sh = Math.sin(TAU * psh + idxShim * (0.25 + 0.75 * shEnv) * m2B) * shEnv;
    }

    const l = glA * cA + glB * cB;
    const r = grA * cA + grB * cB;
    left[i] += master * amp * l + shimMaster * ramp * sh;
    right[i] += master * amp * r + shimMaster * ramp * sh;

    pcA += incA; if (pcA >= 1) pcA -= 1;
    pcB += incB; if (pcB >= 1) pcB -= 1;
    pm1A += incM1A; if (pm1A >= 1) pm1A -= 1;
    pm1B += incM1B; if (pm1B >= 1) pm1B -= 1;
    pm2A += incM2A; if (pm2A >= 1) pm2A -= 1;
    pm2B += incM2B; if (pm2B >= 1) pm2B -= 1;
    psh += incShim; if (psh >= 1) psh -= 1;

    ampEnv *= ampStep;
    idxEnv *= idxStep;
    ovEnv *= ovStep;
    shEnv *= shStep;

    if (i > attackN && ampEnv < 0.00022 && shEnv < 0.01) break;
  }

  // Long, click-free fade over the last fraction of a second of the buffer
  // (inactive for notes that already rang out; smooths very long gong tails).
  const fadeN = Math.min(total, Math.floor(0.5 * sr));
  for (let k = 0; k < fadeN; k++) {
    const g = k / fadeN;
    const idx = total - 1 - k;
    left[idx] *= g;
    right[idx] *= g;
  }
}

const demoChimes: NoteEvent[] = [
  // Em → Cmaj7 → Am → B7 crystalline melody over soft low chimes (bpm 80, 4 bars).
  { note: 'E3', at: 0, duration: 3, velocity: 0.55, articulation: 'bell' },
  { note: 'B4', at: 0.5, duration: 1.5, velocity: 0.62, articulation: 'glass', pan: 0.3 },
  { note: 'E5', at: 1.25, duration: 1, velocity: 0.58, articulation: 'glass', pan: -0.2 },
  { note: 'G4', at: 2.25, duration: 1, velocity: 0.5, articulation: 'soft', pan: 0.1 },
  { note: 'B4', at: 3.25, duration: 1, velocity: 0.6, articulation: 'bell', pan: 0.2 },
  { note: 'C3', at: 4, duration: 3, velocity: 0.55, articulation: 'soft' },
  { note: 'G4', at: 4.5, duration: 1.5, velocity: 0.58, articulation: 'bell', pan: -0.25 },
  { note: 'E5', at: 5.25, duration: 1.5, velocity: 0.62, articulation: 'glass', pan: 0.3 },
  { note: 'C5', at: 6.5, duration: 1, velocity: 0.56, articulation: 'bell', pan: 0.1 },
  { note: 'A2', at: 8, duration: 3, velocity: 0.58, articulation: 'soft' },
  { note: 'E4', at: 8.5, duration: 1.5, velocity: 0.6, articulation: 'bell', pan: 0.2 },
  { note: 'A4', at: 9.5, duration: 1.5, velocity: 0.58, articulation: 'glass', pan: -0.3 },
  { note: 'C5', at: 10.5, duration: 1, velocity: 0.62, articulation: 'bell', pan: 0.15 },
  { note: 'B4', at: 11.25, duration: 0.75, velocity: 0.64, articulation: 'muted', pan: -0.1 },
  { note: 'B2', at: 12, duration: 3, velocity: 0.6, articulation: 'soft' },
  { note: 'F#4', at: 12.5, duration: 1.5, velocity: 0.62, articulation: 'bell', pan: -0.2 },
  { note: 'B4', at: 13.25, duration: 1.5, velocity: 0.6, articulation: 'glass', pan: 0.3 },
  { note: 'E5', at: 14.5, duration: 2, velocity: 0.68, articulation: 'bell', pan: 0.05 },
];

const demoGong: NoteEvent[] = [
  // Slow temple-gong swells with glassy chimes answering above (bpm 80, 5 bars).
  { note: 'C2', at: 0, duration: 6, velocity: 0.72, articulation: 'gong', params: { decay: 0.8 } },
  { note: 'G2', at: 0.5, duration: 5, velocity: 0.56, articulation: 'gong', pan: -0.15 },
  { note: 'E5', at: 2.5, duration: 1.5, velocity: 0.5, articulation: 'glass', pan: 0.35 },
  { note: 'B5', at: 3.25, duration: 1.25, velocity: 0.46, articulation: 'glass', pan: -0.3 },
  { note: 'F2', at: 6, duration: 5, velocity: 0.64, articulation: 'gong', pan: 0.12 },
  { note: 'C4', at: 6.5, duration: 2, velocity: 0.55, articulation: 'bell', pan: 0.15 },
  { note: 'A4', at: 7.5, duration: 1.5, velocity: 0.52, articulation: 'glass', pan: -0.25 },
  { note: 'G2', at: 11, duration: 6, velocity: 0.68, articulation: 'gong', pan: -0.1 },
  { note: 'D5', at: 11.75, duration: 1.5, velocity: 0.5, articulation: 'glass', pan: 0.3 },
  { note: 'G4', at: 12.5, duration: 2, velocity: 0.6, articulation: 'bell', pan: -0.15 },
  { note: 'C3', at: 15, duration: 5, velocity: 0.75, articulation: 'gong', params: { overtone: 0.6 } },
];

export const fmBell = defineInstrument({
  id: 'fm-bell',
  name: 'FM Bell',
  family: 'electronic',
  description:
    'Classic 2-op and 4-op FM bells: inharmonic carrier-modulator pairs ring out with a bright index that cools into pure metal, over a glassy high shimmer layer and detuned stereo beating.',
  tags: ['fm', 'bell', 'chime', 'metallic', 'glassy', 'polyphonic'],
  params: [
    {
      key: 'ratio',
      label: 'Inharmonic Ratio',
      min: 0.5,
      max: 4,
      default: 1.41,
      step: 0.01,
      description: 'Carrier-to-modulator frequency ratio; 1.41 is the classic hollow bell, integers sound more metal-bar harmonic',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.39,
      step: 0.01,
      description: 'Initial modulation index and how fast the strike opens up: higher means brighter, more clangorous',
    },
    {
      key: 'decay',
      label: 'Ring Time',
      min: 0,
      max: 1,
      default: 0.44,
      step: 0.01,
      description: 'How long the bell is allowed to ring before fading to silence',
    },
    {
      key: 'detune',
      label: 'Detune / Shimmer',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Cents of detune between the paired voices, creating slow metallic beating',
    },
    {
      key: 'overtone',
      label: 'Overtone Modulator',
      min: 0,
      max: 1,
      default: 0.19,
      step: 0.01,
      description: 'Amount of the second, higher-ratio modulator pair — adds dense inharmonic overtones',
    },
    {
      key: 'shimmer',
      label: 'Shimmer Layer',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Level of the high twelfth/octave glassy partial layer that sparkles over the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'How widely the two detuned voices are spread across left and right',
    },
  ],
  articulations: [
    { id: 'bell', label: 'Bell', description: 'Classic bright chime: strong clangorous strike that cools into hollow metal with a long ring' },
    { id: 'glass', label: 'Glass', description: 'High-ratio crystalline bell with a pure tone, fast metallic attack and boosted glassy shimmer' },
    { id: 'gong', label: 'Gong', description: 'Low inharmonic ratio, dense overtones and a huge, slow, very long decay' },
    { id: 'soft', label: 'Soft Bell', description: 'Low modulation index, gentle mallet attack and a rounded, mellow tone' },
    { id: 'muted', label: 'Muted Bell', description: 'Short damped mallet bell with a quick decay and barely any ring' },
  ],
  defaultArticulation: 'bell',
  tail: 5.5,
  gain: 0.9,
  demos: [
    { name: 'Crystalline Chimes', bpm: 80, environment: 'ethereal', events: demoChimes },
    { name: 'Temple Gong Swell', bpm: 80, environment: 'hall', events: demoGong },
  ],
  render: renderBell,
});
