import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Orchestral (concert) harp.
 *
 * Long-ringing Karplus–Strong strings with a warm pluck excitation, a large
 * wooden soundboard EQ and a sympathetic, slightly detuned second string for
 * lush beating and stereo width. Six movements: natural pluck, dolce, bright
 * near the soundboard, flageolet harmonic, étouffée mute and pedal-ringing
 * resonance. Glissando-friendly at any register.
 */

interface HarpArt {
  kind: 'string' | 'harmonic';
  /** Added to pluck-excitation brightness. */
  excAdd: number;
  /** Added to overall brightness. */
  brightAdd: number;
  /** Added to the pluck position (positive = further from the bridge). */
  pluckBias: number;
  /** Added to the resonance (sympathetic second string / board coupling). */
  resonanceAdd: number;
  /** Added to body EQ amount. */
  bodyAdd: number;
  /** Scales pad/finger noise. */
  noiseMul: number;
  /** Body thump for muted notes. */
  thump: number;
  decayMul: number;
  gainMul: number;
  fadeOut: number;
  /** Fixed T60 (seconds) for étouffée. */
  fixedDecay?: (sustain: number) => number;
}

const ARTICULATIONS: Record<string, HarpArt> = {
  pluck: {
    kind: 'string',
    excAdd: 0,
    brightAdd: 0,
    pluckBias: 0,
    resonanceAdd: 0,
    bodyAdd: 0,
    noiseMul: 0.8,
    thump: 0,
    decayMul: 1.0,
    gainMul: 1.0,
    fadeOut: 0.5,
  },
  soft: {
    kind: 'string',
    excAdd: -0.2,
    brightAdd: -0.13,
    pluckBias: 0.05,
    resonanceAdd: 0.04,
    bodyAdd: 0.06,
    noiseMul: 0.3,
    thump: 0,
    decayMul: 1.05,
    gainMul: 0.74,
    fadeOut: 0.5,
  },
  bright: {
    kind: 'string',
    excAdd: 0.27,
    brightAdd: 0.2,
    pluckBias: -0.15,
    resonanceAdd: -0.04,
    bodyAdd: -0.04,
    noiseMul: 1.45,
    thump: 0,
    decayMul: 0.97,
    gainMul: 0.94,
    fadeOut: 0.42,
  },
  harmonic: {
    kind: 'harmonic',
    excAdd: 0.05,
    brightAdd: 0.05,
    pluckBias: 0,
    resonanceAdd: 0.05,
    bodyAdd: 0,
    noiseMul: 0.2,
    thump: 0,
    decayMul: 1,
    gainMul: 0.88,
    fadeOut: 0.55,
  },
  muted: {
    kind: 'string',
    excAdd: -0.16,
    brightAdd: -0.13,
    pluckBias: 0.02,
    resonanceAdd: -0.15,
    bodyAdd: 0.04,
    noiseMul: 0.6,
    thump: 0.55,
    decayMul: 1,
    gainMul: 0.9,
    fadeOut: 0.07,
    fixedDecay: (s) => 0.14 + 0.14 * s,
  },
  resonant: {
    kind: 'string',
    excAdd: 0.02,
    brightAdd: 0.03,
    pluckBias: -0.02,
    resonanceAdd: 0.22,
    bodyAdd: 0.09,
    noiseMul: 0.85,
    thump: 0,
    decayMul: 1.35,
    gainMul: 0.97,
    fadeOut: 0.55,
  },
};

const DEFAULT_ART: HarpArt = ARTICULATIONS.pluck!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Pluck excitation for one string period: comb-filtered noise shaped by a one-pole low-pass. */
function makeExcitation(
  sr: number,
  frequency: number,
  pickPosition: number,
  cutoffHz: number,
  rng: () => number,
): Float32Array {
  const period = sr / frequency;
  const len = Math.max(2, Math.ceil(period));
  const pickDelay = Math.max(1, Math.round(pickPosition * period));
  const raw = new Float32Array(len);
  for (let i = 0; i < len; i++) raw[i] = rng() * 2 - 1;
  const out = new Float32Array(len);
  const coef = clamp(1 - Math.exp((-TAU * cutoffHz) / sr), 0.001, 1);
  let lp = 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const combed = raw[i]! - (i >= pickDelay ? raw[i - pickDelay]! : 0);
    lp += coef * (combed - lp);
    out[i] = lp;
    sum += lp;
  }
  const dc = sum / len;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const v = out[i]! - dc;
    out[i] = v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
  }
  if (peak > 1e-9) {
    const scale = 1 / peak;
    for (let i = 0; i < len; i++) out[i]! *= scale;
  }
  return out;
}

/** Concert-harp soundboard EQ, in place. */
function shapeHarp(
  buf: Float32Array,
  sr: number,
  body: number,
  brightness: number,
  resonance: number,
): void {
  const filters = [
    new Biquad(sr, 'highpass', 48, 0.7),
    new Biquad(sr, 'lowshelf', 120, 0.7, 0.8 + 3.0 * body),
    new Biquad(sr, 'peak', 185, 1.0, 0.8 + 4.2 * body + 1.6 * resonance),
    new Biquad(sr, 'peak', 330, 1.2, 0.8 + 3.2 * body),
    new Biquad(sr, 'peak', 560, 1.4, 0.4 + 2.4 * body),
    new Biquad(sr, 'peak', 1150, 1.1, 0.2 + 2.0 * body),
    new Biquad(sr, 'peak', 2700, 1.2, 0.4 + 3.0 * brightness),
    new Biquad(sr, 'highshelf', 4500, 0.7, -5 + 9 * brightness),
    new Biquad(sr, 'lowpass', clamp(3200 + 6500 * brightness, 2200, 13000), 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x * 0.6;
  }
}

function renderHarp(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.55));
  const sustain = clamp01(ctx.p('sustain', 0.6));
  const body = clamp01(ctx.p('body', 0.6));
  const pluckPos = clamp01(ctx.p('pluckPosition', 0.45));
  const resonance = clamp01(ctx.p('resonance', 0.5));
  const width = clamp01(ctx.p('width', 0.55));

  const f = clamp(ctx.frequency, 30, sr * 0.42);
  const velGain = (0.24 + 0.76 * Math.pow(vel, 1.15)) * art.gainMul;
  const bright = clamp01(brightness + (vel - 0.6) * 0.3 + art.brightAdd);
  const bodyAmt = clamp01(body + art.bodyAdd);
  const resAmt = clamp01(resonance + art.resonanceAdd);
  const centerPan = clamp((ctx.note - 52) / 160, -0.2, 0.2);

  if (art.kind === 'harmonic') {
    // Flageolet: pure octave chime with a soft detuned halo.
    const hf = clamp(f * 2, 60, sr * 0.4);
    const base = (2.2 + 3.4 * sustain) * clamp(Math.pow(440 / hf, 0.25), 0.5, 1.45);
    const ratios = [1, 2.004, 3.009, 4.018, 5.03];
    const amps = [1, 0.2, 0.065, 0.025, 0.01];
    const decays = [1, 0.56, 0.38, 0.27, 0.2];
    const spreadCents = 1.5 + 4.5 * resAmt;
    const wide = width > 0.02 && resAmt > 0.03;
    const voices = wide
      ? [
          { cents: -spreadCents, pan: clamp(centerPan - 0.45 * width, -0.65, 0.65), gain: 0.6 },
          { cents: spreadCents, pan: clamp(centerPan + 0.45 * width, -0.65, 0.65), gain: 0.52 },
        ]
      : [{ cents: 0, pan: centerPan, gain: 0.95 }];
    for (const voice of voices) {
      const ratio = Math.pow(2, voice.cents / 1200);
      const modal = new ModalSynth(sr, 0.004);
      for (let i = 0; i < ratios.length; i++) {
        modal.add(
          hf * ratio * ratios[i]!,
          amps[i]! / 1.3,
          base * decays[i]!,
          ctx.rng.range(0, TAU),
        );
      }
      const buf = modal.render(ctx.duration);
      shapeHarp(buf, sr, bodyAmt * 0.4, Math.max(0.62, bright), resAmt * 0.5);
      fadeOutTail(buf, sr, art.fadeOut);
      ctx.mix(buf, { gain: velGain * voice.gain, pan: voice.pan });
    }
  } else {
    const choked = art.fixedDecay !== undefined;
    const pitchDecay = clamp(Math.pow(220 / f, 0.28), 0.45, 1.65);
    const decay = choked
      ? art.fixedDecay!(sustain) * clamp(Math.pow(220 / f, 0.22), 0.55, 1.55)
      : (3.0 + 5.4 * sustain) * art.decayMul * pitchDecay;
    const ksDamping = choked ? 0.9 : clamp01(0.24 + 0.16 * (1 - bright));
    const pos = clamp(0.1 + 0.32 * pluckPos + art.pluckBias + 0.03 * (vel - 0.6), 0.06, 0.46);
    const eff = clamp01(brightness * 0.7 + (vel - 0.6) * 0.45 + art.excAdd);
    const cutoff = (scale: number): number =>
      clamp(340 * Math.pow(2, eff * 4.0) * scale, 90, sr * 0.42);

    interface Layer {
      buf: Float32Array;
      pan: number;
      gain: number;
    }
    const layers: Layer[] = [];
    const primary = karplusStrong({
      sampleRate: sr,
      frequency: f,
      duration: ctx.duration,
      decay,
      damping: ksDamping,
      pickPosition: pos,
      excitation: makeExcitation(sr, f, pos, cutoff(1), ctx.rng),
      excitationGain: 1,
      rng: ctx.rng,
    });
    layers.push({
      buf: primary,
      pan: clamp(centerPan - 0.5 * width, -0.7, 0.7),
      gain: 1 - 0.14 * resAmt,
    });

    // Sympathetic second string: slightly detuned, slowly beating, panned across.
    if (resAmt > 0.03) {
      const cents = 2 + 6 * resAmt;
      const f2 = clamp(f * Math.pow(2, cents / 1200), 28, sr * 0.43);
      const pos2 = clamp(pos + 0.03, 0.06, 0.46);
      const second = karplusStrong({
        sampleRate: sr,
        frequency: f2,
        duration: ctx.duration,
        decay: Math.min(decay * 1.06, 14),
        damping: ksDamping,
        pickPosition: pos2,
        excitation: makeExcitation(sr, f2, pos2, cutoff(1.15), ctx.rng),
        excitationGain: 1,
        rng: ctx.rng,
      });
      layers.push({
        buf: second,
        pan: clamp(centerPan + 0.55 * width, -0.75, 0.75),
        gain: 0.56 * resAmt,
      });
    }

    for (const layer of layers) {
      shapeHarp(layer.buf, sr, bodyAmt, bright, resAmt);
      fadeOutTail(layer.buf, sr, art.fadeOut);
      ctx.mix(layer.buf, { gain: velGain * layer.gain, pan: layer.pan });
    }
  }

  // --- Soft fingertip / pad noise at the pluck. ---
  const clickLevel = art.noiseMul * (0.035 + 0.095 * Math.pow(vel, 1.25));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.024 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1500 + bright * 2300, 800, 6500), 0.75);
    const tau = 0.0016 + 0.0022 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0004));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // --- Soundboard thump for étouffée (hand damping the strings). ---
  const thumpLevel = art.thump * 0.32 * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.09 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 340, 1.0);
    const thumpHz = 105 + 45 * bodyAmt;
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.026) * (1 - Math.exp(-t / 0.001));
      ctx.work[i] = lp.process(noise.next() * 0.4 + Math.sin(TAU * thumpHz * t) * 0.8) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoGliss: NoteEvent[] = [
  // Arpeggio → dolce answer → fast glissando run → rolled resonant C major arrival.
  { note: 'C3', at: 0, duration: 2, velocity: 0.82, articulation: 'pluck' },
  { note: 'G3', at: 0.5, duration: 1.5, velocity: 0.6, articulation: 'pluck' },
  { note: 'C4', at: 1, duration: 1.5, velocity: 0.64, articulation: 'pluck' },
  { note: 'E4', at: 1.5, duration: 1, velocity: 0.66, articulation: 'pluck' },
  { note: 'G4', at: 2, duration: 1, velocity: 0.68, articulation: 'pluck' },
  { note: 'B4', at: 2.5, duration: 1, velocity: 0.7, articulation: 'pluck' },
  { note: 'D5', at: 3, duration: 1, velocity: 0.74, articulation: 'bright' },
  { note: 'F3', at: 4, duration: 2, velocity: 0.76, articulation: 'resonant' },
  { note: 'C4', at: 4.5, duration: 1.5, velocity: 0.62, articulation: 'soft' },
  { note: 'A4', at: 5, duration: 1, velocity: 0.66, articulation: 'soft' },
  { note: 'C5', at: 5.5, duration: 1, velocity: 0.68, articulation: 'soft' },
  { note: 'E5', at: 6, duration: 1, velocity: 0.7, articulation: 'pluck' },
  { note: 'G4', at: 8, duration: 0.5, velocity: 0.62, articulation: 'pluck', pan: -0.35 },
  { note: 'A4', at: 8.18, duration: 0.5, velocity: 0.64, articulation: 'pluck', pan: -0.22 },
  { note: 'C5', at: 8.36, duration: 0.5, velocity: 0.66, articulation: 'pluck', pan: -0.08 },
  { note: 'D5', at: 8.54, duration: 0.5, velocity: 0.68, articulation: 'pluck', pan: 0.08 },
  { note: 'E5', at: 8.72, duration: 0.5, velocity: 0.72, articulation: 'pluck', pan: 0.2 },
  { note: 'G5', at: 8.9, duration: 0.75, velocity: 0.76, articulation: 'bright', params: { brightness: 0.85, resonance: 0.7 }, pan: 0.25 },
  { note: 'C3', at: 12, duration: 3, velocity: 0.84, articulation: 'resonant', params: { sustain: 0.85, resonance: 0.8 }, pan: -0.1 },
  { note: 'C6', at: 14, duration: 2, velocity: 0.78, articulation: 'harmonic' },
];

const demoDolce: NoteEvent[] = [
  // Dolce Am–F–C–G arpeggios with bright accents, a muted grace note and a closing harmonic.
  { note: 'A2', at: 0, duration: 2, velocity: 0.78, articulation: 'pluck' },
  { note: 'E3', at: 0.5, duration: 1.5, velocity: 0.6, articulation: 'soft' },
  { note: 'A3', at: 1, duration: 1.5, velocity: 0.62, articulation: 'soft' },
  { note: 'C4', at: 1.5, duration: 1, velocity: 0.64, articulation: 'soft' },
  { note: 'E4', at: 2, duration: 1, velocity: 0.66, articulation: 'soft' },
  { note: 'C5', at: 3, duration: 1, velocity: 0.72, articulation: 'bright' },
  { note: 'F2', at: 4, duration: 2, velocity: 0.76, articulation: 'resonant' },
  { note: 'C3', at: 4.5, duration: 1.5, velocity: 0.6, articulation: 'soft' },
  { note: 'F3', at: 5, duration: 1.5, velocity: 0.62, articulation: 'soft' },
  { note: 'C4', at: 6, duration: 1, velocity: 0.64, articulation: 'soft' },
  { note: 'F4', at: 6.5, duration: 1, velocity: 0.66, articulation: 'soft' },
  { note: 'E4', at: 7.5, duration: 0.25, velocity: 0.6, articulation: 'muted' },
  { note: 'C3', at: 8, duration: 2, velocity: 0.76, articulation: 'pluck' },
  { note: 'G3', at: 8.5, duration: 1, velocity: 0.6, articulation: 'bright' },
  { note: 'E4', at: 9.5, duration: 1, velocity: 0.66, articulation: 'bright' },
  { note: 'G4', at: 10, duration: 1, velocity: 0.68, articulation: 'bright' },
  { note: 'G2', at: 12, duration: 2, velocity: 0.76, articulation: 'resonant' },
  { note: 'D4', at: 12.5, duration: 1.5, velocity: 0.64, articulation: 'soft' },
  { note: 'G4', at: 13, duration: 1, velocity: 0.68, articulation: 'bright' },
  { note: 'G5', at: 14.5, duration: 1.5, velocity: 0.76, articulation: 'harmonic' },
];

export const harp = defineInstrument({
  id: 'harp',
  name: 'Orchestral Harp',
  family: 'plucked',
  description:
    'A lush concert harp with long-ringing strings, a big wooden soundboard and a slightly detuned sympathetic string that shimmers across the stereo field. Natural plucks, dolce softness, bright playing near the soundboard, flageolet harmonics, étouffée mutes and pedal-ringing resonance — made for glissandos and arpeggios.',
  tags: ['acoustic', 'orchestral', 'classical', 'lush', 'glissando', 'cinematic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.16,
      step: 0.01,
      description: 'Softness of the pluck and upper-partial sheen — velvety dark (0) to bright and clear (1)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.46,
      step: 0.01,
      description: 'How long the strings ring — from a modest harp pluck to a long concert-hall decay',
    },
    {
      key: 'body',
      label: 'Soundboard Body',
      min: 0,
      max: 1,
      default: 0.99,
      step: 0.01,
      description: 'Weight of the wooden soundboard resonance around 120–560 Hz',
    },
    {
      key: 'pluckPosition',
      label: 'Pluck Position',
      min: 0,
      max: 1,
      default: 0.8,
      step: 0.01,
      description: 'Where along the string it is plucked — near the string end (0, thin and bright) to the middle (1, round and hollow)',
    },
    {
      key: 'resonance',
      label: 'Sympathetic Resonance',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Detuned sympathetic string and soundboard coupling: lush beating and long shimmer',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How widely the main and sympathetic strings spread across the stereo field',
    },
  ],
  articulations: [
    { id: 'pluck', label: 'Natural Pluck', description: 'Balanced concert-harp pluck with full body and long ring' },
    { id: 'soft', label: 'Dolce', description: 'Soft, velvety, intimate pluck near the middle of the string' },
    { id: 'bright', label: 'Près de la Table', description: 'Plucked near the soundboard: brighter, clearer and more projecting' },
    { id: 'harmonic', label: 'Harmonic (Flageolet)', description: 'Pure bell-like harmonic chiming an octave above the written note' },
    { id: 'muted', label: 'Étouffée', description: 'Hand-damped short sound with a soft wooden thump' },
    { id: 'resonant', label: 'Pedal Ringing', description: 'Long-ringing, richly resonant tone with extra sympathetic bloom' },
  ],
  defaultArticulation: 'pluck',
  tail: 5.5,
  gain: 0.92,
  demos: [
    { name: 'Glissando in C', bpm: 72, environment: 'hall', events: demoGliss },
    { name: 'Dolce arpeggios', bpm: 80, environment: 'hall', events: demoDolce },
  ],
  render: renderHarp,
});
