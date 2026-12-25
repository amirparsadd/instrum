import {
  Biquad,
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
 * Oud — Arabic fretless lute.
 *
 * Warm, woody and short-to-medium in sustain. Every note is a paired course:
 * two slightly detuned Karplus–Strong strings (one plucked side of the bowl,
 * one the other) whose beating gives the instrument its natural chorus. The
 * risha (horn plectrum) adds a crisp woody click; taqsim slides glide up from
 * below on the fretless neck with a short landing vibrato; tremolo is a rapid
 * 14 Hz roll of alternating course strings.
 */

interface OudArt {
  kind: 'pluck' | 'roll' | 'slide';
  brightAdd: number;
  dampAdd: number;
  decayMul: number;
  fixedT60?: number;
  clickMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, OudArt> = {
  natural: { kind: 'pluck', brightAdd: 0, dampAdd: 0, decayMul: 1, clickMul: 1, gainMul: 1, fadeOut: 0.26 },
  risha: { kind: 'pluck', brightAdd: 0.2, dampAdd: -0.08, decayMul: 0.95, clickMul: 1.75, gainMul: 1.08, fadeOut: 0.25 },
  tremolo: { kind: 'roll', brightAdd: 0.02, dampAdd: 0.02, decayMul: 1, clickMul: 0.78, gainMul: 0.78, fadeOut: 0.05 },
  muted: {
    kind: 'pluck',
    brightAdd: -0.24,
    dampAdd: 0.32,
    decayMul: 1,
    fixedT60: 0.15,
    clickMul: 0.85,
    gainMul: 0.95,
    fadeOut: 0.04,
  },
  taqsim: { kind: 'slide', brightAdd: -0.02, dampAdd: 0, decayMul: 1.05, clickMul: 0.9, gainMul: 1, fadeOut: 0.28 },
};

const DEFAULT_ART: OudArt = ARTICULATIONS.natural!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  const start = buf.length - n;
  for (let i = 0; i < n; i++) buf[start + i]! *= 1 - i / n;
}

function pitchWarp(src: Float32Array, outLen: number, sr: number, rateAt: (t: number) => number): Float32Array {
  const out = new Float32Array(outLen);
  const maxPos = src.length - 2;
  let pos = 0;
  for (let i = 0; i < outLen; i++) {
    if (pos >= maxPos) break;
    const i0 = pos | 0;
    const frac = pos - i0;
    out[i] = src[i0]! + (src[i0 + 1]! - src[i0]!) * frac;
    pos += rateAt(i / sr);
  }
  return out;
}

/** Pear-shaped bowl body: warm lows, hollow mids, soft top. */
function applyOudBody(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 78, 0.72),
    new Biquad(sr, 'peak', 112, 1.4, 4.2 * body),
    new Biquad(sr, 'peak', 220, 1.7, 3.0 * body),
    new Biquad(sr, 'peak', 480, 1.9, 2.8 * body),
    new Biquad(sr, 'peak', 820, 2.2, 2.2 * body),
    new Biquad(sr, 'peak', 1500, 1.4, 1.2 * body),
    new Biquad(sr, 'highshelf', 3000, 0.7, -4.5 + 7 * brightness),
    new Biquad(sr, 'lowpass', 3600 + 4800 * brightness, 0.66),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of filters) x = f.process(x);
    buf[i] = x;
  }
}

/** Risha (horn plectrum) attack: short hard click plus a hollow wooden "tok". */
function addRishaClick(
  ctx: VoiceContext,
  level: number,
  pan: number,
  brightness: number,
  offset = 0,
): void {
  if (level <= 0.002) return;
  const sr = ctx.sampleRate;
  const len = Math.min(ctx.samples - offset, Math.floor(0.024 * sr));
  if (len <= 2) return;
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(1700 + brightness * 2900, 800, sr * 0.4), 0.85);
  const tau = 0.0013 + 0.0012 * (1 - brightness);
  const tockF = 540 + brightness * 260;
  const work = ctx.work;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const raw =
      (bp.process(noise.next()) * Math.exp(-t / tau) +
        Math.sin(TAU * tockF * t) * Math.exp(-t / 0.0035) * 0.5) *
      (1 - Math.exp(-t / 0.0002));
    work[i] = raw;
    const a = Math.abs(raw);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return;
  // Normalised burst: `level` is the peak amplitude the click adds to the voice.
  ctx.mix(work, { gain: level / peak, pan, offset, length: len });
}

function renderOud(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // Every declared variable is read on every render (per-note overrides).
  const brightnessVar = clamp01(ctx.p('brightness', 0.29));
  const sustain = clamp01(ctx.p('sustain', 0.61));
  const body = clamp01(ctx.p('body', 0.78));
  const pickNoise = clamp01(ctx.p('pickNoise', 0.5));
  const chorus = clamp01(ctx.p('chorus', 0.55));
  const slideDepth = clamp(ctx.p('slideDepth', 1.25), 0, 3);

  const f = clamp(ctx.frequency, 45, sr * 0.4);
  const effBright = clamp01(brightnessVar + (vel - 0.6) * 0.25 + art.brightAdd);
  const pitchDecay = clamp(Math.pow(196 / f, 0.22), 0.55, 1.5);
  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.15)) * art.gainMul;
  const centerPan = clamp((ctx.note - 57) / 130, -0.2, 0.2);

  // Double course: two strings detuned by a few cents and split across the stereo field.
  const usePair = chorus > 0.02;
  const cents = chorus * 9;
  const courseRatio = Math.pow(2, cents / 1200);
  const panSpread = 0.06 + 0.28 * chorus;
  const damping = clamp01(0.34 + 0.28 * (1 - effBright) + 0.08 * (1 - sustain) + art.dampAdd);

  // ---- Tremolo: rapid risha roll alternating between the two course strings. ----
  if (art.kind === 'roll') {
    const active = Math.max(
      1,
      Math.min(ctx.samples, Math.ceil((ctx.gate + 0.6 + sustain * 0.5) * sr)),
    );
    const interval = 1 / 14.2;
    const rollEnd = Math.min(ctx.gate, active / sr - 0.22);
    const n = clamp(Math.ceil(rollEnd / interval), 2, 32);
    const pulseT60 = (0.3 + 0.35 * sustain) * pitchDecay * 1.45;
    const pluckLen = Math.min(active, Math.ceil(0.48 * sr));
    const clickBase = pickNoise * art.clickMul * (0.1 + 0.28 * Math.pow(vel, 1.2));
    for (let k = 0; k < n; k++) {
      const offset = Math.round(k * interval * sr);
      const len = Math.min(pluckLen, active - offset);
      if (len < 64) break;
      const arch = n > 1 ? 0.78 + 0.12 * Math.sin((Math.PI * k) / (n - 1)) : 1;
      const accent = k === 0 ? 1 : arch * (k % 2 === 0 ? 1 : 0.88);
      const stringSide = k % 2 === 0 ? -1 : 1;
      const freq = usePair ? f * Math.pow(2, (stringSide * cents) / 1200) : f;
      const buf = karplusStrong({
        sampleRate: sr,
        frequency: freq,
        duration: len / sr,
        decay: pulseT60,
        damping,
        brightness: clamp01(effBright),
        pickPosition: 0.16,
        excitationGain: 1.05,
        rng: ctx.rng,
      });
      applyOudBody(buf, sr, body, effBright);
      fadeOutTail(buf, sr, 0.045);
      const pan = clamp(centerPan + stringSide * panSpread * 0.5, -1, 1);
      ctx.mix(buf, { gain: velGain * accent, pan, offset });
      addRishaClick(ctx, clickBase * accent, pan, effBright, offset);
    }
    return;
  }

  // ---- Taqsim: slide up into the note from below, then a short landing vibrato. ----
  if (art.kind === 'slide') {
    const active = Math.max(
      1,
      Math.min(ctx.samples, Math.ceil((ctx.gate + 2.4 + sustain * 1.6) * sr)),
    );
    const decayT60 = (0.85 + 1.5 * sustain) * pitchDecay * art.decayMul;
    const glide = clamp(0.13 + 0.03 * slideDepth, 0.11, 0.24);
    const vibAmp = 0.09 + 0.05 * slideDepth;
    const rateAt = (t: number): number => {
      const slide = slideDepth * (1 - smoothstep(0, glide, t));
      const vib =
        vibAmp *
        smoothstep(glide + 0.08, glide + 0.34, t) *
        Math.sin(TAU * 5.0 * (t - glide - 0.08));
      return Math.pow(2, (vib - slide) / 12);
    };
    const totalFactor = 1.04 * (usePair ? courseRatio : 1);
    const srcLen = Math.ceil(active * totalFactor);
    const fA = usePair ? f / courseRatio : f;
    const fB = f * courseRatio;
    const layers: Array<{ freq: number; pan: number; gain: number }> = usePair
      ? [
          { freq: fA, pan: clamp(centerPan - panSpread, -1, 1), gain: 0.53 },
          { freq: fB, pan: clamp(centerPan + panSpread, -1, 1), gain: 0.47 },
        ]
      : [{ freq: f, pan: centerPan, gain: 0.71 }];
    for (const layer of layers) {
      const raw = karplusStrong({
        sampleRate: sr,
        frequency: layer.freq,
        duration: srcLen / sr,
        decay: decayT60,
        damping,
        brightness: clamp01(effBright),
        pickPosition: 0.16,
        excitationGain: 1.35,
        rng: ctx.rng,
      });
      const buf = pitchWarp(raw, active, sr, rateAt);
      applyOudBody(buf, sr, body, effBright);
      fadeOutTail(buf, sr, art.fadeOut);
      ctx.mix(buf, { gain: velGain * layer.gain, pan: layer.pan });
    }
    addRishaClick(
      ctx,
      pickNoise * art.clickMul * (0.13 + 0.38 * Math.pow(vel, 1.2)),
      centerPan,
      effBright,
    );
    return;
  }

  // ---- Natural / risha / muted pluck (single string or paired course). ----
  const active = Math.max(
    1,
    Math.min(
      ctx.samples,
      Math.ceil((ctx.gate + (art.fixedT60 !== undefined ? 0.4 : 1.25 + sustain * 1.75)) * sr),
    ),
  );
  const decayT60 =
    art.fixedT60 !== undefined
      ? art.fixedT60 * clamp(Math.pow(196 / f, 0.15), 0.6, 1.4)
      : (0.85 + 1.5 * sustain) * pitchDecay * art.decayMul;

  const layers: Array<{ freq: number; pan: number; gain: number }> = usePair
    ? [
        { freq: f / courseRatio, pan: clamp(centerPan - panSpread, -1, 1), gain: 0.53 },
        { freq: f * courseRatio, pan: clamp(centerPan + panSpread, -1, 1), gain: 0.47 },
      ]
    : [{ freq: f, pan: centerPan, gain: 0.71 }];

  for (const layer of layers) {
    const buf = karplusStrong({
      sampleRate: sr,
      frequency: layer.freq,
      duration: active / sr,
      decay: decayT60,
      damping,
      brightness: clamp01(effBright),
      pickPosition: 0.16,
      excitationGain: 1.35,
      rng: ctx.rng,
    });
    applyOudBody(buf, sr, body, effBright);
    fadeOutTail(buf, sr, art.fadeOut);
    ctx.mix(buf, { gain: velGain * layer.gain, pan: layer.pan });
  }

  addRishaClick(
    ctx,
    pickNoise * art.clickMul * (0.14 + 0.4 * Math.pow(vel, 1.2)),
    centerPan,
    effBright,
  );
}

// Hijaz on D (D Eb F# G A Bb C): a slow taqsim with slides into key notes,
// risha accents, a drone tremolo and a final taqsim resolution.
const demoTaqsim: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 2.5, velocity: 0.64, articulation: 'natural' },
  { note: 'D4', at: 0.25, duration: 1, velocity: 0.74, articulation: 'taqsim' },
  { note: 'Eb4', at: 1.25, duration: 0.75, velocity: 0.7, articulation: 'taqsim' },
  { note: 'F#4', at: 2, duration: 1, velocity: 0.78, articulation: 'risha' },
  { note: 'G4', at: 3, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'A4', at: 3.5, duration: 0.75, velocity: 0.74, articulation: 'taqsim' },
  { note: 'Bb4', at: 4.25, duration: 0.75, velocity: 0.78, articulation: 'risha' },
  { note: 'A4', at: 5, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'G4', at: 5.5, duration: 0.5, velocity: 0.64, articulation: 'natural' },
  { note: 'F#4', at: 6, duration: 0.75, velocity: 0.72, articulation: 'taqsim' },
  { note: 'Eb4', at: 6.75, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 7.25, duration: 1.5, velocity: 0.78, articulation: 'natural' },
  { note: 'A3', at: 8.75, duration: 1, velocity: 0.62, articulation: 'natural' },
  { note: 'D3', at: 9, duration: 2.5, velocity: 0.72, articulation: 'risha' },
  { note: 'A3', at: 9.25, duration: 1.75, velocity: 0.58, articulation: 'tremolo' },
  { note: 'F#4', at: 10.5, duration: 0.5, velocity: 0.72, articulation: 'risha' },
  { note: 'G4', at: 11, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'A4', at: 11.5, duration: 0.5, velocity: 0.74, articulation: 'risha' },
  { note: 'Bb4', at: 12, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'A4', at: 12.5, duration: 2.75, velocity: 0.8, articulation: 'taqsim' },
];

// Darb-style Hijaz motif: risha downbeats, muted ghosts, a tremolo and taqsim.
const demoDarb: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 0.5, velocity: 0.82, articulation: 'risha' },
  { note: 'D3', at: 0.5, duration: 0.25, velocity: 0.5, articulation: 'muted' },
  { note: 'A3', at: 0.75, duration: 0.25, velocity: 0.64, articulation: 'natural' },
  { note: 'D4', at: 1, duration: 0.5, velocity: 0.78, articulation: 'risha' },
  { note: 'Eb4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'F#4', at: 2, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'G4', at: 2.5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'F#4', at: 3, duration: 0.75, velocity: 0.76, articulation: 'risha' },
  { note: 'D3', at: 4, duration: 0.5, velocity: 0.82, articulation: 'risha' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'risha' },
  { note: 'Eb4', at: 5, duration: 0.75, velocity: 0.7, articulation: 'taqsim' },
  { note: 'D4', at: 5.75, duration: 0.25, velocity: 0.55, articulation: 'muted' },
  { note: 'A3', at: 6, duration: 0.5, velocity: 0.68, articulation: 'risha' },
  { note: 'Bb3', at: 6.5, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'G3', at: 7.5, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 8, duration: 1.75, velocity: 0.76, articulation: 'tremolo' },
  { note: 'F#4', at: 10.5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'Eb4', at: 11, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'D4', at: 11.5, duration: 0.5, velocity: 0.78, articulation: 'risha' },
  { note: 'D3', at: 13, duration: 2.5, velocity: 0.84, articulation: 'risha' },
];

export const oud = defineInstrument({
  id: 'oud',
  name: 'Oud',
  family: 'plucked',
  description:
    'A warm, woody Arabic fretless lute with paired double courses that beat gently against each other. Struck with a horn risha, it sings with taqsim slides, quick tremolo rolls and damped rhythmic notes.',
  tags: ['acoustic', 'arabic', 'lute', 'world', 'traditional', 'fretless'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.68,
      step: 0.01,
      description: 'String brightness and top-end — dark and mellow (0) to bright and open (1)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How long the courses ring — short and dry (0) to long and singing (1)',
    },
    {
      key: 'body',
      label: 'Bowl Resonance',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Warmth and hollow woody character of the pear-shaped bowl body',
    },
    {
      key: 'pickNoise',
      label: 'Risha Click',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Horn plectrum click and woody attack tok at the pluck',
    },
    {
      key: 'chorus',
      label: 'Course Detune',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Detuning between the paired strings of each course — from a single string (0) to rich chorus (1)',
    },
    {
      key: 'slideDepth',
      label: 'Slide Depth',
      min: 0,
      max: 3,
      default: 1.25,
      step: 0.05,
      unit: 'st',
      description: 'How far below the note a taqsim slide starts before gliding up into pitch',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Warm, round risha pluck with paired-course chorus' },
    { id: 'risha', label: 'Risha Strike', description: 'Strong, bright accent from the horn plectrum — louder, snappier, clearer click' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid risha roll alternating between the two course strings within one note' },
    { id: 'muted', label: 'Muted', description: 'Left hand damps the course: a short, dark, percussive pluck' },
    { id: 'taqsim', label: 'Taqsim Slide', description: 'Fretless glide up into the note from below, landing with a short expressive vibrato' },
  ],
  defaultArticulation: 'natural',
  tail: 2.6,
  gain: 0.94,
  demos: [
    { name: 'Taqsim in Hijaz', bpm: 76, environment: 'chamber', events: demoTaqsim },
    { name: 'Darb Hijaz', bpm: 104, environment: 'room', events: demoDarb },
  ],
  render: renderOud,
});
