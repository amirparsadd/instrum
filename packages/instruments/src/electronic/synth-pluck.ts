import {
  SVF,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscSaw,
  oscSine,
  panGains,
  softClip,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Synth Pluck.
 *
 * A short, percussive analog polysynth pluck: band-limited saw/pulse
 * oscillators through a resonant state-variable low-pass with a fast-decaying
 * filter envelope and snappy amplitude decay. Five articulations cover the
 * classic pluck, an open bell-like bright pluck, a very short muted stab, a
 * resonant acid squelch and a detuned wide stereo stack.
 */

interface PluckArt {
  mode: 'pair' | 'stack';
  wave1: 'saw' | 'pulse';
  wave2: 'saw' | 'pulse';
  pw: number;
  g1: number;
  g2: number;
  subMul: number;
  octUp: number;
  detuneMul: number;
  /** Multiplies the width variable. */
  widthMul: number;
  baseMul: number;
  envMul: number;
  resMul: number;
  resAdd: number;
  /** Scales the decay variable for the filter envelope. */
  fDecayMul: number;
  /** Scales the decay variable for the amplitude envelope. */
  ampDecayMul: number;
  driveAdd: number;
  attack: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, PluckArt> = {
  pluck: {
    mode: 'pair',
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.6,
    g2: 0.36,
    subMul: 0.34,
    octUp: 0,
    detuneMul: 1,
    widthMul: 1,
    baseMul: 1,
    envMul: 1,
    resMul: 1,
    resAdd: 0,
    fDecayMul: 0.55,
    ampDecayMul: 1,
    driveAdd: 0,
    attack: 0.002,
    gainMul: 1,
  },
  bright: {
    mode: 'pair',
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.55,
    g2: 0.38,
    subMul: 0.12,
    octUp: 0.26,
    detuneMul: 1.25,
    widthMul: 1.1,
    baseMul: 2.25,
    envMul: 1.2,
    resMul: 0.6,
    resAdd: 0.35,
    fDecayMul: 0.8,
    ampDecayMul: 0.95,
    driveAdd: 0,
    attack: 0.0015,
    gainMul: 0.88,
  },
  muted: {
    mode: 'pair',
    wave1: 'pulse',
    wave2: 'saw',
    pw: 0.4,
    g1: 0.62,
    g2: 0.34,
    subMul: 0.24,
    octUp: 0,
    detuneMul: 0.5,
    widthMul: 0.5,
    baseMul: 0.42,
    envMul: 0.55,
    resMul: 0.9,
    resAdd: 0.2,
    fDecayMul: 0.35,
    ampDecayMul: 0.3,
    driveAdd: 0.05,
    attack: 0.0012,
    gainMul: 1.08,
  },
  acid: {
    mode: 'pair',
    wave1: 'saw',
    wave2: 'pulse',
    pw: 0.5,
    g1: 0.62,
    g2: 0.32,
    subMul: 0.28,
    octUp: 0,
    detuneMul: 0.4,
    widthMul: 0.7,
    baseMul: 1.05,
    envMul: 1.5,
    resMul: 2.5,
    resAdd: 4,
    fDecayMul: 0.45,
    ampDecayMul: 1.1,
    driveAdd: 0.35,
    attack: 0.002,
    gainMul: 0.9,
  },
  wide: {
    mode: 'stack',
    wave1: 'saw',
    wave2: 'saw',
    pw: 0.5,
    g1: 0.36,
    g2: 0.36,
    subMul: 0.34,
    octUp: 0,
    detuneMul: 1.1,
    widthMul: 1.15,
    baseMul: 1.05,
    envMul: 0.95,
    resMul: 0.9,
    resAdd: 0.3,
    fDecayMul: 0.6,
    ampDecayMul: 1.05,
    driveAdd: 0.05,
    attack: 0.0025,
    gainMul: 0.96,
  },
};

const BLOCK = 16;
const BLOCK_MASK = BLOCK - 1;

function renderPluck(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.pluck;

  const cutoff = clamp(ctx.p('cutoff', 1750), 200, 8000);
  const resonance = clamp(ctx.p('resonance', 3.2), 0.5, 14);
  const decay = clamp(ctx.p('decay', 0.15), 0.04, 1.0);
  const filterEnv = clamp01(ctx.p('filterEnv', 0.71));
  const detune = clamp(ctx.p('detune', 8), 0, 35);
  const width = clamp01(ctx.p('width', 0.5));
  const driveParam = clamp01(ctx.p('drive', 0.12));

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const f0 = clamp(ctx.frequency, 24, Math.min(sr * 0.21, 6000));
  const maxCut = sr * 0.44;

  // ---- Amp envelope: snappy attack, exponential percussive decay, fast release ----
  const att = art.attack;
  const ampTau = Math.max(0.012, decay * art.ampDecayMul);
  const relTau = 0.045;
  const gateAtt = gateSec < att ? gateSec / att : 1;
  const gateLevel = gateAtt * Math.exp(-gateSec / ampTau);
  const ampAt = (t: number): number => {
    if (t <= gateSec) return (t < att ? t / att : 1) * Math.exp(-t / ampTau);
    return gateLevel * Math.exp(-(t - gateSec) / relTau);
  };

  // ---- Filter envelope ----
  const fAtt = 0.0012;
  const fTau = Math.max(0.009, decay * art.fDecayMul);
  const fGate =
    (gateSec < fAtt ? gateSec / fAtt : 1) * Math.exp(-gateSec / fTau);
  const fEnvAt = (t: number): number => {
    if (t <= gateSec) return (t < fAtt ? t / fAtt : 1) * Math.exp(-t / fTau);
    return fGate * Math.exp(-(t - gateSec) / 0.03);
  };

  // ---- Cutoff & resonance ----
  const keyMul = Math.pow(2, clamp((ctx.note - 60) / 12, -3, 3) * 0.35);
  const baseCut = clamp(cutoff * art.baseMul * keyMul * (0.5 + 0.5 * vel), 45, maxCut);
  const envOct = filterEnv * art.envMul * (0.3 + 0.7 * vel) * 4.2;
  const q = clamp(resonance * art.resMul + art.resAdd, 0.55, 16);
  const resComp = 1 / (1 + 0.11 * Math.max(0, q - 1.2));

  // ---- Drive ----
  const drive = clamp01(driveParam + art.driveAdd);
  const driveOn = drive > 0.001;
  const driveGain = 1 + drive * 8;
  const driveComp = 1 / (0.55 + 0.45 * driveGain);

  // ---- Oscillator ratios ----
  const dRatio = Math.pow(2, (detune * art.detuneMul) / 1200);
  const pw = art.pw;
  const pwGain = pw <= 0.5 ? 0.5 / (1 - pw) : 1;

  // ---- Voice gains ----
  const sp = clamp(width * art.widthMul, 0, 1.2) * 0.3;
  const aL = art.g1 * (0.5 + sp);
  const aR = art.g1 * (0.5 - sp);
  const bL = art.g2 * (0.5 - sp);
  const bR = art.g2 * (0.5 + sp);

  // Wide stereo stack: four detuned saw voices spread across the field.
  const wide = art.mode === 'stack';
  const stackCents = [-1, -0.42, 0.42, 1];
  const stackPan = [-0.95, -0.35, 0.35, 0.95];
  const stackGain = [0.3, 0.27, 0.27, 0.3];
  const stackPh = new Float64Array(4);
  const stackRatio = new Float64Array(4);
  const stackGL = new Float64Array(4);
  const stackGR = new Float64Array(4);
  for (let v = 0; v < 4; v++) {
    stackPh[v] = ctx.rng.range(0, 1);
    stackRatio[v] = Math.pow(2, (stackCents[v] * detune * art.detuneMul) / 1200);
    const [gl, gr] = panGains(stackPan[v] * width * art.widthMul);
    stackGL[v] = gl * stackGain[v];
    stackGR[v] = gr * stackGain[v];
  }

  const subGain = 0.5 * art.subMul;
  const subRatio = f0 * 0.5 >= 20 ? 0.5 : 1;
  const octOn = art.octUp > 0 && f0 * 2 < sr * 0.44;
  const octGain = art.octUp;
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.2)) * art.gainMul * resComp;

  const filtL = new SVF(sr, 'lp');
  const filtR = new SVF(sr, 'lp');
  const L = ctx.out.left;
  const R = ctx.out.right;

  const start = ctx.rng.range(0, 1);
  let ph1 = start;
  let ph2 = (start + 0.43) % 1;
  let phSub = (start + 0.71) % 1;
  let phOct = (start + 0.19) % 1;

  let last = samples;
  let amp0 = 0;
  let ampSpan = 0;
  let cut = baseCut;

  for (let i = 0; i < samples; i++) {
    const inBlock = i & BLOCK_MASK;
    if (inBlock === 0) {
      const t0 = i / sr;
      const t1 = Math.min(samples, i + BLOCK) / sr;
      const a0 = ampAt(t0);
      const a1 = ampAt(t1);
      if (t0 > gateSec + 0.002 && a1 < 2e-4) {
        last = i;
        break;
      }
      amp0 = a0;
      ampSpan = a1 - a0;
      let c = baseCut * (1 + envOct * fEnvAt(t0));
      if (c < 35) c = 35;
      else if (c > maxCut) c = maxCut;
      cut = c;
    }

    const amp = amp0 + ampSpan * (inBlock / BLOCK);

    // Tiny pitch blip on the attack gives the pluck extra percussive snap.
    const blip = 1 + 0.014 * Math.exp(-(i / sr) / 0.005);
    const inc = (f0 * blip) / sr;
    const onBlock = inBlock === 0;

    let xL = 0;
    let xR = 0;

    if (wide) {
      // Four saw voices detuned around the note and spread across the stereo field.
      for (let v = 0; v < 4; v++) {
        const incV = inc * stackRatio[v];
        const s = oscSaw(stackPh[v], incV);
        let np = stackPh[v] + incV;
        if (np >= 1) np -= 1;
        stackPh[v] = np;
        xL += s * stackGL[v];
        xR += s * stackGR[v];
      }
    } else {
      const inc2 = inc * dRatio;
      const s1 = art.wave1 === 'saw' ? oscSaw(ph1, inc) : oscPulse(ph1, inc, pw) * pwGain;
      const s2 = art.wave2 === 'saw' ? oscSaw(ph2, inc2) : oscPulse(ph2, inc2, pw) * pwGain;
      ph1 += inc;
      if (ph1 >= 1) ph1 -= 1;
      ph2 += inc2;
      if (ph2 >= 1) ph2 -= 1;
      xL = s1 * aL + s2 * bL;
      xR = s1 * aR + s2 * bR;
    }

    const sub = oscSine(phSub) * subGain;
    phSub += inc * subRatio;
    if (phSub >= 1) phSub -= 1;
    xL += sub;
    xR += sub;

    if (octOn) {
      const o = oscSine(phOct) * octGain;
      phOct += inc * 2;
      if (phOct >= 1) phOct -= 1;
      xL += o;
      xR += o;
    }

    if (driveOn) {
      xL = softClip(xL * driveGain) * driveComp;
      xR = softClip(xR * driveGain) * driveComp;
    }

    const yL = onBlock ? filtL.process(xL, cut, q) : filtL.process(xL);
    const yR = onBlock ? filtR.process(xR, cut, q) : filtR.process(xR);
    const g = amp * velGain;
    L[i] = yL * g;
    R[i] = yR * g;
  }

  const fadeN = Math.min(last, Math.floor(0.012 * sr));
  for (let j = 0; j < fadeN; j++) {
    const k = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= k;
    R[idx] *= k;
  }
}

const demoArp: NoteEvent[] = [
  // Am arpeggio
  { note: 'A3', at: 0, duration: 0.4, velocity: 0.82, articulation: 'pluck', pan: -0.25 },
  { note: 'E4', at: 0.5, duration: 0.4, velocity: 0.66, articulation: 'pluck', pan: 0.15 },
  { note: 'A4', at: 1, duration: 0.4, velocity: 0.74, articulation: 'pluck', pan: -0.1 },
  { note: 'C5', at: 1.5, duration: 0.4, velocity: 0.8, articulation: 'wide', pan: 0.2 },
  { note: 'E4', at: 2, duration: 0.4, velocity: 0.64, articulation: 'pluck', pan: 0.1 },
  { note: 'A4', at: 2.5, duration: 0.4, velocity: 0.72, articulation: 'pluck', pan: -0.15 },
  { note: 'C5', at: 3, duration: 0.4, velocity: 0.78, articulation: 'wide', pan: 0.2 },
  { note: 'E5', at: 3.5, duration: 0.45, velocity: 0.86, articulation: 'bright', pan: 0.05 },
  // F arpeggio
  { note: 'F3', at: 4, duration: 0.4, velocity: 0.8, articulation: 'pluck', pan: 0.2 },
  { note: 'C4', at: 4.5, duration: 0.4, velocity: 0.64, articulation: 'pluck', pan: -0.15 },
  { note: 'A4', at: 5, duration: 0.4, velocity: 0.76, articulation: 'wide', pan: 0.2 },
  { note: 'C5', at: 5.5, duration: 0.45, velocity: 0.82, articulation: 'bright', pan: -0.05 },
  // C arpeggio with acid accent
  { note: 'C4', at: 8, duration: 0.4, velocity: 0.82, articulation: 'pluck', pan: -0.2 },
  { note: 'G4', at: 8.5, duration: 0.4, velocity: 0.7, articulation: 'acid', pan: 0.1 },
  { note: 'E5', at: 9, duration: 0.45, velocity: 0.84, articulation: 'wide', pan: 0.15 },
  { note: 'C5', at: 10, duration: 1.4, velocity: 0.78, articulation: 'wide', pan: -0.1 },
  // G arpeggio resolving
  { note: 'G3', at: 12, duration: 0.4, velocity: 0.82, articulation: 'pluck', pan: 0.2 },
  { note: 'D4', at: 12.5, duration: 0.4, velocity: 0.66, articulation: 'pluck', pan: -0.15 },
  { note: 'B4', at: 13, duration: 0.4, velocity: 0.76, articulation: 'acid', pan: 0.15 },
  { note: 'D5', at: 14, duration: 1.5, velocity: 0.86, articulation: 'bright', pan: 0 },
];

const demoMuted: NoteEvent[] = [
  { note: 'E3', at: 0, duration: 0.2, velocity: 0.82, articulation: 'muted' },
  { note: 'E3', at: 0.5, duration: 0.2, velocity: 0.6, articulation: 'muted' },
  { note: 'G3', at: 1.25, duration: 0.3, velocity: 0.78, articulation: 'acid' },
  { note: 'E3', at: 2, duration: 0.2, velocity: 0.74, articulation: 'muted' },
  { note: 'D3', at: 3, duration: 0.3, velocity: 0.8, articulation: 'pluck' },
  { note: 'E3', at: 4, duration: 0.2, velocity: 0.82, articulation: 'muted' },
  { note: 'E3', at: 4.5, duration: 0.2, velocity: 0.6, articulation: 'muted' },
  { note: 'A3', at: 5.25, duration: 0.3, velocity: 0.8, articulation: 'acid' },
  { note: 'E3', at: 6, duration: 0.2, velocity: 0.74, articulation: 'muted' },
  { note: 'B3', at: 7, duration: 0.3, velocity: 0.82, articulation: 'pluck' },
  { note: 'E3', at: 8, duration: 0.2, velocity: 0.82, articulation: 'muted' },
  { note: 'E3', at: 8.5, duration: 0.2, velocity: 0.6, articulation: 'muted' },
  { note: 'G3', at: 9.25, duration: 0.3, velocity: 0.78, articulation: 'acid' },
  { note: 'E3', at: 10, duration: 0.2, velocity: 0.74, articulation: 'muted' },
  { note: 'D3', at: 11, duration: 0.35, velocity: 0.82, articulation: 'wide' },
  { note: 'E3', at: 12, duration: 0.2, velocity: 0.82, articulation: 'muted' },
  { note: 'E3', at: 12.5, duration: 0.2, velocity: 0.6, articulation: 'muted' },
  { note: 'A3', at: 13.25, duration: 0.3, velocity: 0.8, articulation: 'acid' },
  { note: 'E3', at: 14, duration: 0.2, velocity: 0.74, articulation: 'muted' },
  { note: 'E4', at: 15, duration: 0.5, velocity: 0.86, articulation: 'bright' },
];

export const synthPluck = defineInstrument({
  id: 'synth-pluck',
  name: 'Synth Pluck',
  family: 'electronic',
  description:
    'A crisp, percussive analog polysynth pluck: saw and pulse oscillators snap through a resonant low-pass with a lightning-fast filter decay and short amplitude envelope. From classic and bell-bright plucks to muted stabs, acid squelches and detuned wide stereo stacks.',
  tags: ['synthesizer', 'pluck', 'arpeggio', 'electronic', 'analog', 'percussive'],
  params: [
    {
      key: 'cutoff',
      label: 'Cutoff',
      min: 200,
      max: 8000,
      default: 1000,
      step: 10,
      unit: 'Hz',
      description: 'Base low-pass frequency before the pluck envelope sweeps it open',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0.5,
      max: 14,
      default: 3.2,
      step: 0.1,
      description: 'Filter resonance — sharpens the pluck from round to squelchy',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0.04,
      max: 1.0,
      default: 0.1,
      step: 0.01,
      unit: 's',
      description: 'Length of the pluck — how slowly the amplitude and filter ring out',
    },
    {
      key: 'filterEnv',
      label: 'Filter Envelope',
      min: 0,
      max: 1,
      default: 0.71,
      step: 0.01,
      description: 'How far the fast filter envelope opens the cutoff at the attack',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 35,
      default: 8,
      step: 0.5,
      unit: 'cents',
      description: 'Detuning between the oscillators (or spread of the wide stack) for chorus and shimmer',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'How far apart the two oscillators sit in the stereo field',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.12,
      step: 0.01,
      description: 'Pre-filter saturation adding harmonics and snarl to the pluck',
    },
  ],
  articulations: [
    { id: 'pluck', label: 'Pluck', description: 'Classic percussive synth pluck: saw and square through a resonant filter snap' },
    { id: 'bright', label: 'Bright', description: 'Open filter with an octave sine ping — glassy, bell-like and sparkling' },
    { id: 'muted', label: 'Muted', description: 'Very short, dark, damped stab for tight staccato rhythms' },
    { id: 'acid', label: 'Acid', description: 'Hot resonance and fast filter decay with drive for a squelchy acid pluck' },
    { id: 'wide', label: 'Wide Stack', description: 'Four detuned saws spread across the stereo field for a lush wide pluck' },
  ],
  defaultArticulation: 'pluck',
  tail: 2.6,
  gain: 0.92,
  demos: [
    { name: 'Neon arpeggio', bpm: 118, environment: 'hall', events: demoArp },
    { name: 'Muted staccato pattern', bpm: 108, environment: 'studio', events: demoMuted },
  ],
  render: renderPluck,
});
