import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Kalimba (thumb piano).
 *
 * Steel tines plucked over a small wooden box: a round fundamental with
 * inharmonic tine overtones (1 : 2.01 : 3.56 : 5.85 : 8.6), a bright thumbnail
 * pickup click, wooden box resonances and an optional rattling "bottle-cap"
 * buzz layer. Five techniques: natural thumb, soft pad, bright nail, muted and
 * the buzzing tine rattle.
 */

interface KalimbaArt {
  /** Added to the effective tine brightness. */
  brightAdd: number;
  /** Multiplies the upper inharmonic tine partials. */
  upperMul: number;
  /** Multiplies the ringing decay. */
  decayMul: number;
  /** Fixed short T60 (seconds) for damped tines. */
  mutedSeconds?: number;
  /** Multiplies the thumbnail / pickup click. */
  clickMul: number;
  /** Added to the buzz variable (can be negative). */
  buzzAdd: number;
  /** Multiplies the wooden box resonances. */
  bodyMul: number;
  /** Extra attack smoothing in seconds. */
  attackExtra: number;
  /** Extra low-pass scaling (below 1 = darker). */
  toneMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, KalimbaArt> = {
  natural: {
    brightAdd: 0,
    upperMul: 1,
    decayMul: 1,
    clickMul: 1,
    buzzAdd: 0,
    bodyMul: 1,
    attackExtra: 0,
    toneMul: 1,
    gainMul: 1,
    fadeOut: 0.2,
  },
  soft: {
    brightAdd: -0.28,
    upperMul: 0.3,
    decayMul: 1.05,
    clickMul: 0.32,
    buzzAdd: -0.3,
    bodyMul: 1.25,
    attackExtra: 0.0012,
    toneMul: 0.52,
    gainMul: 0.97,
    fadeOut: 0.25,
  },
  bright: {
    brightAdd: 0.3,
    upperMul: 1.65,
    decayMul: 0.95,
    clickMul: 2.1,
    buzzAdd: 0.08,
    bodyMul: 0.85,
    attackExtra: 0,
    toneMul: 1.35,
    gainMul: 1,
    fadeOut: 0.16,
  },
  muted: {
    brightAdd: -0.12,
    upperMul: 0.5,
    decayMul: 1,
    mutedSeconds: 0.17,
    clickMul: 0.8,
    buzzAdd: -0.2,
    bodyMul: 1.1,
    attackExtra: 0.0005,
    toneMul: 0.8,
    gainMul: 0.94,
    fadeOut: 0.04,
  },
  buzz: {
    brightAdd: 0.08,
    upperMul: 1.2,
    decayMul: 0.94,
    clickMul: 1.05,
    buzzAdd: 0.75,
    bodyMul: 0.9,
    attackExtra: 0,
    toneMul: 1.05,
    gainMul: 0.95,
    fadeOut: 0.2,
  },
};

const DEFAULT_ART: KalimbaArt = ARTICULATIONS.natural!;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Mix a mono buffer with a subtle cross-fed early-reflection pair for width. */
function mixWide(ctx: VoiceContext, buf: Float32Array, gain: number, width: number): void {
  const sr = ctx.sampleRate;
  const w = clamp01(width);
  const L = ctx.out.left;
  const R = ctx.out.right;
  const n = Math.min(buf.length, L.length);
  if (w <= 0.001) {
    for (let i = 0; i < n; i++) {
      const v = buf[i]! * gain;
      L[i]! += v;
      R[i]! += v;
    }
    return;
  }
  const dL = Math.floor((0.003 + 0.002 * w) * sr);
  const dR = dL + Math.floor((0.002 + 0.004 * w) * sr);
  const wet = 0.5 * w;
  const dry = 1 - 0.07 * w;
  for (let i = 0; i < n; i++) {
    const v = buf[i]! * gain;
    L[i]! += v * dry + (i >= dR ? buf[i - dR]! * gain * wet : 0);
    R[i]! += v * dry + (i >= dL ? buf[i - dL]! * gain * wet : 0);
  }
}

function renderKalimba(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const tine = clamp01(ctx.p('tine', 0.34));
  const decay = clamp01(ctx.p('decay', 0.34));
  const buzz = clamp01(ctx.p('buzz', 0.25));
  const body = clamp01(ctx.p('body', 0.66));
  const inharm = clamp01(ctx.p('inharmonic', 0.5));
  const clickAmt = clamp01(ctx.p('click', 0.45));
  const width = clamp01(ctx.p('width', 0.4));

  const note = ctx.note;
  const f0 = clamp(ctx.frequency, 60, sr * 0.42);
  const effTine = clamp01(tine * 0.74 + (vel - 0.55) * 0.5 + art.brightAdd + 0.06);
  const velGain = (0.15 + 0.85 * Math.pow(vel, 1.2)) * art.gainMul;
  const effBuzz = clamp01(buzz + art.buzzAdd);

  // Tines high on the board ring shorter than the long middle tines.
  const baseT60 = clamp(1.55 * Math.pow(2, -(note - 66) / 24), 0.4, 2.7);
  const mutedFactor = clamp(Math.pow(2, -(note - 66) / 36), 0.72, 1.3);
  const t60 =
    art.mutedSeconds !== undefined
      ? art.mutedSeconds * mutedFactor * (0.8 + 0.5 * decay)
      : baseT60 * (0.48 + 0.95 * decay) * art.decayMul;
  const ringSeconds = Math.min(ctx.duration, t60 * 1.3 + 0.1, 4);
  if (ringSeconds <= 0.002) return;

  // Inharmonic tine partials; the inharmonicity variable stretches or compresses them.
  const baseRatios = [1, 2.01, 3.56, 5.85, 8.6];
  const stretch = 1 + (inharm - 0.5) * 0.22;
  const ratios = baseRatios.map((r, m) => (m === 0 ? 1 : 1 + (r - 1) * stretch));
  const upperShape = 0.24 + 1.08 * effTine;
  const baseAmps = [1, 0.08 * upperShape, 0.32 * upperShape * art.upperMul, 0.15 * upperShape * art.upperMul, 0.06 * upperShape * art.upperMul];
  const decaySlope = 0.2 + 0.22 * (1 - effTine) + (art.mutedSeconds !== undefined ? 0.5 : 0);

  let ampSum = 0;
  const modeFreqs: number[] = [];
  const modeAmps: number[] = [];
  const modeDecays: number[] = [];
  for (let m = 0; m < ratios.length; m++) {
    const r = ratios[m]!;
    const freq = f0 * r;
    const amp = baseAmps[m]!;
    if (freq > sr * 0.46 || amp < 1e-4) {
      modeFreqs.push(0);
      modeAmps.push(0);
      modeDecays.push(0.04);
      continue;
    }
    modeFreqs.push(freq);
    modeAmps.push(amp);
    modeDecays.push(Math.max(0.025, t60 / (1 + decaySlope * (r - 1) * 0.42)));
    ampSum += amp;
  }
  if (ampSum <= 0) return;
  const norm = 1 / ampSum;
  const phases = ratios.map(() => ctx.rng.range(-0.35, 0.35));

  const attack = clamp(0.0012 + (1 - vel) * 0.0018 + art.attackExtra, 0.001, 0.02);
  const modal = new ModalSynth(sr, attack);
  for (let m = 0; m < ratios.length; m++) {
    const freq = modeFreqs[m]!;
    if (freq <= 0) continue;
    modal.add(freq, modeAmps[m]! * norm, modeDecays[m]!, phases[m]!);
  }
  const buf = modal.render(ringSeconds, { attack });

  // Wooden box resonances + tine tone shaping.
  const boxF1 = clamp(165 + 70 * body + t60 * 12, 150, 330);
  const boxF2 = clamp(430 + 230 * body, 380, 760);
  const hp = new Biquad(sr, 'highpass', 70, 0.7);
  const pk1 = new Biquad(sr, 'peak', boxF1, 1.5, (1.5 + 4.5 * body) * art.bodyMul);
  const pk2 = new Biquad(sr, 'peak', boxF2, 2.2, (0.8 + 2.4 * body) * art.bodyMul);
  const ls = new Biquad(sr, 'lowshelf', 140, 0.7, 1 + 2.5 * body);
  const lpCut = clamp((900 + 6800 * effTine + f0 * 3.0) * art.toneMul, 600, sr * 0.45);
  const lp = new Biquad(sr, 'lowpass', lpCut, 0.62);
  for (let i = 0; i < buf.length; i++) {
    let x = hp.process(buf[i]!);
    x = pk1.process(x);
    x = pk2.process(x);
    x = ls.process(x);
    buf[i] = lp.process(x);
  }
  fadeTail(buf, sr, art.fadeOut);
  mixWide(ctx, buf, velGain, width);

  // Thumbnail / pickup click: bright band-passed noise plus a tiny metallic tick.
  const clickLevel = clickAmt * (0.28 + 0.72 * Math.pow(vel, 1.25)) * art.clickMul;
  const clickLen = Math.min(ctx.samples, Math.floor(0.03 * sr));
  if (clickLevel > 0.002 && clickLen > 4) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(2100 + 2600 * effTine + f0 * 1.6, 1200, 9500), 0.75);
    const tau = 0.0044 - 0.0022 * effTine;
    const tickF = clamp(f0 * 4.9 + 600, 900, 11000);
    const tickTau = 0.007 - 0.002 * effTine;
    const click = new Float32Array(clickLen);
    for (let i = 0; i < clickLen; i++) {
      const t = i / sr;
      const burst = bp.process(noise.next()) * Math.exp(-t / tau);
      const tick = Math.sin(TAU * tickF * t) * Math.exp(-t / tickTau) * 0.4;
      click[i] = (burst + tick) * (1 - Math.exp(-t / 0.0003));
    }
    ctx.mix(click, { gain: clickLevel * 1.15 });
  }

  // Bottle-cap / tine buzz: bright band-limited noise pulsing at the rattle rate.
  const buzzLevel = effBuzz * (0.35 + 0.65 * Math.pow(vel, 1.15));
  const buzzLen = Math.min(ctx.samples, Math.floor(Math.min(ringSeconds, t60 * 1.15 + 0.05) * sr));
  if (buzzLevel > 0.004 && buzzLen > 16) {
    const noise = new Noise('white', ctx.rng.fork());
    const bp = new Biquad(sr, 'bandpass', clamp(1500 + f0 * 5.5 + 1800 * effTine, 1600, 7000), 1.1);
    const buzzHz = 54 + 18 * (1 - inharm) + f0 * 0.04;
    const wBuzz = (TAU * buzzHz) / sr;
    const buzzTau = 0.14 + 0.22 * decay;
    const buzzBuf = new Float32Array(buzzLen);
    const phase = ctx.rng.range(0, TAU);
    for (let i = 0; i < buzzLen; i++) {
      const t = i / sr;
      // Sharp pulse once per rattle cycle, slightly smoothed.
      const pulse = Math.pow(0.5 + 0.5 * Math.sin(wBuzz * i + phase), 3);
      const env = Math.exp(-t / buzzTau) * (1 - Math.exp(-t / 0.0015));
      buzzBuf[i] = bp.process(noise.next()) * env * (0.2 + 0.8 * pulse);
    }
    ctx.mix(buzzBuf, { gain: buzzLevel * 0.5 });
  }
}

const demoLullaby: NoteEvent[] = [
  // 4 bars of C-major pentatonic thumb-piano: bass tine under a singing top line.
  { note: 'C4', at: 0, duration: 1.5, velocity: 0.68, pan: -0.12 },
  { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.62 },
  { note: 'G4', at: 1, duration: 0.5, velocity: 0.66 },
  { note: 'A4', at: 1.5, duration: 0.5, velocity: 0.7 },
  { note: 'G4', at: 2, duration: 0.5, velocity: 0.62, articulation: 'soft' },
  { note: 'D4', at: 3, duration: 0.5, velocity: 0.62 },
  { note: 'A3', at: 4, duration: 1.5, velocity: 0.68, pan: -0.1 },
  { note: 'E4', at: 4.5, duration: 0.5, velocity: 0.64 },
  { note: 'G4', at: 5, duration: 0.5, velocity: 0.68 },
  { note: 'C5', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'G3', at: 8, duration: 1.5, velocity: 0.68, pan: -0.08 },
  { note: 'D4', at: 8.5, duration: 0.5, velocity: 0.64 },
  { note: 'G4', at: 9, duration: 0.5, velocity: 0.68 },
  { note: 'C5', at: 9.5, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D5', at: 10, duration: 0.5, velocity: 0.8, articulation: 'bright' },
  { note: 'E4', at: 10.5, duration: 0.5, velocity: 0.6, articulation: 'buzz' },
  { note: 'D4', at: 11, duration: 0.35, velocity: 0.58, articulation: 'muted' },
  { note: 'C4', at: 12, duration: 2, velocity: 0.7, pan: -0.1 },
  { note: 'E5', at: 13, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'C5', at: 13.5, duration: 1.5, velocity: 0.66, articulation: 'soft' },
];

const demoEvening: NoteEvent[] = [
  // Slower A-minor pentatonic musing showing buzz, body and nail colours.
  { note: 'A3', at: 0, duration: 1.5, velocity: 0.68, pan: -0.1 },
  { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.62, articulation: 'soft' },
  { note: 'A4', at: 1, duration: 0.5, velocity: 0.7 },
  { note: 'C5', at: 1.5, duration: 0.5, velocity: 0.74, articulation: 'bright' },
  { note: 'B4', at: 2, duration: 0.5, velocity: 0.64, articulation: 'buzz', params: { buzz: 0.6 } },
  { note: 'G4', at: 2.5, duration: 0.5, velocity: 0.62 },
  { note: 'E4', at: 3, duration: 0.5, velocity: 0.6, articulation: 'soft' },
  { note: 'G3', at: 4, duration: 1.5, velocity: 0.66, pan: -0.12 },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.62 },
  { note: 'G4', at: 5, duration: 0.5, velocity: 0.68, params: { body: 0.8 } },
  { note: 'B4', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'bright' },
  { note: 'A4', at: 6, duration: 0.5, velocity: 0.64, articulation: 'buzz' },
  { note: 'D4', at: 6.5, duration: 0.35, velocity: 0.58, articulation: 'muted' },
  { note: 'E3', at: 8, duration: 1.5, velocity: 0.68, pan: -0.08, params: { inharmonic: 0.75 } },
  { note: 'B3', at: 8.5, duration: 0.5, velocity: 0.62 },
  { note: 'E4', at: 9, duration: 0.5, velocity: 0.66 },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.7 },
  { note: 'B4', at: 10, duration: 0.5, velocity: 0.72, articulation: 'bright' },
  { note: 'A4', at: 11, duration: 0.5, velocity: 0.64, articulation: 'soft' },
  { note: 'E4', at: 12, duration: 2.5, velocity: 0.66, articulation: 'buzz', params: { buzz: 0.75 } },
];

export const kalimba = defineInstrument({
  id: 'kalimba',
  name: 'Kalimba',
  family: 'percussion',
  description:
    'Handheld thumb piano with steel tines over a small wooden box: a round fundamental, stretched inharmonic tine overtones, thumbnail pickup click, warm box resonances and an optional bottle-cap buzz. Five techniques — natural, soft pad, bright nail, muted and buzzing tines.',
  tags: ['acoustic', 'plucked', 'wooden', 'african', 'mellow', 'melodic'],
  params: [
    {
      key: 'tine',
      label: 'Tine Brightness',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Energy in the upper inharmonic tine partials',
    },
    {
      key: 'decay',
      label: 'Ring / Decay',
      min: 0,
      max: 1,
      default: 0.69,
      step: 0.01,
      description: 'How long the tines sing',
    },
    {
      key: 'buzz',
      label: 'Bottle-Cap Buzz',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Amount of rattling buzz from a bottle cap / loose bead on the tine',
    },
    {
      key: 'body',
      label: 'Box Resonance',
      min: 0,
      max: 1,
      default: 0.27,
      step: 0.01,
      description: 'Warmth and level of the hollow wooden box resonances',
    },
    {
      key: 'inharmonic',
      label: 'Inharmonicity',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Compresses (0) or stretches (1) the tine overtones away from harmonic ratios',
    },
    {
      key: 'click',
      label: 'Thumb Click',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Thumbnail pluck noise and metallic tick on the attack',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Stereo spread from cross-fed early reflections',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural Thumb', description: 'Fleshy thumb pluck: round tine tone with a moderate click' },
    { id: 'soft', label: 'Soft Pad', description: 'Thumb pad: mellow, woody, darker and buzz-free' },
    { id: 'bright', label: 'Bright Nail', description: 'Nail pluck: sharp pickup click and strong tine overtones' },
    { id: 'muted', label: 'Muted', description: 'Fingers damp the tine: short dry plunk' },
    { id: 'buzz', label: 'Buzzing Tines', description: 'Loose bottle-cap rattle: pulsing buzzy texture over the ringing tine' },
  ],
  defaultArticulation: 'natural',
  tail: 3,
  gain: 0.95,
  demos: [
    { name: 'Pentatonic lullaby', bpm: 84, environment: 'room', events: demoLullaby },
    { name: 'Evening thumb piano', bpm: 76, environment: 'studio', events: demoEvening },
  ],
  render: renderKalimba,
});
