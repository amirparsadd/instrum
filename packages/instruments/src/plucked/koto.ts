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
 * Koto — Japanese 13-string zither.
 *
 * Karplus–Strong silk strings over a paulownia body EQ, struck with an ivory
 * tsume plectrum. Left-hand pressing is modelled by resampling the string
 * buffer with a per-sample playback-rate envelope: oshide bends push the pitch
 * up after the pluck, yuri adds delayed vibrato, and renzuru is a roll of
 * individually re-plucked short strings inside one note.
 */

interface KotoArt {
  kind: 'pluck' | 'bend' | 'vibrato' | 'roll' | 'harmonic';
  brightAdd: number;
  dampAdd: number;
  decayMul: number;
  /** Fixed T60 in seconds (muted notes), scaled slightly by pitch. */
  fixedT60?: number;
  clickMul: number;
  gainMul: number;
  fadeOut: number;
}

const ARTICULATIONS: Record<string, KotoArt> = {
  natural: { kind: 'pluck', brightAdd: 0, dampAdd: 0, decayMul: 1, clickMul: 1, gainMul: 1, fadeOut: 0.28 },
  bend: { kind: 'bend', brightAdd: 0.02, dampAdd: -0.02, decayMul: 1.03, clickMul: 1, gainMul: 1, fadeOut: 0.28 },
  vibrato: { kind: 'vibrato', brightAdd: -0.02, dampAdd: 0.02, decayMul: 1.08, clickMul: 0.95, gainMul: 1, fadeOut: 0.32 },
  tremolo: { kind: 'roll', brightAdd: 0.02, dampAdd: 0.04, decayMul: 1, clickMul: 0.82, gainMul: 0.84, fadeOut: 0.04 },
  muted: {
    kind: 'pluck',
    brightAdd: -0.24,
    dampAdd: 0.32,
    decayMul: 1,
    fixedT60: 0.17,
    clickMul: 0.82,
    gainMul: 0.95,
    fadeOut: 0.045,
  },
  harmonic: { kind: 'harmonic', brightAdd: 0.06, dampAdd: 0.1, decayMul: 1, clickMul: 0.25, gainMul: 0.74, fadeOut: 0.32 },
};

const DEFAULT_ART: KotoArt = ARTICULATIONS.natural!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  const start = buf.length - n;
  for (let i = 0; i < n; i++) buf[start + i]! *= 1 - i / n;
}

/** Play `src` back through a time-varying playback rate (pitch envelope). */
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

/** Paulownia soundboard + koto wood cavity resonance. */
function applyKotoBody(buf: Float32Array, sr: number, body: number, brightness: number): void {
  const filters = [
    new Biquad(sr, 'highpass', 95, 0.7),
    new Biquad(sr, 'peak', 150, 1.3, 4.0 * body),
    new Biquad(sr, 'peak', 290, 1.9, 2.8 * body),
    new Biquad(sr, 'peak', 520, 2.1, 2.0 * body),
    new Biquad(sr, 'peak', 880, 1.6, 1.8 * body),
    new Biquad(sr, 'peak', 2600, 1.1, 2.2 * (0.3 + 0.7 * brightness) * body),
    new Biquad(sr, 'highshelf', 4200, 0.7, -3.5 + 7 * brightness),
    new Biquad(sr, 'lowpass', 5600 + 6800 * brightness, 0.62),
  ];
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of filters) x = f.process(x);
    buf[i] = x;
  }
}

/** Ivory tsume click: pick hiss + a small hard "tock". */
function addTsumeClick(
  ctx: VoiceContext,
  level: number,
  pan: number,
  brightness: number,
  offset = 0,
): void {
  if (level <= 0.002) return;
  const sr = ctx.sampleRate;
  const len = Math.min(ctx.samples - offset, Math.floor(0.022 * sr));
  if (len <= 2) return;
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', clamp(2500 + brightness * 2600, 900, sr * 0.4), 0.85);
  const tau = 0.001 + 0.0012 * (1 - brightness);
  const tockF = 880 + brightness * 520;
  const work = ctx.work;
  let peak = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const raw =
      (bp.process(noise.next()) * Math.exp(-t / tau) +
        Math.sin(TAU * tockF * t) * Math.exp(-t / 0.0024) * 0.5) *
      (1 - Math.exp(-t / 0.00018));
    work[i] = raw;
    const a = Math.abs(raw);
    if (a > peak) peak = a;
  }
  if (peak < 1e-6) return;
  // Normalised burst: `level` is the peak amplitude the click adds to the voice.
  ctx.mix(work, { gain: level / peak, pan, offset, length: len });
}

function renderKoto(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  // Read every declared variable on every render so per-note overrides work.
  const brightnessVar = clamp01(ctx.p('brightness', 0.62));
  const sustain = clamp01(ctx.p('sustain', 0.55));
  const clickAmt = clamp01(ctx.p('click', 0.5));
  const body = clamp01(ctx.p('body', 0.55));
  const bendDepth = clamp(ctx.p('bendDepth', 2), 0, 4);
  const dampVar = clamp01(ctx.p('damping', 0.35));

  const f = clamp(ctx.frequency, 45, sr * 0.4);
  const effBright = clamp01(brightnessVar + (vel - 0.6) * 0.26 + art.brightAdd);
  const pitchDecay = clamp(Math.pow(330 / f, 0.26), 0.45, 1.6);
  const velGain = (0.17 + 0.83 * Math.pow(vel, 1.15)) * art.gainMul;
  const centerPan = clamp((ctx.note - 58) / 130, -0.2, 0.2);

  // ---- Harmonic: chiming octave harmonic with a soft tsume touch. ----
  if (art.kind === 'harmonic') {
    const activeH = Math.max(
      1,
      Math.min(ctx.samples, Math.ceil((ctx.gate + 1.5 + sustain * 1.9) * sr)),
    );
    const hf = Math.min(f * 2, sr * 0.4);
    const baseT60 = (1.3 + 2.0 * sustain) * clamp(Math.pow(440 / hf, 0.22), 0.5, 1.5);
    const modal = new ModalSynth(sr, 0.003);
    const ratios = [1, 2.002, 3.005, 4.009, 5.014, 6.02];
    const amps = [1, 0.32, 0.13, 0.065, 0.03, 0.014];
    const decs = [1, 0.55, 0.37, 0.27, 0.19, 0.14];
    for (let i = 0; i < ratios.length; i++) {
      modal.add(hf * ratios[i]!, amps[i]! * 0.42, baseT60 * decs[i]!, ctx.rng.range(0, TAU));
    }
    const buf = modal.render(activeH / sr);
    applyKotoBody(buf, sr, body * 0.65, clamp01(effBright + 0.06));
    fadeOutTail(buf, sr, 0.32);
    ctx.mix(buf, { gain: velGain, pan: centerPan });
    addTsumeClick(ctx, clickAmt * art.clickMul * (0.07 + 0.2 * Math.pow(vel, 1.2)), centerPan, effBright);
    return;
  }

  // ---- Tremolo / renzuru: rolling re-plucks inside one held note. ----
  if (art.kind === 'roll') {
    const active = Math.max(1, Math.min(ctx.samples, Math.ceil((ctx.gate + 0.6 + sustain * 0.5) * sr)));
    const interval = 1 / 13.6;
    const rollEnd = Math.min(ctx.gate, active / sr - 0.24);
    const n = clamp(Math.ceil(rollEnd / interval), 2, 30);
    const rollT60 = (0.26 + 0.32 * sustain) * pitchDecay * 1.15;
    const damping = clamp01(0.12 + dampVar * 0.6 + art.dampAdd + (0.55 - effBright) * 0.12);
    const pluckLen = Math.min(active, Math.ceil(0.42 * sr));
    const clickBase = clickAmt * art.clickMul * (0.1 + 0.3 * Math.pow(vel, 1.2));
    for (let k = 0; k < n; k++) {
      const offset = Math.round(k * interval * sr);
      const len = Math.min(pluckLen, active - offset);
      if (len < 64) break;
      const swell = n > 1 ? 0.86 + 0.14 * Math.sin((Math.PI * (k + 0.5)) / n) : 1;
      const accent = (k === 0 ? 1 : k % 2 === 0 ? 0.8 : 0.68) * swell;
      // Alternate between adjacent strings slightly in pitch and pan, like a roll.
      const stringSide = k % 2 === 0 ? -1 : 1;
      const freq = f * (1 + stringSide * 0.0018);
      const buf = karplusStrong({
        sampleRate: sr,
        frequency: freq,
        duration: len / sr,
        decay: rollT60,
        damping,
        brightness: clamp01(effBright),
        pickPosition: 0.13,
        excitationGain: 0.8,
        rng: ctx.rng,
      });
      applyKotoBody(buf, sr, body, effBright);
      fadeOutTail(buf, sr, 0.04);
      const pan = clamp(centerPan + stringSide * 0.07, -1, 1);
      ctx.mix(buf, { gain: velGain * accent, pan, offset });
      addTsumeClick(ctx, clickBase * accent, pan, effBright, offset);
    }
    return;
  }

  // ---- Plucked string with optional pitch envelope (bend / vibrato). ----
  const active = Math.max(1, Math.min(ctx.samples, Math.ceil((ctx.gate + 3.0 + sustain * 1.4) * sr)));
  const decayT60 =
    art.fixedT60 !== undefined
      ? art.fixedT60 * clamp(Math.pow(196 / f, 0.15), 0.6, 1.4)
      : (1.15 + 2.5 * sustain) * pitchDecay * art.decayMul;
  const damping = clamp01(0.12 + dampVar * 0.6 + art.dampAdd + (0.55 - effBright) * 0.12);

  let factor = 1.03;
  let rateAt: (t: number) => number = () => 1;

  if (art.kind === 'bend') {
    // Oshide: pluck at natural pitch, then press the string to raise it.
    factor = Math.pow(2, bendDepth / 12) * 1.03;
    rateAt = (t) => Math.pow(2, (bendDepth * smoothstep(0.025, 0.16, t)) / 12);
  } else if (art.kind === 'vibrato') {
    // Yuri: delayed left-hand vibrato whose depth follows bendDepth.
    const depth = bendDepth * 0.22;
    factor = 1.07;
    if (depth > 0.004) {
      rateAt = (t) => {
        const env = smoothstep(0.16, 0.4, t);
        const semis = depth * env * Math.sin(TAU * 5.6 * (t - 0.16));
        return Math.pow(2, semis / 12);
      };
    }
  }

  const raw = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: Math.ceil(active * factor) / sr,
    decay: decayT60,
    damping,
    brightness: clamp01(effBright),
    pickPosition: 0.13,
    excitationGain: 0.8,
    rng: ctx.rng,
  });
  const buf = pitchWarp(raw, active, sr, rateAt);
  applyKotoBody(buf, sr, body, effBright);
  fadeOutTail(buf, sr, art.fadeOut);
  ctx.mix(buf, { gain: velGain, pan: centerPan });

  addTsumeClick(
    ctx,
    clickAmt * art.clickMul * (0.16 + 0.46 * Math.pow(vel, 1.2)),
    centerPan,
    effBright,
  );
}

// Hirajoshi on A: A B C E F. "Sakura"-flavoured melodic contour with bends,
// vibrato, a renzuru roll, a muted ghost note and a final harmonic.
const demoHirajoshi: NoteEvent[] = [
  { note: 'A4', at: 0, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'A4', at: 0.5, duration: 0.5, velocity: 0.6, articulation: 'natural' },
  { note: 'B4', at: 1, duration: 1, velocity: 0.82, articulation: 'bend' },
  { note: 'A4', at: 2, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'A4', at: 2.5, duration: 0.5, velocity: 0.58, articulation: 'natural' },
  { note: 'B4', at: 3, duration: 1, velocity: 0.8, articulation: 'vibrato' },
  { note: 'A4', at: 4, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'B4', at: 4.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'C5', at: 5, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'B4', at: 5.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'A4', at: 6, duration: 1.5, velocity: 0.82, articulation: 'tremolo' },
  { note: 'F4', at: 7.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'E4', at: 8, duration: 1, velocity: 0.72, articulation: 'bend' },
  { note: 'E4', at: 9, duration: 0.25, velocity: 0.52, articulation: 'muted' },
  { note: 'F4', at: 9.25, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'A4', at: 10, duration: 1, velocity: 0.8, articulation: 'natural' },
  { note: 'A4', at: 11, duration: 2.5, velocity: 0.72, articulation: 'harmonic' },
  { note: 'E4', at: 11.5, duration: 0.5, velocity: 0.62, articulation: 'natural' },
  { note: 'A3', at: 14.25, duration: 1.75, velocity: 0.72, articulation: 'natural' },
];

// D hirajoshi ostinato (D E F A Bb) with a deep oshide bend, roll and harmonic.
const demoOstinato: NoteEvent[] = [
  { note: 'D3', at: 0, duration: 0.5, velocity: 0.8, articulation: 'natural' },
  { note: 'A3', at: 0.5, duration: 0.5, velocity: 0.62, articulation: 'natural' },
  { note: 'D4', at: 1, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'E4', at: 1.5, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'F4', at: 2, duration: 1, velocity: 0.8, articulation: 'bend', params: { bendDepth: 3 } },
  { note: 'A4', at: 3, duration: 0.5, velocity: 0.72, articulation: 'vibrato' },
  { note: 'Bb4', at: 3.5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'D4', at: 4, duration: 0.5, velocity: 0.76, articulation: 'natural' },
  { note: 'D4', at: 4.5, duration: 0.25, velocity: 0.52, articulation: 'muted' },
  { note: 'F4', at: 5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'A4', at: 5.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'Bb4', at: 6, duration: 1, velocity: 0.8, articulation: 'tremolo' },
  { note: 'D3', at: 7, duration: 0.5, velocity: 0.78, articulation: 'natural' },
  { note: 'A3', at: 7.5, duration: 0.5, velocity: 0.6, articulation: 'natural' },
  { note: 'D4', at: 8, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'E4', at: 8.5, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'F4', at: 9, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'A4', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'Bb4', at: 10, duration: 2.5, velocity: 0.76, articulation: 'harmonic' },
  { note: 'D3', at: 14.25, duration: 1.75, velocity: 0.72, articulation: 'natural' },
];

export const koto = defineInstrument({
  id: 'koto',
  name: 'Koto',
  family: 'plucked',
  description:
    'A 13-string Japanese zither of silk strings over a paulownia soundboard, plucked with an ivory tsume. Clear, woody and articulate, with oshide pitch bends, yuri vibrato, renzuru tremolo rolls, damped notes and glassy octave harmonics.',
  tags: ['acoustic', 'japanese', 'zither', 'world', 'traditional', 'pentatonic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'Tsume brightness and upper harmonic energy — mellow and woody (0) to cutting and bright (1)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.76,
      step: 0.01,
      description: 'Ring-out time of the strings before the note decays',
    },
    {
      key: 'click',
      label: 'Tsume Click',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Amount of ivory plectrum click and hard attack tock at the pluck',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.16,
      step: 0.01,
      description: 'Strength of the paulownia soundboard modes around 150–900 Hz',
    },
    {
      key: 'bendDepth',
      label: 'Press Depth',
      min: 0,
      max: 4,
      default: 2,
      step: 0.1,
      unit: 'st',
      description: 'How far left-hand pressing bends (oshide) the pitch up; also scales yuri vibrato depth',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0.1,
      step: 0.01,
      description: 'High-frequency damping in the string loop — more damping is duller and woodier',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Clear tsume pluck with a woody body and balanced ring' },
    { id: 'bend', label: 'Oshide Bend', description: 'Pluck first, then press the string so the pitch rises smoothly after the attack' },
    { id: 'vibrato', label: 'Yuri Vibrato', description: 'Delayed left-hand vibrato that blooms after the pluck' },
    { id: 'tremolo', label: 'Renzuru Roll', description: 'Rapid rolled re-plucks inside one held note — a rippling tsume tremolo' },
    { id: 'muted', label: 'Muted', description: 'Left hand damps the string: a short, dark, percussive pluck' },
    { id: 'harmonic', label: 'Harmonic', description: 'Touched octave harmonic with a soft tsume touch — pure, chiming and bell-like' },
  ],
  defaultArticulation: 'natural',
  tail: 4,
  gain: 0.92,
  demos: [
    { name: 'Sakura in hirajoshi', bpm: 86, environment: 'chamber', events: demoHirajoshi },
    { name: 'Autumn ostinato', bpm: 108, environment: 'studio', events: demoOstinato },
  ],
  render: renderKoto,
});
