import {
  SVF,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscSaw,
  oscSine,
  softClip,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Analog Bass Synth.
 *
 * A fat, mono-style voltage bass (played polyphonically per note): band-limited
 * saw/square oscillator pair plus a sub oscillator into a resonant low-pass
 * with a snappy filter envelope and switchable pre-filter overdrive. Think
 * TB-303 meets Minimoog: acid squelch, hollow square, pure sub, portamento
 * glide, funky filter pluck and overdriven grit.
 */

type Wave = 'saw' | 'pulse' | 'sine';

interface BassArt {
  wave1: Wave;
  wave2: Wave;
  pw: number;
  g1: number;
  g2: number;
  detuneMul: number;
  subMul: number;
  envMul: number;
  envSus: number;
  /** Scales the decay variable for the filter envelope. */
  fDecayMul: number;
  /** Scales the decay variable for the amplitude envelope. */
  ampDecayMul: number;
  resMul: number;
  resAdd: number;
  baseMul: number;
  /** Added to the drive variable (can be negative for clean articulations). */
  driveAdd: number;
  glideSemis: number;
  filtAttack: number;
  ampAttack: number;
  sustain: number;
  release: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, BassArt> = {
  acid: {
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.62,
    g2: 0.24,
    detuneMul: 0.25,
    subMul: 0.75,
    envMul: 1.42,
    envSus: 0.05,
    fDecayMul: 0.9,
    ampDecayMul: 1.1,
    resMul: 1.05,
    resAdd: 1.6,
    baseMul: 1.1,
    driveAdd: 0.15,
    glideSemis: 0,
    filtAttack: 0.002,
    ampAttack: 0.003,
    sustain: 0.8,
    release: 0.04,
    gainMul: 0.95,
  },
  square: {
    wave1: 'pulse',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.6,
    g2: 0.42,
    detuneMul: 0.7,
    subMul: 1.2,
    envMul: 0.85,
    envSus: 0.24,
    fDecayMul: 1,
    ampDecayMul: 1.15,
    resMul: 0.85,
    resAdd: 0.3,
    baseMul: 0.66,
    driveAdd: 0,
    glideSemis: 0,
    filtAttack: 0.003,
    ampAttack: 0.004,
    sustain: 0.86,
    release: 0.05,
    gainMul: 1,
  },
  sub: {
    wave1: 'sine',
    wave2: 'sine',
    pw: 0.5,
    g1: 0.62,
    g2: 0.22,
    detuneMul: 0.3,
    subMul: 2,
    envMul: 0.14,
    envSus: 0.35,
    fDecayMul: 1.2,
    ampDecayMul: 1.3,
    resMul: 0.2,
    resAdd: 0,
    baseMul: 1.2,
    driveAdd: -0.3,
    glideSemis: 0,
    filtAttack: 0.006,
    ampAttack: 0.008,
    sustain: 0.93,
    release: 0.07,
    gainMul: 1,
  },
  glide: {
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.56,
    g2: 0.34,
    detuneMul: 0.4,
    subMul: 1,
    envMul: 1.08,
    envSus: 0.2,
    fDecayMul: 1,
    ampDecayMul: 1.1,
    resMul: 1.1,
    resAdd: 0.6,
    baseMul: 1,
    driveAdd: 0.05,
    glideSemis: 7,
    filtAttack: 0.003,
    ampAttack: 0.007,
    sustain: 0.84,
    release: 0.05,
    gainMul: 1,
  },
  pluck: {
    wave1: 'pulse',
    wave2: 'saw',
    pw: 0.3,
    g1: 0.56,
    g2: 0.42,
    detuneMul: 0.5,
    subMul: 0.8,
    envMul: 1.25,
    envSus: 0.04,
    fDecayMul: 0.4,
    ampDecayMul: 0.5,
    resMul: 1.15,
    resAdd: 1.2,
    baseMul: 1.05,
    driveAdd: 0.1,
    glideSemis: 0,
    filtAttack: 0.0015,
    ampAttack: 0.002,
    sustain: 0.38,
    release: 0.035,
    gainMul: 1,
  },
  drive: {
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.58,
    g2: 0.4,
    detuneMul: 0.6,
    subMul: 1.05,
    envMul: 0.95,
    envSus: 0.16,
    fDecayMul: 1,
    ampDecayMul: 1.1,
    resMul: 1.2,
    resAdd: 0.5,
    baseMul: 0.88,
    driveAdd: 0.6,
    glideSemis: 0,
    filtAttack: 0.0025,
    ampAttack: 0.003,
    sustain: 0.86,
    release: 0.05,
    gainMul: 0.9,
  },
};

function waveSample(w: Wave, phase: number, inc: number, pw: number, pwGain: number): number {
  if (w === 'saw') return oscSaw(phase, inc);
  if (w === 'pulse') return oscPulse(phase, inc, pw) * pwGain;
  return oscSine(phase);
}

function renderBass(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.acid;

  const cutoff = clamp(ctx.p('cutoff', 275), 60, 4000);
  const resonance = clamp(ctx.p('resonance', 5), 0.5, 12);
  const filterEnv = clamp01(ctx.p('filterEnv', 0.44));
  const decay = clamp(ctx.p('decay', 0.28), 0.04, 1.2);
  const subLevel = clamp01(ctx.p('subLevel', 0.5));
  const driveParam = clamp01(ctx.p('drive', 0.41));
  const glideTime = clamp(ctx.p('glideTime', 0.08), 0, 0.5);

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const gateN = Math.min(samples, Math.max(1, Math.floor(gateSec * sr)));
  const f0 = clamp(ctx.frequency, 24, Math.min(sr * 0.23, 5000));
  const maxCut = sr * 0.44;

  const drive = clamp01(driveParam + art.driveAdd);
  const driveOn = drive > 0.001;
  const keyMul = Math.pow(2, clamp((ctx.note - 36) / 12, -2, 2.5) * 0.26);
  // Overdrive adds a little extra bite by nudging the filter open.
  const baseCut = clamp(cutoff * art.baseMul * keyMul * (0.5 + 0.5 * vel) * (1 + 0.22 * drive), 40, maxCut);
  const envOct = filterEnv * art.envMul * (0.3 + 0.7 * vel) * 4.2;

  const filtAttack = Math.max(0.0006, art.filtAttack);
  const envTau = Math.max(0.016, decay * art.fDecayMul);
  const envSus = art.envSus;
  const envRelTau = 0.04;
  const envGate =
    gateSec <= filtAttack
      ? gateSec / filtAttack
      : envSus + (1 - envSus) * Math.exp(-(gateSec - filtAttack) / envTau);
  const fEnvAt = (t: number): number => {
    if (t <= filtAttack) return t / filtAttack;
    if (t <= gateSec) return envSus + (1 - envSus) * Math.exp(-(t - filtAttack) / envTau);
    return envGate * Math.exp(-(t - gateSec) / envRelTau);
  };

  const q = clamp(resonance * art.resMul + art.resAdd, 0.55, 16);
  const resComp = 1 / (1 + 0.11 * Math.max(0, q - 1.2));

  const driveGain = 1 + drive * 9;
  const driveComp = 1 / (0.55 + 0.45 * driveGain);

  // Small articulation-specific offset between the two oscillators for analog thickness.
  const osc2Ratio = Math.pow(2, (art.detuneMul * 9) / 1200);
  const pw = art.pw;
  const pwGain = pw <= 0.5 ? 0.5 / (1 - pw) : 1;

  const glideSemis = art.glideSemis;
  const glideTau = glideSemis > 0 ? Math.max(0.0006, glideTime * 0.35) : 0.0001;
  const glideStart = Math.pow(2, -glideSemis / 12);

  const attInc = 1 / Math.max(1, art.ampAttack * sr);
  const ampSus = art.sustain;
  const ampDecCoef = Math.exp(-1 / Math.max(1, decay * art.ampDecayMul * 1.15 * sr));
  const relCoef = Math.exp(-1 / Math.max(1, art.release * 0.55 * sr));
  const subRatio = f0 >= 55 ? 0.5 : 1;
  const subGain = 0.85 * subLevel * art.subMul;
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.2)) * art.gainMul * resComp;

  const L = ctx.out.left;
  const R = ctx.out.right;
  const filt = new SVF(sr, 'lp');

  const start = ctx.rng.range(0, 1);
  let ph1 = start;
  let ph2 = (start + 0.41) % 1;
  let phSub = (start + 0.73) % 1;

  let amp = 0;
  let inAttack = true;
  let cut = baseCut;
  let last = samples;
  const BLOCK_MASK = 15;

  for (let i = 0; i < samples; i++) {
    const t = i / sr;

    if (i < gateN) {
      if (inAttack) {
        amp += attInc;
        if (amp >= 1) {
          amp = 1;
          inAttack = false;
        }
      } else if (amp > ampSus) {
        amp = ampSus + (amp - ampSus) * ampDecCoef;
      }
    } else {
      inAttack = false;
      amp *= relCoef;
      if (amp < 2e-4) {
        last = i;
        break;
      }
    }

    const onBlock = (i & BLOCK_MASK) === 0;
    if (onBlock) {
      cut = baseCut * (1 + envOct * fEnvAt(t + 0.0002));
      if (cut > maxCut) cut = maxCut;
    }

    let ratio = 1;
    if (glideSemis > 0) ratio = glideStart + (1 - glideStart) * (1 - Math.exp(-t / glideTau));
    const inc = (f0 * ratio) / sr;
    const inc2 = inc * osc2Ratio;

    const s1 = waveSample(art.wave1, ph1, inc, pw, pwGain);
    const s2 = waveSample(art.wave2, ph2, inc2, pw, pwGain);
    const sub = oscSine(phSub);

    ph1 += inc;
    if (ph1 >= 1) ph1 -= 1;
    ph2 += inc2;
    if (ph2 >= 1) ph2 -= 1;
    phSub += inc * subRatio;
    if (phSub >= 1) phSub -= 1;

    let x = s1 * art.g1 + s2 * art.g2 + sub * subGain;
    if (driveOn) x = softClip(x * driveGain) * driveComp;

    const y = onBlock ? filt.process(x, cut, q) : filt.process(x);
    // Gentle output safety saturation that only engages on hot resonance/drive peaks.
    const out = softClip(y * 1.15) * (1 / 1.05) * amp * velGain;
    L[i] = out;
    R[i] = out;
  }

  const fadeN = Math.min(last, Math.floor(0.012 * sr));
  for (let j = 0; j < fadeN; j++) {
    const k = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= k;
    R[idx] *= k;
  }
}

const demoSquelch: NoteEvent[] = [
  { note: 'A1', at: 0, duration: 0.42, velocity: 0.86, articulation: 'acid', params: { cutoff: 240, resonance: 9, filterEnv: 0.78, decay: 0.2 } },
  { note: 'A1', at: 0.5, duration: 0.42, velocity: 0.68, articulation: 'acid', params: { cutoff: 240, resonance: 9, filterEnv: 0.78, decay: 0.2 } },
  { note: 'A1', at: 1, duration: 0.42, velocity: 0.8, articulation: 'acid', params: { cutoff: 380, resonance: 9.5, filterEnv: 0.78, decay: 0.2 } },
  { note: 'A2', at: 1.5, duration: 0.42, velocity: 0.86, articulation: 'glide', params: { glideTime: 0.07 } },
  { note: 'A1', at: 2, duration: 0.42, velocity: 0.86, articulation: 'acid', params: { cutoff: 240, resonance: 9, filterEnv: 0.78, decay: 0.2 } },
  { note: 'A1', at: 2.5, duration: 0.42, velocity: 0.66, articulation: 'acid', params: { cutoff: 240, resonance: 9, filterEnv: 0.78, decay: 0.2 } },
  { note: 'C2', at: 3, duration: 0.42, velocity: 0.8, articulation: 'acid', params: { cutoff: 480, resonance: 10, filterEnv: 0.8, decay: 0.2 } },
  { note: 'A1', at: 3.5, duration: 0.42, velocity: 0.74, articulation: 'acid', params: { cutoff: 300, resonance: 9, filterEnv: 0.78, decay: 0.2 } },
  { note: 'A1', at: 4, duration: 0.42, velocity: 0.86, articulation: 'acid', params: { cutoff: 560, resonance: 10.5, filterEnv: 0.82, decay: 0.19 } },
  { note: 'A1', at: 4.5, duration: 0.42, velocity: 0.66, articulation: 'acid', params: { cutoff: 560, resonance: 10.5, filterEnv: 0.82, decay: 0.19 } },
  { note: 'D2', at: 5.5, duration: 0.42, velocity: 0.86, articulation: 'glide', params: { glideTime: 0.06 } },
  { note: 'A1', at: 6, duration: 0.42, velocity: 0.82, articulation: 'acid', params: { cutoff: 640, resonance: 10, filterEnv: 0.8, decay: 0.2 } },
  { note: 'E2', at: 6.5, duration: 0.42, velocity: 0.8, articulation: 'acid', params: { cutoff: 760, resonance: 10.5, filterEnv: 0.82, decay: 0.18 } },
  { note: 'E2', at: 7, duration: 0.42, velocity: 0.82, articulation: 'acid', params: { cutoff: 860, resonance: 11, filterEnv: 0.85, decay: 0.17 } },
  { note: 'D2', at: 7.5, duration: 0.42, velocity: 0.8, articulation: 'acid', params: { cutoff: 600, resonance: 10, filterEnv: 0.8, decay: 0.2 } },
  { note: 'A1', at: 8, duration: 0.9, velocity: 0.86, articulation: 'acid', params: { cutoff: 700, resonance: 11, filterEnv: 0.84, decay: 0.24 } },
  { note: 'A2', at: 9, duration: 0.45, velocity: 0.84, articulation: 'glide', params: { glideTime: 0.08 } },
  { note: 'C2', at: 10, duration: 0.9, velocity: 0.82, articulation: 'acid', params: { cutoff: 760, resonance: 11, filterEnv: 0.84, decay: 0.24 } },
  { note: 'E2', at: 11, duration: 0.9, velocity: 0.82, articulation: 'acid', params: { cutoff: 820, resonance: 11, filterEnv: 0.86, decay: 0.22 } },
  { note: 'A1', at: 12, duration: 3.5, velocity: 0.9, articulation: 'acid', params: { cutoff: 420, resonance: 10, filterEnv: 0.85, decay: 0.26 } },
];

const demoFunk: NoteEvent[] = [
  // Bar 1: funky plucks, square answer and a rubbery glide
  { note: 'E1', at: 0, duration: 0.4, velocity: 0.86, articulation: 'pluck' },
  { note: 'E1', at: 0.75, duration: 0.3, velocity: 0.62, articulation: 'pluck' },
  { note: 'G1', at: 1.5, duration: 0.4, velocity: 0.78, articulation: 'square' },
  { note: 'A1', at: 2.25, duration: 0.22, velocity: 0.74, articulation: 'pluck' },
  { note: 'B1', at: 2.75, duration: 0.22, velocity: 0.72, articulation: 'pluck' },
  { note: 'D2', at: 3.5, duration: 0.5, velocity: 0.8, articulation: 'glide' },
  // Bar 2: drive accents and a square turnaround
  { note: 'E1', at: 4, duration: 0.4, velocity: 0.86, articulation: 'pluck' },
  { note: 'E1', at: 4.75, duration: 0.3, velocity: 0.62, articulation: 'pluck' },
  { note: 'E2', at: 5.5, duration: 0.45, velocity: 0.86, articulation: 'drive' },
  { note: 'D2', at: 6.25, duration: 0.3, velocity: 0.78, articulation: 'square' },
  { note: 'E2', at: 6.75, duration: 0.25, velocity: 0.74, articulation: 'pluck' },
  // Bar 3: sub drop and climbing plucks into a glide
  { note: 'E1', at: 8, duration: 0.4, velocity: 0.86, articulation: 'pluck' },
  { note: 'E1', at: 8.75, duration: 0.3, velocity: 0.62, articulation: 'pluck' },
  { note: 'G1', at: 9.5, duration: 0.5, velocity: 0.82, articulation: 'sub' },
  { note: 'A1', at: 10.25, duration: 0.22, velocity: 0.74, articulation: 'pluck' },
  { note: 'B1', at: 10.75, duration: 0.22, velocity: 0.72, articulation: 'pluck' },
  { note: 'E2', at: 11.5, duration: 0.45, velocity: 0.82, articulation: 'glide' },
  // Bar 4: sub walk back down to a driven E
  { note: 'A1', at: 12, duration: 0.5, velocity: 0.82, articulation: 'sub' },
  { note: 'B1', at: 12.75, duration: 0.5, velocity: 0.78, articulation: 'sub' },
  { note: 'E1', at: 14, duration: 1.75, velocity: 0.9, articulation: 'drive' },
];

export const synthBass = defineInstrument({
  id: 'synth-bass',
  name: 'Analog Bass Synth',
  family: 'electronic',
  description:
    'A fat mono-style analog bass with saw/square oscillators, a sine sub and a snappy resonant low-pass that can be pushed into overdrive. From squelchy 303 acid and hollow square to deep pure sub, gliding portamento, funky plucks and gritty drive.',
  tags: ['analog', 'bass', 'synthesizer', 'acid', 'funk', 'electronic'],
  params: [
    {
      key: 'cutoff',
      label: 'Cutoff',
      min: 80,
      max: 3500,
      default: 130,
      step: 5,
      unit: 'Hz',
      description: 'Base low-pass frequency — the starting point the filter envelope sweeps up from',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0.5,
      max: 12,
      default: 5,
      step: 0.1,
      description: 'Filter feedback — adds acid bite and a rubbery resonant peak',
    },
    {
      key: 'filterEnv',
      label: 'Filter Envelope',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'How far the envelope opens the filter on the attack of each note',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0.04,
      max: 1.2,
      default: 0.28,
      step: 0.01,
      unit: 's',
      description: 'Decay time of the filter sweep and amplitude settling',
    },
    {
      key: 'subLevel',
      label: 'Sub Level',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Amount of sine sub oscillator an octave below the note',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.02,
      step: 0.01,
      description: 'Pre-filter overdrive — thickens and grinds the oscillators before the filter',
    },
    {
      key: 'glideTime',
      label: 'Glide Time',
      min: 0,
      max: 0.5,
      default: 0.08,
      step: 0.005,
      unit: 's',
      description: 'Portamento time for the Glide articulation sliding up from a fifth below',
    },
  ],
  articulations: [
    { id: 'acid', label: 'Acid', description: 'Bright, high-resonance sweeping filter with 303-style squelch' },
    { id: 'square', label: 'Square', description: 'Hollow, round 50% square-wave bass with a strong sub' },
    { id: 'sub', label: 'Sub Sine', description: 'Deep, pure sine sub bass with no edge or grit' },
    { id: 'glide', label: 'Glide', description: 'Portamento slide from a fifth below — rubbery and legato' },
    { id: 'pluck', label: 'Funk Pluck', description: 'Short, percussive resonant filter pluck for funky lines' },
    { id: 'drive', label: 'Overdrive', description: 'Heavily overdriven, gritty saturated bass' },
  ],
  defaultArticulation: 'acid',
  tail: 1,
  gain: 0.92,
  demos: [
    { name: 'Acid house bassline', bpm: 124, environment: 'studio', events: demoSquelch },
    { name: 'Funky synth bass groove', bpm: 104, environment: 'studio', events: demoFunk },
  ],
  render: renderBass,
});
