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
 * Music Box.
 *
 * A tiny antique cylinder music box. Each note is a plucked steel comb tine:
 * a bright, pure fundamental with a soft second and third harmonic and two
 * short-lived inharmonic "ping" modes that give the metallic plink. A quick
 * pin tick (plus an optional second gear tick when worn) supplies the
 * mechanical texture, and the clockwork motor can wobble the pitch for a
 * charming, slightly out-of-tune keepsake sound.
 */

interface BoxArt {
  brightAdd: number;
  decayMul: number;
  inhMul: number;
  tickMul: number;
  worn: boolean;
  detuneCents: number;
  gain: number;
  attAdd: number;
  label: string;
  description: string;
}

const ARTICULATIONS: Record<string, BoxArt> = {
  natural: {
    brightAdd: 0,
    decayMul: 1,
    inhMul: 1,
    tickMul: 1,
    worn: false,
    detuneCents: 0,
    gain: 1,
    attAdd: 0,
    label: 'Natural',
    description: 'A clean, delicate plucked tine: bright pure fundamental with a tiny metallic ping',
  },
  soft: {
    brightAdd: -0.3,
    decayMul: 0.72,
    inhMul: 0.45,
    tickMul: 0.3,
    worn: false,
    detuneCents: 0,
    gain: 0.95,
    attAdd: 0.0012,
    label: 'Soft',
    description: 'Mellow, damped tines — rounded, quiet and almost music-box-lullaby soft',
  },
  bright: {
    brightAdd: 0.3,
    decayMul: 1.06,
    inhMul: 1.6,
    tickMul: 1.45,
    worn: false,
    detuneCents: 0,
    gain: 0.98,
    attAdd: 0,
    label: 'Bright',
    description: 'Crisp, newly-pinned tines: brilliant metallic ping and a sharper comb tick',
  },
  worn: {
    brightAdd: -0.06,
    decayMul: 0.92,
    inhMul: 1,
    tickMul: 1.35,
    worn: true,
    detuneCents: -16,
    gain: 0.95,
    attAdd: 0.0008,
    label: 'Worn',
    description: 'A tired old mechanism: wobbly clockwork pitch, slightly flat tuning, flutter and a second gear tick',
  },
  muted: {
    brightAdd: -0.22,
    decayMul: 0.3,
    inhMul: 0.55,
    tickMul: 0.65,
    worn: false,
    detuneCents: 0,
    gain: 0.92,
    attAdd: 0,
    label: 'Muted',
    description: 'Finger on the comb: a clipped, dull plink with almost no ring',
  },
};

const DEFAULT_ART = ARTICULATIONS.natural!;

/** Tine partial ratios (fundamental, harmonics, two fast inharmonic tine modes). */
const BASE_AMPS = [1, 0.22, 0.09, 0.075, 0.045];

function renderMusicBox(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const brightness = clamp01(ctx.p('brightness', 0.55) + (vel - 0.55) * 0.3 + art.brightAdd);
  const decay = clamp01(ctx.p('decay', 0.5));
  const wobble = clamp01(ctx.p('wobble', 0.15));
  const inharmonicity = clamp01(ctx.p('inharmonicity', 0.4));
  const mechanism = clamp01(ctx.p('mechanism', 0.35));
  const width = clamp01(ctx.p('width', 0.35));

  const f = clamp(ctx.frequency, 110, sr * 0.3);
  const samples = ctx.samples;
  const outL = ctx.out.left;
  const outR = ctx.out.right;

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.2)) * art.gain;

  // ---- Partial layout -----------------------------------------------------
  const hiScale = 0.2 + brightness * 1.8;
  const inhEff = clamp01(inharmonicity * art.inhMul);
  const inhFactor = [1, 1, 1, 0.3 + 1.15 * inhEff, 0.2 + 0.9 * inhEff];
  const ratios = [1, 2.004, 3.012, 5.42 + (inhEff - 0.5) * 0.8, 8.9 - inhEff * 1.8];
  const rawAmps: number[] = [];
  let energy = 0;
  for (let k = 0; k < ratios.length; k++) {
    if (f * ratios[k]! > sr * 0.45) {
      rawAmps.push(0);
      continue;
    }
    const a = BASE_AMPS[k]! * Math.pow(hiScale, k) * inhFactor[k]!;
    rawAmps.push(a);
    energy += a * a;
  }

  const t60 =
    (0.6 + 1.55 * decay) *
    clamp(Math.pow(560 / f, 0.32), 0.45, 1.5) *
    art.decayMul;

  const att = 0.0012 + 0.0035 * (1 - vel) + art.attAdd;
  const active = Math.min(samples, Math.max(1, Math.floor((att + t60 * 1.12 + 0.07) * sr)));

  // ---- Wobble (wow + slow drift) ------------------------------------------
  const wobEff = clamp01(wobble + (art.worn ? 0.55 : 0));
  const detuneRatio = Math.pow(2, art.detuneCents / 1200);
  const wowRate = 4.3 + wobEff * 2.7;
  const wowPhase = ctx.rng.range(0, TAU);
  const driftPhase = ctx.rng.range(0, TAU);
  const wowDepth = wobEff * 0.0115;
  const driftDepth = wobEff * 0.004;

  // ---- Stereo placement ---------------------------------------------------
  const centerPan = clamp((ctx.note - 60) / 110, -0.15, 0.15);
  const spread = 0.1 + 0.34 * width;

  const count = ratios.length;
  const inc = new Float64Array(count);
  const env = new Float64Array(count);
  const decStep = new Float64Array(count);
  const ampL = new Float64Array(count);
  const ampR = new Float64Array(count);
  const incBase = new Float64Array(count);
  const phase = new Float64Array(count);
  const norm = 0.58 / Math.sqrt(Math.max(1e-6, energy));

  for (let k = 0; k < count; k++) {
    const fk = f * ratios[k]!;
    if (fk > sr * 0.45) continue;
    const amp = rawAmps[k]! * norm;
    const pan = clamp(
      k === 0 ? centerPan : centerPan + (k % 2 === 1 ? -1 : 1) * spread * (0.75 + 0.08 * k),
      -1,
      1,
    );
    const [gl, gr] = panGains(pan);
    ampL[k] = amp * gl;
    ampR[k] = amp * gr;
    incBase[k] = fk / sr;
    phase[k] = ctx.rng.range(0, 1);
    env[k] = 1;
    const partialT60 = Math.max(0.05, t60 / (1 + 0.9 * k));
    decStep[k] = Math.exp(-6.9078 / (partialT60 * sr));
  }

  // ---- Additive comb-tine loop --------------------------------------------
  for (let i = 0; i < active; i++) {
    const t = i / sr;
    let pr = detuneRatio;
    if (wobEff > 0.0005) {
      pr *= 1 + wowDepth * Math.sin(TAU * wowRate * t + wowPhase) + driftDepth * Math.sin(TAU * 0.63 * t + driftPhase);
    }
    let sumL = 0;
    let sumR = 0;
    for (let k = 0; k < count; k++) {
      const ik = incBase[k]!;
      if (ik <= 0) continue;
      const p = phase[k]! + ik * pr;
      phase[k] = p >= 1 ? p - 1 : p;
      const e = env[k]!;
      const s = Math.sin(TAU * p) * e;
      sumL += s * ampL[k]!;
      sumR += s * ampR[k]!;
      env[k] = e * decStep[k]!;
    }
    const g = smoothstep(0, att, t) * velGain;
    outL[i] += sumL * g;
    outR[i] += sumR * g;
  }

  // Short fade so the truncated ring ends cleanly.
  const fadeN = Math.min(active, Math.floor(0.06 * sr));
  for (let i = 0; i < fadeN; i++) {
    const g = 1 - i / fadeN;
    const idx = active - fadeN + i;
    outL[idx] *= g;
    outR[idx] *= g;
  }

  // ---- Pin tick / mechanism noise -----------------------------------------
  const tickLevel = mechanism * art.tickMul * (0.07 + 0.24 * Math.pow(vel, 1.2));
  if (tickLevel > 0.0005) {
    const tickLen = Math.min(samples, Math.floor(0.03 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2400 + brightness * 3400, 1200, 9000), 1.0);
    const hp = new Biquad(sr, 'highpass', 900, 0.7);
    const tau = 0.0012 + 0.0016 * (1 - brightness);
    for (let i = 0; i < tickLen; i++) {
      const t = i / sr;
      ctx.work[i] =
        hp.process(bp.process(noise.next())) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00025));
    }
    ctx.mix(ctx.work, { gain: tickLevel, pan: centerPan, length: tickLen });
  }

  // Worn clockwork: a faint second gear tick a few milliseconds later.
  if (art.worn) {
    const d = Math.floor((0.021 + wobEff * 0.007) * sr);
    const len2 = Math.min(samples - d, Math.floor(0.03 * sr));
    if (len2 > 0) {
      const noise2 = new Noise('white', ctx.rng.fork());
      const bp2 = new Biquad(sr, 'bandpass', 1050 + brightness * 950, 1.5);
      for (let i = 0; i < len2; i++) {
        const t = i / sr;
        ctx.work[i] =
          bp2.process(noise2.next()) * Math.exp(-t / 0.0032) * (1 - Math.exp(-t / 0.0005));
      }
      const gearGain = (0.06 + mechanism * 0.15) * (0.45 + 0.55 * vel);
      ctx.mix(ctx.work, { gain: gearGain, pan: clamp(centerPan + 0.12 * width, -1, 1), offset: d, length: len2 });
    }
  }
}

const demoLullaby: NoteEvent[] = [
  // A six-bar waltz (3/4) at 92 bpm, drifting from natural tines to worn ones and back.
  { note: 'E4', at: 0, duration: 1, velocity: 0.66, articulation: 'natural' },
  { note: 'G4', at: 1, duration: 1, velocity: 0.6, articulation: 'natural' },
  { note: 'C5', at: 2, duration: 1.5, velocity: 0.72, articulation: 'natural' },
  { note: 'B4', at: 3, duration: 1, velocity: 0.64, articulation: 'soft' },
  { note: 'A4', at: 4, duration: 1, velocity: 0.6, articulation: 'natural' },
  { note: 'G4', at: 5, duration: 1.5, velocity: 0.66, articulation: 'soft' },
  { note: 'A4', at: 6, duration: 1, velocity: 0.66, articulation: 'bright' },
  { note: 'C5', at: 7, duration: 1, velocity: 0.62, articulation: 'bright' },
  { note: 'E5', at: 8, duration: 1.5, velocity: 0.74, articulation: 'bright' },
  { note: 'D5', at: 9, duration: 1, velocity: 0.66, articulation: 'worn' },
  { note: 'C5', at: 10, duration: 1, velocity: 0.62, articulation: 'worn' },
  { note: 'B4', at: 11, duration: 1.5, velocity: 0.68, articulation: 'worn' },
  { note: 'C5', at: 12, duration: 1, velocity: 0.66, articulation: 'natural' },
  { note: 'A4', at: 13, duration: 1, velocity: 0.6, articulation: 'soft' },
  { note: 'F4', at: 14, duration: 1.5, velocity: 0.62, articulation: 'natural' },
  { note: 'G4', at: 15, duration: 1, velocity: 0.64, articulation: 'natural' },
  { note: 'E4', at: 16, duration: 1, velocity: 0.6, articulation: 'muted' },
  { note: 'C4', at: 17, duration: 2, velocity: 0.68, articulation: 'natural' },
];

const demoKeepsake: NoteEvent[] = [
  // Four bars of a worn, mechanical music box at 88 bpm, with a wobblier, noisier setup.
  { note: 'C5', at: 0, duration: 0.9, velocity: 0.68, articulation: 'bright', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'E5', at: 1, duration: 0.9, velocity: 0.6, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'G5', at: 2, duration: 0.9, velocity: 0.66, articulation: 'bright', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'E5', at: 3, duration: 0.9, velocity: 0.58, articulation: 'muted', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'A4', at: 4, duration: 0.9, velocity: 0.62, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'C5', at: 5, duration: 0.9, velocity: 0.6, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'E5', at: 6, duration: 0.9, velocity: 0.66, articulation: 'worn' },
  { note: 'D5', at: 7, duration: 0.9, velocity: 0.58, articulation: 'soft', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'F4', at: 8, duration: 0.9, velocity: 0.62, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'A4', at: 9, duration: 0.9, velocity: 0.6, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'C5', at: 10, duration: 0.9, velocity: 0.62, articulation: 'soft', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'A4', at: 11, duration: 0.9, velocity: 0.56, articulation: 'muted', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'G4', at: 12, duration: 0.9, velocity: 0.62, articulation: 'natural', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'B4', at: 13, duration: 0.9, velocity: 0.6, articulation: 'soft', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
  { note: 'D5', at: 14, duration: 1.8, velocity: 0.68, articulation: 'bright', params: { wobble: 0.55, mechanism: 0.7, brightness: 0.62 } },
];

export const musicBox = defineInstrument({
  id: 'music-box',
  name: 'Music Box',
  family: 'experimental',
  description:
    'A tiny antique music box: delicate plucked steel comb tines with a bright, pure fundamental, quick metallic ping, a crisp pin tick and optional clockwork wobble. Five touches: natural, soft, bright, worn and muted.',
  tags: ['acoustic', 'lullaby', 'nostalgic', 'tiny', 'bell', 'vintage'],
  params: [
    {
      key: 'brightness',
      label: 'Tine Brightness',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Brightness of the plucked steel tine and the comb tick — pure and mellow (0) to glittering (1)',
    },
    {
      key: 'decay',
      label: 'Ring Time',
      min: 0,
      max: 1,
      default: 0.47,
      step: 0.01,
      description: 'How long each tine rings after it is plucked',
    },
    {
      key: 'wobble',
      label: 'Worn Wobble',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Clockwork motor instability: slow pitch wow and a drifting out-of-tune shimmer',
    },
    {
      key: 'inharmonicity',
      label: 'Inharmonic Ping',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Level of the detuned upper tine modes that give the metallic pin-plink',
    },
    {
      key: 'mechanism',
      label: 'Mechanism Noise',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Pin ticks and gear clicks from the cylinder and comb',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Subtle spread of the upper tine partials across the stereo field',
    },
  ],
  articulations: [
    { id: 'natural', label: ARTICULATIONS.natural!.label, description: ARTICULATIONS.natural!.description },
    { id: 'soft', label: ARTICULATIONS.soft!.label, description: ARTICULATIONS.soft!.description },
    { id: 'bright', label: ARTICULATIONS.bright!.label, description: ARTICULATIONS.bright!.description },
    { id: 'worn', label: ARTICULATIONS.worn!.label, description: ARTICULATIONS.worn!.description },
    { id: 'muted', label: ARTICULATIONS.muted!.label, description: ARTICULATIONS.muted!.description },
  ],
  defaultArticulation: 'natural',
  tail: 2.2,
  gain: 0.95,
  demos: [
    { name: 'Lullaby waltz', bpm: 92, environment: 'room', events: demoLullaby },
    { name: 'Worn keepsake', bpm: 88, environment: 'studio', events: demoKeepsake },
  ],
  render: renderMusicBox,
});
