import {
  Noise,
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSaw,
  softClip,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Theremin.
 *
 * An eerie, singing heterodyne theremin: a sine body enriched with odd and
 * even harmonics derived from a single phase (Chebyshev-style), shaped by two
 * vocal body formants and a gentle low-pass, with slow portamento scoops,
 * wide delayed vibrato and breathy band-passed noise. Articulations cover the
 * natural singing voice, long glide, wide expressive vibrato, a chopped
 * staccato bow and a buzzy reed-like timbre.
 */

interface ThereminArt {
  attack: number;
  /** Amplitude curve exponent during the attack. */
  shape: number;
  sustain: number;
  /** Post-attack decay toward sustain (0 = none). */
  decayTau: number;
  release: number;
  /** Multiplier on vibratoDepth (cents). */
  vibMul: number;
  vibDelay: number;
  vibRamp: number;
  /** Portamento from this many semitones below (0 = use scoop). */
  glideSemis: number;
  scoopSemis: number;
  scoopMul: number;
  timbreMul: number;
  timbreAdd: number;
  /** Mix of band-limited saw for a buzzy reed tone. */
  buzz: number;
  breathMul: number;
  formantShift: number;
  formantMix: number;
  tremolo: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, ThereminArt> = {
  natural: {
    attack: 0.14,
    shape: 1.15,
    sustain: 1,
    decayTau: 0,
    release: 0.22,
    vibMul: 1,
    vibDelay: 0.28,
    vibRamp: 0.3,
    glideSemis: 0,
    scoopSemis: 1.4,
    scoopMul: 0.6,
    timbreMul: 1,
    timbreAdd: 0,
    buzz: 0,
    breathMul: 1,
    formantShift: 1,
    formantMix: 1,
    tremolo: 0.05,
    gainMul: 1,
  },
  glide: {
    attack: 0.1,
    shape: 1.05,
    sustain: 1,
    decayTau: 0,
    release: 0.26,
    vibMul: 0.85,
    vibDelay: 0.46,
    vibRamp: 0.32,
    glideSemis: 7,
    scoopSemis: 0,
    scoopMul: 0,
    timbreMul: 1,
    timbreAdd: 0,
    buzz: 0,
    breathMul: 0.95,
    formantShift: 1,
    formantMix: 1,
    tremolo: 0.04,
    gainMul: 1,
  },
  'wide-vibrato': {
    attack: 0.12,
    shape: 1.1,
    sustain: 1,
    decayTau: 0,
    release: 0.3,
    vibMul: 2.3,
    vibDelay: 0.06,
    vibRamp: 0.12,
    glideSemis: 0,
    scoopSemis: 1.4,
    scoopMul: 0.6,
    timbreMul: 1.05,
    timbreAdd: 0.02,
    buzz: 0,
    breathMul: 1,
    formantShift: 1,
    formantMix: 1,
    tremolo: 0.11,
    gainMul: 0.98,
  },
  staccato: {
    attack: 0.012,
    shape: 1,
    sustain: 0.52,
    decayTau: 0.085,
    release: 0.07,
    vibMul: 0.25,
    vibDelay: 0.45,
    vibRamp: 0.25,
    glideSemis: 0,
    scoopSemis: 1.4,
    scoopMul: 0.3,
    timbreMul: 0.95,
    timbreAdd: 0,
    buzz: 0,
    breathMul: 0.75,
    formantShift: 1,
    formantMix: 0.9,
    tremolo: 0,
    gainMul: 1.04,
  },
  reed: {
    attack: 0.05,
    shape: 1,
    sustain: 0.95,
    decayTau: 0.45,
    release: 0.2,
    vibMul: 0.7,
    vibDelay: 0.3,
    vibRamp: 0.28,
    glideSemis: 0,
    scoopSemis: 1.4,
    scoopMul: 0.5,
    timbreMul: 1.55,
    timbreAdd: 0.32,
    buzz: 0.4,
    breathMul: 0.5,
    formantShift: 1.55,
    formantMix: 1.18,
    tremolo: 0.08,
    gainMul: 0.86,
  },
};

const BLOCK = 16;
const BLOCK_MASK = BLOCK - 1;

function renderTheremin(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.natural;

  const vibratoRate = clamp(ctx.p('vibratoRate', 5.4), 3, 8);
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 22), 0, 100);
  const portamento = clamp(ctx.p('portamento', 0.22), 0, 0.8);
  const timbreParam = clamp01(ctx.p('timbre', 0.24));
  const breath = clamp01(ctx.p('breath', 0.14));
  const body = clamp01(ctx.p('body', 0.29));

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const f0 = clamp(ctx.frequency, 28, Math.min(sr * 0.2, 4200));
  const maxCut = sr * 0.44;

  // ---- Timbre ----
  const tEff = clamp01(timbreParam * art.timbreMul + art.timbreAdd + (vel - 0.5) * 0.25);

  // ---- Envelope ----
  const attack = Math.max(0.004, art.attack);
  const shape = art.shape;
  const sus = art.sustain;
  const decayTau = art.decayTau;
  const relTau = Math.max(0.01, art.release / 4.5);
  const gateAtt = gateSec < attack ? Math.pow(Math.max(0, gateSec) / attack, shape) : 1;
  const gateLevel =
    gateSec < attack
      ? gateAtt
      : decayTau > 0
        ? sus + (1 - sus) * Math.exp(-(gateSec - attack) / decayTau)
        : 1;
  const ampAt = (t: number): number => {
    if (t <= gateSec) {
      if (t < attack) return Math.pow(t / attack, shape);
      if (decayTau > 0) return sus + (1 - sus) * Math.exp(-(t - attack) / decayTau);
      return 1;
    }
    return gateLevel * Math.exp(-(t - gateSec) / relTau);
  };

  // ---- Pitch gestures: portamento / scoop and delayed vibrato ----
  const isGlide = art.glideSemis > 0;
  const scoopSemis = isGlide ? art.glideSemis : art.scoopSemis;
  const scoopSec = isGlide ? Math.max(0.001, portamento * 1.5) : portamento * 0.3 * art.scoopMul;
  const scoopTau = Math.max(0.0004, scoopSec * 0.35);
  const startRatio = Math.pow(2, -scoopSemis / 12);
  const vibCents = vibratoDepth * art.vibMul;
  const vibOn = vibCents > 0.15;
  const vibDelay = art.vibDelay;
  const vibRamp = Math.max(0.02, art.vibRamp);
  const vibDelta = vibCents * 0.000578;

  // ---- Filters ----
  const lpCut = clamp(3400 + tEff * 4200 + vel * 600, 1200, maxCut);
  const lp = new SVF(sr, 'lp');
  // Vocal-tract style body formants track the pitch halfway between fixed and
  // harmonic-relative positions, so the vowel colour stays consistent per note.
  const formTrack = Math.pow(f0 / 440, 0.6) * art.formantShift;
  const f1 = clamp(680 * formTrack, 150, maxCut * 0.78);
  const f2 = clamp(1310 * formTrack, 300, maxCut * 0.82);
  const f3 = clamp(2650 * formTrack, 600, maxCut * 0.86);
  const bp1 = new SVF(sr, 'bp');
  const bp2 = new SVF(sr, 'bp');
  const bp3 = new SVF(sr, 'bp');
  const bq1 = 2.7;
  const bq2 = 3.5;
  const bq3 = 4.2;
  lp.process(0, lpCut, 0.72);
  bp1.process(0, f1, bq1);
  bp2.process(0, f2, bq2);
  bp3.process(0, f3, bq3);
  const bodyAmt = body * art.formantMix;
  const bodyDry = 1 - 0.85 * Math.min(1, bodyAmt);

  // ---- Breath noise (two decorrelated band-passed pink streams) ----
  const breathAmt = breath * art.breathMul;
  const noiseGain = breathAmt * (0.45 + 0.55 * vel) * 1.15;
  const noiseL = new Noise('pink', ctx.rng.fork());
  const noiseR = new Noise('pink', ctx.rng.fork());
  const nbpL = new SVF(sr, 'bp');
  const nbpR = new SVF(sr, 'bp');
  const nCutL = clamp(2400 + tEff * 2200, 900, maxCut * 0.8);
  const nCutR = clamp(nCutL * 1.32, 900, maxCut * 0.8);
  nbpL.process(0, nCutL, 1.35);
  nbpR.process(0, nCutR, 1.5);

  // ---- Output ----
  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.2)) * art.gainMul;
  const L = ctx.out.left;
  const R = ctx.out.right;
  const useSaw = art.buzz > 0.001;
  const sawGain = art.buzz * (0.55 + 0.45 * tEff);
  const coreGain = 0.5;

  let phase = ctx.rng.range(0, 1);
  let last = samples;
  let amp0 = 0;
  let ampSpan = 0;

  for (let i = 0; i < samples; i++) {
    const inBlock = i & BLOCK_MASK;
    if (inBlock === 0) {
      const t0 = i / sr;
      const t1 = Math.min(samples, i + BLOCK) / sr;
      const a0 = ampAt(t0);
      const a1 = ampAt(t1);
      if (t0 > gateSec && a1 < 2e-4) {
        last = i;
        break;
      }
      amp0 = a0;
      ampSpan = a1 - a0;
    }

    const t = i / sr;
    const amp = amp0 + ampSpan * (inBlock / BLOCK);

    // Pitch: portamento / scoop, then delayed vibrato.
    let ratio = 1;
    if (scoopSemis > 0) ratio = startRatio + (1 - startRatio) * (1 - Math.exp(-t / scoopTau));
    let vib = 0;
    if (vibOn) {
      const ve = clamp01((t - vibDelay) / vibRamp);
      const ease = ve * ve * (3 - 2 * ve);
      vib = vibDelta * ease * Math.sin(TAU * vibratoRate * t);
      ratio *= 1 + vib;
    }
    const inc = (f0 * ratio) / sr;

    // Voice source: sine body + harmonic colour derived from the same phase.
    const ang = TAU * phase;
    const s = Math.sin(ang);
    const c = Math.cos(ang);
    const s2 = s * s;
    const s3 = s * (3 - 4 * s2);
    const s5 = s * (5 - s2 * (20 - 16 * s2));
    const s7 = s * (7 - s2 * (56 - s2 * (112 - 64 * s2)));
    const harm = 0.16 * (2 * s * c) + 0.44 * s3 + 0.12 * s5 + 0.06 * s7;
    let x = s + tEff * harm;
    if (useSaw) x += oscSaw(phase, inc) * sawGain;

    phase += inc;
    if (phase >= 1) phase -= 1;
    else if (phase < 0) phase += 1;

    // Round off the source before the formant bank so its resonance stays clean.
    x = softClip(x * 0.85) * 1.12;

    // Parallel vocal body formants (constant cutoffs, so the SVFs stay cached).
    const w1 = bp1.process(x) / bq1;
    const w2 = bp2.process(x) / bq2;
    const w3 = bp3.process(x) / bq3;
    const wet = (w1 * 1.5 + w2 * 1.25 + w3 * 0.6) * 1.15;
    let y = x * bodyDry + wet * bodyAmt;

    // Gentle top-end smoothing so the harmonics sing rather than buzz.
    y = lp.process(y);
    y = softClip(y * 0.7) * 1.1;

    // Breath / air noise, decorrelated left and right.
    let aL = 0;
    let aR = 0;
    if (noiseGain > 0.0005) {
      const nl = nbpL.process(noiseL.next());
      const nr = nbpR.process(noiseR.next());
      aL = nl * noiseGain;
      aR = nr * noiseGain;
    }

    // Subtle tremolo tied to the vibrato envelope.
    const trem = 1 + art.tremolo * (vibOn ? Math.min(1, Math.abs(vib) / Math.max(0.0001, vibDelta)) : 0) * Math.sin(TAU * vibratoRate * t + 0.9);
    const g = coreGain * amp * velGain * trem;
    L[i] = y * g + aL * amp * velGain * coreGain + aR * 0.22 * amp * velGain;
    R[i] = y * g + aR * amp * velGain * coreGain + aL * 0.22 * amp * velGain;
  }

  const fadeN = Math.min(last, Math.floor(0.02 * sr));
  for (let j = 0; j < fadeN; j++) {
    const k = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= k;
    R[idx] *= k;
  }
}

const demoTheme: NoteEvent[] = [
  // A minor: singing opening phrase
  { note: 'A4', at: 0, duration: 1.25, velocity: 0.72, articulation: 'natural' },
  { note: 'B4', at: 1.25, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'C5', at: 1.75, duration: 0.75, velocity: 0.74, articulation: 'natural' },
  { note: 'E5', at: 2.5, duration: 1.5, velocity: 0.8, articulation: 'glide', params: { portamento: 0.3 } },
  // Wide vibrato answer
  { note: 'D5', at: 4, duration: 0.75, velocity: 0.78, articulation: 'wide-vibrato' },
  { note: 'C5', at: 4.75, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'B4', at: 5.25, duration: 0.5, velocity: 0.66, articulation: 'natural' },
  { note: 'A4', at: 5.75, duration: 1.75, velocity: 0.8, articulation: 'wide-vibrato', params: { vibratoDepth: 34 } },
  // Glide and a spooky leading tone
  { note: 'E5', at: 8, duration: 1, velocity: 0.82, articulation: 'glide', params: { portamento: 0.36 } },
  { note: 'D5', at: 9, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'C5', at: 9.5, duration: 0.5, velocity: 0.68, articulation: 'natural' },
  { note: 'B4', at: 10, duration: 0.75, velocity: 0.72, articulation: 'glide' },
  { note: 'G#4', at: 10.75, duration: 1.25, velocity: 0.76, articulation: 'wide-vibrato' },
  // Resolve with choppy staccato notes
  { note: 'A4', at: 12, duration: 1.5, velocity: 0.78, articulation: 'natural' },
  { note: 'E4', at: 13.5, duration: 0.25, velocity: 0.68, articulation: 'staccato' },
  { note: 'A4', at: 14, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'E5', at: 14.5, duration: 1.75, velocity: 0.84, articulation: 'glide', params: { portamento: 0.34 } },
];

const demoSpook: NoteEvent[] = [
  // E minor: buzzing reed call with staccato answers
  { note: 'E4', at: 0, duration: 0.5, velocity: 0.8, articulation: 'reed' },
  { note: 'G4', at: 0.5, duration: 0.5, velocity: 0.74, articulation: 'reed' },
  { note: 'B4', at: 1, duration: 0.75, velocity: 0.8, articulation: 'reed' },
  { note: 'A4', at: 1.75, duration: 0.25, velocity: 0.72, articulation: 'staccato' },
  { note: 'G4', at: 2, duration: 0.5, velocity: 0.72, articulation: 'staccato' },
  { note: 'F#4', at: 2.5, duration: 1.5, velocity: 0.8, articulation: 'glide', params: { portamento: 0.28 } },
  { note: 'E4', at: 4, duration: 0.5, velocity: 0.8, articulation: 'reed' },
  { note: 'B4', at: 5, duration: 0.5, velocity: 0.78, articulation: 'reed' },
  { note: 'D5', at: 5.5, duration: 0.75, velocity: 0.82, articulation: 'wide-vibrato' },
  { note: 'B4', at: 6.25, duration: 0.25, velocity: 0.7, articulation: 'staccato' },
  { note: 'A4', at: 6.5, duration: 1.5, velocity: 0.78, articulation: 'glide' },
  { note: 'A4', at: 8, duration: 0.5, velocity: 0.74, articulation: 'reed' },
  { note: 'B4', at: 8.5, duration: 0.5, velocity: 0.76, articulation: 'reed' },
  { note: 'E5', at: 9, duration: 1.5, velocity: 0.84, articulation: 'wide-vibrato', params: { vibratoDepth: 38 } },
  { note: 'D5', at: 10.5, duration: 1.25, velocity: 0.78, articulation: 'reed' },
  { note: 'E5', at: 12, duration: 0.75, velocity: 0.82, articulation: 'glide', params: { portamento: 0.4 } },
  { note: 'B4', at: 12.75, duration: 0.25, velocity: 0.7, articulation: 'staccato' },
  { note: 'E4', at: 13, duration: 0.5, velocity: 0.76, articulation: 'reed' },
  { note: 'G4', at: 13.5, duration: 0.5, velocity: 0.74, articulation: 'staccato' },
  { note: 'E5', at: 14.5, duration: 1.5, velocity: 0.86, articulation: 'wide-vibrato' },
];

export const theremin = defineInstrument({
  id: 'theremin',
  name: 'Theremin',
  family: 'electronic',
  description:
    'An eerie, singing heterodyne theremin: a warm sine core enriched with harmonics and shaped by vocal body formants, with slow pitch scoops and portamento, wide delayed vibrato and breathy air. From natural singing voice and long glides to wide vibrato, chopped staccato and a buzzy reed tone.',
  tags: ['theremin', 'electronic', 'sci-fi', 'spooky', 'vibrato', 'expressive'],
  params: [
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3,
      max: 8,
      default: 5.4,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the hand-wavering vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 100,
      default: 34,
      step: 1,
      unit: 'cents',
      description: 'Pitch width of the vibrato — subtle wobble to dramatic operatic wavering (amplified in Wide Vibrato)',
    },
    {
      key: 'portamento',
      label: 'Portamento',
      min: 0,
      max: 0.8,
      default: 0.22,
      step: 0.01,
      unit: 's',
      description: 'Pitch-glide time: the long slide of the Glide articulation and the quick onset scoop of other techniques',
    },
    {
      key: 'timbre',
      label: 'Timbre',
      min: 0,
      max: 1,
      default: 0.36,
      step: 0.01,
      description: 'Brightness and harmonic richness — from a pure whistle to a reedy, vocal harmonic tone',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.01,
      step: 0.01,
      description: 'Amount of breathy band-passed air noise around the voice',
    },
    {
      key: 'body',
      label: 'Body Formant',
      min: 0,
      max: 1,
      default: 0.8,
      step: 0.01,
      description: 'Mix of the three vocal formant resonances that give the theremin its singing body — from raw whistle (0) to open vowel (1)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Singing voice-like theremin with a gentle attack, pitch scoop and delayed vibrato' },
    { id: 'glide', label: 'Glide', description: 'Long, slow portamento sliding up from a fifth below into the note' },
    { id: 'wide-vibrato', label: 'Wide Vibrato', description: 'Deep, immediate expressive vibrato with a touch of tremolo — classic sci-fi wail' },
    { id: 'staccato', label: 'Staccato', description: 'Short, chopped bow-like note with a quick swell and fast cutoff' },
    { id: 'reed', label: 'Reed', description: 'Brighter, buzzier timbre with added odd harmonics, saw edge and higher formants' },
  ],
  defaultArticulation: 'natural',
  tail: 2.2,
  gain: 0.92,
  demos: [
    { name: 'Sci-fi theremin theme', bpm: 84, environment: 'ethereal', events: demoTheme },
    { name: 'Reed and staccato spook', bpm: 104, environment: 'cave', events: demoSpook },
  ],
  render: renderTheremin,
});
