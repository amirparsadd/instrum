import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSaw,
  panGains,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Solo Voice Pad.
 *
 * One intimate, close-miked wordless voice: a single glottal saw plus breath
 * noise running through three soft formant resonators, with a chesty body
 * filter and a stereo "air" layer. Each note scoops gently into pitch
 * (portamento-like swell), grows in volume across the gate and carries a
 * fragile, delayed vibrato. "Whisper" swaps the pitched source for noise
 * shaped by the same vowel resonators.
 */

interface PadArt {
  f: [number, number, number];
  /** F2 / F3 gains relative to F1. */
  gains: [number, number];
  /** Periodic source level (near zero for whisper). */
  sawMix: number;
  /** Chest / body level. */
  body: number;
  /** Breath noise fed into the formant bank (multiplied by the breath variable). */
  noiseIn: number;
  /** Extra stereo air-noise multiplier. */
  airMul: number;
  gain: number;
  attackMul: number;
  brightAdd: number;
  vibMul: number;
  /** Whisper-style noise-driven voice. */
  whispered?: boolean;
  label: string;
  description: string;
}

const ARTICULATIONS: Record<string, PadArt> = {
  ah: {
    f: [800, 1150, 2900],
    gains: [0.62, 0.3],
    sawMix: 1,
    body: 0.3,
    noiseIn: 0.95,
    airMul: 1,
    gain: 1,
    attackMul: 1,
    brightAdd: 0.02,
    vibMul: 1,
    label: 'Ah',
    description: 'Warm, open "ah" — the full, singing solo voice',
  },
  oo: {
    f: [350, 700, 2700],
    gains: [0.44, 0.16],
    sawMix: 1,
    body: 0.48,
    noiseIn: 1.05,
    airMul: 1.15,
    gain: 0.95,
    attackMul: 1.06,
    brightAdd: -0.12,
    vibMul: 1,
    label: 'Oo',
    description: 'Hollow, rounded "oo" — dark, breathy and close',
  },
  ee: {
    f: [300, 2300, 3000],
    gains: [0.9, 0.46],
    sawMix: 0.9,
    body: 0.22,
    noiseIn: 0.85,
    airMul: 0.95,
    gain: 0.88,
    attackMul: 0.92,
    brightAdd: 0.13,
    vibMul: 1.05,
    label: 'Ee',
    description: 'Bright, fragile "ee" — thin, forward and glassy',
  },
  hum: {
    f: [250, 600, 2500],
    gains: [0.32, 0.08],
    sawMix: 0.85,
    body: 0.58,
    noiseIn: 0.65,
    airMul: 0.72,
    gain: 0.64,
    attackMul: 1.12,
    brightAdd: -0.25,
    vibMul: 0.8,
    label: 'Hum',
    description: 'Closed-mouth hum — dark, chesty and lullaby-soft',
  },
  whisper: {
    f: [760, 1520, 2900],
    gains: [0.78, 0.42],
    sawMix: 0.055,
    body: 0.06,
    noiseIn: 2.3,
    airMul: 4.6,
    gain: 0.88,
    attackMul: 1.28,
    brightAdd: 0.05,
    vibMul: 0.22,
    whispered: true,
    label: 'Whisper',
    description: 'Breathy, almost unpitched whisper — noise shaped by the vowel formants',
  },
};

const DEFAULT_ART = ARTICULATIONS.ah!;

function renderVoicePad(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const breath = clamp01(ctx.p('breath', 0.29));
  const vibRate = clamp(ctx.p('vibratoRate', 4.8), 3.2, 7.5);
  const vibDepthCents = clamp(ctx.p('vibratoDepth', 16), 0, 50);
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.6) * 0.22 + art.brightAdd);
  const warmth = clamp01(ctx.p('warmth', 0.76));
  const glide = clamp01(ctx.p('glide', 0.4));

  const f0 = clamp(ctx.frequency, 60, 1500);
  const samples = ctx.samples;
  const gate = Math.max(0, ctx.gate);
  const outL = ctx.out.left;
  const outR = ctx.out.right;

  const velGain = (0.15 + 0.85 * Math.pow(vel, 1.2)) * art.gain * 0.9;
  const centerPan = clamp((ctx.note - 60) / 90, -0.22, 0.22) * 0.7;
  const [panL, panR] = panGains(centerPan);

  // Formant bank with soft, intimate Q values.
  const qScale = 1.0 - 0.12 * warmth;
  const bp1 = new Biquad(sr, 'bandpass', art.f[0], 5.6 * qScale);
  const bp2 = new Biquad(sr, 'bandpass', art.f[1], 7.0 * qScale);
  const bp3 = new Biquad(sr, 'bandpass', art.f[2], 8.6 * qScale);
  const bodyLp = new Biquad(
    sr,
    'lowpass',
    clamp(190 + warmth * 520 + f0 * 1.4, 180, 2400),
    0.78,
  );
  const g2 = art.gains[0] * (0.6 + 0.66 * brightness);
  const g3 = art.gains[1] * (0.2 + 1.65 * brightness);
  const gBody = art.body * (0.32 + 0.92 * warmth);

  // Envelope timing: slow swelling attack, exponential release.
  const att = 0.16 * art.attackMul * (1.15 - 0.25 * vel);
  const relTau = 0.21 * (0.9 + 0.15 * art.attackMul);
  // The slow volume growth takes a fixed 0.6 s (absolute time) instead of stretching
  // across the whole gate, so a held note sounds the same however long it is held.
  const grow = 0.6;
  let levelAtGate = 0;
  if (gate > 0) {
    levelAtGate = smoothstep(0, att, gate) * (0.86 + 0.14 * smoothstep(0, grow, gate));
  }

  // Pitch: portamento-style scoop from below + delayed, fragile vibrato.
  const glideAmt = glide * 0.036;
  const vibAmt = Math.pow(2, vibDepthCents / 1200) - 1;
  const hasVibrato = vibDepthCents > 0.05 && art.vibMul > 0.01;
  const vOnset = 0.3;
  const vFade = 0.5;
  const vPhase = ctx.rng.range(0, TAU);
  const baseInc = f0 / sr;

  // Noise sources: one mono stream for the formants, two for stereo air.
  const nzIn = new Noise('white', ctx.rng.fork());
  const nzL = new Noise('white', ctx.rng.fork());
  const nzR = new Noise('white', ctx.rng.fork());
  const noiseAmp = art.whispered ? art.noiseIn + breath * 1.3 : breath * art.noiseIn;
  const airLevel = breath * art.airMul * 0.06 * (0.55 + 0.45 * vel);
  const airF = clamp(2200 + brightness * 3800, 1500, 9500);
  const airL = new Biquad(sr, 'bandpass', airF, 0.55);
  const airR = new Biquad(sr, 'bandpass', airF * 1.09, 0.55);
  const airHpL = new Biquad(sr, 'highpass', 1100, 0.7);
  const airHpR = new Biquad(sr, 'highpass', 1100, 0.7);
  const airTremPhase = ctx.rng.range(0, TAU);

  let phase = ctx.rng.range(0, 1);
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    let e: number;
    if (t <= gate) {
      e = smoothstep(0, att, t) * (0.86 + 0.14 * smoothstep(0, grow, t));
    } else {
      e = levelAtGate * Math.exp(-(t - gate) / relTau);
      if (e < 1e-5) break;
    }

    // Pitch ratio: scoop up into the note, then gentle vibrato with tiny rate drift.
    let ratio = 1;
    if (glideAmt > 0) ratio -= glideAmt * Math.exp(-t / 0.1);
    if (hasVibrato) {
      const vEnv = smoothstep(vOnset, vOnset + vFade, t);
      const rateDrift = 1 + 0.03 * Math.sin(TAU * 0.37 * t + vPhase * 0.5);
      ratio *= 1 + vibAmt * art.vibMul * vEnv * Math.sin(TAU * vibRate * rateDrift * t + vPhase);
    }
    const inc = baseInc * ratio;
    phase += inc;
    if (phase >= 1) phase -= 1;

    const saw = oscSaw(phase, inc) * 0.8 * art.sawMix;
    const src = saw + nzIn.next() * noiseAmp;

    // Formant bank + chest body.
    const y =
      bp1.process(src) * 1.0 +
      bp2.process(src) * g2 +
      bp3.process(src) * g3 +
      bodyLp.process(saw) * gBody;

    // Stereo airy breath with a faint slow flutter.
    const airTrem = 1 + 0.12 * Math.sin(TAU * 0.83 * t + airTremPhase);
    const airLv = airLevel * e * airTrem;
    const al = airHpL.process(airL.process(nzL.next()));
    const ar = airHpR.process(airR.process(nzR.next()));

    const amp = y * e * velGain;
    outL[i] += amp * panL + al * airLv;
    outR[i] += amp * panR + ar * airLv;
  }

  // Final tail fade.
  const fadeN = Math.min(samples, Math.floor(0.25 * sr));
  for (let i = 0; i < fadeN; i++) {
    const g = 1 - i / fadeN;
    const idx = samples - fadeN + i;
    outL[idx] *= g;
    outR[idx] *= g;
  }
}

const demoHaunting: NoteEvent[] = [
  // A lonely D-minor melody with long tones at 70 bpm (4/4, 4 bars).
  { note: 'D4', at: 0, duration: 2, velocity: 0.62, articulation: 'oo' },
  { note: 'F4', at: 2, duration: 1.5, velocity: 0.68, articulation: 'ah' },
  { note: 'E4', at: 3.5, duration: 0.5, velocity: 0.56, articulation: 'ah' },
  { note: 'D4', at: 4, duration: 1.75, velocity: 0.64, articulation: 'oo' },
  { note: 'A3', at: 5.75, duration: 2, velocity: 0.6, articulation: 'ah' },
  { note: 'C4', at: 7.75, duration: 1, velocity: 0.64, articulation: 'ah' },
  { note: 'D4', at: 8.75, duration: 1.25, velocity: 0.7, articulation: 'ah' },
  { note: 'E4', at: 10, duration: 0.75, velocity: 0.62, articulation: 'ee' },
  { note: 'F4', at: 10.75, duration: 0.75, velocity: 0.66, articulation: 'ee' },
  { note: 'E4', at: 11.5, duration: 2.25, velocity: 0.6, articulation: 'oo' },
];

const demoWhispered: NoteEvent[] = [
  // Close hummed chords in C / Am / F / G with a whispered line drifting above (66 bpm, 4 bars).
  { note: 'G3', at: 0, duration: 3.7, velocity: 0.52, articulation: 'hum' },
  { note: 'C4', at: 0, duration: 3.7, velocity: 0.48, articulation: 'hum' },
  { note: 'E4', at: 0, duration: 3.7, velocity: 0.5, articulation: 'hum' },
  { note: 'D5', at: 1.5, duration: 1.6, velocity: 0.62, articulation: 'whisper', pan: 0.25 },
  { note: 'A3', at: 4, duration: 3.6, velocity: 0.5, articulation: 'hum' },
  { note: 'C4', at: 4, duration: 3.6, velocity: 0.46, articulation: 'oo' },
  { note: 'E4', at: 4, duration: 3.6, velocity: 0.48, articulation: 'hum' },
  { note: 'E5', at: 5.5, duration: 1.6, velocity: 0.58, articulation: 'whisper', pan: -0.25 },
  { note: 'F3', at: 8, duration: 3.6, velocity: 0.5, articulation: 'hum' },
  { note: 'A3', at: 8, duration: 3.6, velocity: 0.46, articulation: 'hum' },
  { note: 'C4', at: 8, duration: 3.6, velocity: 0.48, articulation: 'oo' },
  { note: 'G3', at: 12, duration: 3.8, velocity: 0.52, articulation: 'hum' },
  { note: 'B3', at: 12, duration: 3.8, velocity: 0.46, articulation: 'hum' },
  { note: 'D4', at: 12, duration: 3.8, velocity: 0.5, articulation: 'oo' },
];

export const voicePad = defineInstrument({
  id: 'voice-pad',
  name: 'Solo Voice Pad',
  family: 'voice',
  description:
    'An intimate, close-miked wordless solo voice — fragile, airy and warm, with a portamento-like scoop into each note, a soft swelling envelope and delicate delayed vibrato. Five articulations: ah, oo, ee, hum and whisper.',
  tags: ['vocal', 'solo', 'ambient', 'intimate', 'breathy', 'pad'],
  params: [
    {
      key: 'breath',
      label: 'Breath',
      min: 0,
      max: 1,
      default: 0.19,
      step: 0.01,
      description: 'Amount of airy breath noise woven into the formants and the stereo air layer',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3.2,
      max: 7.5,
      default: 4.8,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the voice\u2019s soft, late-onset vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 50,
      default: 28.5,
      step: 0.5,
      unit: 'cents',
      description: 'How far the pitch leans into each vibrato cycle (0 = perfectly straight solo voice)',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.09,
      step: 0.01,
      description: 'Upper-formant presence and air-noise colour — veiled (0) to clear and luminous (1)',
    },
    {
      key: 'warmth',
      label: 'Warmth',
      min: 0,
      max: 1,
      default: 0.51,
      step: 0.01,
      description: 'Chest resonance and mellow body — thin and airy (0) to full, close and warm (1)',
    },
    {
      key: 'glide',
      label: 'Pitch Glide',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Portamento-like scoop: how far below the note the voice starts before settling into pitch',
    },
  ],
  articulations: [
    { id: 'ah', label: ARTICULATIONS.ah!.label, description: ARTICULATIONS.ah!.description },
    { id: 'oo', label: ARTICULATIONS.oo!.label, description: ARTICULATIONS.oo!.description },
    { id: 'ee', label: ARTICULATIONS.ee!.label, description: ARTICULATIONS.ee!.description },
    { id: 'hum', label: ARTICULATIONS.hum!.label, description: ARTICULATIONS.hum!.description },
    { id: 'whisper', label: ARTICULATIONS.whisper!.label, description: ARTICULATIONS.whisper!.description },
  ],
  defaultArticulation: 'ah',
  tail: 2.2,
  gain: 0.9,
  demos: [
    { name: 'Haunting solo', bpm: 70, environment: 'ethereal', events: demoHaunting },
    { name: 'Whispered hum', bpm: 66, environment: 'chamber', events: demoWhispered },
  ],
  render: renderVoicePad,
});
