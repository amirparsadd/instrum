import {
  Biquad,
  DelayLine,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Pipe organ.
 *
 * Each articulation is a different pipe rank built as an additive harmonic
 * bank (principal, stopped flute, reed with formant peaks, high mixture
 * breaks, and a hollow gedackt), plus an optional 16' bass extension. Pipes
 * "speak" with a rounded one-pole rise, a band-passed chiff burst and
 * continuous wind/air noise, the pipes are spread across the stereo stage, and
 * the whole organ can be coloured by a tremulant (amplitude + Doppler vibrato).
 */

interface OrganArt {
  /** Extra speech time in seconds (bigger pipes speak slower). */
  speech: number;
  /** Release time constant in seconds after key-up. */
  releaseTau: number;
  /** Scales the chiff variable. */
  chiffMul: number;
  /** Scales the air/wind variable. */
  airMul: number;
  /** Scales the 16' sub variable. */
  subMul: number;
  /** Scales the brightness cutoff. */
  cutoffMul: number;
  /** Rank output trim. */
  gain: number;
}

const ARTICULATIONS: Record<string, OrganArt> = {
  principal: { speech: 0.028, releaseTau: 0.034, chiffMul: 1, airMul: 1, subMul: 0.95, cutoffMul: 1, gain: 0.8 },
  flute: { speech: 0.05, releaseTau: 0.04, chiffMul: 0.75, airMul: 1.6, subMul: 0.85, cutoffMul: 0.8, gain: 0.46 },
  reed: { speech: 0.02, releaseTau: 0.03, chiffMul: 1.25, airMul: 0.85, subMul: 0.8, cutoffMul: 1.15, gain: 1.02 },
  mixture: { speech: 0.032, releaseTau: 0.03, chiffMul: 1.45, airMul: 1, subMul: 0.55, cutoffMul: 1.25, gain: 0.82 },
  gedackt: { speech: 0.075, releaseTau: 0.046, chiffMul: 0.55, airMul: 1.9, subMul: 1.1, cutoffMul: 0.62, gain: 0.48 },
};

function gauss(x: number, center: number, width: number): number {
  const d = (x - center) / width;
  return Math.exp(-d * d);
}

interface PartialSpec {
  freq: number;
  amp: number;
}

/** Build the normalized partial list for one pipe rank, including the 16' sub rank. */
function buildPartials(
  rank: string,
  f0: number,
  cutoff: number,
  subAmount: number,
  nyquist: number,
): PartialSpec[] {
  const raw: PartialSpec[] = [];
  const cut = (freq: number) => Math.exp(-freq / Math.max(500, cutoff));
  const push = (freq: number, amp: number) => {
    if (freq > 22 && freq < nyquist && amp > 1e-5) raw.push({ freq, amp });
  };
  const addMainAndSub = (freq: number, amp: number) => {
    push(freq, amp);
    if (subAmount > 0.001 && freq * 0.5 > 22 && freq * 0.5 < nyquist) {
      push(freq * 0.5, amp * subAmount * 0.95 * Math.exp(-(freq * 0.5) / 700));
    }
  };

  if (rank === 'principal') {
    for (let k = 1; k <= 20; k++) {
      const freq = k * f0;
      if (freq >= nyquist) break;
      let a = Math.pow(k, -1.04);
      if (k === 2) a *= 1.45;
      if (k === 4) a *= 1.3;
      if (k === 6) a *= 1.15;
      addMainAndSub(freq, a * cut(freq));
    }
  } else if (rank === 'flute') {
    const amps = [1, 0.3, 0.1, 0.04, 0.018, 0.008];
    for (let k = 1; k <= amps.length; k++) {
      const freq = k * f0;
      if (freq >= nyquist) break;
      addMainAndSub(freq, amps[k - 1]! * cut(freq));
    }
  } else if (rank === 'reed') {
    for (let k = 1; k <= 22; k++) {
      const freq = k * f0;
      if (freq >= nyquist) break;
      const formant =
        0.2 + 1.05 * gauss(freq, 520, 180) + 0.85 * gauss(freq, 1320, 380) + 0.62 * gauss(freq, 2550, 680);
      const a = formant * Math.pow(k, -0.4) * cut(freq);
      addMainAndSub(freq, a);
    }
  } else if (rank === 'mixture') {
    const ranks = [3, 4, 6, 8];
    const amps = [0.52, 0.42, 0.36, 0.28];
    for (let r = 0; r < ranks.length; r++) {
      for (let h = 1; h <= 2; h++) {
        const freq = f0 * ranks[r]! * h;
        if (freq >= nyquist) break;
        const a = amps[r]! * (h === 1 ? 1 : 0.38) * cut(freq);
        push(freq, a);
        if (h === 1 && subAmount > 0.001) {
          push(freq * 0.5, a * subAmount * 0.8 * Math.exp(-(freq * 0.5) / 700));
        }
      }
    }
  } else {
    // gedackt: stopped pipe with dominant odd harmonics and a gentle 2nd.
    const harmonics = [
      [1, 1],
      [2, 0.075],
      [3, 0.3],
      [4, 0.025],
      [5, 0.12],
      [6, 0.012],
      [7, 0.055],
      [8, 0.008],
      [9, 0.028],
      [11, 0.012],
    ] as const;
    for (const [k, a] of harmonics) {
      const freq = k * f0;
      if (freq >= nyquist) break;
      addMainAndSub(freq, a * cut(freq));
    }
  }

  let sum = 0;
  for (let i = 0; i < raw.length; i++) sum += raw[i]!.amp;
  if (sum <= 0) return [];
  const out: PartialSpec[] = [];
  for (let i = 0; i < raw.length; i++) {
    const a = raw[i]!.amp / sum;
    if (a > 0.0012) out.push({ freq: raw[i]!.freq, amp: a });
  }
  return out;
}

function renderPipeOrgan(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const artId = ctx.articulation in ARTICULATIONS ? ctx.articulation : 'principal';
  const art = ARTICULATIONS[artId]!;

  const brightness = clamp01(ctx.p('brightness', 0.55));
  const chiff = clamp01(ctx.p('chiff', 0.4));
  const air = clamp01(ctx.p('air', 0.3));
  const sub = clamp01(ctx.p('sub', 0.3));
  const tremRate = clamp(ctx.p('tremulantRate', 5.2), 1, 10);
  const tremNorm = clamp01(clamp01(ctx.p('tremulantDepth', 0.22) / 0.8));

  const f0 = clamp(ctx.frequency, 16.35, sr * 0.3);
  const nyquist = sr * 0.45;
  const pitchFactor = clamp(Math.pow(330 / f0, 0.15), 0.72, 1.55);
  const subPitch = clamp((74 - ctx.note) / 26, 0.35, 1);
  const subAmount = sub * art.subMul * subPitch;

  const cutoff = clamp(
    (700 + 8200 * Math.pow(brightness, 1.35) * (0.68 + 0.5 * vel)) * art.cutoffMul,
    480,
    17000,
  );
  const partials = buildPartials(artId, f0, cutoff, subAmount, nyquist);
  if (partials.length === 0) return;

  const releaseTau = art.releaseTau * clamp((330 / f0) ** 0.2, 0.75, 1.5);
  const usable = Math.min(ctx.samples, Math.ceil((ctx.gate + releaseTau * 7 + 0.06) * sr));
  if (usable <= 0) return;

  // Additive harmonic bank accumulated with a rotation recurrence per partial.
  // Each pipe gets its own place on the stereo stage so the rank sounds wide.
  const left = ctx.out.left;
  const right = ctx.out.right;
  const rightBank = new Float32Array(usable);
  const leftBank = ctx.work;
  for (let p = 0; p < partials.length; p++) {
    const part = partials[p]!;
    const w = (TAU * part.freq) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const ph = ctx.rng.range(0, TAU);
    let s = Math.sin(ph);
    let c = Math.cos(ph);
    const amp = part.amp;
    // Low partials stay near the centre; upper pipes fan out across the stage.
    const spread = 0.22 + 0.38 * clamp01(Math.log2(part.freq / (f0 * 0.9)) / 3.2);
    const pan = ctx.rng.range(-1, 1) * spread;
    const theta = ((pan + 1) * Math.PI) / 4;
    const gl = amp * Math.cos(theta) * Math.SQRT2 * 0.78;
    const gr = amp * Math.sin(theta) * Math.SQRT2 * 0.78;
    for (let i = 0; i < usable; i++) {
      leftBank[i]! += gl * s;
      rightBank[i]! += gr * s;
      const ns = s * cw + c * sw;
      c = c * cw - s * sw;
      s = ns;
    }
  }

  // Speech envelope: pipes start with a rounded rise and speak slower in the bass.
  const attack = (0.018 + 0.05 * (1 - vel) + art.speech) * pitchFactor;
  const riseCoef = 1 - Math.exp(-1 / ((attack / 2.4) * sr));
  const riseDecay = Math.exp(-1 / (0.012 * sr));
  const chiffDecay = Math.exp(-1 / ((0.045 + 0.04 * f0 / (f0 + 250)) * sr));
  const relMult = Math.exp(-1 / (releaseTau * sr));
  const gateSample = Math.min(usable, Math.floor(ctx.gate * sr));

  const chiffFreq = clamp(2.2 * f0, 650, 4200);
  const chiffL = new Biquad(sr, 'bandpass', chiffFreq, 1.35);
  const chiffR = new Biquad(sr, 'bandpass', chiffFreq * 1.06, 1.35);
  const airCenter = clamp(760 + 900 * (1 - brightness), 350, 2200);
  const airHpL = new Biquad(sr, 'highpass', 220, 0.7);
  const airHpR = new Biquad(sr, 'highpass', 220, 0.7);
  const airBpL = new Biquad(sr, 'bandpass', airCenter, 0.7);
  const airBpR = new Biquad(sr, 'bandpass', airCenter * 1.12, 0.7);
  const noiseL = new Noise('white', ctx.rng.fork());
  const noiseR = new Noise('white', ctx.rng.fork());
  const airNoiseL = new Noise('pink', ctx.rng.fork());
  const airNoiseR = new Noise('pink', ctx.rng.fork());

  const chiffLevel = chiff * art.chiffMul * 3.3;
  const airLevel = air * art.airMul * 0.3;
  const velGain = 0.24 + 0.76 * Math.pow(vel, 1.12);
  const outGain = art.gain * velGain;
  const lfoStart = ctx.rng.range(0, TAU);
  const lfoInc = (TAU * tremRate) / sr;
  const tremAmt = tremNorm * 0.5;
  const vibDepthSec = 0.00095 * tremNorm;
  const delayL = new DelayLine(0.02, sr);
  const delayR = new DelayLine(0.02, sr);
  const fadeS = Math.min(Math.floor(0.07 * sr), Math.floor(usable / 4));
  const fadeStart = usable - fadeS;

  let aState = 0;
  let rState = 1;
  let cRise = 1;
  let cDecay = 1;
  for (let i = 0; i < usable; i++) {
    aState += (1 - aState) * riseCoef;
    if (i >= gateSample) rState *= relMult;
    cRise *= riseDecay;
    cDecay *= chiffDecay;

    const cEnv = (1 - cRise) * cDecay;
    const chL = chiffL.process(noiseL.next()) * cEnv * chiffLevel;
    const chR = chiffR.process(noiseR.next()) * cEnv * chiffLevel;
    let sL = leftBank[i]! + chL;
    let sR = rightBank[i]! + chR;
    if (airLevel > 0.0005) {
      sL += airHpL.process(airBpL.process(airNoiseL.next())) * airLevel;
      sR += airHpR.process(airBpR.process(airNoiseR.next())) * airLevel;
    }

    const ph = lfoStart + lfoInc * i;
    const trem = 1 - tremAmt * (0.5 + 0.5 * Math.sin(ph));
    let fade = 1;
    if (i >= fadeStart) fade = (usable - 1 - i) / (fadeS + 1);
    const env = aState * rState * trem * outGain * fade;
    sL *= env;
    sR *= env;

    // Tremulant Doppler vibrato through a tiny modulated delay line.
    if (tremNorm > 0.001) {
      const d = 1 + (0.0022 + vibDepthSec * Math.sin(ph - 0.7)) * sr;
      left[i] = delayL.tick(sL, d);
      right[i] = delayR.tick(sR, d);
    } else {
      left[i] = sL;
      right[i] = sR;
    }
  }
}

const demoFanfare: NoteEvent[] = [
  // 4 bars in C major: C | F | G | C — pedal bass plus layered ranks.
  // Bar 1 — C (principal chorus with gedackt, mixture on top)
  { note: 'C2', at: 0, duration: 3.8, velocity: 0.82, articulation: 'principal' },
  { note: 'C3', at: 0, duration: 3.8, velocity: 0.64, articulation: 'gedackt' },
  { note: 'G3', at: 0, duration: 3.8, velocity: 0.66, articulation: 'principal' },
  { note: 'E4', at: 0, duration: 3.8, velocity: 0.68, articulation: 'mixture' },
  // Bar 2 — F (flute and reed colours)
  { note: 'F2', at: 4, duration: 3.8, velocity: 0.82, articulation: 'principal' },
  { note: 'F3', at: 4, duration: 3.8, velocity: 0.64, articulation: 'gedackt' },
  { note: 'C4', at: 4, duration: 3.8, velocity: 0.66, articulation: 'flute' },
  { note: 'A4', at: 4, duration: 3.8, velocity: 0.72, articulation: 'reed' },
  // Bar 3 — G (full swell with a bright reed melody)
  { note: 'G2', at: 8, duration: 3.8, velocity: 0.84, articulation: 'principal' },
  { note: 'G3', at: 8, duration: 3.8, velocity: 0.64, articulation: 'flute' },
  { note: 'D4', at: 8, duration: 3.8, velocity: 0.68, articulation: 'principal' },
  { note: 'B4', at: 8, duration: 3.8, velocity: 0.74, articulation: 'reed' },
  { note: 'D5', at: 8, duration: 3.8, velocity: 0.7, articulation: 'mixture' },
  // Bar 4 — C final chord (tutti)
  { note: 'C2', at: 12, duration: 3.9, velocity: 0.88, articulation: 'principal' },
  { note: 'C3', at: 12, duration: 3.9, velocity: 0.68, articulation: 'gedackt' },
  { note: 'G3', at: 12, duration: 3.9, velocity: 0.7, articulation: 'principal' },
  { note: 'C4', at: 12, duration: 3.9, velocity: 0.72, articulation: 'flute' },
  { note: 'E4', at: 12, duration: 3.9, velocity: 0.74, articulation: 'principal' },
  { note: 'G4', at: 12, duration: 3.9, velocity: 0.76, articulation: 'principal' },
  { note: 'C5', at: 12, duration: 3.9, velocity: 0.82, articulation: 'mixture' },
];

export const pipeOrgan = defineInstrument({
  id: 'pipe-organ',
  name: 'Pipe Organ',
  family: 'keys',
  description:
    'A grand cathedral pipe organ with five registrations: principals, stopped flutes, fiery reeds, high mixture breaks and hollow gedackts. Pipes speak with wind chiff and air noise, a 16-foot bass rank and a gentle tremulant.',
  tags: ['organ', 'acoustic', 'classical', 'cathedral', 'sustained', 'sacred'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.66,
      step: 0.01,
      description: 'Overall spectral cut-off of the pipe ranks — dark and covered (0) to brilliant (1)',
    },
    {
      key: 'chiff',
      label: 'Chiff',
      min: 0,
      max: 1,
      default: 0.26,
      step: 0.01,
      description: 'Breathy pipe-speech "chiff" burst at the start of each note',
    },
    {
      key: 'air',
      label: 'Wind / Air',
      min: 0,
      max: 1,
      default: 0.11,
      step: 0.01,
      description: 'Continuous wind noise rushing through the pipes',
    },
    {
      key: 'sub',
      label: '16′ Sub Bass',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Amount of 16-foot sub-octave bass rank under the pipes',
    },
    {
      key: 'tremulantRate',
      label: 'Tremulant Rate',
      min: 2.5,
      max: 8,
      default: 5.2,
      step: 0.1,
      unit: 'Hz',
      description: 'Speed of the organ tremulant',
    },
    {
      key: 'tremulantDepth',
      label: 'Tremulant Depth',
      min: 0,
      max: 0.8,
      default: 0.22,
      step: 0.01,
      description: 'Depth of the tremulant wobble; 0 is steady wind',
    },
  ],
  articulations: [
    { id: 'principal', label: 'Principal 8′', description: 'Classic full-bodied diapason chorus with vocal attack' },
    { id: 'flute', label: 'Flute 8′', description: 'Hollow, round flute with plenty of breathy wind' },
    { id: 'reed', label: 'Reed / Trompette', description: 'Bright buzzing reed stop with strong formants and snappy speech' },
    { id: 'mixture', label: 'Mixture IV', description: 'High compound ranks (2⅔′, 2′, 1⅗′, 1′) adding brilliant crown' },
    { id: 'gedackt', label: 'Gedackt 8′', description: 'Stopped wooden pipe: dark, hollow odd harmonics with slow speech' },
  ],
  defaultArticulation: 'principal',
  tail: 1.6,
  gain: 0.96,
  demos: [{ name: 'Cathedral fanfare', bpm: 72, environment: 'cathedral', events: demoFanfare }],
  render: renderPipeOrgan,
});
