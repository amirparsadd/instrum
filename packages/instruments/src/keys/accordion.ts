import {
  TAU,
  Biquad,
  Noise,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscSaw,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Piano accordion.
 *
 * Free-reed tone: one (or three, for musette) detuned reed banks built from
 * band-limited saw + pulse oscillators, pushed through the accordion's nasal
 * formant peaks (≈ 1 kHz and 2.1 kHz). Bellows air noise, bellows vibrato and
 * the attack / swell shape follow the player's arm, and each register stop
 * swaps the reed bank: clarinet, musette, bassoon (16'), piccolo (4').
 */

interface AccArt {
  /** Scales the final low-pass (tone). */
  toneMul: number;
  /** Added to spectral brightness. */
  brightAdd: number;
  /** Scales the air/bellows noise. */
  airMul: number;
  /** Output trim. */
  reedGain: number;
  /** Attack time multiplier on the attack variable. */
  attackMul: number;
  /** Attack time offset in seconds. */
  attackAdd: number;
  /** Release time constant after key-up. */
  releaseTau: number;
  /** Slow bellows crescendo. */
  swell: boolean;
  /** Short bellows puff that dies quickly. */
  staccato: boolean;
  /** Scales the bellows vibrato. */
  tremMul: number;
}

const ARTICULATIONS: Record<string, AccArt> = {
  natural: {
    toneMul: 1,
    brightAdd: 0,
    airMul: 1,
    reedGain: 1.45,
    attackMul: 1,
    attackAdd: 0,
    releaseTau: 0.055,
    swell: false,
    staccato: false,
    tremMul: 1,
  },
  musette: {
    toneMul: 1.05,
    brightAdd: 0.04,
    airMul: 1,
    reedGain: 1.72,
    attackMul: 1,
    attackAdd: 0,
    releaseTau: 0.055,
    swell: false,
    staccato: false,
    tremMul: 0.65,
  },
  bassoon: {
    toneMul: 0.6,
    brightAdd: -0.14,
    airMul: 1.25,
    reedGain: 1.2,
    attackMul: 1.15,
    attackAdd: 0.015,
    releaseTau: 0.075,
    swell: false,
    staccato: false,
    tremMul: 0.8,
  },
  piccolo: {
    toneMul: 1.22,
    brightAdd: 0.12,
    airMul: 0.8,
    reedGain: 1.3,
    attackMul: 0.8,
    attackAdd: -0.008,
    releaseTau: 0.045,
    swell: false,
    staccato: false,
    tremMul: 0.6,
  },
  swell: {
    toneMul: 1.03,
    brightAdd: 0.04,
    airMul: 1.2,
    reedGain: 1.45,
    attackMul: 2.4,
    attackAdd: 0.16,
    releaseTau: 0.12,
    swell: true,
    staccato: false,
    tremMul: 0.9,
  },
  staccato: {
    toneMul: 1.08,
    brightAdd: 0.07,
    airMul: 1.35,
    reedGain: 1.6,
    attackMul: 0.5,
    attackAdd: -0.03,
    releaseTau: 0.03,
    swell: false,
    staccato: true,
    tremMul: 0.5,
  },
};

interface ReedVoice {
  inc: number;
  gain: number;
}

/** Reed bank for each register stop, in phase increments. */
function buildVoices(artId: string, detune: number, octave: number, f0: number, sr: number): ReedVoice[] {
  const voices: ReedVoice[] = [];
  const add = (mult: number, cents: number, gain: number): void => {
    const freq = f0 * mult * Math.pow(2, cents / 1200);
    if (gain > 0.004 && freq > 18 && freq < sr * 0.44) voices.push({ inc: freq / sr, gain });
  };
  if (artId === 'musette') {
    const c = 4 + 26 * detune;
    add(1, -c, 0.74);
    add(1, 0, 0.84);
    add(1, c, 0.74);
    if (octave > 0.01) add(2, 2.5, 0.45 * octave);
  } else if (artId === 'bassoon') {
    const c = 1.5 + 5 * detune;
    add(0.5, -c, 0.95);
    add(0.5, c, 0.95);
    add(1, 0, 0.26 + 0.25 * octave);
  } else if (artId === 'piccolo') {
    const c = 1.5 + 7 * detune;
    add(2, -c, 0.9);
    add(2, c, 0.9);
    add(1, 0, 0.16 + 0.25 * octave);
  } else {
    // Clarinet-register stops get a soft "celeste" second reed whose spread
    // and level grow with the musette detune variable.
    add(1, 0, 1);
    add(1, -(1.5 + 15 * detune), 0.06 + 0.5 * detune);
    if (octave > 0.01) add(2, 2, 1.0 * octave);
  }
  return voices;
}

function renderAccordion(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const artId = ctx.articulation in ARTICULATIONS ? ctx.articulation : 'natural';
  const art = ARTICULATIONS[artId]!;

  const detune = clamp01(ctx.p('detune', 0.45));
  const brightnessIn = clamp01(ctx.p('brightness', 0.55));
  const air = clamp01(ctx.p('air', 0.19));
  const attackParam = clamp(ctx.p('attack', 0.1), 0.008, 0.3);
  const tremolo = clamp01(ctx.p('tremolo', 0.15));
  const tone = clamp01(ctx.p('tone', 0.55));
  const octave = clamp01(ctx.p('octave', 0.2));

  const f0 = clamp(ctx.frequency, 30, sr * 0.2);
  const bright = clamp01(brightnessIn + (vel - 0.55) * 0.28 + art.brightAdd);
  const voices = buildVoices(artId, detune, octave, f0, sr);
  if (voices.length === 0) return;

  const attack = clamp(
    attackParam * art.attackMul + art.attackAdd,
    art.swell ? 0.2 : 0.006,
    art.swell ? 0.6 : 0.34,
  );
  const ring = art.staccato ? 0.55 : art.releaseTau * 6 + 0.08;
  const usable = Math.min(ctx.samples, Math.ceil((ctx.gate + ring) * sr));
  if (usable <= 0) return;

  // Raw free-reed source: detuned band-limited saw + pulse reed banks.
  const work = ctx.work;
  let sumGain = 0;
  for (let v = 0; v < voices.length; v++) sumGain += voices[v]!.gain;
  const srcScale = 0.5 / Math.max(1e-6, sumGain);
  const phases = new Float64Array(voices.length);
  for (let v = 0; v < voices.length; v++) phases[v] = ctx.rng.range(0, 1);

  for (let i = 0; i < usable; i++) {
    let s = 0;
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v]!;
      const ph = phases[v]!;
      s += voice.gain * (0.68 * oscSaw(ph, voice.inc) + 0.52 * oscPulse(ph, voice.inc, 0.34));
      let p = ph + voice.inc;
      if (p >= 1) p -= 1;
      phases[v] = p;
    }
    work[i] = s * srcScale;
  }

  // Free-reed formants and tone.
  const filters: Biquad[] = [
    new Biquad(sr, 'highpass', artId === 'bassoon' ? 62 : 125, 0.7),
    new Biquad(sr, 'peak', 430, 1.1, 2.6),
    new Biquad(sr, 'peak', 980, 1.5, 4.2 * (0.55 + 0.45 * bright)),
    new Biquad(sr, 'peak', 2150, 1.9, 5.2 * bright),
    new Biquad(sr, 'peak', 3350, 1.6, 0.8 + 3.2 * bright),
    new Biquad(
      sr,
      'lowpass',
      clamp(
        (900 + 5200 * Math.pow(tone, 1.35)) * art.toneMul + (vel - 0.5) * 1400 + (bright - 0.55) * 1800,
        650,
        9500,
      ),
      0.68,
    ),
  ];
  for (let i = 0; i < usable; i++) {
    let x = work[i]!;
    for (let k = 0; k < filters.length; k++) x = filters[k]!.process(x);
    work[i] = x;
  }

  // Bellows envelope, air noise and bellows vibrato.
  const riseCoef = 1 - Math.exp(-1 / ((attack / 2.6) * sr));
  const relMult = Math.exp(-1 / (art.releaseTau * sr));
  const gateSample = Math.min(usable, Math.floor(ctx.gate * sr));
  const stacDecay = Math.exp(-1 / ((0.08 + 0.05 * (1 - vel)) * sr));
  const swellLen = Math.max(0.2, ctx.gate * 0.92);
  const noise = new Noise('pink', ctx.rng.fork());
  const airBp = new Biquad(sr, 'bandpass', 1500 + 700 * bright, 0.85);
  const airLevel = air * art.airMul * 0.42;
  const lfoStart = ctx.rng.range(0, TAU);
  const lfoInc = (TAU * 5.4) / sr;
  const tremAmt = tremolo * art.tremMul * 0.42;
  const outGain = art.reedGain * (0.26 + 0.74 * Math.pow(vel, 1.15)) * 0.72;
  const fadeS = Math.min(Math.floor(0.05 * sr), Math.floor(usable / 4));
  const fadeStart = usable - fadeS;

  let aState = 0;
  let rState = 1;
  let sState = 1;
  for (let i = 0; i < usable; i++) {
    aState += (1 - aState) * riseCoef;
    if (i >= gateSample) rState *= relMult;
    if (art.staccato) sState *= stacDecay;
    let env = aState * rState * sState;
    if (art.swell) {
      const u = clamp01((i / sr - 0.015) / swellLen);
      env *= 0.3 + 0.7 * smoothstep(0, 1, u);
    }
    const trem = 1 - tremAmt * (0.5 + 0.5 * Math.sin(lfoStart + lfoInc * i));
    const airSig = airBp.process(noise.next()) * airLevel;
    let fade = 1;
    if (i >= fadeStart) fade = (usable - 1 - i) / (fadeS + 1);
    work[i] = (work[i]! + airSig) * env * trem * outGain * fade;
  }

  ctx.mix(work, { gain: 1, length: usable });
}

const demoMusette: NoteEvent[] = [
  // 4-bar French musette waltz in C: oom-pah-pah with bass stops and musette chords.
  // Bar 1 — C (clarinet register)
  { note: 'C3', at: 0, duration: 0.9, velocity: 0.74, articulation: 'natural' },
  { note: 'E4', at: 1, duration: 0.55, velocity: 0.6, articulation: 'natural' },
  { note: 'G4', at: 1, duration: 0.55, velocity: 0.66, articulation: 'natural' },
  { note: 'G4', at: 2, duration: 0.55, velocity: 0.58, articulation: 'natural' },
  { note: 'C5', at: 2, duration: 0.55, velocity: 0.7, articulation: 'natural' },
  // Bar 2 — F (bassoon bass, musette chords)
  { note: 'F2', at: 3, duration: 0.9, velocity: 0.76, articulation: 'bassoon' },
  { note: 'F4', at: 4, duration: 0.55, velocity: 0.6, articulation: 'musette' },
  { note: 'A4', at: 4, duration: 0.55, velocity: 0.64, articulation: 'musette' },
  { note: 'A4', at: 5, duration: 0.55, velocity: 0.58, articulation: 'musette' },
  { note: 'C5', at: 5, duration: 0.55, velocity: 0.7, articulation: 'musette' },
  // Bar 3 — G (bassoon bass, musette chords)
  { note: 'G2', at: 6, duration: 0.9, velocity: 0.76, articulation: 'bassoon' },
  { note: 'D4', at: 7, duration: 0.55, velocity: 0.6, articulation: 'musette' },
  { note: 'G4', at: 7, duration: 0.55, velocity: 0.66, articulation: 'musette' },
  { note: 'G4', at: 8, duration: 0.55, velocity: 0.58, articulation: 'musette' },
  { note: 'B4', at: 8, duration: 0.55, velocity: 0.7, articulation: 'musette' },
  // Bar 4 — C (bellows swell on the bass, staccato final chord)
  { note: 'C3', at: 9, duration: 0.9, velocity: 0.82, articulation: 'swell' },
  { note: 'E4', at: 10, duration: 0.55, velocity: 0.6, articulation: 'musette' },
  { note: 'G4', at: 10, duration: 0.55, velocity: 0.66, articulation: 'musette' },
  { note: 'G4', at: 11, duration: 0.7, velocity: 0.64, articulation: 'staccato' },
  { note: 'C5', at: 11, duration: 0.7, velocity: 0.76, articulation: 'piccolo' },
];

export const accordion = defineInstrument({
  id: 'accordion',
  name: 'Accordion',
  family: 'keys',
  description:
    'A lively French accordion with free-reed formants, bellows air and a singing musette. Three detuned reed banks shimmer on the musette stop, while bassoon and piccolo registers shift the whole instrument an octave down or up.',
  tags: ['folk', 'french', 'musette', 'reeds', 'polka', 'waltz'],
  params: [
    {
      key: 'detune',
      label: 'Musette Detune',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Detuning of the outer musette reeds in cents — dry (0) to wide, shimmering (1)',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.7,
      step: 0.01,
      description: 'Reed formant emphasis and high-harmonic presence',
    },
    {
      key: 'air',
      label: 'Bellows Air',
      min: 0,
      max: 1,
      default: 0.04,
      step: 0.01,
      description: 'Breathy air noise from the bellows and reed valves',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0.01,
      max: 0.25,
      default: 0.1,
      step: 0.005,
      unit: 's',
      description: 'How quickly the bellows bring the reeds up to pitch and level',
    },
    {
      key: 'tremolo',
      label: 'Bellows Vibrato',
      min: 0,
      max: 1,
      default: 0.15,
      step: 0.01,
      description: 'Gentle bellows-driven amplitude vibrato',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Overall low-pass voicing — warm and covered (0) to open and reedy (1)',
    },
    {
      key: 'octave',
      label: '4′ Reed Blend',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'Blend of a high 4-foot reed into the registers for extra sparkle',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Clarinet Register', description: 'Single middle reed: round, clear clarinet-like accordion voice' },
    { id: 'musette', label: 'Musette', description: 'Three detuned reeds beating together in a rich French musette shimmer' },
    { id: 'bassoon', label: 'Bassoon / Bass', description: 'Low 16-foot reed register: dark, broad and one octave below the written note' },
    { id: 'piccolo', label: 'Piccolo', description: 'High 4-foot reed register: thin, bright and one octave above the written note' },
    { id: 'swell', label: 'Bellows Swell', description: 'Slow bellows crescendo that swells from a whisper to full tone' },
    { id: 'staccato', label: 'Staccato', description: 'Short, snappy bellows puff with an immediate release' },
  ],
  defaultArticulation: 'natural',
  tail: 1.5,
  gain: 0.93,
  demos: [{ name: 'Musette waltz in C', bpm: 138, environment: 'room', events: demoMusette }],
  render: renderAccordion,
});
