import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Electric guitar.
 *
 * A Karplus–Strong string is voiced through two pickup models (warm neck
 * humbucker vs. bright single-coil bridge), a tone-dependent pre-drive stage,
 * a tanh overdrive stage and a speaker-cabinet EQ. A slightly detuned second
 * string, panned opposite, gives stereo double-tracking width. Six articulations
 * cover clean neck, bridge twang, saturated drive, palm mute, pinch harmonic
 * squeal and a bowed/volume-knob swell.
 */

interface ElectricGuitarArt {
  kind: 'string' | 'harmonic' | 'swell';
  /** Added to the `drive` variable. */
  driveAdd: number;
  /** Added to the `pickup` blend (towards bridge). */
  pickupBias: number;
  /** Added to effective brightness. */
  brightAdd: number;
  /** Added to the pluck-excitation brightness (controls string harmonic rolloff). */
  excAdd: number;
  /** Scales the pick / plectrum click. */
  noiseMul: number;
  /** Multiplies the string decay time. */
  decayMul: number;
  /** Added to string damping. */
  dampingAdd: number;
  gainMul: number;
  /** Fade-out of the tail in seconds. */
  fadeOut: number;
  /** Fixed T60 (seconds) for choked / palm-muted sounds. */
  fixedDecay?: (sustain: number) => number;
  /** Body thump level. */
  thump: number;
}

const ARTICULATIONS: Record<string, ElectricGuitarArt> = {
  clean: {
    kind: 'string',
    driveAdd: -0.17,
    pickupBias: -0.3,
    brightAdd: -0.02,
    excAdd: 0.0,
    noiseMul: 0.75,
    decayMul: 1.0,
    dampingAdd: 0.05,
    gainMul: 1.0,
    fadeOut: 0.28,
    thump: 0,
  },
  bridge: {
    kind: 'string',
    driveAdd: 0.0,
    pickupBias: 0.66,
    brightAdd: 0.2,
    excAdd: 0.25,
    noiseMul: 1.35,
    decayMul: 0.95,
    dampingAdd: -0.06,
    gainMul: 0.84,
    fadeOut: 0.25,
    thump: 0,
  },
  drive: {
    kind: 'string',
    driveAdd: 0.56,
    pickupBias: 0.12,
    brightAdd: 0.08,
    excAdd: 0.08,
    noiseMul: 1.05,
    decayMul: 1.12,
    dampingAdd: -0.1,
    gainMul: 0.86,
    fadeOut: 0.32,
    thump: 0,
  },
  muted: {
    kind: 'string',
    driveAdd: 0.12,
    pickupBias: 0.22,
    brightAdd: -0.22,
    excAdd: -0.12,
    noiseMul: 0.9,
    decayMul: 1,
    dampingAdd: 0.35,
    gainMul: 0.82,
    fadeOut: 0.06,
    fixedDecay: (s) => 0.13 + 0.11 * s,
    thump: 0.46,
  },
  harmonic: {
    kind: 'harmonic',
    driveAdd: 0.42,
    pickupBias: 0.78,
    brightAdd: 0.12,
    excAdd: 0.2,
    noiseMul: 0.35,
    decayMul: 1,
    dampingAdd: 0,
    gainMul: 0.76,
    fadeOut: 0.35,
    thump: 0,
  },
  swell: {
    kind: 'swell',
    driveAdd: 0.0,
    pickupBias: -0.15,
    brightAdd: 0.02,
    excAdd: -0.06,
    noiseMul: 0.3,
    decayMul: 1.24,
    dampingAdd: 0.02,
    gainMul: 0.98,
    fadeOut: 0.35,
    thump: 0,
  },
};

const DEFAULT_ART: ElectricGuitarArt = ARTICULATIONS.clean!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/**
 * Pluck excitation for one string period: comb-filtered noise (pick position)
 * through a one-pole low-pass whose corner sets the string's harmonic warmth.
 */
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

/**
 * The electric signal chain, in place: pickup blend → pick attack trim →
 * pre-drive EQ → tanh overdrive → cabinet EQ.
 */
function shapeElectric(
  buf: Float32Array,
  sr: number,
  pickup: number,
  tone: number,
  driveAmt: number,
  presence: number,
): void {
  const neck = [
    new Biquad(sr, 'highpass', 80, 0.7),
    new Biquad(sr, 'lowshelf', 260, 0.7, 3.5),
    new Biquad(sr, 'peak', 440, 1.1, 1.5),
    new Biquad(sr, 'peak', 900, 1.2, 1.0),
    new Biquad(sr, 'highshelf', 3000, 0.7, -4.5),
    new Biquad(sr, 'lowpass', clamp(3000 + tone * 2600, 1600, 10000), 0.65),
  ];
  const bridge = [
    new Biquad(sr, 'highpass', 108, 0.7),
    new Biquad(sr, 'peak', 250, 1.0, -1.2),
    new Biquad(sr, 'peak', 880, 1.4, -1.0),
    new Biquad(sr, 'peak', 2900, 1.3, 4.6),
    new Biquad(sr, 'highshelf', 4600, 0.7, 1.5),
    new Biquad(sr, 'lowpass', clamp(4800 + tone * 2600, 2200, 11000), 0.62),
  ];
  const cab = [
    new Biquad(sr, 'highpass', 72, 0.7),
    new Biquad(sr, 'peak', 105, 1.0, 2.2),
    new Biquad(sr, 'peak', 430, 1.2, -1.2),
    new Biquad(sr, 'peak', 950, 1.1, 1.0),
    new Biquad(sr, 'peak', 2400, 1.3, 0.5 + 8.0 * presence),
    new Biquad(sr, 'highshelf', 3600, 0.7, -12 + 17 * tone + 3.0 * presence),
    new Biquad(sr, 'lowpass', clamp(1900 + 5200 * tone + 1500 * presence, 1500, 11000), 0.62),
  ];
  const preHp = new Biquad(sr, 'highpass', 100, 0.7);
  const prePeak = new Biquad(sr, 'peak', 850, 0.9, 1.0 + 4.2 * driveAmt);

  const pk = clamp01(pickup);
  const neckGain = 1 - pk;
  const bridgeGain = pk;
  const preGain = 1 + 19 * Math.pow(driveAmt, 1.45);
  const invTanh = 1 / Math.tanh(preGain);
  const inputTrim = 0.52;
  const makeup = ((0.95 + 0.14 * pk) * (0.8 + 0.45 * tone)) / (1 + 0.5 * ((preGain - 1) / 19));

  for (let i = 0; i < buf.length; i++) {
    const x = buf[i]!;
    let y = 0;
    if (neckGain > 0.001) {
      let v = x;
      for (let k = 0; k < neck.length; k++) v = neck[k]!.process(v);
      y += v * neckGain;
    }
    if (bridgeGain > 0.001) {
      let v = x;
      for (let k = 0; k < bridge.length; k++) v = bridge[k]!.process(v);
      y += v * bridgeGain;
    }
    y = y * inputTrim;
    y = prePeak.process(preHp.process(y));
    y = Math.tanh(preGain * y) * invTanh;
    for (let k = 0; k < cab.length; k++) y = cab[k]!.process(y);
    buf[i] = y * makeup;
  }
}

function renderElectricGuitar(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const tone = clamp01(ctx.p('tone', 0.44));
  const driveParam = clamp01(ctx.p('drive', 0.2));
  const pickupParam = clamp01(ctx.p('pickup', 0.3));
  const sustain = clamp01(ctx.p('sustain', 0.5));
  const dampingParam = clamp01(ctx.p('damping', 0.35));
  const presence = clamp01(ctx.p('presence', 0.34));
  const width = clamp01(ctx.p('width', 0.3));

  const f = clamp(ctx.frequency, 38, sr * 0.42);
  const velGain = (0.22 + 0.78 * Math.pow(vel, 1.15)) * art.gainMul * 0.85;
  const bright = clamp01(tone * 0.8 + 0.1 + (vel - 0.6) * 0.28 + art.brightAdd);
  const driveAmt = clamp01(driveParam + art.driveAdd + (vel - 0.6) * 0.28);
  const pickup = clamp01(pickupParam + art.pickupBias);
  const centerPan = clamp((ctx.note - 52) / 130, -0.18, 0.18);

  // --- Pinch harmonic: an octave-up chime pushed hard into the overdrive. ---
  if (art.kind === 'harmonic') {
    const hf = clamp(f * 2, 90, sr * 0.4);
    const base = (1.9 + 3.3 * sustain) * clamp(Math.pow(330 / hf, 0.25), 0.45, 1.5);
    const ratios = [1, 2.004, 3.006, 4.012, 5.018, 6.025];
    const amps = [1, 0.45, 0.3, 0.17, 0.1, 0.055];
    const decays = [1, 0.72, 0.56, 0.44, 0.34, 0.26];
    const wide = width > 0.02;
    const spreadCents = 4 + 11 * width;
    const voices = wide
      ? [
          { cents: -spreadCents, pan: clamp(centerPan - 0.34 * width - 0.08, -0.6, 0.6), gain: 0.6 },
          { cents: spreadCents, pan: clamp(centerPan + 0.34 * width + 0.08, -0.6, 0.6), gain: 0.56 },
        ]
      : [{ cents: 0, pan: centerPan, gain: 0.95 }];
    for (const voice of voices) {
      const ratio = Math.pow(2, voice.cents / 1200);
      const modal = new ModalSynth(sr, 0.003);
      for (let i = 0; i < ratios.length; i++) {
        modal.add(hf * ratio * ratios[i]!, (amps[i]! / 2.09), base * decays[i]!, ctx.rng.range(0, TAU));
      }
      const buf = modal.render(ctx.duration);
      shapeElectric(buf, sr, pickup, tone, driveAmt, presence);
      fadeOutTail(buf, sr, art.fadeOut);
      ctx.mix(buf, { gain: velGain * voice.gain, pan: voice.pan });
    }
  } else {
    // --- String models: clean / bridge / drive / muted / swell. ---
    const choked = art.fixedDecay !== undefined;
    const pitchDecay = clamp(Math.pow(220 / f, 0.3), 0.4, 1.8);
    const decay = choked
      ? art.fixedDecay!(sustain) * clamp(Math.pow(220 / f, 0.2), 0.55, 1.5)
      : (2.1 + 4.8 * sustain) * art.decayMul * pitchDecay;
    const ksDamping = choked
      ? 0.93
      : clamp01(dampingParam + 0.08 - (vel - 0.6) * 0.1 + art.dampingAdd);
    const pickPos = clamp(0.3 - 0.14 * pickup + 0.04 * (vel - 0.6), 0.05, 0.36);
    // How bright the pluck excitation is: controls the string's harmonic rolloff.
    const excEff = clamp01(
      tone * 0.4 + pickup * 0.28 + (vel - 0.6) * 0.5 + art.excAdd + driveAmt * 0.1,
    );
    const excCutoff = (scale: number): number =>
      clamp(180 * Math.pow(2, excEff * 4.2) * scale, 60, sr * 0.42);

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
      pickPosition: pickPos,
      excitation: makeExcitation(sr, f, pickPos, excCutoff(1), ctx.rng),
      excitationGain: 1,
      rng: ctx.rng,
    });
    layers.push({ buf: primary, pan: clamp(centerPan - 0.5 * width, -0.7, 0.7), gain: 1 - 0.12 * width });

    if (width > 0.02) {
      // Double-tracked second string: slightly detuned, opposite side.
      const cents = 3 + 7.5 * width;
      const f2 = clamp(f * Math.pow(2, cents / 1200), 30, sr * 0.43);
      const pickPos2 = clamp(pickPos + 0.025, 0.04, 0.36);
      const detuned = karplusStrong({
        sampleRate: sr,
        frequency: f2,
        duration: ctx.duration,
        decay: Math.min(decay * 1.04, 12),
        damping: ksDamping,
        pickPosition: pickPos2,
        excitation: makeExcitation(sr, f2, pickPos2, excCutoff(1.25), ctx.rng),
        excitationGain: 1,
        rng: ctx.rng,
      });
      layers.push({ buf: detuned, pan: clamp(centerPan + 0.6 * width, -0.75, 0.75), gain: 0.55 * width });
    }

    for (const layer of layers) {
      shapeElectric(layer.buf, sr, pickup, tone, driveAmt, presence);
      if (art.kind === 'swell') {
        const swellTime = clamp(Math.min(ctx.gate * 0.65, 0.42), 0.08, 0.42);
        const n = Math.min(layer.buf.length, Math.floor((swellTime + 0.02) * sr));
        for (let i = 0; i < n; i++) {
          const t = i / sr;
          layer.buf[i]! *= smoothstep(0, swellTime, t);
        }
      }
      fadeOutTail(layer.buf, sr, art.fadeOut);
      ctx.mix(layer.buf, { gain: velGain * layer.gain, pan: layer.pan });
    }
  }

  // --- Plectrum / pick-attack click. ---
  const clickLevel = art.noiseMul * (0.035 + 0.12 * Math.pow(vel, 1.25));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.02 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1700 + bright * 2300 + pickup * 700, 900, 7000), 0.85);
    const tau = 0.0011 + 0.0018 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00025));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // --- Palm-mute body thump. ---
  const thumpLevel = art.thump * 0.36 * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.07 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 380, 1.0);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.02) * (1 - Math.exp(-t / 0.0008));
      ctx.work[i] = lp.process(noise.next() * 0.4 + Math.sin(TAU * 92 * t) * 0.8) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoBlues: NoteEvent[] = [
  // Slow minor-blues turnaround: clean neck lines, a touch of bridge, mute and swell.
  { note: 'A2', at: 0, duration: 1.5, velocity: 0.82, articulation: 'clean' },
  { note: 'E3', at: 1.5, duration: 0.5, velocity: 0.62, articulation: 'clean' },
  { note: 'A3', at: 2, duration: 1, velocity: 0.66, articulation: 'clean' },
  { note: 'C4', at: 3, duration: 1, velocity: 0.68, articulation: 'clean' },
  { note: 'B3', at: 4, duration: 0.5, velocity: 0.66, articulation: 'clean' },
  { note: 'G3', at: 5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'E3', at: 5.5, duration: 0.5, velocity: 0.6, articulation: 'muted' },
  { note: 'D3', at: 6, duration: 1.5, velocity: 0.76, articulation: 'clean' },
  { note: 'A3', at: 7.5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'C4', at: 8, duration: 1, velocity: 0.72, articulation: 'bridge', params: { pickup: 0.85, tone: 0.75 } },
  { note: 'B3', at: 9, duration: 0.5, velocity: 0.66, articulation: 'clean' },
  { note: 'A3', at: 9.5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'E3', at: 11, duration: 1, velocity: 0.62, articulation: 'clean' },
  { note: 'A2', at: 12, duration: 2, velocity: 0.84, articulation: 'clean' },
  { note: 'E3', at: 13.5, duration: 0.5, velocity: 0.64, articulation: 'swell' },
  { note: 'A3', at: 14, duration: 1, velocity: 0.66, articulation: 'swell' },
  { note: 'A4', at: 15, duration: 1, velocity: 0.82, articulation: 'harmonic' },
  { note: 'A2', at: 15, duration: 1, velocity: 0.72, articulation: 'clean' },
];

const demoRock: NoteEvent[] = [
  // Driven E-minor rock riff with palm-muted chugs and a closing pinch harmonic.
  { note: 'E2', at: 0, duration: 0.75, velocity: 0.88, articulation: 'drive' },
  { note: 'E2', at: 0.75, duration: 0.25, velocity: 0.7, articulation: 'muted' },
  { note: 'G2', at: 1, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'A2', at: 1.5, duration: 0.5, velocity: 0.82, articulation: 'drive' },
  { note: 'Bb2', at: 2, duration: 0.5, velocity: 0.84, articulation: 'drive' },
  { note: 'G2', at: 3, duration: 0.5, velocity: 0.78, articulation: 'drive' },
  { note: 'E2', at: 3.5, duration: 0.5, velocity: 0.8, articulation: 'muted' },
  { note: 'E2', at: 4, duration: 1, velocity: 0.9, articulation: 'drive' },
  { note: 'B2', at: 5, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'D3', at: 5.5, duration: 0.5, velocity: 0.82, articulation: 'drive' },
  { note: 'E3', at: 6, duration: 1, velocity: 0.86, articulation: 'drive' },
  { note: 'G2', at: 8, duration: 1, velocity: 0.84, articulation: 'drive' },
  { note: 'D3', at: 9, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'E3', at: 9.5, duration: 0.5, velocity: 0.84, articulation: 'drive' },
  { note: 'G3', at: 10, duration: 1, velocity: 0.88, articulation: 'drive' },
  { note: 'A3', at: 11, duration: 1, velocity: 0.86, articulation: 'drive' },
  { note: 'E3', at: 12, duration: 2, velocity: 0.9, articulation: 'drive' },
  { note: 'E4', at: 14, duration: 2, velocity: 0.9, articulation: 'harmonic', params: { drive: 0.8, presence: 0.8 } },
];

export const guitarElectric = defineInstrument({
  id: 'guitar-electric',
  name: 'Electric Guitar',
  family: 'plucked',
  description:
    'A six-string electric guitar with modellable neck and bridge pickups, a touch-sensitive tanh overdrive and a speaker-cabinet EQ. Go from glassy clean blues and single-coil twang to saturated rock drive, palm mutes, pinch-harmonic squeals and violin-like volume swells.',
  tags: ['electric', 'rock', 'blues', 'drive', 'twang', 'band'],
  params: [
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.13,
      step: 0.01,
      description: 'Overall tone control — dark and round (0) to bright and cutting (1)',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.59,
      step: 0.01,
      description: 'Overdrive / distortion amount; pushes the string into the tanh clipping stage',
    },
    {
      key: 'pickup',
      label: 'Pickup Blend',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Neck pickup (0, warm and round) to bridge single-coil (1, twangy and bright)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'How long the strings ring; higher values feed the overdrive into long singing notes',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'High-frequency damping in the string — more damping gives a woodier, shorter decay',
    },
    {
      key: 'presence',
      label: 'Presence',
      min: 0,
      max: 1,
      default: 0.23,
      step: 0.01,
      description: 'Mid/high bite around 2.3 kHz and upper cutoff of the cabinet',
    },
    {
      key: 'width',
      label: 'Double-Track Width',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Stereo double-tracking: a slightly detuned second string panned opposite (0 = single mono string)',
    },
  ],
  articulations: [
    { id: 'clean', label: 'Clean', description: 'Round neck-pickup clean tone with a soft pick attack' },
    { id: 'bridge', label: 'Bridge Twang', description: 'Bright, snappy single-coil bridge pickup with extra twang and pick click' },
    { id: 'drive', label: 'Overdrive', description: 'Saturated rock lead/rhythm tone with long sustain and singing harmonics' },
    { id: 'muted', label: 'Palm Mute', description: 'Palm resting on the bridge: short, damped chug with a low thump' },
    { id: 'harmonic', label: 'Pinch Harmonic', description: 'Octave-up squealing harmonic pushed hard into the overdrive' },
    { id: 'swell', label: 'Volume Swell', description: 'Soft violin-like swell that fades in under the pick and rings out smoothly' },
  ],
  defaultArticulation: 'clean',
  tail: 4.2,
  gain: 0.9,
  demos: [
    { name: 'Blue midnight', bpm: 84, environment: 'studio', events: demoBlues },
    { name: 'Driven riff in E', bpm: 104, environment: 'room', events: demoRock },
  ],
  render: renderElectricGuitar,
});
