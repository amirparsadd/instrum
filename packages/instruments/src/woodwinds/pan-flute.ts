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
 * Andean pan flute (zampoña / antara).
 *
 * Each tube is a stopped pipe, so the harmonic series is dominated by odd
 * partials (1, 3, 5, 7…) inside a warm bamboo-cavity resonance. What makes the
 * pan flute is the air: a large, slowly speaking breath noise that surrounds
 * the tone, a chuffy onset, and a wide breath vibrato that pitches and pulses
 * the airstream together.
 */

interface PanFluteArt {
  attackMul: number;
  release: number;
  chiffMul: number;
  breathMul: number;
  vibMul: number;
  vibDelay: number;
  /** How much the vibrato also swells/pulses the level (0..1). */
  vibAM: number;
  brightAdd: number;
  darkAdd: number;
  accent: number;
  /** Sustain droop tau (0 = flat). */
  sustainTau: number;
  /** Slow swell-in of level even after attack (0 = none). */
  swell: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, PanFluteArt> = {
  natural: {
    attackMul: 1,
    release: 0.14,
    chiffMul: 1,
    breathMul: 1,
    vibMul: 0.55,
    vibDelay: 0.16,
    vibAM: 0.12,
    brightAdd: 0,
    darkAdd: 0,
    accent: 0.08,
    sustainTau: 0,
    swell: 0,
    gainMul: 1,
  },
  soft: {
    attackMul: 2.1,
    release: 0.18,
    chiffMul: 0.25,
    breathMul: 1.45,
    vibMul: 0.6,
    vibDelay: 0.24,
    vibAM: 0.16,
    brightAdd: -0.14,
    darkAdd: 0.32,
    accent: 0,
    sustainTau: 0,
    swell: 0.22,
    gainMul: 0.86,
  },
  staccato: {
    attackMul: 0.13,
    release: 0.05,
    chiffMul: 1.7,
    breathMul: 1.15,
    vibMul: 0,
    vibDelay: 9,
    vibAM: 0,
    brightAdd: 0.08,
    darkAdd: -0.08,
    accent: 0.4,
    sustainTau: 0.13,
    swell: 0,
    gainMul: 1.0,
  },
  vibrato: {
    attackMul: 0.8,
    release: 0.15,
    chiffMul: 0.8,
    breathMul: 1.05,
    vibMul: 1.65,
    vibDelay: 0.2,
    vibAM: 0.32,
    brightAdd: 0,
    darkAdd: 0,
    accent: 0.08,
    sustainTau: 0,
    swell: 0.08,
    gainMul: 1,
  },
  bright: {
    attackMul: 0.5,
    release: 0.12,
    chiffMul: 1.2,
    breathMul: 0.85,
    vibMul: 0.32,
    vibDelay: 0.22,
    vibAM: 0.06,
    brightAdd: 0.3,
    darkAdd: -0.25,
    accent: 0.22,
    sustainTau: 0,
    swell: 0.06,
    gainMul: 1.06,
  },
};

const DEFAULT_ART: PanFluteArt = ARTICULATIONS.natural!;

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Bamboo tube + cavity resonances. */
function panBody(freq: number, tube: number): number {
  const shape =
    1 +
    gauss(freq, 560, 190, 0.78) +
    gauss(freq, 1450, 420, 0.46) +
    gauss(freq, 2850, 750, 0.2) -
    0.28;
  return 1 + tube * (shape - 1);
}

const CENTS = 0.0005776226504666211;

function renderPanFlute(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 130, sr * 0.4);
  const n = ctx.samples;
  const gate = ctx.gate;

  const breath = clamp01(ctx.p('breath', 0.44));
  const brightness = clamp01(ctx.p('brightness', 0.26) + 0.24 * (vel - 0.6) + art.brightAdd);
  const vibDepth = clamp(ctx.p('vibratoDepth', 24), 0, 90);
  const vibRate = clamp(ctx.p('vibratoRate', 4.9), 3, 7);
  const attackParam = clamp(ctx.p('attack', 0.055), 0.008, 0.2);
  const tube = clamp01(ctx.p('tube', 0.71));

  const attack = clamp(attackParam * art.attackMul, 0.004, 0.3);
  const releaseTau = Math.max(0.006, art.release / 4.5);

  const env = new Float32Array(n);
  const noiseEnv = new Float32Array(n);
  const inc = new Float32Array(n);
  const aAtGate = gate < attack ? gate / attack : 1;
  const susTau = art.sustainTau;
  const sus = (t: number): number => (susTau > 0 ? 0.68 + 0.32 * Math.exp(-Math.min(t, gate) / susTau) : 1);
  const susGate = sus(gate);
  const accAtGate = 1 + art.accent * Math.exp(-gate / 0.05);
  const swellAt = (t: number): number => 1 - art.swell * Math.exp(-t / 0.22);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let tone: number;
    let air: number;
    if (t <= gate) {
      const a = t < attack ? t / attack : 1;
      const shape = a * a * (3 - 2 * a); // smooth breathy swell instead of a hard ramp
      const blended = 0.35 * a + 0.65 * shape;
      tone = blended * (1 + art.accent * Math.exp(-t / 0.045)) * sus(t) * swellAt(t);
      // Air arrives before the pitch speaks.
      const na = Math.max(0.003, attack * 0.55);
      air = ((t < na ? t / na : 1) * (0.88 + 0.12 * Math.exp(-t / 0.1))) * (0.4 + 0.6 * swellAt(t));
    } else {
      const dt = t - gate;
      tone = aAtGate * accAtGate * susGate * swellAt(gate) * Math.exp(-dt / releaseTau);
      const na = Math.max(0.003, attack * 0.55);
      air =
        (gate < na ? gate / na : 1) *
        (0.88 + 0.12 * Math.exp(-gate / 0.1)) *
        (0.4 + 0.6 * swellAt(gate)) *
        Math.exp(-dt / (releaseTau * 0.9));
    }

    // Breath vibrato: pitch + level + air move together.
    let cents = 0;
    let lfo = 0;
    if (vibDepth > 0 && art.vibMul > 0) {
      const ve = smoothstep(art.vibDelay, art.vibDelay + 0.32, t);
      lfo = ve * Math.sin(TAU * vibRate * t);
      cents += vibDepth * art.vibMul * lfo;
    }
    // Natural airstream waver (slow turbulence) keeps long notes alive.
    const drift = Math.sin(TAU * 0.63 * t + 0.4) * 3.5 + Math.sin(TAU * 1.37 * t + 1.9) * 2.0;
    cents += drift * (0.5 + 0.5 * (vibDepth / 60));
    const am = 1 - art.vibAM * (0.5 + 0.5 * lfo);
    env[i] = tone * am;
    noiseEnv[i] = air * (1 - art.vibAM * 0.85 * (0.5 + 0.5 * lfo));
    inc[i] = (f / sr) * Math.max(0.3, 1 + cents * CENTS);
  }

  // ---- Stopped-pipe harmonic tone (odd partials dominant) ------------------
  const nyq = sr * 0.45;
  const slope = clamp(2.05 - brightness * 1.0 + art.darkAdd, 0.85, 3.2);
  const evenMix = 0.72 - 0.7 * tube;
  const freqs: number[] = [];
  const amps: number[] = [];
  let ampSum = 0;
  let maxAmp = 0;
  for (let k = 1; k <= 24; k++) {
    const fk = k * f;
    if (fk > nyq) break;
    const odd = k % 2 === 1;
    const amp = ((odd ? 1 : evenMix * (1 + 0.3 * brightness)) * panBody(fk, tube)) / Math.pow(k, slope);
    freqs.push(fk);
    amps.push(amp);
    ampSum += amp;
    if (amp > maxAmp) maxAmp = amp;
  }
  if (amps.length > 0 && ampSum > 0) {
    const norm = 0.68 / ampSum;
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
    const velGain = (0.16 + 0.84 * Math.pow(vel, 1.1)) * art.gainMul;
    ctx.mix(tone, { gain: velGain });
  }

  // ---- Air: broad breath noise, jet hiss and onset chuff -------------------
  const airBuf = new Float32Array(n);
  const pink = new Noise('pink', ctx.rng.fork());
  const white = new Noise('white', ctx.rng.fork());
  const fBody = clamp(f * 1.7, 650, 3600);
  const fJet = clamp(2400 + f * 2.2, 2400, 5600);
  const fChiff = clamp(900 + f * 1.4, 1200, 4200);
  const bpBody = new SVF(sr, 'bp');
  const bpJet = new SVF(sr, 'bp');
  const bpChiff = new SVF(sr, 'bp');
  const airGain = breath * art.breathMul * (0.45 + 0.55 * vel) * 2.9;
  const chiffGain = breath * art.chiffMul * (0.4 + 0.6 * vel) * 1.15;
  const chiffTau = 0.022 + attack * 0.35;
  const jetGain = (0.35 + 0.65 * breath) * art.breathMul * (0.5 + 0.5 * vel) * 0.42;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const p = pink.next();
    const w = white.next();
    // breath body: pink noise resonating around the air column
    const body = bpBody.process(p, fBody, 0.85);
    // jet hiss: high airy band that grows with breath + brightness
    const jet = bpJet.process(w, fJet, 1.1);
    let v = body * airGain * 0.55 + jet * jetGain * (0.65 + 0.5 * brightness);
    v *= noiseEnv[i]!;
    // chuff at the start of the note
    const ce = t < 0.006 ? t / 0.006 : Math.exp(-(t - 0.006) / chiffTau);
    if (chiffGain > 0.0005) {
      v += bpChiff.process(w * 0.8 + p * 0.4, fChiff, 1.0) * ce * chiffGain;
    }
    airBuf[i] = v;
  }
  ctx.mix(airBuf, { gain: 1 });
}

const demoCondor: NoteEvent[] = [
  { note: 'A4', at: 0, duration: 2, velocity: 0.72, articulation: 'soft' },
  { note: 'G4', at: 2, duration: 1, velocity: 0.66, articulation: 'natural' },
  { note: 'E4', at: 3, duration: 1.5, velocity: 0.7, articulation: 'natural' },
  { note: 'D4', at: 4.5, duration: 1.5, velocity: 0.64, articulation: 'soft' },
  { note: 'E4', at: 6, duration: 2.5, velocity: 0.78, articulation: 'vibrato' },
  { note: 'A4', at: 8.5, duration: 1, velocity: 0.74, articulation: 'bright' },
  { note: 'C5', at: 9.5, duration: 1, velocity: 0.8, articulation: 'natural' },
  { note: 'B4', at: 10.5, duration: 0.5, velocity: 0.7, articulation: 'staccato' },
  { note: 'A4', at: 11, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'G4', at: 12, duration: 1.5, velocity: 0.7, articulation: 'vibrato' },
  { note: 'E4', at: 13.5, duration: 1, velocity: 0.66, articulation: 'natural' },
  { note: 'D4', at: 14.5, duration: 1.5, velocity: 0.62, articulation: 'soft' },
  { note: 'E4', at: 16, duration: 1, velocity: 0.68, articulation: 'natural' },
  { note: 'A4', at: 17, duration: 3, velocity: 0.8, articulation: 'vibrato' },
];

const demoDance: NoteEvent[] = [
  { note: 'D5', at: 0, duration: 0.5, velocity: 0.78, articulation: 'bright' },
  { note: 'D5', at: 0.5, duration: 0.25, velocity: 0.62, articulation: 'staccato' },
  { note: 'E5', at: 0.75, duration: 0.25, velocity: 0.64, articulation: 'staccato' },
  { note: 'F5', at: 1, duration: 0.5, velocity: 0.76, articulation: 'natural' },
  { note: 'A5', at: 1.5, duration: 0.75, velocity: 0.84, articulation: 'vibrato' },
  { note: 'G5', at: 2.25, duration: 0.25, velocity: 0.66, articulation: 'staccato' },
  { note: 'F5', at: 2.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'E5', at: 3, duration: 1, velocity: 0.76, articulation: 'vibrato' },
  { note: 'D5', at: 4, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'A5', at: 4.5, duration: 0.75, velocity: 0.8, articulation: 'bright' },
  { note: 'G5', at: 5.25, duration: 0.25, velocity: 0.66, articulation: 'staccato' },
  { note: 'F5', at: 5.5, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'E5', at: 6, duration: 0.5, velocity: 0.72, articulation: 'natural' },
  { note: 'F5', at: 6.5, duration: 0.5, velocity: 0.74, articulation: 'natural' },
  { note: 'D5', at: 7, duration: 1, velocity: 0.78, articulation: 'vibrato' },
  { note: 'A4', at: 8, duration: 1, velocity: 0.7, articulation: 'soft' },
  { note: 'D5', at: 9, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'D5', at: 10.5, duration: 1.5, velocity: 0.8, articulation: 'vibrato' },
  { note: 'A5', at: 12, duration: 1.5, velocity: 0.86, articulation: 'bright' },
  { note: 'D5', at: 13.5, duration: 2.5, velocity: 0.8, articulation: 'vibrato' },
];

export const panFlute = defineInstrument({
  id: 'pan-flute',
  name: 'Pan Flute',
  family: 'woodwinds',
  description:
    'An Andean zampoña of stopped bamboo tubes: hollow odd-harmonic tone wrapped in generous breath noise, a slow airy attack and a wide, pulsing breath vibrato — from soft misty swells to chuffy staccato.',
  tags: ['andean', 'folk', 'world', 'bamboo', 'breathy'],
  params: [
    {
      key: 'breath',
      label: 'Breath / Air Noise',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'How much breath air surrounds and precedes the tone',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.15,
      step: 0.01,
      description: 'Warm and hollow (0) to open and projecting (1) upper partials',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 90,
      default: 24,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the breath vibrato in cents',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 3,
      max: 7,
      default: 4.9,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the breath vibrato',
    },
    {
      key: 'attack',
      label: 'Attack Softness',
      min: 0.008,
      max: 0.16,
      default: 0.055,
      step: 0.002,
      unit: 's',
      description: 'How slowly the air column speaks',
    },
    {
      key: 'tube',
      label: 'Tube Resonance',
      min: 0,
      max: 1,
      default: 0.92,
      step: 0.01,
      description: 'Strength of the bamboo tube resonance and how hollowly the even partials are suppressed',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Warm, breathy tone with a soft chuff and gentle breath vibrato' },
    { id: 'soft', label: 'Soft', description: 'Slow, misty swell with extra air noise and a darker tone' },
    { id: 'staccato', label: 'Staccato', description: 'Short chuffy puff with a fast air burst onset' },
    { id: 'vibrato', label: 'Breath Vibrato', description: 'Wide, pulsing breath vibrato that moves pitch, level and air together' },
    { id: 'bright', label: 'Bright', description: 'Projecting, open tone with stronger upper partials and a firmer attack' },
  ],
  defaultArticulation: 'natural',
  tail: 2,
  gain: 1,
  demos: [
    { name: 'Condor over the valley', bpm: 76, environment: 'hall', events: demoCondor },
    { name: 'Fiesta de zampoñas', bpm: 104, environment: 'outdoor', events: demoDance },
  ],
  render: renderPanFlute,
});
