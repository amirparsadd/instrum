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
 * Vocoder.
 *
 * A robot-choir vocoder: a stack of detuned saw "carriers" (one per side of a
 * wide stereo field) is fed through a three-band formant filter bank whose
 * vowel centres morph continuously from one vowel to another at a syllable
 * rate — the classic talking-machine effect. Band-passed noise adds voiced /
 * sibilant "s" bursts locked to the syllable cycle, and a tanh drive stage
 * adds circuit grit. Five articulations: robot, talk, bright, bass-robot and
 * choir.
 */

type VowelName = 'ah' | 'oh' | 'oo' | 'ee' | 'eh' | 'uh' | 'mm';

const VOWEL_F: Record<VowelName, [number, number, number]> = {
  ah: [800, 1150, 2900],
  oh: [500, 850, 2600],
  oo: [350, 700, 2700],
  ee: [300, 2300, 3000],
  eh: [550, 1800, 2600],
  uh: [640, 1200, 2400],
  mm: [250, 600, 2500],
};

interface VocArt {
  a: VowelName;
  b: VowelName;
  rateMul: number;
  /** Carrier stack octave shift (-1 = bass-robot). */
  octave: number;
  /** Detuned saws per stereo channel. */
  voices: number;
  detuneMul: number;
  brightAdd: number;
  sibMul: number;
  driveAdd: number;
  fShift: number;
  /** Depth of the syllable amplitude pulse. */
  pulse: number;
  attack: number;
  release: number;
  gain: number;
  /** Stereo spread of the detuned stacks (cents) and overall pan width. */
  width: number;
  noiseMix: number;
  sibBurst: number;
  /** Extra gain on the F2 / F3 formant bands. */
  g2Mul?: number;
  g3Mul?: number;
  label: string;
  description: string;
}

const ARTICULATIONS: Record<string, VocArt> = {
  robot: {
    a: 'ah',
    b: 'oh',
    rateMul: 1,
    octave: 0,
    voices: 2,
    detuneMul: 0.55,
    brightAdd: 0.05,
    sibMul: 1,
    driveAdd: 0,
    fShift: 1,
    pulse: 0.24,
    attack: 0.012,
    release: 0.1,
    gain: 1,
    width: 0.2,
    noiseMix: 0.25,
    sibBurst: 1,
    label: 'Robot',
    description: 'Classic monotone vocoder robot: buzzy carrier cycling "ah–oh–ah" with a steady syllable pulse',
  },
  talk: {
    a: 'oo',
    b: 'ah',
    rateMul: 1.38,
    octave: 0,
    voices: 1,
    detuneMul: 0.3,
    brightAdd: 0,
    sibMul: 1.5,
    driveAdd: 0.05,
    fShift: 1,
    pulse: 0.32,
    attack: 0.008,
    release: 0.08,
    gain: 0.98,
    width: 0.12,
    noiseMix: 0.35,
    sibBurst: 1.15,
    label: 'Talk',
    description: 'Fast single-voice chatter: "oo–ah" babble with strong sibilant "s" bursts',
  },
  bright: {
    a: 'ee',
    b: 'ah',
    rateMul: 1.15,
    octave: 0,
    voices: 2,
    detuneMul: 0.45,
    brightAdd: 0.3,
    sibMul: 1.15,
    driveAdd: 0.02,
    fShift: 1.12,
    g2Mul: 1.5,
    g3Mul: 1.85,
    pulse: 0.18,
    attack: 0.008,
    release: 0.09,
    gain: 0.9,
    width: 0.3,
    noiseMix: 0.2,
    sibBurst: 0.9,
    label: 'Bright',
    description: 'Glassy, nasal "ee–ah" vocoder with an open, brilliant carrier',
  },
  'bass-robot': {
    a: 'oo',
    b: 'oh',
    rateMul: 0.72,
    octave: -1,
    voices: 2,
    detuneMul: 0.5,
    brightAdd: -0.22,
    sibMul: 0.45,
    driveAdd: 0.15,
    fShift: 0.84,
    pulse: 0.2,
    attack: 0.014,
    release: 0.12,
    gain: 1,
    width: 0.12,
    noiseMix: 0.2,
    sibBurst: 0.5,
    label: 'Bass Robot',
    description: 'One octave lower with darker, shifted formants — a growling sub-robot bass voice',
  },
  choir: {
    a: 'ah',
    b: 'oh',
    rateMul: 0.45,
    octave: 0,
    voices: 3,
    detuneMul: 1.25,
    brightAdd: 0.1,
    sibMul: 0.35,
    driveAdd: 0,
    fShift: 1,
    pulse: 0.06,
    g2Mul: 1.12,
    g3Mul: 1.15,
    attack: 0.03,
    release: 0.16,
    gain: 0.95,
    width: 0.85,
    noiseMix: 0.2,
    sibBurst: 0.25,
    label: 'Robot Choir',
    description: 'Slow, wide "aah–oh" blends from three detuned carriers per side — a synthetic choir pad',
  },
};

const DEFAULT_ART = ARTICULATIONS.robot!;

function renderVocoder(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const carrier = clamp01(ctx.p('carrier', 0.55) + (vel - 0.6) * 0.25 + art.brightAdd);
  const sibilance = clamp01(ctx.p('sibilance', 0.19));
  const detune = clamp01(ctx.p('detune', 0.24));
  const formantShift = clamp(ctx.p('formant', 1), 0.7, 1.4) * art.fShift;
  const drive = clamp01(ctx.p('drive', 0.51) + (vel - 0.6) * 0.15 + art.driveAdd);
  const rate = clamp(ctx.p('rate', 3.2), 1.5, 6) * art.rateMul;
  const talkRate = clamp(rate, 0.7, 9);

  const f0 = clamp(ctx.frequency, 45, 1500) * Math.pow(2, art.octave);
  const samples = ctx.samples;
  const gate = Math.max(0, ctx.gate);

  const att = art.attack * (1.25 - 0.35 * vel);
  const relTau = art.release / 4.5;
  const active = Math.min(samples, Math.max(1, Math.floor((gate + relTau * 8 + 0.06) * sr)));
  const levelAtGate = smoothstep(0, att, gate);

  const velGain = (0.15 + 0.85 * Math.pow(vel, 1.2)) * art.gain * 0.92;
  const centerPan = clamp((ctx.note - 60) / 110, -0.18, 0.18) * art.width;
  const [panL, panR] = panGains(centerPan);

  const vowelA = VOWEL_F[art.a];
  const vowelB = VOWEL_F[art.b];
  const qs = [7.2, 8.6, 9.6];
  const fShiftBase = clamp(formantShift, 0.6, 1.6);

  // Two detuned carrier stacks (left / right) that share phase and per-voice
  // jitter; the stereo offset grows with the width setting so narrow settings
  // stay mono-compatible while wide settings drift apart and chorus.
  const offsets = art.voices === 1 ? [0] : art.voices === 2 ? [-1, 1] : [-1.05, 0, 1.05];
  const stackGain = 1 / Math.sqrt(Math.max(1, offsets.length) * 0.85);
  const voiceSpreadCents = (0.3 + 0.7 * detune) * 13 * art.detuneMul;
  const stereoCents = (0.4 + detune * 5.2) * art.width * (0.6 + 0.4 * art.width);
  const baseCents: number[] = [];
  const startPhases: number[] = [];
  for (let k = 0; k < offsets.length; k++) {
    baseCents.push(
      offsets[k] * voiceSpreadCents + ctx.rng.range(-2.2, 2.2) * (0.3 + 0.7 * detune),
    );
    startPhases.push(ctx.rng.range(0, 1));
  }
  const baseRatios: number[][] = [0, 1].map((ch) =>
    baseCents.map((cents) => Math.pow(2, (cents + (ch === 0 ? -stereoCents : stereoCents)) / 1200)),
  );
  const phases: number[][] = [startPhases.slice(), startPhases.slice()];

  const lpCut = clamp(300 + Math.pow(carrier, 2.1) * 12500, 280, 12000);
  const carrierLp = [new Biquad(sr, 'lowpass', lpCut, 0.75), new Biquad(sr, 'lowpass', lpCut, 0.75)];
  const banks: Biquad[][] = [0, 1].map(() => [
    new Biquad(sr, 'bandpass', vowelA[0] * fShiftBase, qs[0]),
    new Biquad(sr, 'bandpass', vowelA[1] * fShiftBase, qs[1]),
    new Biquad(sr, 'bandpass', vowelA[2] * fShiftBase, qs[2]),
  ]);
  const g2 = (0.58 + 0.25 * carrier) * (art.g2Mul ?? 1);
  const g3 = (0.26 + 0.3 * carrier) * (art.g3Mul ?? 1);
  const srcNoiseAmp = art.noiseMix * 0.9;

  const nzIn = new Noise('white', ctx.rng.fork());
  const nzSib = [new Noise('white', ctx.rng.fork()), new Noise('white', ctx.rng.fork())];
  const sibF = clamp(4300 + carrier * 2300, 3000, 8500);
  const sibBp = [
    new Biquad(sr, 'bandpass', sibF, 1.15),
    new Biquad(sr, 'bandpass', sibF * 1.08, 1.15),
  ];
  const sibHp = [new Biquad(sr, 'highpass', 2800, 0.7), new Biquad(sr, 'highpass', 2800, 0.7)];
  const sibAmp = sibilance * art.sibMul * 0.66 * (0.45 + 0.55 * vel);

  const outL = ctx.out.left;
  const outR = ctx.out.right;
  const driveD = 0.85 + drive * 3.6;
  const driveComp = 1 + drive * 1.9;
  const morphPhase = ctx.rng.range(0, TAU);

  let b0 = banks[0]!;
  let b1 = banks[1]!;

  for (let i = 0; i < active; i++) {
    const t = i / sr;

    // Control-rate vowel morph (every 32 samples).
    if ((i & 31) === 0) {
      const cyc = TAU * talkRate * t;
      const morph = 0.5 - 0.5 * Math.cos(cyc);
      const wander = 1 + 0.032 * Math.sin(cyc * 0.5 + 0.7 + morphPhase);
      for (let k = 0; k < 3; k++) {
        const fk = (vowelA[k] + (vowelB[k] - vowelA[k]) * morph) * fShiftBase * wander;
        const fc = clamp(fk, 80, Math.min(9000, sr * 0.42));
        b0[k]!.set('bandpass', fc, qs[k]!);
        b1[k]!.set('bandpass', fc, qs[k]!);
      }
    }

    // Envelope + syllable amplitude pulse.
    let e: number;
    if (t <= gate) e = smoothstep(0, att, t);
    else e = levelAtGate * Math.exp(-(t - gate) / relTau);
    const cyc = TAU * talkRate * t;
    const pulseMod = 1 - art.pulse * (0.5 - 0.5 * Math.cos(cyc));

    const inNoise = nzIn.next() * srcNoiseAmp;
    let yl = 0;
    let yr = 0;
    for (let ch = 0; ch < 2; ch++) {
      const ratios = baseRatios[ch]!;
      const ph = phases[ch]!;
      let sum = 0;
      for (let k = 0; k < offsets.length; k++) {
        const inc = (f0 / sr) * ratios[k]!;
        let p = ph[k]! + inc;
        if (p >= 1) p -= 1;
        ph[k] = p;
        sum += oscSaw(p, inc);
      }
      sum *= stackGain;
      const src = carrierLp[ch]!.process(sum + inNoise);
      const bank = banks[ch]!;
      const y =
        bank[0]!.process(src) +
        bank[1]!.process(src) * g2 +
        bank[2]!.process(src) * g3;
      const shaped = (Math.tanh(y * driveD) / driveD) * driveComp;

      // Sibilant noise burst locked to the syllable cycle.
      let sib = 0;
      if (sibAmp > 0.0005) {
        const s = Math.sin(cyc + 0.55);
        if (s > 0) {
          const burst = Math.pow(s, 3) * art.sibBurst;
          sib = sibHp[ch]!.process(sibBp[ch]!.process(nzSib[ch]!.next())) * burst * sibAmp;
        }
      }
      const total = (shaped * 0.72 + sib) * e * pulseMod * velGain;
      if (ch === 0) yl = total;
      else yr = total;
    }
    outL[i] = yl * panL;
    outR[i] = yr * panR;
  }

  // Clean release tail fade.
  const fadeN = Math.min(active, Math.floor(0.02 * sr));
  for (let i = 0; i < fadeN; i++) {
    const g = 1 - i / fadeN;
    const idx = active - fadeN + i;
    outL[idx] *= g;
    outR[idx] *= g;
  }
}

const demoGroove: NoteEvent[] = [
  // Four-bar electro-vocoder groove in E minor at 100 bpm: bass-robot roots under a chatty robot line.
  { note: 'E2', at: 0, duration: 2, velocity: 0.82, articulation: 'bass-robot' },
  { note: 'G3', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'robot' },
  { note: 'B3', at: 1.5, duration: 0.5, velocity: 0.7, articulation: 'talk' },
  { note: 'E4', at: 2.5, duration: 0.6, velocity: 0.74, articulation: 'bright' },
  { note: 'A2', at: 4, duration: 2, velocity: 0.8, articulation: 'bass-robot' },
  { note: 'C4', at: 4.5, duration: 0.5, velocity: 0.66, articulation: 'robot' },
  { note: 'E4', at: 5.5, duration: 0.5, velocity: 0.7, articulation: 'talk' },
  { note: 'A3', at: 6.5, duration: 0.6, velocity: 0.72, articulation: 'bright' },
  { note: 'D2', at: 8, duration: 2, velocity: 0.82, articulation: 'bass-robot' },
  { note: 'F#3', at: 8.5, duration: 0.5, velocity: 0.68, articulation: 'robot' },
  { note: 'A3', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'talk' },
  { note: 'D4', at: 10.5, duration: 0.6, velocity: 0.74, articulation: 'bright' },
  { note: 'B2', at: 12, duration: 2, velocity: 0.82, articulation: 'bass-robot' },
  { note: 'D4', at: 12.5, duration: 0.5, velocity: 0.68, articulation: 'robot' },
  { note: 'F#4', at: 13.5, duration: 0.5, velocity: 0.7, articulation: 'talk' },
  { note: 'B3', at: 14.5, duration: 1.2, velocity: 0.76, articulation: 'choir' },
];

const demoChoirStabs: NoteEvent[] = [
  // Wide robot-choir stabs on Em / C / D / Bm at 96 bpm, with syncopated robot answers.
  { note: 'E3', at: 0, duration: 1.6, velocity: 0.76, articulation: 'choir', params: { detune: 0.7, sibilance: 0.2 } },
  { note: 'G3', at: 0, duration: 1.6, velocity: 0.7, articulation: 'choir', params: { detune: 0.7, sibilance: 0.2 } },
  { note: 'B3', at: 0, duration: 1.6, velocity: 0.72, articulation: 'choir', params: { detune: 0.7, sibilance: 0.2 } },
  { note: 'E3', at: 2, duration: 0.4, velocity: 0.72, articulation: 'robot' },
  { note: 'C3', at: 4, duration: 1.6, velocity: 0.76, articulation: 'choir' },
  { note: 'E3', at: 4, duration: 1.6, velocity: 0.7, articulation: 'choir' },
  { note: 'G3', at: 4, duration: 1.6, velocity: 0.72, articulation: 'choir' },
  { note: 'G3', at: 6, duration: 0.4, velocity: 0.72, articulation: 'bright' },
  { note: 'D3', at: 8, duration: 1.6, velocity: 0.78, articulation: 'choir' },
  { note: 'F#3', at: 8, duration: 1.6, velocity: 0.7, articulation: 'choir' },
  { note: 'A3', at: 8, duration: 1.6, velocity: 0.72, articulation: 'choir' },
  { note: 'F#3', at: 10, duration: 0.4, velocity: 0.72, articulation: 'talk' },
  { note: 'B2', at: 12, duration: 1.8, velocity: 0.8, articulation: 'bass-robot' },
  { note: 'B3', at: 12.2, duration: 1.8, velocity: 0.72, articulation: 'choir' },
];

export const vocoder = defineInstrument({
  id: 'vocoder',
  name: 'Vocoder',
  family: 'voice',
  description:
    'A classic robot-choir vocoder: bright detuned saw carriers are sculpted by a talking three-band formant bank that morphs between vowels at a syllable rate, with sibilant noise bursts and a driven output stage. Five voices: robot, talk, bright, bass-robot and choir.',
  tags: ['vocal', 'electronic', 'robot', 'synth', 'retro', 'funk'],
  params: [
    {
      key: 'carrier',
      label: 'Carrier Brightness',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Tone of the synthetic saw carrier — dark and buzzy (0) to bright and cutting (1)',
    },
    {
      key: 'sibilance',
      label: 'Sibilance',
      min: 0,
      max: 1,
      default: 0.03,
      step: 0.01,
      description: 'Amount of high-passed "s" and "t" noise bursts locked to each syllable',
    },
    {
      key: 'detune',
      label: 'Ensemble Detune',
      min: 0,
      max: 1,
      default: 0.75,
      step: 0.01,
      description: 'Detuning between the parallel carrier saws and between left and right — tight robot (0) to thick, wide ensemble (1)',
    },
    {
      key: 'formant',
      label: 'Vowel Shift',
      min: 0.7,
      max: 1.4,
      default: 0.8,
      step: 0.01,
      description: 'Scales all formant frequencies: smaller, child-like robot (0.7) to huge, dark vocoder (1.4)',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Saturation of the vocoder output — clean and glassy (0) to overdriven and gritty (1)',
    },
    {
      key: 'rate',
      label: 'Talk Rate',
      min: 1.5,
      max: 6,
      default: 3.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Syllable rate of the vowel morphing and sibilant bursts (scaled by each articulation)',
    },
  ],
  articulations: [
    { id: 'robot', label: ARTICULATIONS.robot!.label, description: ARTICULATIONS.robot!.description },
    { id: 'talk', label: ARTICULATIONS.talk!.label, description: ARTICULATIONS.talk!.description },
    { id: 'bright', label: ARTICULATIONS.bright!.label, description: ARTICULATIONS.bright!.description },
    { id: 'bass-robot', label: ARTICULATIONS['bass-robot']!.label, description: ARTICULATIONS['bass-robot']!.description },
    { id: 'choir', label: ARTICULATIONS.choir!.label, description: ARTICULATIONS.choir!.description },
  ],
  defaultArticulation: 'robot',
  tail: 2,
  gain: 0.9,
  demos: [
    { name: 'Robot groove', bpm: 100, environment: 'studio', events: demoGroove },
    { name: 'Robot choir stabs', bpm: 96, environment: 'plate', events: demoChoirStabs },
  ],
  render: renderVocoder,
});
