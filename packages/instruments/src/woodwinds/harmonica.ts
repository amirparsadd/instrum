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
 * Diatonic blues harmonica (Richter-tuned, ten-hole).
 *
 * A free reed: the reed's own buzzing pulse is a dense, formant-shaped
 * spectrum (chamber resonance, nasal peaks at ~1.4 kHz and ~2.7 kHz) that is
 * pushed through a tanh reed-overdrive stage. Blow notes are bright and
 * brassy; draw notes are darker and throatier. Bends start a whole tone above
 * the target and fall through it; cupped-hand vibrato sweeps a band-pass
 * "wah" while a light pitch vibrato rides on top; chugs are short choked
 * percussive puffs.
 */

interface HarmonicaArt {
  attackMul: number;
  release: number;
  /** Added to the spectral tilt exponent (positive = darker). */
  darkAdd: number;
  /** Added to the brightness variable. */
  brightAdd: number;
  /** Added to the reed drive. */
  driveAdd: number;
  breathMul: number;
  /** Multiplies the hand-wah depth variable. */
  wahMul: number;
  /** Multiplies the pitch vibrato. */
  pitchVibMul: number;
  vibDelay: number;
  accent: number;
  /** Initial pitch scoop in semitones (falls onto the note). */
  scoop: number;
  /** Start this many semitones sharp and bend down through the target (0 = off). */
  bendSemis: number;
  /** Percussive choked envelope: decay tau in seconds (0 = sustained). */
  percussiveTau: number;
  /** Shortening of the release. */
  releaseMul: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, HarmonicaArt> = {
  natural: {
    attackMul: 1,
    release: 0.06,
    darkAdd: 0,
    brightAdd: 0,
    driveAdd: 0.1,
    breathMul: 1,
    wahMul: 0.35,
    pitchVibMul: 0.3,
    vibDelay: 0.22,
    accent: 0.14,
    scoop: 0.2,
    bendSemis: 0,
    percussiveTau: 0,
    releaseMul: 1,
    gainMul: 1,
  },
  draw: {
    attackMul: 1.25,
    release: 0.07,
    darkAdd: 0.42,
    brightAdd: -0.08,
    driveAdd: 0.28,
    breathMul: 1.35,
    wahMul: 0.35,
    pitchVibMul: 0.3,
    vibDelay: 0.24,
    accent: 0.08,
    scoop: 0.12,
    bendSemis: 0,
    percussiveTau: 0,
    releaseMul: 1,
    gainMul: 0.96,
  },
  bend: {
    attackMul: 0.8,
    release: 0.075,
    darkAdd: 0.12,
    brightAdd: -0.02,
    driveAdd: 0.22,
    breathMul: 1.45,
    wahMul: 0.45,
    pitchVibMul: 0.5,
    vibDelay: 0.35,
    accent: 0.1,
    scoop: 0,
    bendSemis: 2.1,
    percussiveTau: 0,
    releaseMul: 1,
    gainMul: 1.02,
  },
  vibrato: {
    attackMul: 0.9,
    release: 0.07,
    darkAdd: 0.04,
    brightAdd: 0,
    driveAdd: 0.08,
    breathMul: 1.05,
    wahMul: 1.0,
    pitchVibMul: 1.0,
    vibDelay: 0.07,
    accent: 0.1,
    scoop: 0.18,
    bendSemis: 0,
    percussiveTau: 0,
    releaseMul: 1,
    gainMul: 1.1,
  },
  chug: {
    attackMul: 0.22,
    release: 0.04,
    darkAdd: 0.18,
    brightAdd: 0.06,
    driveAdd: 0.2,
    breathMul: 2.2,
    wahMul: 0.2,
    pitchVibMul: 0,
    vibDelay: 9,
    accent: 0.34,
    scoop: 0,
    bendSemis: 0,
    percussiveTau: 0.058,
    releaseMul: 0.5,
    gainMul: 0.98,
  },
};

const DEFAULT_ART: HarmonicaArt = ARTICULATIONS.natural!;

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Hand-chamber + nasal cover-plate resonances of a harmonica. */
function harmonicaFormant(freq: number, amount: number): number {
  const shape =
    1 +
    gauss(freq, 560, 220, 0.42) +
    gauss(freq, 1350, 380, 0.72) +
    gauss(freq, 2650, 620, 0.52) +
    gauss(freq, 3900, 750, 0.26) -
    0.38;
  return 1 + amount * (shape - 1);
}

const CENTS = 0.0005776226504666211;

function renderHarmonica(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 80, sr * 0.4);
  const n = ctx.samples;
  const gate = ctx.gate;

  const brightness = clamp01(ctx.p('brightness', 0.5));
  const driveParam = clamp01(ctx.p('drive', 0.56));
  const breath = clamp01(ctx.p('breath', 0.19));
  const vibDepth = clamp01(ctx.p('vibratoDepth', 0.5));
  const vibRate = clamp(ctx.p('vibratoRate', 5.2), 2.5, 8);
  const attackParam = clamp(ctx.p('attack', 0.012), 0.0015, 0.1);

  const attack = clamp(attackParam * art.attackMul, 0.0015, 0.14);
  const releaseTau = Math.max(0.003, (art.release * art.releaseMul) / 4.5);
  const perc = art.percussiveTau > 0;
  const percTau = art.percussiveTau;

  // Envelopes + pitch curve.
  const env = new Float32Array(n);
  const noiseEnv = new Float32Array(n);
  const inc = new Float32Array(n);
  const gateAtk = gate < attack ? gate / attack : 1;
  const gateAcc = 1 + art.accent * Math.exp(-gate / 0.035);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let tone: number;
    let air: number;
    if (perc) {
      const a = t < attack ? t / attack : 1;
      // A chug is choked after a few tens of ms; the gate cuts it if shorter.
      tone = a * Math.exp(-t / percTau);
      air = (t < attack * 0.7 ? t / (attack * 0.7) : 1) * Math.exp(-t / (percTau * 0.85));
      if (t > gate) {
        const close = Math.exp(-(t - gate) / releaseTau);
        tone *= close;
        air *= close;
      }
    } else if (t <= gate) {
      const a = t < attack ? t / attack : 1;
      tone = a * (1 + art.accent * Math.exp(-t / 0.035));
      const na = Math.max(0.0015, attack * 0.7);
      air = t < na ? t / na : 1;
    } else {
      const dt = t - gate;
      tone = gateAtk * gateAcc * Math.exp(-dt / releaseTau);
      const na = Math.max(0.0015, attack * 0.7);
      air = (gate < na ? gate / na : 1) * Math.exp(-dt / (releaseTau * 0.9));
    }
    env[i] = tone;
    noiseEnv[i] = air;

    // Pitch: onset scoop, bend curve, chug drop, vibrato.
    let semis = 0;
    if (art.scoop > 0) semis -= art.scoop * Math.exp(-t / 0.018);
    if (art.bendSemis > 0) {
      // Start a whole tone sharp and fall through the target with a small dip.
      const fall = Math.exp(-Math.pow(t / 0.085, 1.5));
      const dip = 0.16 * Math.exp(-Math.pow((t - 0.25) / 0.065, 2));
      const b = art.bendSemis * fall - dip;
      semis += b;
      // late vibrato as the bend settles
      const ve = smoothstep(art.vibDelay, art.vibDelay + 0.2, t);
      semis += 0.22 * art.pitchVibMul * ve * Math.sin(TAU * vibRate * t);
    } else {
      if (perc) semis += 1.1 * Math.exp(-t / 0.022);
      const cents = vibDepth * 26 * art.pitchVibMul * smoothstep(art.vibDelay, art.vibDelay + 0.22, t) * Math.sin(TAU * vibRate * t);
      semis += cents / 100;
    }
    inc[i] = (f / sr) * Math.pow(2, semis / 12);
  }

  // ---- Reed harmonic series -------------------------------------------------
  const nyq = sr * 0.45;
  const brightEff = clamp01(brightness + 0.25 * (vel - 0.6) + art.brightAdd);
  const driveEff = clamp01(driveParam + 0.3 * (vel - 0.6) + art.driveAdd);
  const slope = clamp(1.62 - brightEff * 0.78 - driveEff * 0.3 + art.darkAdd, 0.55, 3.4);
  const formantAmt = 0.55 + 0.45 * brightEff;
  const freqs: number[] = [];
  const amps: number[] = [];
  let ampSum = 0;
  let maxAmp = 0;
  for (let k = 1; k <= 24; k++) {
    const fk = k * f;
    if (fk > nyq) break;
    // Free-reed pulse: strong odd/even partials with a slight odd tilt.
    const tilt = k % 2 === 1 ? 1 : 0.86;
    const amp = (tilt * harmonicaFormant(fk, formantAmt)) / Math.pow(k, slope);
    freqs.push(fk);
    amps.push(amp);
    ampSum += amp;
    if (amp > maxAmp) maxAmp = amp;
  }
  if (amps.length === 0 || ampSum <= 0) return;

  const raw = new Float32Array(n);
  for (let k = 0; k < amps.length; k++) {
    const amp = amps[k]!;
    if (amp < maxAmp * 0.0012) continue;
    const h = freqs[k]! / f;
    const gain = amp / ampSum;
    let phase = ctx.rng();
    for (let i = 0; i < n; i++) {
      raw[i]! += Math.sin(TAU * phase) * gain;
      phase += inc[i]! * h;
      if (phase >= 1) phase -= 1;
    }
  }

  // ---- Reed overdrive + cupped-hand wah + envelope --------------------------
  const wahDepth = clamp01(vibDepth * art.wahMul);
  const driveGain = 1.1 + driveEff * 5.2 * (0.65 + 0.35 * vel);
  const driveNorm = Math.tanh(driveGain);
  const preGain = 0.9 + 0.55 * brightEff;
  const bp = new SVF(sr, 'bp');
  const useWah = wahDepth > 0.01;
  const toneBuf = new Float32Array(n);
  const wahLo = 500 + 120 * formantAmt;
  const wahHi = 1500 + 850 * brightEff;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let x = Math.tanh(raw[i]! * preGain * driveGain) / driveNorm;
    if (useWah) {
      const lfo = 0.5 - 0.5 * Math.cos(TAU * vibRate * t + 0.25);
      const cut = wahLo + (wahHi - wahLo) * lfo;
      const wet = bp.process(x, cut, 1.7);
      x = x * (1 - 0.68 * wahDepth) + wet * (0.68 * wahDepth) * 1.2;
      x *= 1 - 0.36 * wahDepth * lfo;
    }
    toneBuf[i] = x * env[i]! * 0.62;
  }
  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.15)) * art.gainMul;
  ctx.mix(toneBuf, { gain: velGain });

  // ---- Breath / reed air noise ---------------------------------------------
  const airBuf = new Float32Array(n);
  const pink = new Noise('pink', ctx.rng.fork());
  const white = new Noise('white', ctx.rng.fork());
  const fBreath = clamp(1500 + f * 2.4, 1700, 5200);
  const fThroat = clamp(380 + f * 0.6, 380, 900);
  const bpBreath = new SVF(sr, 'bp');
  const bpThroat = new SVF(sr, 'bp');
  const bpChiff = new SVF(sr, 'bp');
  const airGain = breath * art.breathMul * (0.45 + 0.55 * vel) * 1.15;
  const throatGain = breath * art.breathMul * (0.4 + 0.6 * vel) * 0.9;
  const chiffGain = breath * art.breathMul * (0.4 + 0.6 * vel) * 0.9;
  const chiffTau = 0.012 + attack * 0.4;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const w = white.next();
    const p = pink.next();
    const nEnv = noiseEnv[i]!;
    let v = bpBreath.process(w * 0.7 + p * 0.4, fBreath, 0.85) * airGain;
    v += bpThroat.process(p, fThroat, 0.9) * throatGain * 0.55;
    v *= nEnv;
    const ce = t < 0.002 ? t / 0.002 : Math.exp(-(t - 0.002) / chiffTau);
    v += bpChiff.process(w, 2300, 1.0) * ce * chiffGain * nEnv;
    airBuf[i] = v;
  }
  ctx.mix(airBuf, { gain: velGain });
}

const demoTrain: NoteEvent[] = [
  { note: 'G3', at: 0, duration: 0.4, velocity: 0.78, articulation: 'chug' },
  { note: 'G3', at: 0.5, duration: 0.4, velocity: 0.62, articulation: 'chug' },
  { note: 'G3', at: 1, duration: 0.4, velocity: 0.76, articulation: 'chug' },
  { note: 'D4', at: 1.5, duration: 1, velocity: 0.74, articulation: 'natural' },
  { note: 'D4', at: 2.5, duration: 0.4, velocity: 0.68, articulation: 'chug' },
  { note: 'F4', at: 3, duration: 0.75, velocity: 0.78, articulation: 'draw' },
  { note: 'E4', at: 3.75, duration: 0.25, velocity: 0.66, articulation: 'draw' },
  { note: 'D4', at: 4, duration: 1.25, velocity: 0.84, articulation: 'bend' },
  { note: 'C4', at: 5.25, duration: 0.5, velocity: 0.7, articulation: 'draw' },
  { note: 'D4', at: 5.75, duration: 0.75, velocity: 0.74, articulation: 'natural' },
  { note: 'G3', at: 6.5, duration: 0.4, velocity: 0.72, articulation: 'chug' },
  { note: 'Bb3', at: 7, duration: 1, velocity: 0.78, articulation: 'draw' },
  { note: 'G3', at: 8, duration: 0.4, velocity: 0.74, articulation: 'chug' },
  { note: 'G3', at: 8.5, duration: 0.4, velocity: 0.6, articulation: 'chug' },
  { note: 'A3', at: 9, duration: 0.5, velocity: 0.72, articulation: 'draw' },
  { note: 'C4', at: 9.5, duration: 0.75, velocity: 0.76, articulation: 'natural' },
  { note: 'D4', at: 10.25, duration: 1.5, velocity: 0.82, articulation: 'vibrato' },
  { note: 'F4', at: 11.75, duration: 0.5, velocity: 0.76, articulation: 'draw' },
  { note: 'E4', at: 12.25, duration: 0.25, velocity: 0.68, articulation: 'draw' },
  { note: 'D4', at: 12.5, duration: 3.5, velocity: 0.86, articulation: 'bend' },
];

const demoSolo: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 1.75, velocity: 0.82, articulation: 'bend' },
  { note: 'C4', at: 2, duration: 0.75, velocity: 0.72, articulation: 'draw' },
  { note: 'D4', at: 2.75, duration: 0.5, velocity: 0.7, articulation: 'natural' },
  { note: 'F4', at: 3.25, duration: 1.25, velocity: 0.8, articulation: 'draw' },
  { note: 'G4', at: 4.5, duration: 2, velocity: 0.86, articulation: 'vibrato' },
  { note: 'F4', at: 6.75, duration: 0.5, velocity: 0.74, articulation: 'draw' },
  { note: 'E4', at: 7.25, duration: 0.25, velocity: 0.68, articulation: 'draw' },
  { note: 'D4', at: 7.5, duration: 2.25, velocity: 0.84, articulation: 'bend' },
  { note: 'G3', at: 10, duration: 0.5, velocity: 0.76, articulation: 'chug' },
  { note: 'C4', at: 10.5, duration: 0.5, velocity: 0.72, articulation: 'draw' },
  { note: 'G3', at: 11, duration: 2.5, velocity: 0.8, articulation: 'vibrato' },
  { note: 'D4', at: 13.5, duration: 2.5, velocity: 0.76, articulation: 'vibrato' },
];

export const harmonica = defineInstrument({
  id: 'harmonica',
  name: 'Harmonica',
  family: 'woodwinds',
  description:
    'A blues diatonic harmonica: nasal free-reed buzz that turns brassy when pushed, with draw notes darker than blows, whole-tone bends that fall through the pitch, cupped-hand wah vibrato and percussive chug puffs.',
  tags: ['blues', 'folk', 'free-reed', 'american', 'solo'],
  params: [
    {
      key: 'brightness',
      label: 'Reed Brightness',
      min: 0,
      max: 1,
      default: 0.85,
      step: 0.01,
      description: 'Dark and mellow reeds (0) to bright, cutting and nasal (1)',
    },
    {
      key: 'drive',
      label: 'Reed Drive',
      min: 0,
      max: 1,
      default: 0.91,
      step: 0.01,
      description: 'How hard the reed is pushed: adds brassy overdrive and growl',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.04,
      step: 0.01,
      description: 'Amount of breath noise and throat rasp around the reed',
    },
    {
      key: 'vibratoDepth',
      label: 'Hand Wah Depth',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Depth of the cupped-hand wah and pitch vibrato',
    },
    {
      key: 'vibratoRate',
      label: 'Hand Wah Rate',
      min: 2.5,
      max: 8,
      default: 5.2,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the hand wah and vibrato',
    },
    {
      key: 'attack',
      label: 'Attack Time',
      min: 0.002,
      max: 0.06,
      default: 0.012,
      step: 0.001,
      unit: 's',
      description: 'How quickly the reed speaks',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Blow', description: 'Bright, brassy blow note with the reed speaking quickly' },
    { id: 'draw', label: 'Draw', description: 'Darker, throatier draw note with more drive, air and a softer attack' },
    { id: 'bend', label: 'Bend', description: 'Starts a whole tone sharp and bends down through the target note, with air and late vibrato' },
    { id: 'vibrato', label: 'Hand Wah', description: 'Cupped-hand wah vibrato that sweeps the tone and adds pitch vibrato' },
    { id: 'chug', label: 'Chug', description: 'Short, percussive choked puff with a breath burst' },
  ],
  defaultArticulation: 'natural',
  tail: 1.2,
  gain: 0.95,
  demos: [
    { name: 'Blues train chug', bpm: 112, environment: 'room', events: demoTrain },
    { name: 'Midnight draw solo', bpm: 78, environment: 'studio', events: demoSolo },
  ],
  render: renderHarmonica,
});
