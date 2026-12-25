import {
  Noise,
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSaw,
  oscSine,
  panGains,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Warm Analog Pad.
 *
 * Lush polyphonic analog pad built from a 5–7 voice supersaw stack (detuned
 * band-limited saws spread across the stereo field with slow per-voice drift),
 * a sine sub and a gentle resonant low-pass with slow LFO movement. Vowel
 * formants, pink-noise air, high-pass shimmer and octave sine add articulation
 * colour, with slow attacks and long releases.
 */

interface PadArt {
  /** Number of detuned saw voices (5–7). */
  saws: number;
  detuneMul: number;
  baseMul: number;
  resMul: number;
  resAdd: number;
  /** How far the swell envelope opens the filter. */
  envAmt: number;
  lfoRateMul: number;
  lfoDepthMul: number;
  subLevel: number;
  octaveUp: number;
  hpMix: number;
  airMix: number;
  formant: number;
  attackMul: number;
  releaseMul: number;
  shape: number;
  widthMul: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, PadArt> = {
  warm: {
    saws: 5,
    detuneMul: 1,
    baseMul: 0.85,
    resMul: 1,
    resAdd: 0,
    envAmt: 0.36,
    lfoRateMul: 1,
    lfoDepthMul: 1,
    subLevel: 0.36,
    octaveUp: 0,
    hpMix: 0,
    airMix: 0,
    formant: 0,
    attackMul: 1,
    releaseMul: 1,
    shape: 1,
    widthMul: 1,
    gainMul: 1,
  },
  bright: {
    saws: 7,
    detuneMul: 1.15,
    baseMul: 1.38,
    resMul: 1,
    resAdd: 0.35,
    envAmt: 0.9,
    lfoRateMul: 1.1,
    lfoDepthMul: 1.05,
    subLevel: 0.28,
    octaveUp: 0.15,
    hpMix: 0.13,
    airMix: 0.04,
    formant: 0,
    attackMul: 0.9,
    releaseMul: 1,
    shape: 1,
    widthMul: 1.05,
    gainMul: 0.88,
  },
  airy: {
    saws: 5,
    detuneMul: 1.05,
    baseMul: 1.02,
    resMul: 0.9,
    resAdd: 0.1,
    envAmt: 0.5,
    lfoRateMul: 0.7,
    lfoDepthMul: 1.5,
    subLevel: 0.22,
    octaveUp: 0,
    hpMix: 0.3,
    airMix: 0.42,
    formant: 0,
    attackMul: 1.1,
    releaseMul: 1.05,
    shape: 1,
    widthMul: 1.15,
    gainMul: 0.95,
  },
  choir: {
    saws: 5,
    detuneMul: 0.85,
    baseMul: 0.72,
    resMul: 0.9,
    resAdd: 0.15,
    envAmt: 0.45,
    lfoRateMul: 0.55,
    lfoDepthMul: 1.7,
    subLevel: 0.3,
    octaveUp: 0,
    hpMix: 0,
    airMix: 0.08,
    formant: 1,
    attackMul: 1.05,
    releaseMul: 1,
    shape: 1,
    widthMul: 1.05,
    gainMul: 0.95,
  },
  dark: {
    saws: 5,
    detuneMul: 0.9,
    baseMul: 0.45,
    resMul: 0.7,
    resAdd: 0,
    envAmt: 0.45,
    lfoRateMul: 0.55,
    lfoDepthMul: 1.35,
    subLevel: 0.7,
    octaveUp: 0,
    hpMix: 0,
    airMix: 0,
    formant: 0,
    attackMul: 1.35,
    releaseMul: 1.15,
    shape: 1.1,
    widthMul: 0.85,
    gainMul: 1.05,
  },
  swell: {
    saws: 7,
    detuneMul: 1.1,
    baseMul: 0.95,
    resMul: 0.8,
    resAdd: 0,
    envAmt: 0.95,
    lfoRateMul: 0.8,
    lfoDepthMul: 1.1,
    subLevel: 0.32,
    octaveUp: 0,
    hpMix: 0,
    airMix: 0.05,
    formant: 0,
    attackMul: 2.2,
    releaseMul: 1.15,
    shape: 1.6,
    widthMul: 1.05,
    gainMul: 1.12,
  },
};

const BLOCK = 32;
const BLOCK_SHIFT = 5;
const BLOCK_MASK = BLOCK - 1;

function renderPad(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.warm;

  const cutoff = clamp(ctx.p('cutoff', 1100), 100, 6000);
  const detune = clamp(ctx.p('detune', 20.5), 0, 40);
  const movement = clamp01(ctx.p('movement', 0.45));
  const attackParam = clamp(ctx.p('attack', 0.65), 0.05, 3);
  const releaseParam = clamp(ctx.p('release', 1.8), 0.2, 4.5);
  const width = clamp01(ctx.p('width', 0.75));
  const resonance = clamp(ctx.p('resonance', 1.0), 0.4, 6);

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const f0 = clamp(ctx.frequency, 24, Math.min(sr * 0.21, 5000));
  const maxCut = sr * 0.44;

  // ---- Envelope parameters ----
  const attack = clamp(attackParam * art.attackMul, 0.02, 4.2);
  const release = releaseParam * art.releaseMul;
  const relTau = Math.max(0.05, release / 5.5);
  const shape = art.shape;
  const gateLevel = gateSec < attack ? Math.pow(Math.max(0, gateSec) / attack, shape) : 1;
  const ampAt = (t: number): number => {
    if (t <= gateSec) {
      if (t < attack) return Math.pow(t / attack, shape);
      return 1;
    }
    if (gateLevel <= 0) return 0;
    return gateLevel * Math.exp(-(t - gateSec) / relTau);
  };

  // ---- Filter / LFO parameters ----
  const keyMul = Math.pow(2, clamp((ctx.note - 60) / 12, -3, 3) * 0.25);
  const baseCut = clamp(cutoff * art.baseMul * keyMul * (0.62 + 0.38 * vel), 40, maxCut);
  const envOct = art.envAmt * (0.35 + 0.65 * vel) * 2.6;
  const q = clamp(resonance * art.resMul + art.resAdd, 0.45, 6);

  const lfoRate = (0.12 + movement * 0.85) * art.lfoRateMul;
  const lfoDepth = movement * 0.5 * art.lfoDepthMul;
  const lfoPhase = ctx.rng.range(0, TAU);
  const lfoPhase2 = ctx.rng.range(0, TAU);
  const panDepth = 0.16 * movement * width;

  // ---- Supersaw voice setup ----
  const n = art.saws;
  const norm = 1 / (n * 0.62);
  const phases = new Float64Array(n);
  const ratios = new Float64Array(n);
  const gainL = new Float64Array(n);
  const gainR = new Float64Array(n);
  const gainC = new Float64Array(n);
  const incs = new Float64Array(n);
  const driftRate = new Float64Array(n);
  const driftPhase = new Float64Array(n);
  const driftAmt = new Float64Array(n);
  for (let v = 0; v < n; v++) {
    const u = n === 1 ? 0 : (v / (n - 1)) * 2 - 1;
    phases[v] = ctx.rng.range(0, 1);
    ratios[v] = Math.pow(2, (u * detune * art.detuneMul) / 1200);
    const [gl, gr] = panGains(clamp(u * width * art.widthMul * 0.95, -1, 1));
    const g = (1 - 0.28 * Math.abs(u)) * norm;
    gainL[v] = gl * g;
    gainR[v] = gr * g;
    gainC[v] = g;
    driftRate[v] = ctx.rng.range(0.09, 0.27);
    driftPhase[v] = ctx.rng.range(0, TAU);
    driftAmt[v] = (0.7 + 0.6 * ctx.rng()) * 0.0006; // ~±3.5 cents of slow drift
  }

  const subRatio = f0 * 0.5 >= 20 ? 0.5 : 1;
  const subGain = 0.55 * art.subLevel;
  const octOn = art.octaveUp > 0 && f0 * 2 < sr * 0.44;
  const octGain = art.octaveUp * 0.6;
  let phSub = ctx.rng.range(0, 1);
  let phOct = ctx.rng.range(0, 1);
  let phOct2 = ctx.rng.range(0, 1);

  // ---- Optional colour processors (only allocated when used) ----
  const airOn = art.airMix > 0;
  const noiseL = airOn ? new Noise('pink', ctx.rng.fork()) : null;
  const noiseR = airOn ? new Noise('pink', ctx.rng.fork()) : null;
  const airFL = airOn ? new SVF(sr, 'bp') : null;
  const airFR = airOn ? new SVF(sr, 'bp') : null;
  const airGain = art.airMix * 0.95;

  const hpOn = art.hpMix > 0;
  const hpFL = hpOn ? new SVF(sr, 'hp') : null;
  const hpFR = hpOn ? new SVF(sr, 'hp') : null;
  const hpGain = art.hpMix * 0.85;

  const formOn = art.formant > 0;
  const fm1 = formOn ? new SVF(sr, 'bp') : null;
  const fm2 = formOn ? new SVF(sr, 'bp') : null;
  const fm3 = formOn ? new SVF(sr, 'bp') : null;
  const formGain = art.formant * 0.62;
  const fq1 = 5.5;
  const fq2 = 6.5;
  const fq3 = 7.5;

  const filtL = new SVF(sr, 'lp');
  const filtR = new SVF(sr, 'lp');

  const L = ctx.out.left;
  const R = ctx.out.right;
  const velGain = (0.22 + 0.78 * Math.pow(vel, 1.25)) * art.gainMul;

  let cut = baseCut;
  let lfoVal = 0;
  let airCut = 1500;
  let hpCut = 2500;
  let f1 = 700;
  let f2 = 1150;
  let f3 = 2600;

  let last = samples;
  let amp0 = 0;
  let ampSpan = 0;
  let balL = 1;
  let balR = 1;

  for (let i = 0; i < samples; i++) {
    const inBlock = i & BLOCK_MASK;
    if (inBlock === 0) {
      const t0 = i / sr;
      const t1 = Math.min(samples, i + BLOCK) / sr;
      const a0 = ampAt(t0);
      const a1 = ampAt(t1);
      if (t0 > gateSec && a1 < 2e-4) {
        last = i;
        break;
      }
      amp0 = a0;
      ampSpan = a1 - a0;

      // Slow filter LFO plus envelope-following cutoff.
      lfoVal = Math.sin(TAU * lfoRate * t0 + lfoPhase);
      let c = baseCut * (1 + envOct * a1) * (1 + lfoDepth * lfoVal);
      if (c < 30) c = 30;
      else if (c > maxCut) c = maxCut;
      cut = c;

      // Subtle stereo balance drift.
      const pan = panDepth * Math.sin(TAU * lfoRate * 0.5 * t0 + lfoPhase2);
      balL = 1 - pan;
      balR = 1 + pan;

      const baseInc = f0 / sr;
      for (let v = 0; v < n; v++) {
        const drift = 1 + driftAmt[v] * Math.sin(TAU * driftRate[v] * t0 + driftPhase[v]);
        incs[v] = baseInc * ratios[v] * drift;
      }

      if (airOn) airCut = clamp((baseCut * 1.8 + 600) * (1 + 0.3 * lfoVal), 300, 7500);
      if (hpOn) hpCut = clamp(baseCut * 2.2 + 400, 900, maxCut);
      if (formOn) {
        // Slow vowel morph driven by the movement LFO ("ah" ↔ "oh").
        const morph = 0.5 + 0.5 * Math.sin(TAU * lfoRate * 1.35 * t0 + lfoPhase2);
        f1 = 560 + morph * 220;
        f2 = 980 + morph * 300;
        f3 = 2450 + morph * 350;
      }
    }

    const k = inBlock / BLOCK;
    const amp = amp0 + ampSpan * k;

    let xL = 0;
    let xR = 0;
    let mono = 0;
    for (let v = 0; v < n; v++) {
      const ph = phases[v];
      const s = oscSaw(ph, incs[v]);
      let np = ph + incs[v];
      if (np >= 1) np -= 1;
      phases[v] = np;
      xL += s * gainL[v];
      xR += s * gainR[v];
      mono += s * gainC[v];
    }

    // Sub oscillator (shared phase, centred).
    const sub = oscSine(phSub) * subGain;
    phSub += incs[n >> 1] * subRatio;
    if (phSub >= 1) phSub -= 1;
    xL += sub;
    xR += sub;
    mono += sub;

    // Optional octave-up sine shimmer.
    if (octOn) {
      const incO = incs[n >> 1] * 2;
      const o1 = oscSine(phOct);
      const o2 = oscSine(phOct2);
      phOct += incO;
      if (phOct >= 1) phOct -= 1;
      phOct2 += incO * 1.004;
      if (phOct2 >= 1) phOct2 -= 1;
      xL += (o1 * 0.7 + o2 * 0.3) * octGain;
      xR += (o2 * 0.7 + o1 * 0.3) * octGain;
    }

    const onBlock = inBlock === 0;
    let yL = onBlock ? filtL.process(xL, cut, q) : filtL.process(xL);
    let yR = onBlock ? filtR.process(xR, cut, q) : filtR.process(xR);

    if (airOn) {
      const aL = onBlock ? airFL!.process(noiseL!.next(), airCut, 1.1) : airFL!.process(noiseL!.next());
      const aR = onBlock ? airFR!.process(noiseR!.next(), airCut, 1.1) : airFR!.process(noiseR!.next());
      yL += aL * airGain;
      yR += aR * airGain;
    }
    if (hpOn) {
      const hL = onBlock ? hpFL!.process(yL, hpCut, 0.7) : hpFL!.process(yL);
      const hR = onBlock ? hpFR!.process(yR, hpCut, 0.7) : hpFR!.process(yR);
      yL += hL * hpGain;
      yR += hR * hpGain;
    }
    if (formOn) {
      // Parallel vowel formant band-passes driven by the centred supersaw sum.
      const b1 = onBlock ? fm1!.process(mono, f1, fq1) : fm1!.process(mono);
      const b2 = onBlock ? fm2!.process(mono, f2, fq2) : fm2!.process(mono);
      const b3 = onBlock ? fm3!.process(mono, f3, fq3) : fm3!.process(mono);
      const fm = (b1 * (1 / fq1) + b2 * (0.72 / fq2) + b3 * (0.42 / fq3)) * formGain * 3.4;
      yL += fm;
      yR += fm * 0.86;
    }

    const g = amp * velGain;
    L[i] = yL * g * balL;
    R[i] = yR * g * balR;
  }

  const fadeN = Math.min(last, Math.floor(0.04 * sr));
  for (let j = 0; j < fadeN; j++) {
    const kk = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= kk;
    R[idx] *= kk;
  }
}

const demoAmbient: NoteEvent[] = [
  // Cmaj9 — warm bed with airy and choir colours
  { note: 'C3', at: 0, duration: 4, velocity: 0.62, articulation: 'warm', pan: -0.15 },
  { note: 'G3', at: 0, duration: 4, velocity: 0.58, articulation: 'warm', pan: 0.2 },
  { note: 'E4', at: 0, duration: 3.8, velocity: 0.6, articulation: 'choir', pan: -0.35 },
  { note: 'B4', at: 0.25, duration: 3.6, velocity: 0.55, articulation: 'airy', pan: 0.4 },
  // Am9 — darker roots with choir
  { note: 'A2', at: 4, duration: 4, velocity: 0.66, articulation: 'dark', pan: 0 },
  { note: 'E3', at: 4, duration: 4, velocity: 0.6, articulation: 'choir', pan: 0.25 },
  { note: 'B3', at: 4, duration: 4, velocity: 0.58, articulation: 'warm', pan: -0.3 },
  { note: 'G4', at: 4.25, duration: 3.6, velocity: 0.54, articulation: 'airy', pan: 0.3 },
  // Fmaj9 — swelling warm lift
  { note: 'F2', at: 8, duration: 4, velocity: 0.62, articulation: 'warm', pan: 0.1 },
  { note: 'C3', at: 8, duration: 4, velocity: 0.6, articulation: 'warm', pan: -0.2 },
  { note: 'A3', at: 8, duration: 4, velocity: 0.58, articulation: 'choir', pan: 0.3 },
  { note: 'E4', at: 8.25, duration: 3.75, velocity: 0.56, articulation: 'airy', pan: -0.4 },
  // Gsus2 — bright swell into resolution
  { note: 'G2', at: 12, duration: 4, velocity: 0.68, articulation: 'swell', pan: 0 },
  { note: 'D3', at: 12, duration: 4, velocity: 0.62, articulation: 'swell', pan: 0.15 },
  { note: 'A3', at: 12, duration: 3.9, velocity: 0.6, articulation: 'bright', pan: -0.25 },
];

const demoBrightBed: NoteEvent[] = [
  // Abmaj7
  { note: 'Ab2', at: 0, duration: 3.8, velocity: 0.68, articulation: 'bright', params: { cutoff: 1700, detune: 18 }, pan: 0 },
  { note: 'Eb3', at: 0, duration: 3.8, velocity: 0.62, articulation: 'bright', params: { cutoff: 1700, detune: 18 }, pan: -0.3 },
  { note: 'C4', at: 0, duration: 3.7, velocity: 0.64, articulation: 'warm', pan: 0.25 },
  { note: 'G4', at: 0.1, duration: 3.6, velocity: 0.58, articulation: 'airy', pan: 0.4 },
  // Bb maj7
  { note: 'Bb2', at: 4, duration: 3.8, velocity: 0.68, articulation: 'bright', params: { cutoff: 1900, detune: 20 }, pan: 0.1 },
  { note: 'F3', at: 4, duration: 3.8, velocity: 0.6, articulation: 'choir', pan: -0.2 },
  { note: 'D4', at: 4, duration: 3.7, velocity: 0.62, articulation: 'warm', pan: 0.3 },
  { note: 'A4', at: 4.1, duration: 3.6, velocity: 0.56, articulation: 'airy', pan: -0.35 },
  // Gm9 — swell lift
  { note: 'G2', at: 8, duration: 3.8, velocity: 0.72, articulation: 'swell', pan: 0 },
  { note: 'D3', at: 8, duration: 3.8, velocity: 0.64, articulation: 'bright', params: { cutoff: 2000, detune: 16 }, pan: -0.15 },
  { note: 'Bb3', at: 8, duration: 3.7, velocity: 0.6, articulation: 'warm', pan: 0.2 },
  { note: 'F4', at: 8.1, duration: 3.6, velocity: 0.58, articulation: 'airy', pan: 0.35 },
  // Fmaj7 — dark root with a bright seventh on top
  { note: 'F2', at: 12, duration: 3.8, velocity: 0.7, articulation: 'dark', pan: 0 },
  { note: 'C3', at: 12, duration: 3.8, velocity: 0.62, articulation: 'warm', pan: -0.2 },
  { note: 'A3', at: 12, duration: 3.7, velocity: 0.6, articulation: 'choir', pan: 0.25 },
  { note: 'E4', at: 12.1, duration: 3.6, velocity: 0.58, articulation: 'bright', params: { cutoff: 1800, detune: 18 }, pan: 0.05 },
];

export const synthPad = defineInstrument({
  id: 'synth-pad',
  name: 'Warm Analog Pad',
  family: 'electronic',
  description:
    'A lush polyphonic analog pad: five to seven detuned saw voices drift across a wide stereo field over a sine sub and a slowly breathing resonant low-pass. Warm, bright, airy, choir-vowel, dark drone and slow crescendo swell colours.',
  tags: ['analog', 'pad', 'ambient', 'synthesizer', 'warm', 'lush'],
  params: [
    {
      key: 'cutoff',
      label: 'Cutoff',
      min: 150,
      max: 5000,
      default: 610,
      step: 10,
      unit: 'Hz',
      description: 'Base low-pass frequency of the pad — lower is darker and softer, higher is more open',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 40,
      default: 22,
      step: 0.5,
      unit: 'cents',
      description: 'Spread of the supersaw voice stack — from tight and focused to wide and chorused',
    },
    {
      key: 'movement',
      label: 'Movement',
      min: 0,
      max: 1,
      default: 0.14,
      step: 0.01,
      description: 'Rate and depth of the filter LFO and slow stereo drift',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0.05,
      max: 3,
      default: 0.35,
      step: 0.01,
      unit: 's',
      description: 'Time for each note to swell in',
    },
    {
      key: 'release',
      label: 'Release',
      min: 0.2,
      max: 4.5,
      default: 3.45,
      step: 0.05,
      unit: 's',
      description: 'Time for the pad to fade away after the keys are released',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.89,
      step: 0.01,
      description: 'How widely the detuned voices are spread across left and right',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0.4,
      max: 6,
      default: 0.4,
      step: 0.05,
      description: 'Gentle filter emphasis — adds focus and a soft vowel-like peak',
    },
  ],
  articulations: [
    { id: 'warm', label: 'Warm', description: 'Soft, rounded default pad with a gentle filter and rich sub' },
    { id: 'bright', label: 'Bright', description: 'Open filter with a seven-voice shimmer and octave sparkle' },
    { id: 'airy', label: 'Airy', description: 'Breathy band-passed pink noise and high-passed air with slow filter breathing' },
    { id: 'choir', label: 'Choir', description: 'Vowel-like formant band-passes morphing slowly between “ah” and “oh”' },
    { id: 'dark', label: 'Dark', description: 'Low, brooding drone with a closed filter and heavy sub' },
    { id: 'swell', label: 'Swell', description: 'Very slow attack crescendo that opens filter and level together' },
  ],
  defaultArticulation: 'warm',
  tail: 4,
  gain: 0.9,
  demos: [
    { name: 'Evolving ambient chords', bpm: 76, environment: 'ethereal', events: demoAmbient },
    { name: 'Bright chord bed', bpm: 92, environment: 'hall', events: demoBrightBed },
  ],
  render: renderPad,
});
