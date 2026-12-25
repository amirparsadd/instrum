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
 * Ukulele.
 *
 * A short-scale, small-bodied nylon/wood uke: Karplus–Strong strings excited
 * by a bright pluck, voiced through a compact body EQ (air resonance around
 * 330 Hz, a 490 Hz top-plate mode, a nasal 1.4 kHz honk and a 2.4 kHz sparkle),
 * with quick pitch-dependent decay. Five articulations cover fingertips,
 * plectrum/nail, palm mute, natural harmonics and a percussive "chuck".
 */

interface UkeArt {
  kind: 'string' | 'harmonic';
  /** Added to the pluck-excitation brightness. */
  excAdd: number;
  /** Added to overall brightness. */
  brightAdd: number;
  /** Scales pick / nail click. */
  noiseMul: number;
  /** Scaling of the percussive strum burst (chuck). */
  strum: number;
  /** Adds to body thump. */
  thump: number;
  decayMul: number;
  dampingAdd: number;
  gainMul: number;
  fadeOut: number;
  /** Fixed T60 (seconds) for muted / chuck sounds. */
  fixedDecay?: (sustain: number) => number;
}

const ARTICULATIONS: Record<string, UkeArt> = {
  finger: {
    kind: 'string',
    excAdd: -0.04,
    brightAdd: -0.04,
    noiseMul: 0.55,
    strum: 0,
    thump: 0,
    decayMul: 1.0,
    dampingAdd: 0.05,
    gainMul: 1.0,
    fadeOut: 0.25,
  },
  pick: {
    kind: 'string',
    excAdd: 0.26,
    brightAdd: 0.18,
    noiseMul: 1.45,
    strum: 0,
    thump: 0,
    decayMul: 0.96,
    dampingAdd: -0.07,
    gainMul: 0.9,
    fadeOut: 0.22,
  },
  muted: {
    kind: 'string',
    excAdd: -0.16,
    brightAdd: -0.2,
    noiseMul: 0.6,
    strum: 0,
    thump: 0.6,
    decayMul: 1,
    dampingAdd: 0.35,
    gainMul: 0.9,
    fadeOut: 0.05,
    fixedDecay: (s) => 0.13 + 0.09 * s,
  },
  harmonic: {
    kind: 'harmonic',
    excAdd: 0.1,
    brightAdd: 0.05,
    noiseMul: 0.2,
    strum: 0,
    thump: 0,
    decayMul: 1,
    dampingAdd: 0,
    gainMul: 0.82,
    fadeOut: 0.3,
  },
  chuck: {
    kind: 'string',
    excAdd: -0.28,
    brightAdd: -0.25,
    noiseMul: 0.5,
    strum: 1.0,
    thump: 0.95,
    decayMul: 1,
    dampingAdd: 0.4,
    gainMul: 0.86,
    fadeOut: 0.04,
    fixedDecay: (s) => 0.075 + 0.055 * s,
  },
};

const DEFAULT_ART: UkeArt = ARTICULATIONS.finger!;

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

/** Small wooden ukulele body EQ, in place. */
function shapeUkulele(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 235, 0.7),
    new Biquad(sr, 'peak', 330, 1.3, 1.8 + 4.8 * body),
    new Biquad(sr, 'peak', 490, 1.6, 1.4 + 3.8 * body),
    new Biquad(sr, 'peak', 770, 1.4, 0.8 + 2.6 * body),
    new Biquad(sr, 'peak', 1400, 1.2, 0.6 + 2.2 * body),
    new Biquad(sr, 'peak', 2400, 1.2, 0.8 + 3.4 * brightness),
    new Biquad(sr, 'highshelf', 4300, 0.7, -4.5 + 8.5 * brightness),
    new Biquad(sr, 'lowpass', clamp(3500 + 5800 * brightness, 2300, 12500), 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    buf[i] = x * 0.62;
  }
}

function renderUkulele(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.7));
  const body = clamp01(ctx.p('body', 0.55));
  const sustain = clamp01(ctx.p('sustain', 0.45));
  const dampingParam = clamp01(ctx.p('damping', 0.35));
  const pickNoise = clamp01(ctx.p('pickNoise', 0.45));

  const f = clamp(ctx.frequency, 110, sr * 0.42);
  const velGain = (0.22 + 0.78 * Math.pow(vel, 1.15)) * art.gainMul;
  const bright = clamp01(brightness + (vel - 0.6) * 0.3 + art.brightAdd);
  const centerPan = clamp((ctx.note - 64) / 150, -0.16, 0.16);
  const pitchDecay = clamp(Math.pow(440 / f, 0.3), 0.55, 1.35);

  if (art.kind === 'harmonic') {
    // 12th-fret natural harmonic: pure, bell-like octave chime.
    const hf = clamp(f * 2, 220, sr * 0.4);
    const base = (1.1 + 1.7 * sustain) * clamp(Math.pow(660 / hf, 0.25), 0.5, 1.4);
    const ratios = [1, 2.006, 3.014, 4.03, 5.05];
    const amps = [1, 0.25, 0.09, 0.035, 0.015];
    const decays = [1, 0.6, 0.4, 0.28, 0.2];
    const modal = new ModalSynth(sr, 0.003);
    for (let i = 0; i < ratios.length; i++) {
      modal.add(hf * ratios[i]!, amps[i]!, base * decays[i]!, ctx.rng.range(0, TAU));
    }
    const buf = modal.render(ctx.duration);
    shapeUkulele(buf, sr, body * 0.55, Math.max(0.6, bright));
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
  } else {
    const choked = art.fixedDecay !== undefined;
    // Damping also shortens the ring and darkens the excitation.
    const dampTrim = choked ? 1 : 1.1 - 0.22 * dampingParam;
    const decay = choked
      ? art.fixedDecay!(sustain) * clamp(Math.pow(440 / f, 0.2), 0.6, 1.4)
      : (0.8 + 1.9 * sustain) * art.decayMul * pitchDecay * dampTrim;
    const ksDamping = choked
      ? 0.92
      : clamp01(dampingParam + 0.04 - (vel - 0.6) * 0.1 + art.dampingAdd);
    const pickPos = clamp(0.2 + 0.06 * (1 - bright) + 0.04 * (vel - 0.6), 0.07, 0.36);
    const excEff = clamp01(brightness * 0.72 + (vel - 0.6) * 0.45 + art.excAdd);
    const cutoff = clamp(
      520 * Math.pow(2, excEff * 4.0) * (1.12 - 0.26 * dampingParam),
      120,
      sr * 0.42,
    );

    const buf = karplusStrong({
      sampleRate: sr,
      frequency: f,
      duration: ctx.duration,
      decay,
      damping: ksDamping,
      pickPosition: pickPos,
      excitation: makeExcitation(sr, f, pickPos, cutoff, ctx.rng),
      excitationGain: 1,
      rng: ctx.rng,
    });
    shapeUkulele(buf, sr, body, bright);
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
  }

  // Fingertip / nail / pick click.
  const clickLevel = pickNoise * art.noiseMul * (0.045 + 0.14 * Math.pow(vel, 1.25));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.018 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1900 + bright * 2500, 1000, 7000), 0.9);
    const tau = 0.0009 + 0.0015 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0002));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // Percussive muted strum (chuck): short noisy sweep + body tap.
  const thumpLevel = art.thump * (0.34 + 0.12 * body) * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.075 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 420, 1.0);
    const strumTau = 0.012;
    const tapHz = 230 + 70 * body;
    const bp = new Biquad(sr, 'bandpass', clamp(1500 + bright * 1400, 800, 5200), 0.8);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const bodyEnv = Math.exp(-t / 0.018) * (1 - Math.exp(-t / 0.0007));
      const tap = lp.process(noise.next() * 0.4 + Math.sin(TAU * tapHz * t) * 0.85) * bodyEnv;
      let strum = 0;
      if (art.strum > 0) {
        const sEnv = Math.exp(-t / strumTau) * (1 - Math.exp(-t / 0.0012));
        strum = bp.process(noise.next()) * sEnv * art.strum * 0.9;
      }
      ctx.work[i] = tap + strum;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoIsland: NoteEvent[] = [
  // Bouncing C–Am–F–G island arpeggio with chucks on the off-beats.
  { note: 'C4', at: 0, duration: 0.5, velocity: 0.84, articulation: 'finger' },
  { note: 'C5', at: 1, duration: 0.5, velocity: 0.8, articulation: 'pick', params: { pickNoise: 0.75, brightness: 0.85 } },
  { note: 'E5', at: 1.5, duration: 0.75, velocity: 0.74, articulation: 'finger' },
  { note: 'C4', at: 2.5, duration: 0.25, velocity: 0.72, articulation: 'chuck' },
  { note: 'A4', at: 4, duration: 0.5, velocity: 0.82, articulation: 'finger' },
  { note: 'E5', at: 4.5, duration: 0.5, velocity: 0.72, articulation: 'finger' },
  { note: 'C5', at: 5, duration: 0.5, velocity: 0.78, articulation: 'pick' },
  { note: 'A4', at: 5.5, duration: 0.25, velocity: 0.62, articulation: 'muted' },
  { note: 'A5', at: 6, duration: 1, velocity: 0.8, articulation: 'harmonic' },
  { note: 'F4', at: 8, duration: 0.5, velocity: 0.84, articulation: 'finger' },
  { note: 'C5', at: 8.5, duration: 0.5, velocity: 0.72, articulation: 'finger' },
  { note: 'F5', at: 9, duration: 0.5, velocity: 0.8, articulation: 'pick' },
  { note: 'A4', at: 9.5, duration: 0.75, velocity: 0.72, articulation: 'finger' },
  { note: 'F4', at: 10.5, duration: 0.25, velocity: 0.72, articulation: 'chuck' },
  { note: 'G4', at: 12, duration: 0.5, velocity: 0.84, articulation: 'finger' },
  { note: 'D5', at: 12.5, duration: 0.5, velocity: 0.72, articulation: 'finger' },
  { note: 'G5', at: 13, duration: 0.5, velocity: 0.8, articulation: 'pick' },
  { note: 'B4', at: 13.5, duration: 0.75, velocity: 0.74, articulation: 'finger' },
  { note: 'G4', at: 14.5, duration: 0.25, velocity: 0.72, articulation: 'chuck' },
  { note: 'C4', at: 15.5, duration: 0.5, velocity: 0.86, articulation: 'finger' },
];

const demoLullaby: NoteEvent[] = [
  // Gentle fingerpicked lullaby showing soft flesh plucks, pick, mute and chime.
  { note: 'C4', at: 0, duration: 1, velocity: 0.78, articulation: 'finger' },
  { note: 'E4', at: 1, duration: 1, velocity: 0.66, articulation: 'finger' },
  { note: 'G4', at: 2, duration: 1, velocity: 0.7, articulation: 'finger' },
  { note: 'E5', at: 3, duration: 1, velocity: 0.78, articulation: 'harmonic' },
  { note: 'D5', at: 4, duration: 0.5, velocity: 0.76, articulation: 'pick' },
  { note: 'C5', at: 4.5, duration: 0.5, velocity: 0.7, articulation: 'finger' },
  { note: 'B4', at: 5, duration: 1, velocity: 0.68, articulation: 'finger' },
  { note: 'A4', at: 6, duration: 1.5, velocity: 0.72, articulation: 'finger' },
  { note: 'G4', at: 8, duration: 1, velocity: 0.74, articulation: 'finger' },
  { note: 'E4', at: 9, duration: 1, velocity: 0.64, articulation: 'finger' },
  { note: 'C4', at: 10, duration: 1.5, velocity: 0.72, articulation: 'finger' },
  { note: 'G4', at: 11.5, duration: 0.25, velocity: 0.62, articulation: 'muted' },
  { note: 'C5', at: 12, duration: 2, velocity: 0.78, articulation: 'finger' },
  { note: 'C4', at: 14, duration: 0.25, velocity: 0.66, articulation: 'chuck' },
  { note: 'C4', at: 15.5, duration: 0.5, velocity: 0.8, articulation: 'finger' },
];

export const ukulele = defineInstrument({
  id: 'ukulele',
  name: 'Ukulele',
  family: 'plucked',
  description:
    'A small, cheerful four-string ukulele with a compact wooden body, a bright nylon pluck and a quick, bouncy decay. Strum-style arpeggios, fingertip warmth, crisp plectrum attacks, palm mutes, chiming harmonics and percussive chucks — sunshine in a box, no samples needed.',
  tags: ['acoustic', 'island', 'folk', 'bright', 'small', 'strum'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Sparkle and pluck brightness — mellow and woody (0) to bright and sunny (1)',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.9,
      step: 0.01,
      description: 'Strength of the small wooden body resonances around 330–770 Hz',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'How long the short strings ring before fading',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Damping of high string partials; also darkens and shortens the note',
    },
    {
      key: 'pickNoise',
      label: 'Pick / Nail Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Attack click from fingernails or a felt plectrum',
    },
  ],
  articulations: [
    { id: 'finger', label: 'Fingerstyle', description: 'Warm, round flesh-of-the-finger pluck' },
    { id: 'pick', label: 'Pick / Nail', description: 'Brighter, snappier strum-style single note with extra click' },
    { id: 'muted', label: 'Palm Mute', description: 'Damped, short and thumpy muted pluck' },
    { id: 'harmonic', label: 'Natural Harmonic', description: 'Chiming 12th-fret harmonic, an octave above the written note' },
    { id: 'chuck', label: 'Chuck', description: 'Percussive muted strum hit used for island-style off-beats' },
  ],
  defaultArticulation: 'finger',
  tail: 3,
  gain: 0.92,
  demos: [
    { name: 'Island bounce', bpm: 104, environment: 'room', events: demoIsland },
    { name: 'Sweet lullaby', bpm: 92, environment: 'room', events: demoLullaby },
  ],
  render: renderUkulele,
});
