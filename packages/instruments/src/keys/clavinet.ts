import {
  Biquad,
  Noise,
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Clavinet (electric clavichord).
 *
 * A short, snappy Karplus–Strong string plucked close to the bridge feeds a
 * twin-pickup EQ and a soft preamp drive, then an optional resonant auto-wah
 * sweep. The attack is fast and percussive, the decay short and funky, and a
 * detuned second string / pickup spreads the signal when stereo width is up.
 */

interface ClavArt {
  /** Multiplies the base string T60. */
  decayMul: number;
  /** Fixed T60 in seconds for damped stops (overrides the decay-based T60). */
  fixedT60: number | null;
  /** Added to string damping. */
  dampingAdd: number;
  /** Added to excitation brightness. */
  brightAdd: number;
  /** Added to pickup brightness / resonance. */
  pickAdd: number;
  /** Added to the drive variable. */
  driveAdd: number;
  /** Multiplies the wah amount variable (1 = strong envelope sweep). */
  wahMul: number;
  /** Damping rate after key release (1/s). */
  releaseRate: number;
  /** Scales the attack clack. */
  clickMul: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, ClavArt> = {
  natural: {
    decayMul: 1,
    fixedT60: null,
    dampingAdd: 0,
    brightAdd: 0,
    pickAdd: 0,
    driveAdd: 0,
    wahMul: 0.8,
    releaseRate: 34,
    clickMul: 1,
    gainMul: 1,
  },
  muted: {
    decayMul: 1,
    fixedT60: 0.2,
    dampingAdd: 0.3,
    brightAdd: -0.06,
    pickAdd: 0.06,
    driveAdd: 0.04,
    wahMul: 0.08,
    releaseRate: 50,
    clickMul: 1.25,
    gainMul: 0.95,
  },
  wah: {
    decayMul: 1.04,
    fixedT60: null,
    dampingAdd: 0,
    brightAdd: 0.03,
    pickAdd: 0.14,
    driveAdd: 0.06,
    wahMul: 1.5,
    releaseRate: 34,
    clickMul: 1.1,
    gainMul: 0.96,
  },
  bright: {
    decayMul: 0.9,
    fixedT60: null,
    dampingAdd: -0.08,
    brightAdd: 0.22,
    pickAdd: 0.26,
    driveAdd: 0,
    wahMul: 0.14,
    releaseRate: 36,
    clickMul: 1.45,
    gainMul: 0.94,
  },
  staccato: {
    decayMul: 1,
    fixedT60: 0.25,
    dampingAdd: 0.12,
    brightAdd: 0.05,
    pickAdd: 0.1,
    driveAdd: 0,
    wahMul: 0.7,
    releaseRate: 60,
    clickMul: 1.1,
    gainMul: 1,
  },
  drive: {
    decayMul: 1.08,
    fixedT60: null,
    dampingAdd: -0.02,
    brightAdd: 0.05,
    pickAdd: 0,
    driveAdd: 0.5,
    wahMul: 0.45,
    releaseRate: 32,
    clickMul: 0.85,
    gainMul: 0.95,
  },
};

const DEFAULT_ART: ClavArt = ARTICULATIONS.natural!;

interface ChainOptions {
  sr: number;
  gate: number;
  pickup: number;
  tone: number;
  bright: number;
  driveAmt: number;
  vel: number;
  wahEff: number;
  releaseRate: number;
  length: number;
  /** Pickup offset in Hz (the stereo partner uses a brighter pickup). */
  pickupShift: number;
  gainTrim: number;
}

/** Pickup EQ -> preamp drive -> resonant auto-wah, in place over the first `length` samples. */
function runChain(buf: Float32Array, o: ChainOptions): void {
  const sr = o.sr;
  const n = Math.min(o.length, buf.length);

  // Key release damping.
  const gateS = Math.min(n, Math.max(0, Math.floor(o.gate * sr)));
  if (gateS < n) {
    const relMult = Math.exp(-o.releaseRate / sr);
    let rel = 1;
    for (let i = gateS; i < n; i++) {
      rel *= relMult;
      buf[i]! *= rel;
    }
  }

  // Twin-coil pickup colour: resonant mid peaks move with the pickup variable.
  const p = o.pickup;
  const filters: Biquad[] = [
    new Biquad(sr, 'highpass', 74, 0.7),
    new Biquad(sr, 'peak', 185, 1.0, 2.8 - 1.4 * p),
    new Biquad(sr, 'peak', 950 + 750 * p + o.pickupShift, 1.35, 3.2 + 4.6 * p),
    new Biquad(sr, 'peak', 2250 + 650 * p - o.pickupShift * 0.5, 1.9, 1.4 + 5.4 * p),
    new Biquad(sr, 'highshelf', 3600, 0.7, -3 + 6.5 * o.bright),
    new Biquad(sr, 'lowshelf', 120, 0.7, 2.6 - 3.2 * p),
    new Biquad(sr, 'lowpass', clamp(2300 + 5400 * o.tone, 1500, sr * 0.45), 0.7),
  ];

  // Preamp drive (symmetric tanh, normalized so loudness stays roughly steady).
  const g = 0.7 + 4.2 * o.driveAmt * (0.55 + 0.45 * o.vel);
  const invTanh = 1 / Math.tanh(g);
  const driveComp = 1 / Math.pow(g, 0.45);

  // Envelope auto-wah: resonant band-pass closing from bright to dark.
  const wahEff = clamp01(o.wahEff);
  const q = 1.3 + 4.6 * wahEff;
  const fLo = 290 + 160 * wahEff;
  const fHi = fLo + 480 + 4400 * wahEff;
  const sweepDecay = Math.exp(-1 / ((0.15 + 0.13 * wahEff) * sr));
  const mixAmt = clamp01(wahEff * 0.92);
  const bpGain = 1.25 / Math.sqrt(q);
  const dryMix = 1 - 0.5 * mixAmt;
  const svf = new SVF(sr, 'bp');
  let sweep = 1;

  const pre = 0.82 * o.gainTrim;
  for (let i = 0; i < n; i++) {
    let x = buf[i]! * pre;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    x = Math.tanh(x * g) * invTanh * driveComp;
    const cutoff = fLo + (fHi - fLo) * sweep;
    sweep *= sweepDecay;
    const bp = svf.process(x, cutoff, q);
    buf[i] = x * dryMix + bp * bpGain * mixAmt;
  }
}

function renderClavinet(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const artId = ctx.articulation in ARTICULATIONS ? ctx.articulation : 'natural';
  const art = ARTICULATIONS[artId]!;

  const pickup = clamp01(ctx.p('pickup', 0.55));
  const decayP = clamp01(ctx.p('decay', 0.61));
  const dampingP = clamp01(ctx.p('damping', 0.29));
  const drive = clamp01(ctx.p('drive', 0.25));
  const wah = clamp01(ctx.p('wah', 0.5));
  const tone = clamp01(ctx.p('tone', 0.6));
  const width = clamp01(ctx.p('width', 0.45));

  const f = clamp(ctx.frequency, 30, sr * 0.4);
  const pitchFactor = clamp(Math.pow(196 / f, 0.35), 0.55, 1.95);
  const baseT60 = (0.42 + 1.55 * decayP) * pitchFactor;
  const t60 = clamp(art.fixedT60 ?? baseT60 * art.decayMul, 0.05, 4.5);

  const bright = clamp01(0.5 + 0.28 * pickup + 0.3 * (vel - 0.5) + art.brightAdd);
  const damping = clamp01(0.3 + 0.4 * dampingP + art.dampingAdd - (vel - 0.5) * 0.12);
  const pickPos = clamp(0.075 + 0.09 * (1 - pickup) + art.pickAdd * 0.045, 0.03, 0.3);
  const driveAmt = clamp01(drive + art.driveAdd);
  const wahEff = clamp01(wah * art.wahMul);

  // Short damped stops decay long before a long gate ends, so trim their buffers.
  const effGate = art.fixedT60 !== null ? Math.min(ctx.gate, 0.42) : ctx.gate;
  const ring = clamp(t60 * 1.25 + 0.06, 0.12, 3.0);
  const usable = Math.min(ctx.samples, Math.ceil((effGate + ring) * sr));
  if (usable <= 0) return;
  const durSec = Math.max(0.03, usable / sr);

  const velGain = 0.24 + 0.76 * Math.pow(vel, 1.15);
  const basePan = clamp((ctx.note - 60) / 110, -0.18, 0.18) * width;

  // Main string.
  const main = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: durSec,
    decay: t60,
    damping,
    brightness: clamp01(bright),
    pickPosition: pickPos,
    excitationGain: 1,
    rng: ctx.rng,
  });
  runChain(main, {
    sr,
    gate: ctx.gate,
    pickup,
    tone,
    bright,
    driveAmt,
    vel,
    wahEff,
    releaseRate: art.releaseRate,
    length: usable,
    pickupShift: 0,
    gainTrim: 1,
  });
  const outGain = 0.78 * art.gainMul * velGain;
  ctx.mix(main, { gain: outGain, pan: basePan - 0.3 * width, length: usable });

  // Stereo partner: a second, slightly sharp string through the brighter pickup.
  if (width > 0.05 && f * 1.02 < sr * 0.4) {
    const cents = 1.5 + 3.5 * width;
    const f2 = f * Math.pow(2, cents / 1200);
    const second = karplusStrong({
      sampleRate: sr,
      frequency: f2,
      duration: durSec,
      decay: t60 * 0.94,
      damping: clamp01(damping + 0.03),
      brightness: clamp01(bright + 0.05),
      pickPosition: clamp(pickPos * 0.92, 0.03, 0.3),
      excitationGain: 1,
      rng: ctx.rng,
    });
    runChain(second, {
      sr,
      gate: ctx.gate,
      pickup: clamp01(pickup + 0.12),
      tone,
      bright: clamp01(bright + 0.06),
      driveAmt,
      vel,
      wahEff: wahEff * 0.9,
      releaseRate: art.releaseRate,
      length: usable,
      pickupShift: 420,
      gainTrim: 0.95,
    });
    ctx.mix(second, {
      gain: outGain * 0.5 * width,
      pan: clamp(basePan + 0.6 * width, -1, 1),
      length: usable,
    });
  }

  // Tangent / key clack.
  const clickLevel = (0.05 + 0.24 * Math.pow(vel, 1.3)) * art.clickMul * (0.5 + 0.65 * driveAmt + 0.35 * pickup);
  if (clickLevel > 0.0015) {
    const clickLen = Math.min(ctx.samples, Math.floor(0.02 * sr));
    const noise = new Noise('white', ctx.rng.fork());
    const hp = new Biquad(sr, 'highpass', 900, 0.8);
    const bp = new Biquad(sr, 'bandpass', clamp(2000 + 1700 * pickup, 1000, 6500), 1.0);
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const env = Math.exp(-t / 0.0019) * (1 - Math.exp(-t / 0.00025));
      click[i] = hp.process(bp.process(noise.next())) * env;
    }
    ctx.mix(click, { gain: clickLevel, pan: basePan, length: clickLen });
  }
}

const demoRiff: NoteEvent[] = [
  // 4-bar syncopated E-dorian funk riff (20 events, dotted-8th/16th feel).
  // Bar 1
  { note: 'E3', at: 0, duration: 0.45, velocity: 0.86, articulation: 'wah', params: { wah: 0.7 } },
  { note: 'E3', at: 0.75, duration: 0.25, velocity: 0.66, articulation: 'staccato' },
  { note: 'G3', at: 1.5, duration: 0.4, velocity: 0.78, articulation: 'wah', params: { wah: 0.9 } },
  { note: 'A3', at: 2.5, duration: 0.3, velocity: 0.72, articulation: 'natural' },
  { note: 'B3', at: 3.25, duration: 0.35, velocity: 0.76, articulation: 'bright' },
  // Bar 2
  { note: 'D4', at: 4, duration: 0.6, velocity: 0.84, articulation: 'drive', params: { drive: 0.7 } },
  { note: 'B3', at: 4.75, duration: 0.25, velocity: 0.68, articulation: 'muted' },
  { note: 'A3', at: 5.5, duration: 0.4, velocity: 0.76, articulation: 'wah', params: { wah: 0.6 } },
  { note: 'G3', at: 6.5, duration: 0.3, velocity: 0.7, articulation: 'natural' },
  { note: 'E3', at: 7.25, duration: 0.5, velocity: 0.82, articulation: 'staccato' },
  // Bar 3
  { note: 'E3', at: 8, duration: 0.45, velocity: 0.86, articulation: 'wah', params: { wah: 0.75 } },
  { note: 'E4', at: 8.75, duration: 0.3, velocity: 0.76, articulation: 'bright' },
  { note: 'D4', at: 9.5, duration: 0.4, velocity: 0.78, articulation: 'wah', params: { wah: 0.95 } },
  { note: 'B3', at: 10.5, duration: 0.3, velocity: 0.7, articulation: 'muted' },
  { note: 'A3', at: 11.25, duration: 0.4, velocity: 0.76, articulation: 'drive', params: { drive: 0.65 } },
  // Bar 4
  { note: 'G3', at: 12, duration: 0.45, velocity: 0.8, articulation: 'wah', params: { wah: 0.8 } },
  { note: 'A3', at: 12.75, duration: 0.3, velocity: 0.72, articulation: 'natural' },
  { note: 'B3', at: 13.5, duration: 0.4, velocity: 0.78, articulation: 'wah', params: { wah: 0.65 } },
  { note: 'D4', at: 14.5, duration: 0.35, velocity: 0.76, articulation: 'bright' },
  { note: 'E4', at: 15.25, duration: 0.6, velocity: 0.86, articulation: 'drive', params: { drive: 0.8 } },
];

export const clavinet = defineInstrument({
  id: 'clavinet',
  name: 'Clavinet',
  family: 'keys',
  description:
    'A funky electric clavichord: a short, snappy plucked string through twin pickups, soft preamp drive and a throaty auto-wah envelope filter. Percussive, rubbery and made for syncopated riffs.',
  tags: ['electric', 'funk', 'vintage', 'percussive', 'plucked', 'wah'],
  params: [
    {
      key: 'pickup',
      label: 'Pickup / Tone',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Pickup blend and mid emphasis — warm neck coil (0) to biting bridge coil (1)',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'String sustain before the note fades — tight snaps (0) to long ringing riffs (1)',
    },
    {
      key: 'damping',
      label: 'Damping',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'High-frequency damping of the string — bright and wiry (0) to thumpy and dull (1)',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Preamp overdrive grunge and compression',
    },
    {
      key: 'wah',
      label: 'Wah Amount',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Depth and resonance of the envelope-controlled wah sweep',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.21,
      step: 0.01,
      description: 'Overall low-pass voicing of the pickup output',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Spreads a detuned partner string and brighter pickup across the stereo field',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Classic percussive clavinet pluck with a touch of auto-wah' },
    { id: 'muted', label: 'Muted', description: 'String damped right after the pluck: short, dry and thumpy' },
    { id: 'wah', label: 'Wah', description: 'Deep resonant envelope-filter sweep from bright quack to dark throat' },
    { id: 'bright', label: 'Bright', description: 'Extra quill-hard pluck and biting pickup presence' },
    { id: 'staccato', label: 'Staccato', description: 'Ultra-short funky stab that stops dead after release' },
    { id: 'drive', label: 'Drive', description: 'Overdriven, compressed and growling through the preamp' },
  ],
  defaultArticulation: 'natural',
  tail: 3,
  gain: 0.95,
  demos: [{ name: 'Funk riff in E', bpm: 104, environment: 'studio', events: demoRiff }],
  render: renderClavinet,
});
