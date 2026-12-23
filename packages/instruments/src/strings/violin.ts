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
} from '@instrum/core';

/**
 * Solo violin.
 *
 * Bowed-string additive synthesis: a band-limited harmonic series shaped by
 * the violin's body resonances (A0 air mode, B1 wood modes, the 2.6 kHz bridge
 * hill), with a delayed, expressive vibrato, two slightly detuned section
 * voices for width and rosin-noise that follows the bow. Pizzicato and
 * spiccato are modelled separately for a plucked / bounced response.
 */

interface ViolinArt {
  /** Added to the spectral tilt exponent (positive = darker, fewer highs). */
  slopeAdd: number;
  attack: number;
  release: number;
  vibDelay: number;
  vibDepthMul: number;
  vibRateAdd: number;
  bowNoiseMul: number;
  /** Percussive exponential decay tau (spiccato). */
  percussiveTau?: number;
  /** Amplitude modulation rate in Hz (tremolo). */
  tremoloRate?: number;
  /** Plucked string (pizzicato). */
  pizz?: boolean;
  /** Accent amount on the attack (marcato). */
  accent?: number;
  /** Bow position along the string (0..0.5). */
  bowPos: number;
  /** Extra exponential rolloff per harmonic (flautando). */
  rolloff?: number;
  /** Concert-mute nasal colour. */
  nasal?: boolean;
  gainMul: number;
}

const ARTICULATIONS: Record<string, ViolinArt> = {
  arco: {
    slopeAdd: 0,
    attack: 0.085,
    release: 0.16,
    vibDelay: 0.32,
    vibDepthMul: 1,
    vibRateAdd: 0,
    bowNoiseMul: 1,
    bowPos: 0.12,
    gainMul: 1,
  },
  legato: {
    slopeAdd: -0.07,
    attack: 0.05,
    release: 0.15,
    vibDelay: 0.13,
    vibDepthMul: 1.15,
    vibRateAdd: -0.2,
    bowNoiseMul: 0.75,
    bowPos: 0.11,
    gainMul: 1,
  },
  marcato: {
    slopeAdd: -0.2,
    attack: 0.022,
    release: 0.1,
    vibDelay: 0.24,
    vibDepthMul: 0.8,
    vibRateAdd: 0,
    bowNoiseMul: 1.9,
    accent: 0.7,
    bowPos: 0.1,
    gainMul: 1.02,
  },
  spiccato: {
    slopeAdd: -0.14,
    attack: 0.007,
    release: 0.06,
    vibDelay: 99,
    vibDepthMul: 0.1,
    vibRateAdd: 0,
    bowNoiseMul: 1.6,
    percussiveTau: 0.075,
    bowPos: 0.09,
    gainMul: 1.05,
  },
  tremolo: {
    slopeAdd: -0.12,
    attack: 0.14,
    release: 0.15,
    vibDelay: 0.45,
    vibDepthMul: 0.7,
    vibRateAdd: 0,
    bowNoiseMul: 1.25,
    tremoloRate: 12.5,
    accent: 0,
    bowPos: 0.1,
    gainMul: 0.95,
  },
  pizzicato: {
    slopeAdd: 0,
    attack: 0.004,
    release: 0.08,
    vibDelay: 99,
    vibDepthMul: 0,
    vibRateAdd: 0,
    bowNoiseMul: 0.25,
    pizz: true,
    bowPos: 0.14,
    gainMul: 1.05,
  },
  flautando: {
    slopeAdd: 0.8,
    attack: 0.1,
    release: 0.22,
    vibDelay: 0.4,
    vibDepthMul: 0.85,
    vibRateAdd: -0.3,
    bowNoiseMul: 2.8,
    rolloff: 0.1,
    bowPos: 0.21,
    gainMul: 0.9,
  },
  ponticello: {
    slopeAdd: -0.4,
    attack: 0.06,
    release: 0.13,
    vibDelay: 0.3,
    vibDepthMul: 0.9,
    vibRateAdd: 0.1,
    bowNoiseMul: 2.4,
    bowPos: 0.035,
    gainMul: 0.92,
  },
  sordino: {
    slopeAdd: 0.34,
    attack: 0.08,
    release: 0.16,
    vibDelay: 0.3,
    vibDepthMul: 0.9,
    vibRateAdd: 0,
    bowNoiseMul: 0.7,
    bowPos: 0.13,
    rolloff: 0.045,
    nasal: true,
    gainMul: 0.9,
  },
};

const DEFAULT_ART: ViolinArt = ARTICULATIONS.arco!;

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Approximate magnitude response of a violin body. */
function violinBody(freq: number): number {
  return (
    0.32 +
    gauss(freq, 275, 70, 0.88) +
    gauss(freq, 460, 92, 0.62) +
    gauss(freq, 560, 80, 0.36) +
    gauss(freq, 1000, 230, 0.38) +
    gauss(freq, 1450, 210, 0.3) +
    gauss(freq, 2600, 480, 0.95) +
    gauss(freq, 4200, 680, 0.55)
  );
}

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderPizzicato(ctx: VoiceContext, art: ViolinArt, vel: number, brightness: number, body: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 55, sr * 0.42);
  const decay = (1.35 + brightness * 0.9) * clamp(Math.pow(196 / f, 0.25), 0.5, 1.6);
  const buf = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: Math.min(ctx.duration, Math.max(0.4, ctx.gate + 0.3)),
    decay,
    damping: 0.55 - brightness * 0.25,
    brightness: clamp01(brightness * 0.9),
    pickPosition: art.bowPos + 0.12,
    excitationGain: 1,
    rng: ctx.rng,
  });
  // Reuse the tail of the voice buffer with a copy so we can apply body EQ.
  const out = new Float32Array(ctx.samples);
  out.set(buf.subarray(0, Math.min(buf.length, out.length)));
  const filters = [
    new Biquad(sr, 'highpass', 170, 0.72),
    new Biquad(sr, 'peak', 280, 1.1, 4.2 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'peak', 470, 1.6, 3.2 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'peak', 1050, 2.0, 2.0 * body),
    new Biquad(sr, 'peak', 2700, 1.4, 3.8 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'lowpass', 5200 + brightness * 4500, 0.62),
  ];
  for (let i = 0; i < out.length; i++) {
    let x = out[i]!;
    for (const flt of filters) x = flt.process(x);
    out[i] = x;
  }
  fadeOutTail(out, sr, 0.25);
  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.2)) * art.gainMul;
  ctx.mix(out, { gain: velGain, pan: clamp((ctx.note - 62) / 120, -0.2, 0.2) });

  // Bow/string snap noise.
  const burstLen = Math.min(ctx.samples, Math.floor(0.025 * sr));
  const noise = new Noise('white', ctx.rng);
  const bp = new Biquad(sr, 'bandpass', 1800 + brightness * 2000, 0.9);
  for (let i = 0; i < burstLen; i++) {
    const t = i / sr;
    ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0022) * (1 - Math.exp(-t / 0.0003));
  }
  ctx.mix(ctx.work, { gain: 0.09 * (0.4 + 0.6 * vel) * art.gainMul, pan: 0, length: burstLen });
}

function renderBowed(ctx: VoiceContext, art: ViolinArt, vel: number, brightness: number, body: number, rosin: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 55, sr * 0.42);
  const nyquist = sr * 0.5;

  const slope = 1.95 - brightness * 1.1 + art.slopeAdd;
  const bodyAmount = body;
  const baseRolloff = art.rolloff ?? 0;

  // Harmonic amplitudes shaped by bowing position and body resonances.
  const harmonicFreqs: number[] = [];
  const harmonics: Array<{ n: number; amp: number }> = [];
  let ampSum = 0;
  let maxAmp = 0;
  const maxN = 32;
  for (let n = 1; n <= maxN; n++) {
    const fn = n * f;
    if (fn > nyquist * 0.9) break;
    const comb = 0.45 + 0.55 * Math.abs(Math.sin(Math.PI * n * art.bowPos));
    const raw = comb / Math.pow(n, slope);
    let shape = 0.5 + 0.5 * (1 - bodyAmount) + bodyAmount * violinBody(fn) * 0.82;
    // Normalise shape so its average is near 1 at body=1 (peaks add colour, not level).
    shape /= 0.82 * 1.05;
    shape = 0.45 + shape * 0.55;
    let amp = raw * shape;
    if (baseRolloff > 0) amp *= Math.exp(-(n - 1) * baseRolloff);
    if (art.nasal) {
      amp *= 1 + 0.75 * Math.exp(-Math.pow((fn - 1350) / 420, 2));
      if (fn > 2800) amp *= 0.45;
    }
    harmonicFreqs.push(fn);
    harmonics.push({ n, amp });
    ampSum += amp;
    if (amp > maxAmp) maxAmp = amp;
  }
  // Drop negligible partials to keep rendering fast.
  const kept = harmonics.filter((h) => h.amp > maxAmp * 0.0012);
  if (kept.length === 0 || ampSum <= 0) return;
  const norm = 0.82 / ampSum;

  const samples = ctx.samples;
  const gateSec = ctx.gate;
  const tremolo = art.tremoloRate;
  const accent = art.accent ?? 0;
  const levelAtGate = art.attack > 0 && gateSec < art.attack ? gateSec / art.attack : 1;
  const releaseTau = art.release / 4.5;

  // Envelope table.
  const env = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    let e: number;
    if (art.percussiveTau !== undefined) {
      e = t < art.attack ? t / art.attack : Math.exp(-(t - art.attack) / art.percussiveTau);
    } else {
      let mod = 1;
      if (tremolo) mod = 0.36 + 0.64 * Math.pow(Math.abs(Math.sin(Math.PI * tremolo * t + 0.15)), 0.62);
      if (accent > 0) mod *= 1 + accent * Math.exp(-t * 15);
      if (t <= gateSec) {
        e = (art.attack > 0 && t < art.attack ? t / art.attack : 1) * mod;
      } else {
        e = levelAtGate * mod * Math.exp(-(t - gateSec) / releaseTau);
      }
    }
    env[i] = e;
  }

  // Vibrato frequency-ratio table (shared across harmonics and voices).
  const vibDepthCents = clamp(ctx.p('vibratoDepth', 20), 0, 120) * art.vibDepthMul;
  const vibAmount = Math.pow(2, vibDepthCents / 1200) - 1;
  const vibRate = clamp(ctx.p('vibratoRate', 5.6) + art.vibRateAdd, 3, 9);
  const vibDelay = art.vibDelay;
  const inc = new Float32Array(samples);
  const hasVibrato = vibAmount > 0.0002 && art.percussiveTau === undefined;
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    let ratio = 1;
    if (hasVibrato) {
      const vEnv = t <= vibDelay ? 0 : smoothstep(vibDelay, vibDelay + 0.3, t);
      ratio += vibAmount * vEnv * Math.sin(TAU * vibRate * t);
    }
    inc[i] = (f / sr) * ratio;
  }

  // Two slightly detuned voices (left / right) for a natural solo-string width.
  const voiceCents = [-2.6, 2.6];
  const voiceGains = [0.55, 0.45];
  const spread = 0.24;
  let bufA: Float32Array | null = null;
  let bufB: Float32Array | null = null;

  for (let v = 0; v < 2; v++) {
    const vRatio = Math.pow(2, voiceCents[v]! / 1200);
    const buf = new Float32Array(samples);
    const lfoPhase = v === 0 ? 0 : 1.35;
    for (const h of kept) {
      const mult = h.n * vRatio;
      const gain = h.amp * norm;
      let phase = ctx.rng.range(0, 1);
      // Slight vibrato LFO phase offset per voice.
      const sinOffset = hasVibrato && v === 1 ? lfoPhase : 0;
      if (sinOffset === 0) {
        for (let i = 0; i < samples; i++) {
          buf[i]! += Math.sin(TAU * phase) * env[i]! * gain;
          phase += inc[i]! * mult;
          if (phase >= 1) phase -= 1;
        }
      } else {
        // Recompute vibrato with a phase offset for the second voice.
        const vibDelayLocal = vibDelay;
        for (let i = 0; i < samples; i++) {
          const t = i / sr;
          let ratio = 1;
          if (t > vibDelayLocal) {
            ratio += vibAmount * smoothstep(vibDelayLocal, vibDelayLocal + 0.3, t) * Math.sin(TAU * vibRate * t + lfoPhase);
          }
          buf[i]! += Math.sin(TAU * phase) * env[i]! * gain;
          phase += (f / sr) * ratio * mult;
          if (phase >= 1) phase -= 1;
        }
      }
    }
    if (v === 0) bufA = buf;
    else bufB = buf;
  }

  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.25)) * art.gainMul;
  const pan = clamp((ctx.note - 62) / 150, -0.2, 0.2);
  if (bufA && bufB) {
    ctx.mix(bufA, { gain: velGain * voiceGains[0]!, pan: clamp(pan - spread, -1, 1) });
    ctx.mix(bufB, { gain: velGain * voiceGains[1]!, pan: clamp(pan + spread, -1, 1) });
  }

  // Rosin / bow noise, following the same envelope.
  const noiseLevel = (0.02 + 0.075 * rosin * art.bowNoiseMul) * (0.45 + 0.55 * vel);
  const noise = new Noise('white', ctx.rng);
  const bp = new Biquad(sr, 'bandpass', clamp(2100 + brightness * 2000, 800, 7000), 0.7);
  for (let i = 0; i < samples; i++) {
    ctx.work[i] = bp.process(noise.next()) * env[i]!;
  }
  ctx.mix(ctx.work, { gain: noiseLevel, pan: pan });
}

function renderViolin(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const brightness = clamp01(ctx.p('brightness', 0.55) + (vel - 0.6) * 0.22);
  const body = clamp01(ctx.p('body', 0.6));
  const rosin = clamp01(ctx.p('rosin', 0.45));

  if (art.pizz) {
    renderPizzicato(ctx, art, vel, brightness, body);
    return;
  }
  renderBowed(ctx, art, vel, brightness, body, rosin);
}

const demoStudy: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 1, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'A4', at: 2, duration: 0.75, velocity: 0.8, articulation: 'arco' },
  { note: 'G4', at: 2.75, duration: 0.25, velocity: 0.6, articulation: 'spiccato' },
  { note: 'F4', at: 3, duration: 0.25, velocity: 0.6, articulation: 'spiccato' },
  { note: 'E4', at: 3.25, duration: 0.25, velocity: 0.62, articulation: 'spiccato' },
  { note: 'D4', at: 3.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A3', at: 4, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'F4', at: 5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'A4', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'D5', at: 6, duration: 1.5, velocity: 0.9, articulation: 'marcato' },
  { note: 'A4', at: 6, duration: 1.5, velocity: 0.6, articulation: 'arco' },
  { note: 'C5', at: 7.5, duration: 0.75, velocity: 0.78, articulation: 'tremolo' },
  { note: 'Bb4', at: 8.25, duration: 0.75, velocity: 0.74, articulation: 'tremolo' },
  { note: 'A4', at: 9, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'F4', at: 10, duration: 0.5, velocity: 0.64, articulation: 'sordino' },
  { note: 'E4', at: 10.5, duration: 1, velocity: 0.62, articulation: 'sordino' },
  { note: 'D4', at: 11.5, duration: 2, velocity: 0.7, articulation: 'flautando' },
  { note: 'A3', at: 11.5, duration: 2, velocity: 0.58, articulation: 'flautando' },
  { note: 'D4', at: 14, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A4', at: 14.5, duration: 0.5, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'D5', at: 15, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
];

const demoJig: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.33, velocity: 0.8, articulation: 'marcato' },
  { note: 'E4', at: 0.34, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'F4', at: 0.5, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'A4', at: 0.67, duration: 0.5, velocity: 0.8, articulation: 'arco' },
  { note: 'G4', at: 1.17, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'F4', at: 1.34, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'E4', at: 1.5, duration: 0.33, velocity: 0.74, articulation: 'marcato' },
  { note: 'D4', at: 1.84, duration: 0.16, velocity: 0.62, articulation: 'spiccato' },
  { note: 'F4', at: 2, duration: 0.16, velocity: 0.7, articulation: 'spiccato' },
  { note: 'A4', at: 2.17, duration: 0.16, velocity: 0.72, articulation: 'spiccato' },
  { note: 'B4', at: 2.34, duration: 0.16, velocity: 0.74, articulation: 'spiccato' },
  { note: 'A4', at: 2.5, duration: 0.7, velocity: 0.86, articulation: 'marcato' },
  { note: 'F4', at: 2.5, duration: 0.7, velocity: 0.6, articulation: 'arco' },
  { note: 'D5', at: 3.25, duration: 0.2, velocity: 0.84, articulation: 'spiccato' },
  { note: 'C5', at: 3.5, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'B4', at: 3.67, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'A4', at: 3.84, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'G4', at: 4, duration: 0.33, velocity: 0.76, articulation: 'marcato' },
  { note: 'F4', at: 4.34, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'E4', at: 4.5, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'D4', at: 4.67, duration: 0.7, velocity: 0.8, articulation: 'arco' },
  { note: 'D4', at: 5.5, duration: 0.2, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'A4', at: 5.75, duration: 0.2, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'D5', at: 6, duration: 0.4, velocity: 0.88, articulation: 'ponticello' },
];

export const violin = defineInstrument({
  id: 'violin',
  name: 'Solo Violin',
  family: 'strings',
  description:
    'An expressive solo violin with a modelled wooden body, delayed vibrato, rosin noise and nine bowing techniques — from silky legato and trembling arco to bouncing spiccato, pizzicato and sul ponticello.',
  tags: ['acoustic', 'orchestral', 'classical', 'folk', 'fiddle', 'solo', 'expressive'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Bow pressure and upper-harmonic energy — dark and sweet (0) to brilliant and edgy (1)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 8.5,
      default: 5.6,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the left-hand vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 20,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the vibrato in cents (0 = straight tone)',
    },
    {
      key: 'rosin',
      label: 'Rosin / Bow Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Amount of bow-hair noise and bite in the attack',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Strength of the wooden body modes and bridge-hill resonance',
    },
  ],
  articulations: [
    { id: 'arco', label: 'Arco', description: 'Sustained, singing bowed tone with delayed vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected bowing with a softer start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Strong accented bow attack with a bright bite' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short bouncing bow stroke with quick decay' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid bowed tremolo — tense, shimmering and dramatic' },
    { id: 'pizzicato', label: 'Pizzicato', description: 'Plucked string with a woody, resonant snap' },
    { id: 'flautando', label: 'Flautando', description: 'Airy, flute-like bow over the fingerboard: soft, breathy and pure' },
    { id: 'ponticello', label: 'Sul Ponticello', description: 'Bowing near the bridge: glassy, nasal, harmonic-rich and eerie' },
    { id: 'sordino', label: 'Con Sordino', description: 'With a practice mute: veiled, nasal and intimate' },
  ],
  defaultArticulation: 'arco',
  tail: 2.2,
  gain: 0.95,
  demos: [
    { name: 'Study in D', bpm: 84, environment: 'chamber', events: demoStudy },
    { name: 'Fiddle jig', bpm: 126, environment: 'hall', events: demoJig },
  ],
  render: renderViolin,
});
