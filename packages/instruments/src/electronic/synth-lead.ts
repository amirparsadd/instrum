import {
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscSaw,
  oscSine,
  softClip,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Analog Lead Synth.
 *
 * Classic monophonic-style voltage-analog lead, playable polyphonically per
 * note: two detuned saw/pulse oscillators, a sine sub oscillator, and a
 * resonant 2-pole state-variable low-pass driven by a per-note filter envelope
 * with key tracking and velocity brightness. Six articulations reshape the
 * signal path: natural saw lead, portamento glide from a fourth below, hollow
 * 25% pulse, screaming acid resonance, slow brass filter swell and a soft pure
 * sine lead.
 */

type Wave = 'saw' | 'pulse' | 'sine';

interface LeadArt {
  wave1: Wave;
  wave2: Wave;
  /** Pulse width used when a wave is 'pulse'. */
  pw: number;
  /** Mix gain of oscillator 1 / oscillator 2. */
  g1: number;
  g2: number;
  /** Scales the detune variable for oscillator 2. */
  detuneMul: number;
  /** Second oscillator plays an octave above (sine lead). */
  oct2: boolean;
  subMul: number;
  /** Stereo spread of the oscillator pair (0 = mono, 1 = wide). */
  spread: number;
  envMul: number;
  envAttack: number;
  envSus: number;
  decayMul: number;
  resMul: number;
  resAdd: number;
  baseMul: number;
  drive: number;
  vibSemis: number;
  vibRate: number;
  vibDelay: number;
  glideSemis: number;
  ampAttack: number;
  sustain: number;
  release: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, LeadArt> = {
  natural: {
    wave1: 'saw',
    wave2: 'saw',
    pw: 0.5,
    g1: 0.54,
    g2: 0.44,
    detuneMul: 1,
    oct2: false,
    subMul: 1,
    spread: 0.8,
    envMul: 1,
    envAttack: 0.004,
    envSus: 0.22,
    decayMul: 1,
    resMul: 1,
    resAdd: 0,
    baseMul: 1,
    drive: 0.15,
    vibSemis: 0.09,
    vibRate: 5.6,
    vibDelay: 0.28,
    glideSemis: 0,
    ampAttack: 0.006,
    sustain: 0.78,
    release: 0.05,
    gainMul: 1,
  },
  glide: {
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.52,
    g2: 0.4,
    detuneMul: 0.5,
    oct2: false,
    subMul: 1.05,
    spread: 0.6,
    envMul: 1.05,
    envAttack: 0.005,
    envSus: 0.26,
    decayMul: 1.05,
    resMul: 1.05,
    resAdd: 0.4,
    baseMul: 1.03,
    drive: 0.15,
    vibSemis: 0.07,
    vibRate: 5.3,
    vibDelay: 0.36,
    glideSemis: 5,
    ampAttack: 0.009,
    sustain: 0.8,
    release: 0.055,
    gainMul: 1,
  },
  pulse: {
    wave1: 'pulse',
    wave2: 'pulse',
    pw: 0.25,
    g1: 0.56,
    g2: 0.46,
    detuneMul: 0.8,
    oct2: false,
    subMul: 0.9,
    spread: 0.9,
    envMul: 1.05,
    envAttack: 0.004,
    envSus: 0.2,
    decayMul: 0.95,
    resMul: 1.1,
    resAdd: 0.3,
    baseMul: 1.02,
    drive: 0.1,
    vibSemis: 0.12,
    vibRate: 5.9,
    vibDelay: 0.22,
    glideSemis: 0,
    ampAttack: 0.005,
    sustain: 0.8,
    release: 0.05,
    gainMul: 1,
  },
  acid: {
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.56,
    g2: 0.38,
    detuneMul: 0.35,
    oct2: false,
    subMul: 0.8,
    spread: 0.5,
    envMul: 1.5,
    envAttack: 0.003,
    envSus: 0.04,
    decayMul: 0.68,
    resMul: 2.5,
    resAdd: 4.5,
    baseMul: 1.02,
    drive: 0.6,
    vibSemis: 0.03,
    vibRate: 6.2,
    vibDelay: 0.4,
    glideSemis: 0,
    ampAttack: 0.004,
    sustain: 0.74,
    release: 0.045,
    gainMul: 0.95,
  },
  brass: {
    wave1: 'saw',
    wave2: 'saw',
    pw: 0.5,
    g1: 0.52,
    g2: 0.46,
    detuneMul: 1.15,
    oct2: false,
    subMul: 0.95,
    spread: 0.7,
    envMul: 1.18,
    envAttack: 0.085,
    envSus: 0.48,
    decayMul: 1.1,
    resMul: 0.65,
    resAdd: 0,
    baseMul: 0.95,
    drive: 0.2,
    vibSemis: 0.05,
    vibRate: 5.2,
    vibDelay: 0.32,
    glideSemis: 0,
    ampAttack: 0.034,
    sustain: 0.74,
    release: 0.065,
    gainMul: 1,
  },
  sine: {
    wave1: 'sine',
    wave2: 'sine',
    pw: 0.5,
    g1: 0.66,
    g2: 0.13,
    detuneMul: 0.6,
    oct2: true,
    subMul: 1.15,
    spread: 0.3,
    envMul: 0.22,
    envAttack: 0.02,
    envSus: 0.4,
    decayMul: 1.3,
    resMul: 0.15,
    resAdd: 0,
    baseMul: 1.6,
    drive: 0,
    vibSemis: 0.16,
    vibRate: 5.2,
    vibDelay: 0.25,
    glideSemis: 0,
    ampAttack: 0.02,
    sustain: 0.88,
    release: 0.06,
    gainMul: 0.8,
  },
};

function waveSample(w: Wave, phase: number, inc: number, pw: number, pwGain: number): number {
  if (w === 'saw') return oscSaw(phase, inc);
  if (w === 'pulse') return oscPulse(phase, inc, pw) * pwGain;
  return oscSine(phase);
}

function renderLead(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.natural!;

  const cutoff = clamp(ctx.p('cutoff', 2970), 120, 9000);
  const resonance = clamp(ctx.p('resonance', 1.3), 0.5, 16);
  const filterEnv = clamp01(ctx.p('filterEnv', 0.71));
  const decay = clamp(ctx.p('decay', 0.35), 0.04, 1.5);
  const detune = clamp(ctx.p('detune', 12), 0, 40);
  const subLevel = clamp01(ctx.p('subLevel', 0.35));
  const glideTime = clamp(ctx.p('glideTime', 0.09), 0, 0.5);

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const gateN = Math.min(samples, Math.max(1, Math.floor(gateSec * sr)));
  const f0 = clamp(ctx.frequency, 24, Math.min(sr * 0.21, 6000));
  const maxCut = sr * 0.44;

  // Key-tracked, velocity-brightened base cutoff.
  const keyMul = Math.pow(2, clamp((ctx.note - 60) / 12, -3, 3) * 0.32);
  const baseCut = clamp(cutoff * art.baseMul * keyMul * (0.55 + 0.45 * vel), 60, maxCut);
  const envOct = filterEnv * art.envMul * (0.35 + 0.65 * vel) * 3.6;

  const envAttack = Math.max(0.0008, art.envAttack);
  const envTau = Math.max(0.018, decay * art.decayMul);
  const envSus = art.envSus;
  const envRelTau = 0.06;
  const envGate =
    gateSec <= envAttack
      ? gateSec / envAttack
      : envSus + (1 - envSus) * Math.exp(-(gateSec - envAttack) / envTau);
  const fEnvAt = (t: number): number => {
    if (t <= envAttack) return t / envAttack;
    if (t <= gateSec) return envSus + (1 - envSus) * Math.exp(-(t - envAttack) / envTau);
    return envGate * Math.exp(-(t - gateSec) / envRelTau);
  };

  const q = clamp(resonance * art.resMul + art.resAdd, 0.55, 16);
  const resComp = 1 / (1 + 0.13 * Math.max(0, q - 1.2));
  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.25)) * art.gainMul * resComp;

  const dRatio = Math.pow(2, (detune * art.detuneMul) / 1200) * (art.oct2 ? 2 : 1);
  const pw = art.pw;
  const pwGain = pw <= 0.5 ? 0.5 / (1 - pw) : 1;

  const glideSemis = art.glideSemis;
  const glideTau = glideSemis > 0 ? Math.max(0.0006, glideTime * 0.33) : 0.0001;
  const glideStart = Math.pow(2, -glideSemis / 12);
  const vibDelta = art.vibSemis * 0.0578; // semitones -> approximate ratio deviation
  const vibDelay = art.vibDelay;
  const vibRate = art.vibRate;

  const driveOn = art.drive > 0;
  const driveGain = 1 + art.drive * 5.5;
  const driveComp = 1 / (0.55 + 0.45 * driveGain);

  const attInc = 1 / Math.max(1, art.ampAttack * sr);
  const ampSus = art.sustain;
  const ampDecCoef = Math.exp(-1 / Math.max(1, decay * 1.5 * sr));
  const relCoef = Math.exp(-1 / Math.max(1, art.release * sr));
  const subGain = 0.52 * subLevel * art.subMul;

  const spreadAmt = art.spread * 0.28;
  const aL = art.g1 * (0.5 + spreadAmt);
  const aR = art.g1 * (0.5 - spreadAmt);
  const bL = art.g2 * (0.5 - spreadAmt);
  const bR = art.g2 * (0.5 + spreadAmt);

  const L = ctx.out.left;
  const R = ctx.out.right;
  const fL = new SVF(sr, 'lp');
  const fR = new SVF(sr, 'lp');

  const start = ctx.rng.range(0, 1);
  let ph1 = start;
  let ph2 = (start + 0.37) % 1;
  let phSub = (start + 0.61) % 1;

  let amp = 0;
  let inAttack = true;
  let cut = baseCut;
  let last = samples;
  const BLOCK_MASK = 15;

  for (let i = 0; i < samples; i++) {
    const t = i / sr;

    // Amplitude envelope: linear attack, exponential decay to sustain, release after gate.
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
      const e = fEnvAt(t + 0.0002);
      cut = baseCut * (1 + envOct * e);
      if (cut > maxCut) cut = maxCut;
    }

    // Pitch: portamento, then delayed vibrato.
    let ratio = 1;
    if (glideSemis > 0) ratio = glideStart + (1 - glideStart) * (1 - Math.exp(-t / glideTau));
    if (vibDelta > 0) {
      const ve = smoothstep(vibDelay, vibDelay + 0.22, t);
      if (ve > 0) ratio *= 1 + vibDelta * ve * Math.sin(TAU * vibRate * t);
    }
    const inc = (f0 * ratio) / sr;
    const inc2 = inc * dRatio;

    const s1 = waveSample(art.wave1, ph1, inc, pw, pwGain);
    const s2 = waveSample(art.wave2, ph2, inc2, pw, pwGain);
    const sub = oscSine(phSub);

    ph1 += inc;
    if (ph1 >= 1) ph1 -= 1;
    ph2 += inc2;
    if (ph2 >= 1) ph2 -= 1;
    phSub += inc * 0.5;
    if (phSub >= 1) phSub -= 1;

    const center = sub * subGain;
    let xL = s1 * aL + s2 * bL + center;
    let xR = s1 * aR + s2 * bR + center;
    if (driveOn) {
      xL = softClip(xL * driveGain) * driveComp;
      xR = softClip(xR * driveGain) * driveComp;
    }

    const yL = onBlock ? fL.process(xL, cut, q) : fL.process(xL);
    const yR = onBlock ? fR.process(xR, cut, q) : fR.process(xR);
    const g = amp * velGain;
    L[i] = yL * g;
    R[i] = yR * g;
  }

  // Fade the rendered tail to guarantee a click-free ending.
  const fadeN = Math.min(last, Math.floor(0.015 * sr));
  for (let j = 0; j < fadeN; j++) {
    const k = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= k;
    R[idx] *= k;
  }
}

const demoMelody: NoteEvent[] = [
  { note: 'A4', at: 0, duration: 0.75, velocity: 0.78, articulation: 'natural' },
  { note: 'E5', at: 0.75, duration: 0.75, velocity: 0.82, articulation: 'natural' },
  { note: 'D5', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'C5', at: 2, duration: 1, velocity: 0.76, articulation: 'natural' },
  { note: 'B4', at: 3, duration: 0.5, velocity: 0.68, articulation: 'pulse' },
  { note: 'C5', at: 3.5, duration: 0.5, velocity: 0.72, articulation: 'pulse' },
  { note: 'A4', at: 4, duration: 1.5, velocity: 0.8, articulation: 'natural' },
  { note: 'C5', at: 5.5, duration: 1, velocity: 0.8, articulation: 'glide' },
  { note: 'E5', at: 6.5, duration: 0.5, velocity: 0.8, articulation: 'pulse' },
  { note: 'G5', at: 7, duration: 0.5, velocity: 0.84, articulation: 'pulse' },
  { note: 'E5', at: 7.5, duration: 0.5, velocity: 0.76, articulation: 'pulse' },
  { note: 'A3', at: 8, duration: 0.5, velocity: 0.8, articulation: 'acid' },
  { note: 'A3', at: 8.5, duration: 0.5, velocity: 0.7, articulation: 'acid' },
  { note: 'C4', at: 9, duration: 0.5, velocity: 0.76, articulation: 'acid' },
  { note: 'E4', at: 9.5, duration: 0.5, velocity: 0.8, articulation: 'acid' },
  { note: 'D4', at: 10, duration: 0.5, velocity: 0.74, articulation: 'acid' },
  { note: 'E4', at: 10.5, duration: 1, velocity: 0.82, articulation: 'acid' },
  { note: 'C4', at: 12, duration: 1.5, velocity: 0.72, articulation: 'brass' },
  { note: 'E4', at: 13.5, duration: 0.5, velocity: 0.76, articulation: 'brass' },
  { note: 'A4', at: 14, duration: 2, velocity: 0.82, articulation: 'brass' },
];

const ACID_1 = { cutoff: 1400, resonance: 7, filterEnv: 0.75, decay: 0.26 };
const ACID_2 = { cutoff: 1650, resonance: 6.5, filterEnv: 0.82, decay: 0.24 };

const demoAcidSolo: NoteEvent[] = [
  { note: 'A2', at: 0, duration: 0.5, velocity: 0.82, articulation: 'acid', params: ACID_1 },
  { note: 'A2', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'acid', params: ACID_1 },
  { note: 'C3', at: 1, duration: 0.5, velocity: 0.76, articulation: 'acid', params: ACID_1 },
  { note: 'D3', at: 1.5, duration: 0.5, velocity: 0.78, articulation: 'acid', params: ACID_1 },
  { note: 'Eb3', at: 2, duration: 0.75, velocity: 0.84, articulation: 'acid', params: ACID_1 },
  { note: 'D3', at: 2.75, duration: 0.25, velocity: 0.68, articulation: 'acid', params: ACID_1 },
  { note: 'C3', at: 3, duration: 0.5, velocity: 0.74, articulation: 'acid', params: ACID_1 },
  { note: 'A2', at: 3.5, duration: 0.5, velocity: 0.76, articulation: 'glide', params: { glideTime: 0.18 } },
  { note: 'A2', at: 4, duration: 0.5, velocity: 0.82, articulation: 'acid', params: ACID_1 },
  { note: 'C3', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'acid', params: ACID_1 },
  { note: 'E3', at: 5, duration: 0.5, velocity: 0.8, articulation: 'acid', params: ACID_1 },
  { note: 'G3', at: 5.5, duration: 0.5, velocity: 0.84, articulation: 'acid', params: ACID_1 },
  { note: 'A3', at: 8, duration: 0.5, velocity: 0.82, articulation: 'acid', params: ACID_2 },
  { note: 'C4', at: 8.5, duration: 0.5, velocity: 0.76, articulation: 'acid', params: ACID_2 },
  { note: 'D4', at: 9, duration: 0.5, velocity: 0.8, articulation: 'acid', params: ACID_2 },
  { note: 'Eb4', at: 9.5, duration: 0.75, velocity: 0.86, articulation: 'acid', params: ACID_2 },
  { note: 'E5', at: 12, duration: 1, velocity: 0.76, articulation: 'sine' },
  { note: 'D5', at: 13, duration: 0.5, velocity: 0.7, articulation: 'sine' },
  { note: 'C5', at: 13.5, duration: 0.5, velocity: 0.72, articulation: 'sine' },
  { note: 'A4', at: 14, duration: 1.75, velocity: 0.78, articulation: 'glide', params: { glideTime: 0.16 } },
];

export const synthLead = defineInstrument({
  id: 'synth-lead',
  name: 'Analog Lead Synth',
  family: 'electronic',
  description:
    'A hot-rodded analog voltage lead: two detuned saw or pulse oscillators, a sine sub and a resonant state-variable low-pass with its own envelope. Singing portamento, hollow 25% pulse, squelchy acid resonance, brassy filter swells and a pure sine voice.',
  tags: ['analog', 'lead', 'synthesizer', 'retro', '80s', 'acid'],
  params: [
    {
      key: 'cutoff',
      label: 'Cutoff',
      min: 150,
      max: 8000,
      default: 6020,
      step: 10,
      unit: 'Hz',
      description: 'Base low-pass frequency before the filter envelope opens it further',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0.5,
      max: 14,
      default: 2.2,
      step: 0.1,
      description: 'Filter feedback — from round and polite to a sharp, singing resonant peak',
    },
    {
      key: 'filterEnv',
      label: 'Filter Envelope',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How far the decaying envelope sweeps the filter open on each note',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0.04,
      max: 1.5,
      default: 0.92,
      step: 0.01,
      unit: 's',
      description: 'Decay time of the filter sweep and the amplitude settling after the attack',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 40,
      default: 12,
      step: 0.5,
      unit: 'cents',
      description: 'Detuning between the oscillator pair — adds analog beating and width',
    },
    {
      key: 'subLevel',
      label: 'Sub Level',
      min: 0,
      max: 1,
      default: 0.06,
      step: 0.01,
      description: 'Amount of sine sub-oscillator an octave below the played note',
    },
    {
      key: 'glideTime',
      label: 'Glide Time',
      min: 0,
      max: 0.5,
      default: 0.09,
      step: 0.005,
      unit: 's',
      description: 'Portamento time for the Glide articulation as it slides up from a fourth below',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Classic bright saw lead with a fast filter envelope and subtle vibrato' },
    { id: 'glide', label: 'Glide', description: 'Portamento slide from a perfect fourth below into the note' },
    { id: 'pulse', label: 'Pulse 25%', description: 'Hollow, nasal 25% pulse-wave lead with a buzzing tone' },
    { id: 'acid', label: 'Acid', description: 'High-resonance squelchy filter sweep with drive — pure 303 attitude' },
    { id: 'brass', label: 'Brass Swell', description: 'Slower filter and amplitude attack that opens like a brass section' },
    { id: 'sine', label: 'Sine', description: 'Soft, pure sine lead with a touch of octave and sub — mellow and vocal' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.9,
  demos: [
    { name: 'Neon lead melody', bpm: 112, environment: 'plate', events: demoMelody },
    { name: 'Acid lead excursion', bpm: 124, environment: 'studio', events: demoAcidSolo },
  ],
  render: renderLead,
});
