import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSaw,
  panGains,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Choir.
 *
 * A lush SATB-style ensemble of formant voices. Each singer is a slightly
 * detuned, randomly phased glottal saw running through its own three band-pass
 * "formant" resonators (whose centre frequencies differ a few percent from
 * singer to singer, like real vocal tracts), with its own vocal-tract length,
 * attack stagger, delayed vibrato and stereo position. The five articulations
 * are five vowels — aah, ooh, eeh, mm and oh — and the shared breath layer is
 * airy band-passed noise with a soft "h" onset.
 */

interface Vowel {
  /** F1 / F2 / F3 centre frequencies in Hz. */
  f: [number, number, number];
  /** Relative gains of F2 and F3 against F1. */
  gains: [number, number];
  /** Chest / direct-source level under the formants. */
  body: number;
  /** Breath-noise multiplier. */
  noise: number;
  attackMul: number;
  releaseMul: number;
  gain: number;
  bright: number;
  /** Crude timbre of the vowel for the note. */
  label: string;
  description: string;
}

const VOWELS: Record<string, Vowel> = {
  aah: {
    f: [800, 1150, 2900],
    gains: [0.72, 0.34],
    body: 0.3,
    noise: 0.55,
    attackMul: 1,
    releaseMul: 1,
    gain: 1.05,
    bright: 0.05,
    label: 'Aah',
    description: 'Open, full-throated "ah" — bright, warm and soaring' ,
  },
  ooh: {
    f: [350, 700, 2700],
    gains: [0.55, 0.22],
    body: 0.42,
    noise: 0.65,
    attackMul: 1.08,
    releaseMul: 1.05,
    gain: 0.82,
    bright: -0.15,
    label: 'Ooh',
    description: 'Rounded, dark "oo" — hollow, mellow and covered',
  },
  eeh: {
    f: [300, 2300, 3000],
    gains: [0.88, 0.42],
    body: 0.25,
    noise: 0.5,
    attackMul: 0.95,
    releaseMul: 0.95,
    gain: 0.72,
    bright: 0.12,
    label: 'Eeh',
    description: 'Bright, forward "ee" — focused and ringing',
  },
  mm: {
    f: [250, 600, 2500],
    gains: [0.4, 0.1],
    body: 0.55,
    noise: 0.3,
    attackMul: 1.15,
    releaseMul: 0.9,
    gain: 0.58,
    bright: -0.28,
    label: 'Mm',
    description: 'Closed-lip hum — soft, dark, meditative and warm',
  },
  oh: {
    f: [500, 850, 2600],
    gains: [0.62, 0.26],
    body: 0.36,
    noise: 0.55,
    attackMul: 1,
    releaseMul: 1,
    gain: 0.62,
    bright: -0.05,
    label: 'Oh',
    description: 'Open, rounded "oh" — warm, noble and cathedral-like',
  },
};

const DEFAULT_VOWEL = VOWELS.aah!;

/** Constant-power pan gains (center = 1 per channel). */
function panGainsOf(pan: number): [number, number] {
  return panGains(pan);
}

function renderChoir(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = VOWELS[ctx.articulation] ?? DEFAULT_VOWEL;
  const ensemble = clamp(Math.round(clamp(ctx.p('ensemble', 4), 2, 6)), 2, 6);
  const detune = clamp01(ctx.p('detune', 0.42));
  const width = clamp01(ctx.p('width', 0.72));
  const vibRate = clamp(ctx.p('vibratoRate', 5.2), 3.5, 7.5);
  const vibDepthCents = clamp(ctx.p('vibratoDepth', 16), 0, 45);
  const breath = clamp01(ctx.p('breath', 0.19));
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.6) * 0.22 + art.bright);

  const f0 = clamp(ctx.frequency, 55, 1500);
  const samples = ctx.samples;
  const gate = Math.max(0, ctx.gate);
  const outL = ctx.out.left;
  const outR = ctx.out.right;

  const velGain = (0.14 + 0.86 * Math.pow(vel, 1.2)) * art.gain;
  const ensembleGain = 1.25 / Math.sqrt(ensemble);
  const centerPan = clamp((ctx.note - 60) / 110, -0.2, 0.2) * width;
  const vibRatioAmt = Math.pow(2, vibDepthCents / 1200) - 1;
  const hasVibrato = vibDepthCents > 0.05;

  // The tract starts near the preceding vowel during a connected change.
  const prior = ctx.previousNote;
  const previous = prior && prior.gap >= -.04 && prior.gap < .04 ? VOWELS[prior.articulation] : undefined;
  const carry = previous && prior ? Math.sqrt(prior.velocity)*Math.exp(-Math.max(0,prior.gap)/.022) : 0;

  // ---- Individual singers -------------------------------------------------
  for (let v = 0; v < ensemble; v++) {
    // Pitch scatter: stratified across the section plus a little per-singer jitter.
    const strat = ensemble > 1 ? ((v + 0.5) / ensemble) * 2 - 1 : 0;
    const cents =
      strat * 10.5 * detune +
      ctx.rng.range(-4.5, 4.5) * detune +
      ctx.rng.range(-1.2, 1.2);

    // Each singer has a slightly different vocal tract (formant scaling).
    const tract = 1 + ctx.rng.range(-0.042, 0.042) + strat * 0.012 * detune;
    const f1 = art.f[0] * tract;
    const f2 = art.f[1] * tract;
    const f3 = art.f[2] * tract;

    const bp1 = new Biquad(sr, 'bandpass', f1, 6.5);
    const bp2 = new Biquad(sr, 'bandpass', f2, 8.5);
    const bp3 = new Biquad(sr, 'bandpass', f3, 10.5);
    const bodyLp = new Biquad(
      sr,
      'lowpass',
      clamp(360 + brightness * 1500 + f0 * 1.25, 280, 6000),
      0.72,
    );

    // Formant balance (brightness opens F2/F3; chest keeps body when dark).
    const g1 = 1.0;
    const g2 = art.gains[0] * (0.62 + 0.55 * brightness);
    const g3 = art.gains[1] * (0.28 + 1.15 * brightness);
    const gBody = art.body * (1.05 - 0.38 * brightness);

    // Timing: slow, staggered choral attack; exponential release after the gate.
    const delay = (v * 0.007 + ctx.rng.range(0, 0.032) * (0.4 + 0.6 * detune));
    const att =
      (1-.55*carry) * (0.11 + 0.09 * art.attackMul) * ctx.rng.range(0.82, 1.22) * (1.12 - 0.22 * vel);
    const relTau = 0.25 * art.releaseMul * ctx.rng.range(0.82, 1.2);
    const startSample = Math.floor(delay * sr);
    const activeGate = gate - delay;

    // Per-singer vibrato (slightly different rate/phase) with a delayed onset.
    const vRate = vibRate * ctx.rng.range(0.92, 1.08);
    const vPhase = ctx.rng.range(0, TAU);
    const vOnset = 0.22 + ctx.rng.range(0, 0.26);
    const vFade = 0.45;
    // Slow, tiny pitch drift.
    const driftRate = ctx.rng.range(0.13, 0.29);
    const driftPhase = ctx.rng.range(0, TAU);
    const driftAmt = 0.0012 + 0.0012 * detune;

    const baseInc = (f0 / sr) * Math.pow(2, cents / 1200);
    let phase = ctx.rng.range(0, 1);

    // Pan: stratified across the stereo field, shuffled so neighbours alternate.
    const side = v % 2 === 0 ? 1 : -1;
    const tier = Math.floor(v / 2);
    const tiers = Math.ceil(ensemble / 2);
    const pos = ensemble > 1 ? side * ((tier + 0.5) / tiers) * (ensemble === 2 ? 0.8 : 1) : 0;
    const pan = clamp(centerPan + pos * width * 0.92 + ctx.rng.range(-0.07, 0.07) * width, -1, 1);
    const [panL, panR] = panGainsOf(pan);
    const singerGain = ensembleGain * ctx.rng.range(0.8, 1.0);

    // The gentle 5% swell levels off after a fixed absolute time instead of being
    // stretched across the whole gate, so a held voice is identical for any note length.
    const swellSpan = 0.6;
    // Precompute the singer's level at release (same for L/R).
    let levelAtGate = 0;
    if (activeGate > 0) {
      if (activeGate < att) {
        const x = activeGate / att;
        levelAtGate = x * x * (3 - 2 * x);
      } else {
        levelAtGate = 1 + 0.05 * smoothstep(att, att + swellSpan, activeGate);
      }
    }

    const transition = ctx.rng.range(.065,.13);
    const rounding = new Biquad(sr, 'lowpass', 1500 + brightness*3200, .66);
    for (let i = startSample; i < samples; i++) {
      const t = (i - startSample) / sr;
      let e: number;
      if (t > activeGate && activeGate <= 0) break;
      if (t < att && t <= activeGate) {
        const x = t / att;
        e = x * x * (3 - 2 * x);
      } else if (t <= activeGate) {
        e = 1 + 0.05 * smoothstep(att, att + swellSpan, t);
      } else {
        e = levelAtGate * Math.exp(-(t - activeGate) / relTau);
        if (e < 1e-5) break;
      }

      // Delayed vibrato + slow drift.
      let ratio = 1;
      if (hasVibrato) {
        ratio += vibRatioAmt * smoothstep(vOnset, vOnset + vFade, t) * Math.sin(TAU * vRate * t + vPhase);
      }
      ratio += driftAmt * Math.sin(TAU * driftRate * t + driftPhase);
      const inc = baseInc * ratio;

      // Couple glottal closure to vocal effort. A gentle onset and the
      // loss of pressure at release both suppress the upper harmonics.
      const source = oscSaw(phase, inc);
      const soft = rounding.process(source);
      const saw = soft + (source-soft) * e * (.2 + .6*vel);
      if (i % 64 === 0) {
        const jaw = 1+.018*Math.sin(TAU*driftRate*t+driftPhase)-.055*(1-e);
        const from = previous ?? art;
        const blend = carry * (1-smoothstep(0,transition,t));
        bp1.set('bandpass', (f1 + (from.f[0]*tract-f1)*blend)*jaw,6.5);
        bp2.set('bandpass', (f2 + (from.f[1]*tract-f2)*blend)*(1.5-.5*jaw),8.5);
        bp3.set('bandpass', f3 + (from.f[2]*tract-f3)*blend,10.5);
      }
      phase += inc;
      if (phase >= 1) phase -= 1;

      // Parallel formant resonators + chest body.
      const y =
        bp1.process(saw) * g1 +
        bp2.process(saw) * g2 +
        bp3.process(saw) * g3 +
        bodyLp.process(saw) * gBody;

      const amp = y * e * velGain * singerGain;
      outL[i] += amp * panL;
      outR[i] += amp * panR;
    }
  }

  // ---- Shared breath layer (stereo, slightly decorrelated) ----------------
  const noiseLevel = breath * art.noise * (0.12 + 0.18 * Math.pow(vel, 0.9)) * Math.sqrt(ensemble);
  if (noiseLevel > 0.0005) {
    const nAtt = 0.09 + 0.06 * art.attackMul;
    const nRelTau = 0.2 * art.releaseMul;
    const gateX = gate < nAtt ? gate / nAtt : 1;
    const nLevelAtGate =
      (gateX < 1 ? gateX * gateX * (3 - 2 * gateX) : 1) * (1 + 0.9 * Math.exp(-gate / 0.06));
    const noiseF = clamp(art.f[1] * 0.85 + brightness * 1900, 600, 6500);
    const bpL = new Biquad(sr, 'bandpass', noiseF, 0.62);
    const bpR = new Biquad(sr, 'bandpass', noiseF * 1.07, 0.62);
    const hpL = new Biquad(sr, 'highpass', 420, 0.7);
    const hpR = new Biquad(sr, 'highpass', 420, 0.7);
    const nzL = new Noise('white', ctx.rng.fork());
    const nzR = new Noise('white', ctx.rng.fork());
    const cross = 0.16 + 0.24 * width;
    const direct = 1 - cross * 0.5;

    for (let i = 0; i < samples; i++) {
      const t = i / sr;
      let e: number;
      if (t < nAtt) {
        e = smoothstep(0, nAtt, t) * (1 + 0.9 * Math.exp(-t / 0.06));
      } else if (t <= gate) {
        e = 1 + 0.9 * Math.exp(-t / 0.06);
      } else {
        e = nLevelAtGate * Math.exp(-(t - gate) / nRelTau);
        if (e < 1e-5) break;
      }
      // A detached vowel opens through a short aspirated consonant.
      if (t < .072) e += .52*(1-carry)*Math.sin(Math.PI*t/.072)**2;
      const l = hpL.process(bpL.process(nzL.next()));
      const r = hpR.process(bpR.process(nzR.next()));
      const level = e * noiseLevel;
      outL[i] += (l * direct + r * cross) * level;
      outR[i] += (r * direct + l * cross) * level;
    }
  }

  // ---- Final tail fade ----------------------------------------------------
  const fadeN = Math.min(samples, Math.floor(0.3 * sr));
  for (let i = 0; i < fadeN; i++) {
    const g = 1 - i / fadeN;
    const idx = samples - fadeN + i;
    outL[idx] *= g;
    outR[idx] *= g;
  }
}

const demoEthereal: NoteEvent[] = [
  // D major → Bm → G → A, one long voiced chord per bar at 72 bpm.
  { note: 'D3', at: 0, duration: 3.6, velocity: 0.66, articulation: 'aah' },
  { note: 'A3', at: 0, duration: 3.6, velocity: 0.58, articulation: 'aah' },
  { note: 'D4', at: 0, duration: 3.6, velocity: 0.62, articulation: 'aah' },
  { note: 'F#4', at: 0, duration: 3.6, velocity: 0.7, articulation: 'aah' },
  { note: 'B2', at: 4, duration: 3.6, velocity: 0.68, articulation: 'oh' },
  { note: 'F#3', at: 4, duration: 3.6, velocity: 0.58, articulation: 'oh' },
  { note: 'B3', at: 4, duration: 3.6, velocity: 0.6, articulation: 'oh' },
  { note: 'D4', at: 4, duration: 3.6, velocity: 0.62, articulation: 'oh' },
  { note: 'G2', at: 8, duration: 3.6, velocity: 0.66, articulation: 'ooh' },
  { note: 'D3', at: 8, duration: 3.6, velocity: 0.58, articulation: 'ooh' },
  { note: 'G3', at: 8, duration: 3.6, velocity: 0.6, articulation: 'ooh' },
  { note: 'B3', at: 8, duration: 3.6, velocity: 0.64, articulation: 'ooh' },
  { note: 'A2', at: 12, duration: 3.8, velocity: 0.66, articulation: 'aah' },
  { note: 'E3', at: 12, duration: 3.8, velocity: 0.58, articulation: 'aah' },
  { note: 'A3', at: 12, duration: 3.8, velocity: 0.6, articulation: 'aah' },
  { note: 'C#4', at: 12, duration: 3.8, velocity: 0.64, articulation: 'aah' },
  { note: 'E4', at: 12, duration: 3.8, velocity: 0.56, articulation: 'eeh' },
];

const demoHumPad: NoteEvent[] = [
  // Gmaj7 → Em7 → Cmaj7 → D, soft hummed / oohed pad at 66 bpm.
  { note: 'G2', at: 0, duration: 3.6, velocity: 0.5, articulation: 'mm' },
  { note: 'D3', at: 0, duration: 3.6, velocity: 0.46, articulation: 'mm' },
  { note: 'B3', at: 0, duration: 3.6, velocity: 0.48, articulation: 'mm' },
  { note: 'F#4', at: 0, duration: 3.6, velocity: 0.52, articulation: 'mm' },
  { note: 'E2', at: 4, duration: 3.6, velocity: 0.5, articulation: 'ooh' },
  { note: 'B2', at: 4, duration: 3.6, velocity: 0.46, articulation: 'ooh' },
  { note: 'D3', at: 4, duration: 3.6, velocity: 0.46, articulation: 'ooh' },
  { note: 'G3', at: 4, duration: 3.6, velocity: 0.5, articulation: 'ooh' },
  { note: 'C2', at: 8, duration: 3.6, velocity: 0.5, articulation: 'mm' },
  { note: 'G2', at: 8, duration: 3.6, velocity: 0.46, articulation: 'mm' },
  { note: 'B2', at: 8, duration: 3.6, velocity: 0.46, articulation: 'mm' },
  { note: 'E3', at: 8, duration: 3.6, velocity: 0.5, articulation: 'mm' },
  { note: 'D2', at: 12, duration: 3.8, velocity: 0.52, articulation: 'oh' },
  { note: 'A2', at: 12, duration: 3.8, velocity: 0.46, articulation: 'oh' },
  { note: 'C#3', at: 12, duration: 3.8, velocity: 0.46, articulation: 'oh' },
  { note: 'F#3', at: 12, duration: 3.8, velocity: 0.5, articulation: 'oh' },
];

export const choir = defineInstrument({
  id: 'choir',
  name: 'Choir',
  family: 'voice',
  description:
    'A lush, wide SATB choir of detuned formant voices with staggered attacks, delayed vibrato and airy breath. Five sung vowels — aah, ooh, eeh, mm and oh — turn each chord into a wordless choral swell.',
  tags: ['vocal', 'ensemble', 'cinematic', 'ambient', 'choral', 'pad'],
  params: [
    {
      key: 'ensemble',
      label: 'Ensemble Size',
      min: 2,
      max: 6,
      default: 4,
      step: 1,
      description: 'Number of individual singers in the section; more singers give a denser, wider wall of voices',
    },
    {
      key: 'detune',
      label: 'Singer Detune',
      min: 0,
      max: 1,
      default: 0.52,
      step: 0.01,
      description: 'Pitch spread and timing scatter between singers — from tightly unison (0) to a loose, chorusing crowd (1)',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.72,
      step: 0.01,
      description: 'How widely the singers are spread from left to right',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.5,
      max: 7.5,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of each singer\u2019s vibrato (they drift slightly apart for a natural chorus)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 45,
      default: 16,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the delayed vibrato in cents (0 = straight, boy-choir tone)',
    },
    {
      key: 'breath',
      label: 'Breath',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of airy breath noise and soft "h" onset blended into the choir',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.44,
      step: 0.01,
      description: 'Vowel colour — dark and rounded (0) to bright, soaring upper formants (1)',
    },
  ],
  articulations: [
    { id: 'aah', label: VOWELS.aah!.label, description: VOWELS.aah!.description },
    { id: 'ooh', label: VOWELS.ooh!.label, description: VOWELS.ooh!.description },
    { id: 'eeh', label: VOWELS.eeh!.label, description: VOWELS.eeh!.description },
    { id: 'mm', label: VOWELS.mm!.label, description: VOWELS.mm!.description },
    { id: 'oh', label: VOWELS.oh!.label, description: VOWELS.oh!.description },
  ],
  defaultArticulation: 'aah',
  tail: 2.8,
  gain: 0.92,
  demos: [
    { name: 'Ethereal choir', bpm: 72, environment: 'cathedral', events: demoEthereal },
    { name: 'Gentle hum pad', bpm: 66, environment: 'hall', events: demoHumPad },
  ],
  render: renderChoir,
});
