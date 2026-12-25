import {
  Noise,
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Recorder (baroque / English fingering).
 *
 * A nearly-pure cylindrical flute: a strong fundamental with a gentle wooden
 * body resonance, shaped breath noise that follows the air column, and the
 * characteristic "chiff" — a short band of noise plus a tiny pitch scoop at
 * the onset of every tongued note. Articulations change the tonguing (legato
 * slur, crisp staccato, flutter-tonguing) and the amount of delayed vibrato.
 */

interface RecorderArt {
  /** Multiplies the attack variable. */
  attackMul: number;
  /** Release time in seconds (exponential, ~-40 dB after this long). */
  release: number;
  /** Multiplies the onset chiff. */
  chiffMul: number;
  /** Multiplies the breath noise. */
  breathMul: number;
  /** Multiplies the vibrato depth variable. */
  vibMul: number;
  /** Seconds before the vibrato fades in. */
  vibDelay: number;
  /** Initial pitch scoop in semitones (falls onto the note). */
  scoop: number;
  /** Attack level overshoot (accent). */
  accent: number;
  /** Added to the brightness variable. */
  brightAdd: number;
  /** Added to the spectral tilt exponent (positive = darker). */
  darkAdd: number;
  /** Tongue-flutter amplitude modulation rate in Hz (0 = none). */
  flutter: number;
  /** Mild sustain droop time constant in seconds (0 = flat). */
  sustainTau: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, RecorderArt> = {
  natural: {
    attackMul: 1,
    release: 0.07,
    chiffMul: 1,
    breathMul: 1,
    vibMul: 0.45,
    vibDelay: 0.14,
    scoop: 0.22,
    accent: 0.14,
    brightAdd: 0,
    darkAdd: 0,
    flutter: 0,
    sustainTau: 0,
    gainMul: 1,
  },
  legato: {
    attackMul: 1.8,
    release: 0.085,
    chiffMul: 0.12,
    breathMul: 0.8,
    vibMul: 0.4,
    vibDelay: 0.09,
    scoop: 0,
    accent: 0,
    brightAdd: -0.05,
    darkAdd: 0.12,
    flutter: 0,
    sustainTau: 0,
    gainMul: 0.97,
  },
  staccato: {
    attackMul: 0.28,
    release: 0.034,
    chiffMul: 1.85,
    breathMul: 1.1,
    vibMul: 0,
    vibDelay: 9,
    scoop: 0.55,
    accent: 0.42,
    brightAdd: 0.08,
    darkAdd: -0.1,
    flutter: 0,
    sustainTau: 0.24,
    gainMul: 0.95,
  },
  vibrato: {
    attackMul: 0.9,
    release: 0.075,
    chiffMul: 0.8,
    breathMul: 0.9,
    vibMul: 1.55,
    vibDelay: 0.12,
    scoop: 0.18,
    accent: 0.1,
    brightAdd: 0,
    darkAdd: 0,
    flutter: 0,
    sustainTau: 0,
    gainMul: 1,
  },
  flutter: {
    attackMul: 0.65,
    release: 0.055,
    chiffMul: 1.2,
    breathMul: 1.9,
    vibMul: 0.12,
    vibDelay: 0.2,
    scoop: 0.3,
    accent: 0.2,
    brightAdd: 0.05,
    darkAdd: -0.04,
    flutter: 26,
    sustainTau: 0,
    gainMul: 0.96,
  },
};

const DEFAULT_ART: RecorderArt = ARTICULATIONS.natural!;

const DEFAULT_ARTICULATION = 'natural';

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Wooden tube resonance (barrel + labium window). */
function recorderBody(freq: number, wood: number): number {
  const shape =
    1 +
    gauss(freq, 950, 310, 1.05) +
    gauss(freq, 2300, 650, 0.75) +
    gauss(freq, 4200, 900, 0.3) -
    0.45;
  return 1 + wood * (shape - 1);
}

const CENTS = 0.0005776226504666211; // ln(2) / 1200

function renderRecorder(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 110, sr * 0.42);
  const n = ctx.samples;
  const gate = ctx.gate;

  const breath = clamp01(ctx.p('breath', 0.24));
  const chiff = clamp01(ctx.p('chiff', 0.34));
  const brightness = clamp01(ctx.p('brightness', 0.29) + 0.24 * (vel - 0.6) + art.brightAdd);
  const vibDepth = clamp(ctx.p('vibratoDepth', 20), 0, 60);
  const vibRate = clamp(ctx.p('vibratoRate', 5.2), 3, 8.5);
  const attackParam = clamp(ctx.p('attack', 0.02), 0.003, 0.1);
  const wood = clamp01(ctx.p('woodiness', 0.55));

  const attack = clamp(attackParam * art.attackMul, 0.002, 0.15);
  const releaseTau = Math.max(0.004, art.release / 4.5);
  const flRate = art.flutter;

  // ---- Envelope and pitch-increment tables -------------------------------
  const env = new Float32Array(n);
  const noiseEnv = new Float32Array(n);
  const inc = new Float32Array(n);
  const aAtGate = gate < attack ? gate / attack : 1;
  const sustain = (t: number): number =>
    art.sustainTau > 0 ? 0.7 + 0.3 * Math.exp(-Math.min(t, gate) / art.sustainTau) : 1;
  const sustainGate = sustain(gate);
  const accAtGate = 1 + art.accent * Math.exp(-gate / 0.035);
  const na = attack * 0.65;
  const naAtGate = gate < na ? gate / na : 1;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let tone: number;
    let air: number;
    if (t <= gate) {
      const a = t < attack ? t / attack : 1;
      tone = a * (1 + art.accent * Math.exp(-t / 0.035)) * sustain(t);
      air = (t < na ? t / na : 1) * (0.85 + 0.15 * Math.exp(-t / 0.08));
    } else {
      const dt = t - gate;
      tone = aAtGate * accAtGate * sustainGate * Math.exp(-dt / releaseTau);
      air = naAtGate * (0.85 + 0.15 * Math.exp(-gate / 0.08)) * Math.exp(-dt / (releaseTau * 0.8));
    }
    let cents = 0;
    if (vibDepth > 0 && art.vibMul > 0) {
      const ve = smoothstep(art.vibDelay, art.vibDelay + 0.26, t);
      cents += vibDepth * art.vibMul * ve * Math.sin(TAU * vibRate * t);
    }
    if (art.scoop > 0) cents -= art.scoop * 100 * Math.exp(-t / 0.022);
    if (flRate > 0) {
      const fl = 0.5 + 0.5 * Math.cos(TAU * flRate * t);
      const am = 0.16 + 0.84 * Math.pow(fl, 0.7);
      tone *= am;
      air *= 0.35 + 0.65 * am;
      cents += 6 * Math.sin(TAU * flRate * t + 1.1);
    }
    env[i] = tone;
    noiseEnv[i] = air;
    inc[i] = (f / sr) * Math.max(0.2, 1 + cents * CENTS);
  }

  // ---- Harmonic tone ------------------------------------------------------
  const nyq = sr * 0.45;
  const slope = clamp(2.45 - brightness * 1.35 + art.darkAdd, 0.9, 3.2);
  const freqs: number[] = [];
  const amps: number[] = [];
  let ampSum = 0;
  let maxAmp = 0;
  for (let k = 1; k <= 24; k++) {
    const fk = k * f;
    if (fk > nyq) break;
    const amp = recorderBody(fk, wood) / Math.pow(k, slope);
    freqs.push(fk);
    amps.push(amp);
    ampSum += amp;
    if (amp > maxAmp) maxAmp = amp;
  }
  if (amps.length > 0 && ampSum > 0) {
    const norm = 0.86 / ampSum;
    const tone = new Float32Array(n);
    for (let k = 0; k < amps.length; k++) {
      const amp = amps[k]!;
      if (amp < maxAmp * 0.0015) continue;
      const h = freqs[k]! / f;
      const gain = amp * norm;
      let phase = ctx.rng();
      for (let i = 0; i < n; i++) {
        tone[i]! += Math.sin(TAU * phase) * env[i]! * gain;
        phase += inc[i]! * h;
        if (phase >= 1) phase -= 1;
      }
    }
    const velGain = (0.16 + 0.84 * Math.pow(vel, 1.15)) * art.gainMul;
    ctx.mix(tone, { gain: velGain });
  }

  // ---- Breath noise + contact chiff ---------------------------------------
  const airBuf = new Float32Array(n);
  const pink = new Noise('pink', ctx.rng.fork());
  const white = new Noise('white', ctx.rng.fork());
  const fAir = clamp(f * 3.2, 1500, 5200);
  const fChiff = clamp(1700 + f * 1.9, 1700, 5600);
  const bpAir = new SVF(sr, 'bp');
  const bpChiff = new SVF(sr, 'bp');
  const airGain = breath * art.breathMul * (0.5 + 0.5 * vel) * 2.4;
  const chiffGain = chiff * art.chiffMul * (0.35 + 0.6 * vel) * 2.1;
  const chiffTau = 0.011 + attack * 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const dry = pink.next() * 0.55 + white.next() * 0.18;
    let v = bpAir.process(dry, fAir, 0.65) * 0.8;
    v *= noiseEnv[i]! * airGain;
    if (chiffGain > 0.0005) {
      const ce = t < 0.0025 ? t / 0.0025 : Math.exp(-(t - 0.0025) / chiffTau);
      v += bpChiff.process(white.next(), fChiff, 1.0) * ce * chiffGain;
    }
    airBuf[i] = v;
  }
  ctx.mix(airBuf, { gain: 1 });
}

const demoGavotte: NoteEvent[] = [
  { note: 'G5', at: 0, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'A5', at: 0.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'B5', at: 1, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'C6', at: 1.5, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'D6', at: 2, duration: 1, velocity: 0.86, articulation: 'natural' },
  { note: 'B5', at: 3.25, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'D6', at: 4, duration: 0.75, velocity: 0.82, articulation: 'vibrato' },
  { note: 'E6', at: 4.75, duration: 0.25, velocity: 0.62, articulation: 'staccato' },
  { note: 'D6', at: 5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'C6', at: 5.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'B5', at: 6, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G5', at: 6.5, duration: 1.5, velocity: 0.74, articulation: 'vibrato' },
  { note: 'F#5', at: 8, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'G5', at: 8.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'A5', at: 9, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'B5', at: 9.5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'C6', at: 10, duration: 1, velocity: 0.82, articulation: 'natural' },
  { note: 'E6', at: 12, duration: 0.75, velocity: 0.8, articulation: 'vibrato' },
  { note: 'C6', at: 12.75, duration: 0.25, velocity: 0.62, articulation: 'staccato' },
  { note: 'G5', at: 13.25, duration: 2.75, velocity: 0.76, articulation: 'vibrato' },
];

const demoReel: NoteEvent[] = [
  { note: 'C5', at: 0, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'D5', at: 0.5, duration: 0.25, velocity: 0.62, articulation: 'staccato' },
  { note: 'E5', at: 0.75, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'F5', at: 1.25, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'G5', at: 1.75, duration: 0.75, velocity: 0.8, articulation: 'natural' },
  { note: 'A5', at: 2.5, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'G5', at: 2.75, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'E5', at: 3.25, duration: 0.75, velocity: 0.74, articulation: 'vibrato' },
  { note: 'F5', at: 4, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G5', at: 4.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'A5', at: 5, duration: 0.5, velocity: 0.76, articulation: 'legato' },
  { note: 'B5', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'C6', at: 6, duration: 1.75, velocity: 0.84, articulation: 'flutter' },
  { note: 'A5', at: 8, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'B5', at: 8.5, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'C6', at: 8.75, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'A5', at: 9, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'G5', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'C5', at: 10.5, duration: 5.5, velocity: 0.78, articulation: 'vibrato' },
];

export const recorder = defineInstrument({
  id: 'recorder',
  name: 'Recorder',
  family: 'woodwinds',
  description:
    'A clean, woody baroque recorder: pure soft tone with breathing air noise and a crisp tongued chiff, from slurred legato and ornamental staccato to gentle delayed vibrato and flutter-tonguing.',
  tags: ['baroque', 'early-music', 'chamber', 'folk', 'school'],
  params: [
    {
      key: 'breath',
      label: 'Breath Noise',
      min: 0,
      max: 1,
      default: 0.04,
      step: 0.01,
      description: 'Amount of air noise around the tone',
    },
    {
      key: 'chiff',
      label: 'Chiff',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'Strength of the short noisy burst at the start of each tongued note',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Soft and hollow (0) to bright and reedy (1) upper harmonics',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 40,
      default: 20,
      step: 0.5,
      unit: 'cents',
      description: 'Pitch width of the breath vibrato',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 7,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'attack',
      label: 'Attack Time',
      min: 0.004,
      max: 0.08,
      default: 0.02,
      step: 0.002,
      unit: 's',
      description: 'How softly the tone speaks after tonguing',
    },
    {
      key: 'woodiness',
      label: 'Woodiness',
      min: 0,
      max: 1,
      default: 0.8,
      step: 0.01,
      description: 'Strength of the wooden tube resonances at 950 Hz, 2.3 kHz and 4.2 kHz',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Clear tongued tone with a soft chiff and a touch of vibrato' },
    { id: 'legato', label: 'Legato', description: 'Slurred, soft-edged notes without a chiff' },
    { id: 'staccato', label: 'Staccato', description: 'Crisp, short, strongly chiffed tonguing' },
    { id: 'vibrato', label: 'Vibrato', description: 'Delayed breath vibrato on a full, singing tone' },
    { id: 'flutter', label: 'Flutter', description: 'Flutter-tonguing: rapid pulsed tone with fluttering breath noise' },
  ],
  defaultArticulation: DEFAULT_ARTICULATION,
  tail: 1.2,
  gain: 1,
  demos: [
    { name: 'Baroque gavotte', bpm: 100, environment: 'chamber', events: demoGavotte },
    {
      name: 'School recorder reel',
      bpm: 112,
      environment: 'studio',
      events: demoReel,
    },
  ],
  render: renderRecorder,
});
