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
 * Electric bass.
 *
 * Karplus–Strong strings tuned for a tight low end, voiced through a warm neck
 * pickup and a growly bridge pickup, an asymmetric tanh saturation stage for
 * drive/growl and a bass-cabinet EQ with a low-shelf "sub" control. Covers
 * fingerstyle, plectrum, thumb slap, popping, palm mutes and bell-like
 * touch harmonics.
 */

interface BassArt {
  kind: 'string' | 'harmonic';
  driveAdd: number;
  pickupBias: number;
  toneAdd: number;
  noiseMul: number;
  decayMul: number;
  dampingAdd: number;
  gainMul: number;
  fadeOut: number;
  /** Fixed T60 (seconds) for choked sounds. */
  fixedDecay?: (sustain: number) => number;
  /** Low body thump level. */
  thump: number;
  /** High snap click level (slap / pop). */
  snap: number;
  /** Level of an octave-up ringing layer (pop). */
  octaveLayer: number;
}

const ARTICULATIONS: Record<string, BassArt> = {
  finger: {
    kind: 'string',
    driveAdd: 0.0,
    pickupBias: -0.25,
    toneAdd: -0.03,
    noiseMul: 0.35,
    decayMul: 1.0,
    dampingAdd: 0.05,
    gainMul: 1.0,
    fadeOut: 0.3,
    thump: 0,
    snap: 0,
    octaveLayer: 0,
  },
  pick: {
    kind: 'string',
    driveAdd: 0.05,
    pickupBias: 0.18,
    toneAdd: 0.17,
    noiseMul: 1.3,
    decayMul: 0.93,
    dampingAdd: -0.06,
    gainMul: 0.94,
    fadeOut: 0.25,
    thump: 0,
    snap: 0.25,
    octaveLayer: 0,
  },
  slap: {
    kind: 'string',
    driveAdd: 0.14,
    pickupBias: 0.25,
    toneAdd: 0.1,
    noiseMul: 1.7,
    decayMul: 1,
    dampingAdd: 0.18,
    gainMul: 0.95,
    fadeOut: 0.09,
    fixedDecay: (s) => 0.2 + 0.18 * s,
    thump: 0.9,
    snap: 0.8,
    octaveLayer: 0,
  },
  pop: {
    kind: 'string',
    driveAdd: 0.22,
    pickupBias: 0.45,
    toneAdd: 0.3,
    noiseMul: 1.6,
    decayMul: 0.66,
    dampingAdd: -0.08,
    gainMul: 0.74,
    fadeOut: 0.12,
    thump: 0.12,
    snap: 1.0,
    octaveLayer: 0.34,
  },
  muted: {
    kind: 'string',
    driveAdd: 0.04,
    pickupBias: 0.1,
    toneAdd: -0.2,
    noiseMul: 0.55,
    decayMul: 1,
    dampingAdd: 0.35,
    gainMul: 0.9,
    fadeOut: 0.05,
    fixedDecay: (s) => 0.11 + 0.1 * s,
    thump: 0.5,
    snap: 0,
    octaveLayer: 0,
  },
  harmonic: {
    kind: 'harmonic',
    driveAdd: 0.1,
    pickupBias: 0.3,
    toneAdd: 0.05,
    noiseMul: 0.25,
    decayMul: 1,
    dampingAdd: 0,
    gainMul: 0.8,
    fadeOut: 0.35,
    thump: 0,
    snap: 0,
    octaveLayer: 0,
  },
};

const DEFAULT_ART: BassArt = ARTICULATIONS.finger!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/**
 * Build a pluck excitation for one period of the string: comb-filtered white
 * noise (pick position) smoothed by a one-pole low-pass whose corner sets how
 * warm or bright the plucking finger/plectrum is. Peak-normalised, zero-mean.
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

/** Bass chain in place: pickup blend → asymmetric tanh growl → bass cabinet EQ. */
function shapeBass(
  buf: Float32Array,
  sr: number,
  pickup: number,
  tone: number,
  driveAmt: number,
  sub: number,
): void {
  const neck = [
    new Biquad(sr, 'highpass', 30, 0.7),
    new Biquad(sr, 'lowshelf', 130, 0.7, 3.2),
    new Biquad(sr, 'peak', 245, 1.0, 2.2),
    new Biquad(sr, 'peak', 680, 1.1, 1.6),
    new Biquad(sr, 'highshelf', 1600, 0.7, -8 + 4 * tone),
    new Biquad(sr, 'lowpass', clamp(1300 + 2400 * tone, 800, 6500), 0.65),
  ];
  const bridge = [
    new Biquad(sr, 'highpass', 55, 0.7),
    new Biquad(sr, 'peak', 150, 1.0, -0.5),
    new Biquad(sr, 'peak', 750, 1.3, 4.8),
    new Biquad(sr, 'peak', 1700, 1.2, 3.6),
    new Biquad(sr, 'highshelf', 1500, 0.7, -4 + 4 * tone),
    new Biquad(sr, 'lowpass', clamp(2200 + 3600 * tone, 1400, 9000), 0.62),
  ];
  const cab = [
    new Biquad(sr, 'highpass', 28, 0.7),
    new Biquad(sr, 'lowshelf', 120, 0.7, 2.5 + 2.0 * sub),
    new Biquad(sr, 'lowshelf', 62, 0.7, -2 + 8.5 * sub),
    new Biquad(sr, 'peak', 240, 1.0, 1.8),
    new Biquad(sr, 'peak', 600, 1.0, 0.5 + 3.2 * driveAmt),
    new Biquad(sr, 'peak', 1100, 1.2, 0.5 + 2.8 * driveAmt),
    new Biquad(sr, 'highshelf', 2200, 0.7, -7 + 8 * tone),
    new Biquad(sr, 'lowpass', clamp(1500 + 3800 * tone + 900 * driveAmt, 1100, 9500), 0.62),
  ];
  const preHp = new Biquad(sr, 'highpass', 36, 0.7);
  const pk = clamp01(pickup);
  const neckGain = 1 - pk;
  const bridgeGain = pk;

  const g = 1 + 12 * Math.pow(driveAmt, 1.5);
  const bias = 0.3 * driveAmt;
  const invTanh = 1 / Math.tanh(g + bias);
  const driveComp = 1 / (1 + 0.6 * ((g - 1) / 12));
  const makeup = (0.98 + 0.1 * pk) * driveComp * 0.85;
  const trim = 0.56;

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
    y = preHp.process(y * trim);
    y = Math.tanh(g * y + bias) * invTanh;
    for (let k = 0; k < cab.length; k++) y = cab[k]!.process(y);
    buf[i] = y * makeup;
  }
}

function renderElectricBass(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const toneParam = clamp01(ctx.p('tone', 0.34));
  const driveParam = clamp01(ctx.p('drive', 0.18));
  const pickupParam = clamp01(ctx.p('pickup', 0.25));
  const sustain = clamp01(ctx.p('sustain', 0.55));
  const dampingParam = clamp01(ctx.p('damping', 0.46));
  const sub = clamp01(ctx.p('sub', 0.4));

  const f = clamp(ctx.frequency, 28, sr * 0.42);
  const velGain = (0.24 + 0.76 * Math.pow(vel, 1.15)) * art.gainMul;
  const bright = clamp01(toneParam + (vel - 0.6) * 0.3 + art.toneAdd);
  const driveAmt = clamp01(driveParam + art.driveAdd + (vel - 0.6) * 0.25);
  const pickup = clamp01(pickupParam + art.pickupBias);
  const centerPan = clamp((ctx.note - 40) / 160, -0.12, 0.12);

  if (art.kind === 'harmonic') {
    // Bell-like touch harmonic, an octave above the written note.
    const hf = clamp(f * 2, 65, sr * 0.4);
    const base = (1.6 + 2.6 * sustain) * clamp(Math.pow(110 / hf, 0.25), 0.5, 1.5);
    const ratios = [1, 2.006, 3.012, 4.02, 5.03, 6.04];
    const amps = [1, 0.3, 0.11, 0.05, 0.022, 0.01];
    const decays = [1, 0.62, 0.42, 0.3, 0.22, 0.16];
    const spreadCents = 3 + 6 * sub;
    const voices = [
      { cents: -spreadCents, pan: clamp(centerPan - 0.16, -0.4, 0.4), gain: 0.58 },
      { cents: spreadCents, pan: clamp(centerPan + 0.16, -0.4, 0.4), gain: 0.52 },
    ];
    for (const voice of voices) {
      const ratio = Math.pow(2, voice.cents / 1200);
      const modal = new ModalSynth(sr, 0.004);
      for (let i = 0; i < ratios.length; i++) {
        modal.add(hf * ratio * ratios[i]!, amps[i]! / 1.5, base * decays[i]!, ctx.rng.range(0, TAU));
      }
      const buf = modal.render(ctx.duration);
      shapeBass(buf, sr, pickup, bright, driveAmt, sub * 0.5);
      fadeOutTail(buf, sr, art.fadeOut);
      ctx.mix(buf, { gain: velGain * voice.gain, pan: voice.pan });
    }
  } else {
    const choked = art.fixedDecay !== undefined;
    const pitchDecay = clamp(Math.pow(110 / f, 0.32), 0.55, 1.7);
    // A more damped string also rings for less time (palm / foam feel).
    const dampTrim = choked ? 1 : 1.14 - 0.28 * dampingParam;
    const decay = choked
      ? art.fixedDecay!(sustain) * clamp(Math.pow(110 / f, 0.2), 0.6, 1.5)
      : (2.0 + 4.6 * sustain) * art.decayMul * pitchDecay * dampTrim;
    const ksDamping = choked
      ? 0.92
      : clamp01(dampingParam + 0.1 - (vel - 0.6) * 0.1 + art.dampingAdd);
    const pickPos = clamp(0.35 - 0.14 * pickup + 0.03 * (vel - 0.6), 0.08, 0.42);
    // Excitation brightness: warmer for the neck pickup, brighter for bridge/pick/slap.
    const dampBright = 1.14 - 0.3 * dampingParam;
    const excCutoff = (scale: number): number =>
      clamp(90 * Math.pow(2, clamp01(bright * 0.86 + pickup * 0.14) * 4.2) * scale * dampBright, 40, sr * 0.4);

    // Optional octave-up ringing layer for pops (emphasises the snapped harmonic).
    if (art.octaveLayer > 0.01) {
      const oct = karplusStrong({
        sampleRate: sr,
        frequency: clamp(f * 2, 55, sr * 0.43),
        duration: ctx.duration,
        decay: Math.max(0.25, decay * 0.45),
        damping: clamp01(ksDamping - 0.08),
        pickPosition: 0.09,
        excitation: makeExcitation(sr, clamp(f * 2, 55, sr * 0.43), 0.09, excCutoff(2.4), ctx.rng),
        excitationGain: 1,
        rng: ctx.rng,
      });
      shapeBass(oct, sr, clamp01(pickup + 0.25), clamp01(bright + 0.1), driveAmt, sub * 0.5);
      fadeOutTail(oct, sr, art.fadeOut);
      ctx.mix(oct, { gain: velGain * art.octaveLayer, pan: centerPan });
    }

    const buf = karplusStrong({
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
    shapeBass(buf, sr, pickup, bright, driveAmt, sub);
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
  }

  // Finger / plectrum attack click.
  const clickLevel = art.noiseMul * (0.04 + 0.12 * Math.pow(vel, 1.3));
  if (clickLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.022 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1300 + bright * 1900 + pickup * 700, 700, 6000), 0.9);
    const tau = 0.0012 + 0.002 * (1 - bright);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00025));
    }
    ctx.mix(ctx.work, { gain: clickLevel, pan: centerPan, length: burstLen });
  }

  // Slap / pop snap click: short, bright fret clank.
  const snapLevel = art.snap * 0.13 * Math.pow(vel, 1.4);
  if (snapLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.014 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2900 + bright * 1600, 1800, 6500), 1.1);
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0009) * (1 - Math.exp(-t / 0.00015));
    }
    ctx.mix(ctx.work, { gain: snapLevel, pan: centerPan, length: burstLen });
  }

  // Thumb / body thump.
  const thumpLevel = art.thump * 0.42 * Math.pow(vel, 1.5);
  if (thumpLevel > 0.002) {
    const burstLen = Math.min(ctx.samples, Math.floor(0.09 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const lp = new Biquad(sr, 'lowpass', 300, 1.0);
    const thumpHz = 72 + 10 * sub;
    for (let i = 0; i < burstLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.026) * (1 - Math.exp(-t / 0.0008));
      ctx.work[i] = lp.process(noise.next() * 0.35 + Math.sin(TAU * thumpHz * t) * 0.85) * env;
    }
    ctx.mix(ctx.work, { gain: thumpLevel, pan: centerPan, length: burstLen });
  }
}

const demoSlap: NoteEvent[] = [
  // Syncopated E-minor slap groove: thumb slaps, octave pops, dead-note mutes.
  { note: 'E1', at: 0, duration: 0.5, velocity: 0.9, articulation: 'slap' },
  { note: 'E2', at: 0.75, duration: 0.25, velocity: 0.84, articulation: 'pop' },
  { note: 'E1', at: 1.5, duration: 0.5, velocity: 0.82, articulation: 'slap' },
  { note: 'E1', at: 2, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'E2', at: 2.25, duration: 0.25, velocity: 0.84, articulation: 'pop' },
  { note: 'D2', at: 3, duration: 0.5, velocity: 0.8, articulation: 'slap' },
  { note: 'A1', at: 4, duration: 0.5, velocity: 0.88, articulation: 'slap' },
  { note: 'A2', at: 4.75, duration: 0.25, velocity: 0.84, articulation: 'pop' },
  { note: 'A1', at: 5.5, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'D2', at: 6, duration: 0.5, velocity: 0.84, articulation: 'slap' },
  { note: 'D3', at: 6.75, duration: 0.25, velocity: 0.8, articulation: 'pop' },
  { note: 'E1', at: 8, duration: 0.5, velocity: 0.9, articulation: 'slap' },
  { note: 'E2', at: 8.75, duration: 0.25, velocity: 0.84, articulation: 'pop' },
  { note: 'G2', at: 9.5, duration: 0.5, velocity: 0.82, articulation: 'slap' },
  { note: 'A2', at: 10.25, duration: 0.25, velocity: 0.82, articulation: 'pop' },
  { note: 'A1', at: 11, duration: 0.5, velocity: 0.86, articulation: 'slap' },
  { note: 'D2', at: 12, duration: 0.5, velocity: 0.84, articulation: 'slap' },
  { note: 'D2', at: 12.5, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'E1', at: 14, duration: 1, velocity: 0.9, articulation: 'slap' },
  { note: 'E2', at: 15.5, duration: 0.5, velocity: 0.84, articulation: 'pop', params: { tone: 0.75, drive: 0.35 } },
];

const demoWalking: NoteEvent[] = [
  // Walking fingerstyle line in C, with a plectrum note and a closing harmonic.
  { note: 'C2', at: 0, duration: 0.95, velocity: 0.82, articulation: 'finger' },
  { note: 'E2', at: 1, duration: 0.95, velocity: 0.72, articulation: 'finger' },
  { note: 'G2', at: 2, duration: 0.95, velocity: 0.76, articulation: 'finger' },
  { note: 'A2', at: 3, duration: 0.95, velocity: 0.74, articulation: 'finger' },
  { note: 'Bb2', at: 4, duration: 0.95, velocity: 0.82, articulation: 'pick' },
  { note: 'A2', at: 5, duration: 0.95, velocity: 0.72, articulation: 'finger' },
  { note: 'G2', at: 6, duration: 0.95, velocity: 0.74, articulation: 'finger' },
  { note: 'E2', at: 7, duration: 0.95, velocity: 0.8, articulation: 'pick' },
  { note: 'D2', at: 8, duration: 0.95, velocity: 0.82, articulation: 'finger' },
  { note: 'F2', at: 9, duration: 0.95, velocity: 0.74, articulation: 'finger' },
  { note: 'A2', at: 10, duration: 0.95, velocity: 0.78, articulation: 'finger' },
  { note: 'G2', at: 11, duration: 0.95, velocity: 0.74, articulation: 'finger' },
  { note: 'C2', at: 12, duration: 0.95, velocity: 0.84, articulation: 'finger' },
  { note: 'E2', at: 13, duration: 0.95, velocity: 0.76, articulation: 'finger' },
  { note: 'G2', at: 14, duration: 0.95, velocity: 0.78, articulation: 'finger' },
  { note: 'C3', at: 15, duration: 1.5, velocity: 0.84, articulation: 'harmonic' },
];

export const bassElectric = defineInstrument({
  id: 'bass-electric',
  name: 'Electric Bass',
  family: 'plucked',
  description:
    'A punchy electric bass with a warm neck pickup, a growly bridge pickup, asymmetric tube-style drive and a deep low-shelf "sub" boost. Fingerstyle, plectrum, thumb slap, octave pops, palm mutes and bell-like harmonics — all with a tight low end and zero samples.',
  tags: ['electric', 'bass', 'funk', 'slap', 'jazz', 'groove'],
  params: [
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Overall brightness — fat and dark (0) to bright and articulate (1)',
    },
    {
      key: 'drive',
      label: 'Drive / Growl',
      min: 0,
      max: 1,
      default: 0.18,
      step: 0.01,
      description: 'Asymmetric saturation that adds growl, compression and sustain',
    },
    {
      key: 'pickup',
      label: 'Pickup Blend',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Neck pickup (0, deep and round) to bridge pickup (1, nasal mid growl)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'How long the string rings before it fades',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0.85,
      step: 0.01,
      description: 'High-frequency damping in the string — more damping is rounder and shorter',
    },
    {
      key: 'sub',
      label: 'Sub / Low Boost',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Low-shelf boost around 78 Hz for chest-thumping sub weight',
    },
  ],
  articulations: [
    { id: 'finger', label: 'Fingerstyle', description: 'Warm, round pluck with a soft fingertip attack' },
    { id: 'pick', label: 'Plectrum', description: 'Brighter pick attack with extra click and upper-mid bite' },
    { id: 'slap', label: 'Thumb Slap', description: 'Thumb slapping the string onto the frets: percussive thump, fret clank and quick decay' },
    { id: 'pop', label: 'Pop', description: 'Snapped, pulled high note with a bright fret snap and an octave-up ringing layer' },
    { id: 'muted', label: 'Palm Mute', description: 'Palm-muted dead note: short, thumpy and damped' },
    { id: 'harmonic', label: 'Harmonic', description: 'Bell-like touch harmonic sounding an octave above the written note' },
  ],
  defaultArticulation: 'finger',
  tail: 4.2,
  gain: 0.9,
  demos: [
    { name: 'Slap funk in E', bpm: 96, environment: 'studio', events: demoSlap },
    { name: 'Walking in C', bpm: 86, environment: 'studio', events: demoWalking },
  ],
  render: renderElectricBass,
});
