import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  panGains,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Glass Harmonica.
 *
 * Benjamin Franklin's glass armonica: a row of tuned wine glasses set singing
 * by a wet finger. Each partial is a closely spaced pair of nearly pure
 * sinusoids (one per "side" of the glass) that beat slowly against each other,
 * spread across the stereo field so the beating drifts from ear to ear. The
 * tone swells in under a gentle friction attack; a struck articulation adds a
 * soft mallet, while shimmer speeds the beating and tremolos the upper partials.
 */

interface GlassArt {
  /** Attack time constant in seconds at the default attack setting. */
  attack: number;
  brightAdd: number;
  /** Scaling of the upper partials. */
  partialMul: number;
  beatMul: number;
  shimmerMul: number;
  releaseMul: number;
  gain: number;
  struck: boolean;
  /** Decay-time multiplier for struck/muted styles. */
  decayTauMul: number;
  noiseMul: number;
  label: string;
  description: string;
}

const ARTICULATIONS: Record<string, GlassArt> = {
  natural: {
    attack: 0.16,
    brightAdd: 0,
    partialMul: 1,
    beatMul: 1,
    shimmerMul: 1,
    releaseMul: 1,
    gain: 1,
    struck: false,
    decayTauMul: 1,
    noiseMul: 0.25,
    label: 'Natural',
    description: 'Singing glass: slow friction swell into a pure, crystalline tone with gentle beating',
  },
  soft: {
    attack: 0.3,
    brightAdd: -0.24,
    partialMul: 0.45,
    beatMul: 1.15,
    shimmerMul: 0.7,
    releaseMul: 1.25,
    gain: 0.82,
    struck: false,
    decayTauMul: 1,
    noiseMul: 0.6,
    label: 'Soft',
    description: 'Barely-there ethereal pianissimo — almost pure fundamental, very slow attack and a long fade',
  },
  shimmer: {
    attack: 0.09,
    brightAdd: 0.22,
    partialMul: 2.1,
    beatMul: 2.3,
    shimmerMul: 2.6,
    releaseMul: 0.95,
    gain: 0.92,
    struck: false,
    decayTauMul: 1,
    noiseMul: 0.2,
    label: 'Shimmer',
    description: 'Sparkling variation: faster beating plus a soft tremolo on the upper partials',
  },
  struck: {
    attack: 0.003,
    brightAdd: 0.12,
    partialMul: 2.3,
    beatMul: 0.85,
    shimmerMul: 0.6,
    releaseMul: 1,
    gain: 0.95,
    struck: true,
    decayTauMul: 1,
    noiseMul: 1,
    label: 'Struck',
    description: 'Soft mallet tap: a bright glass-bell ping that dies away instead of sustaining',
  },
  muted: {
    attack: 0.004,
    brightAdd: -0.2,
    partialMul: 0.7,
    beatMul: 0.55,
    shimmerMul: 0.3,
    releaseMul: 1,
    gain: 0.82,
    struck: true,
    decayTauMul: 0.2,
    noiseMul: 0.75,
    label: 'Muted',
    description: 'Glass damped by the hand: a short, soft, round "tock" with no ring',
  },
};

const DEFAULT_ART = ARTICULATIONS.natural!;

/** Slightly stretched glass partials (ratio to fundamental) and base levels. */
const RATIOS = [1, 2.002, 3.006, 4.018, 5.032];
const BASE_AMPS = [1, 0.2, 0.085, 0.04, 0.02];

function renderGlass(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.55) * 0.3 + art.brightAdd);
  const beating = clamp01(ctx.p('beating', 0.4));
  const shimmer = clamp01(ctx.p('shimmer', 0.19));
  const sustain = clamp01(ctx.p('sustain', 0.6));
  const attackAmt = clamp01(ctx.p('attack', 0.19));
  const width = clamp01(ctx.p('width', 0.65));

  const f = clamp(ctx.frequency, 70, sr * 0.085);
  const gate = Math.max(0, ctx.gate);
  const samples = ctx.samples;
  const outL = ctx.out.left;
  const outR = ctx.out.right;

  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.2)) * art.gain;

  // ---- Envelope timing ----------------------------------------------------
  const att = art.struck
    ? art.attack
    : Math.max(0.004, art.attack * (0.3 + 1.5 * attackAmt) * (1.18 - 0.28 * vel));
  const relTau = (0.15 + 0.52 * sustain) * art.releaseMul;
  const pitchScale = clamp(Math.pow(330 / f, 0.28), 0.45, 1.5);
  const struckTau = (0.26 + 0.6 * sustain) * pitchScale * art.decayTauMul;
  const active = art.struck
    ? Math.min(samples, Math.max(1, Math.floor((att + struckTau * 7 + 0.08) * sr)))
    : samples;

  // The slow swell levels off at a fixed absolute time (not relative to the gate), so
  // the held part of the voice is identical whatever the note length is.
  const arcEnd = 1.4;
  let levelAtGate = 0;
  if (!art.struck) {
    const arcGate = 0.86 + 0.14 * smoothstep(att, arcEnd, gate);
    levelAtGate = smoothstep(0, att, gate) * arcGate;
  }

  // ---- Build the paired glass oscillators ---------------------------------
  const hiScale = 0.18 + brightness * 2.2;
  const beatCents = (0.3 + 3.8 * beating) * art.beatMul * (1 + shimmer * 0.4);
  const spread = 0.2 + 0.62 * width;
  const centerPan = clamp((ctx.note - 60) / 120, -0.12, 0.12);

  // Raw partial amplitudes, then energy-normalise so brightness and shimmer
  // change the colour without blowing up the level.
  const rawAmps: number[] = [];
  const rawFreqs: number[] = [];
  let energy = 0;
  for (let k = 0; k < RATIOS.length; k++) {
    const fk = f * RATIOS[k]!;
    if (fk > sr * 0.44) break;
    const shimBoost = k === 0 ? 1 : 1 + shimmer * 0.8 * Math.min(art.shimmerMul, 2.2);
    const amp =
      BASE_AMPS[k]! * Math.pow(hiScale, k) * (k === 0 ? 1 : art.partialMul * shimBoost);
    rawFreqs.push(fk);
    rawAmps.push(amp);
    energy += amp * amp;
  }
  if (rawAmps.length === 0 || energy <= 0) return;

  const count = rawAmps.length;
  const s = new Float64Array(count * 2);
  const c = new Float64Array(count * 2);
  const cw = new Float64Array(count * 2);
  const sw = new Float64Array(count * 2);
  const ampL = new Float64Array(count * 2);
  const ampR = new Float64Array(count * 2);
  const dec = new Float64Array(count);
  const decStep = new Float64Array(count);
  const partialOf = new Int8Array(count * 2);
  let oscCount = 0;
  let activePartials = 0;

  // Normalisation: keep total mode energy near 1.
  const norm = 0.5 / Math.sqrt(energy);

  for (let k = 0; k < count; k++) {
    const fk = rawFreqs[k]!;
    const amp = rawAmps[k]!;
    if (amp < 1e-4) continue;

    const halfCents = beatCents * (1 + k * 0.35);
    const fA = fk * Math.pow(2, -halfCents / 1200);
    const fB = fk * Math.pow(2, halfCents / 1200);
    const pk = activePartials;
    activePartials++;
    dec[pk] = 1;
    decStep[pk] = art.struck ? Math.exp(-1 / (Math.max(0.01, struckTau / (1 + 0.52 * k)) * sr)) : 1;

    const spreadK = clamp(spread * (1 + 0.08 * k), 0, 1);
    const panA = clamp(centerPan + (k % 2 === 0 ? -spreadK : spreadK), -1, 1);
    const panB = clamp(centerPan + (k % 2 === 0 ? spreadK : -spreadK), -1, 1);
    const [la, ra] = panGains(panA);
    const [lb, rb] = panGains(panB);
    const aA = amp * 0.53 * norm;
    const aB = amp * 0.47 * norm;

    const defs: Array<[number, number, number, number]> = [
      [fA, aA, la, ra],
      [fB, aB, lb, rb],
    ];
    for (const [freq, a, gl, gr] of defs) {
      const w = (TAU * freq) / sr;
      const phase = ctx.rng.range(0, TAU);
      s[oscCount] = Math.sin(phase);
      c[oscCount] = Math.cos(phase);
      cw[oscCount] = Math.cos(w);
      sw[oscCount] = Math.sin(w);
      ampL[oscCount] = a * gl;
      ampR[oscCount] = a * gr;
      partialOf[oscCount] = pk;
      oscCount++;
    }
  }
  if (oscCount === 0) return;

  // ---- Envelope & shimmer LFO parameters ----------------------------------
  const depthBase = 0.02 + shimmer * 0.24;
  const shimDepth = clamp(
    depthBase * art.shimmerMul + Math.max(0, art.shimmerMul - 1) * 0.24,
    0,
    0.92,
  );
  const shimDepthF = Math.min(0.3, shimDepth * 0.28);
  const shimRate = 4.2 + shimmer * 2 + (art.shimmerMul > 1.5 ? 0.8 : 0) + ctx.rng.range(-0.2, 0.2);
  const shimPhase = ctx.rng.range(0, TAU);

  for (let i = 0; i < active; i++) {
    const t = i / sr;

    let e: number;
    if (art.struck) {
      e = smoothstep(0, att, t);
    } else if (t <= gate) {
      e = smoothstep(0, att, t) * (0.86 + 0.14 * smoothstep(att, arcEnd, t));
    } else {
      e = levelAtGate * Math.exp(-(t - gate) / relTau);
    }

    // Shimmer tremolo: deep on upper partials, a whisper on the fundamental.
    const tremWave = 0.5 - 0.5 * Math.cos(TAU * shimRate * t + shimPhase);
    const tremU = 1 - shimDepth * tremWave;
    const tremF = 1 - shimDepthF * tremWave;

    let sumL = 0;
    let sumR = 0;
    for (let o = 0; o < oscCount; o++) {
      const so = s[o]!;
      const co = c[o]!;
      const ns = so * cw[o]! + co * sw[o]!;
      const nc = co * cw[o]! - so * sw[o]!;
      s[o] = ns;
      c[o] = nc;
      const pk = partialOf[o]!;
      const d = dec[pk]!;
      const trem = pk === 0 ? tremF : tremU;
      const a = ns * d * trem;
      sumL += a * ampL[o]!;
      sumR += a * ampR[o]!;
    }
    if (art.struck) {
      for (let pk = 0; pk < activePartials; pk++) dec[pk] = dec[pk]! * decStep[pk]!;
    }

    const g = e * velGain;
    outL[i] += sumL * g;
    outR[i] += sumR * g;
  }

  // ---- Final fade ---------------------------------------------------------
  const fadeSec = art.struck ? 0.05 : 0.35;
  const fadeN = Math.min(active, Math.floor(fadeSec * sr));
  for (let i = 0; i < fadeN; i++) {
    const g = 1 - i / fadeN;
    const idx = active - fadeN + i;
    outL[idx] *= g;
    outR[idx] *= g;
  }

  // ---- Friction / mallet touch noise --------------------------------------
  const noiseGain = art.noiseMul * (0.018 + 0.032 * Math.pow(vel, 1.3));
  if (noiseGain > 0.0005) {
    const burstSec = art.struck ? 0.12 : Math.min(0.5, 0.08 + att * 1.8);
    const burstLen = Math.min(samples, Math.floor(burstSec * sr));
    const nf = clamp(
      (art.struck ? 1300 + brightness * 1900 : 1700 + brightness * 2700) + f * 0.45,
      350,
      8000,
    );
    const bp = new Biquad(sr, 'bandpass', nf, 0.85);
    const noise = new Noise('white', ctx.rng.fork());
    const nTau = art.struck ? 0.01 + 0.022 * (1 - 0.5 * vel) : 0.035 + att * 0.6;
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = (1 - Math.exp(-t / 0.004)) * Math.exp(-t / nTau);
      ctx.work[i] = bp.process(noise.next()) * env;
    }
    ctx.mix(ctx.work, { gain: noiseGain * velGain * 2.4, pan: 0, length: burstLen });
  }
}

const demoArpeggio: NoteEvent[] = [
  // Slow otherworldly arpeggios: D → G → Bb → A, four bars at 76 bpm.
  { note: 'D3', at: 0, duration: 3.5, velocity: 0.62, articulation: 'natural' },
  { note: 'A3', at: 0.5, duration: 3, velocity: 0.58, articulation: 'shimmer' },
  { note: 'F4', at: 1.5, duration: 2, velocity: 0.55, articulation: 'soft' },
  { note: 'D5', at: 2.5, duration: 1.5, velocity: 0.62, articulation: 'natural' },
  { note: 'G2', at: 4, duration: 3.5, velocity: 0.6, articulation: 'natural' },
  { note: 'D3', at: 4.5, duration: 3, velocity: 0.56, articulation: 'shimmer' },
  { note: 'B3', at: 5.5, duration: 2, velocity: 0.54, articulation: 'soft' },
  { note: 'G4', at: 6.5, duration: 1.5, velocity: 0.6, articulation: 'natural' },
  { note: 'Bb2', at: 8, duration: 3.5, velocity: 0.6, articulation: 'natural' },
  { note: 'F3', at: 8.5, duration: 3, velocity: 0.56, articulation: 'shimmer' },
  { note: 'D4', at: 9.5, duration: 2, velocity: 0.54, articulation: 'soft' },
  { note: 'Bb4', at: 10.5, duration: 1.5, velocity: 0.6, articulation: 'natural' },
  { note: 'A2', at: 12, duration: 3.5, velocity: 0.62, articulation: 'natural' },
  { note: 'E3', at: 12.5, duration: 3, velocity: 0.56, articulation: 'shimmer' },
  { note: 'C#4', at: 13.5, duration: 2, velocity: 0.54, articulation: 'soft' },
  { note: 'A4', at: 14.5, duration: 1.8, velocity: 0.62, articulation: 'natural' },
];

const demoBells: NoteEvent[] = [
  // Struck glass-bell arpeggio over soft sustained pads, then muted taps at 72 bpm.
  { note: 'D3', at: 0, duration: 4, velocity: 0.55, articulation: 'soft' },
  { note: 'A4', at: 0, duration: 0.5, velocity: 0.7, articulation: 'struck' },
  { note: 'C5', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'struck' },
  { note: 'E5', at: 1, duration: 0.5, velocity: 0.72, articulation: 'struck' },
  { note: 'A5', at: 1.5, duration: 0.5, velocity: 0.74, articulation: 'struck' },
  { note: 'A5', at: 2.25, duration: 0.25, velocity: 0.6, articulation: 'muted' },
  { note: 'A5', at: 2.75, duration: 0.25, velocity: 0.55, articulation: 'muted' },
  { note: 'G3', at: 4, duration: 4, velocity: 0.52, articulation: 'soft' },
  { note: 'D5', at: 4, duration: 0.5, velocity: 0.7, articulation: 'struck' },
  { note: 'B4', at: 4.5, duration: 0.5, velocity: 0.66, articulation: 'struck' },
  { note: 'G4', at: 5, duration: 0.5, velocity: 0.68, articulation: 'struck' },
  { note: 'B4', at: 6, duration: 0.25, velocity: 0.6, articulation: 'muted' },
  { note: 'D3', at: 8, duration: 5, velocity: 0.58, articulation: 'natural' },
  { note: 'F#4', at: 8.5, duration: 4, velocity: 0.56, articulation: 'shimmer' },
  { note: 'D5', at: 9, duration: 3.5, velocity: 0.6, articulation: 'natural' },
];

export const glassHarmonica = defineInstrument({
  id: 'glass-harmonica',
  name: 'Glass Harmonica',
  family: 'experimental',
  description:
    'Franklin\u2019s glass armonica reborn: crystalline, ethereal singing-glass tones built from paired partials that beat slowly across the stereo field, with a soft friction swell, shimmering upper partials and gentle mallet and muted touches.',
  tags: ['crystalline', 'ethereal', 'ambient', 'acoustic', 'bells', 'meditative'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.09,
      step: 0.01,
      description: 'Delicate upper-partial content — almost pure sine (0) to glassy, sparkling harmonics (1)',
    },
    {
      key: 'beating',
      label: 'Beating',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Detuning between each glass partial pair, from a frozen tone (0) to slow, liquid beating (1)',
    },
    {
      key: 'shimmer',
      label: 'Shimmer',
      min: 0,
      max: 1,
      default: 0.19,
      step: 0.01,
      description: 'Tremolo depth and sparkle on the upper partials, plus a touch of extra beating',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.99,
      step: 0.01,
      description: 'How slowly the glass rings out after release, and how long struck notes decay',
    },
    {
      key: 'attack',
      label: 'Swell Time',
      min: 0,
      max: 1,
      default: 0.48,
      step: 0.01,
      description: 'Friction swell length — from a quick finger start (0) to a slow emerging tone (1)',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'How widely the paired glass partials are spread across left and right',
    },
  ],
  articulations: [
    { id: 'natural', label: ARTICULATIONS.natural!.label, description: ARTICULATIONS.natural!.description },
    { id: 'soft', label: ARTICULATIONS.soft!.label, description: ARTICULATIONS.soft!.description },
    { id: 'shimmer', label: ARTICULATIONS.shimmer!.label, description: ARTICULATIONS.shimmer!.description },
    { id: 'struck', label: ARTICULATIONS.struck!.label, description: ARTICULATIONS.struck!.description },
    { id: 'muted', label: ARTICULATIONS.muted!.label, description: ARTICULATIONS.muted!.description },
  ],
  defaultArticulation: 'natural',
  tail: 3.5,
  gain: 0.92,
  demos: [
    { name: 'Otherworldly arpeggio', bpm: 76, environment: 'ethereal', events: demoArpeggio },
    { name: 'Glass bells and pads', bpm: 72, environment: 'hall', events: demoBells },
  ],
  render: renderGlass,
});
