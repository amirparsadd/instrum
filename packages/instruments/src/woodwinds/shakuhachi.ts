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
 * Shakuhachi (jinashi bamboo flute).
 *
 * The jinashi bore is mostly the player's breath: a warm, bamboo-resonated
 * fundamental sits inside several layers of band-shaped air noise from the
 * utaguchi blowing edge. Pitch is fluid — meri drops the note by a minor
 * third-ish with a dark, breathy colour and a downward slide, kari brightens
 * and lifts it slightly, yuri is the wide, late pitch-and-air vibrato, and
 * muraiki is a blown-out cloud of air at the onset.
 */

interface ShakuhachiArt {
  attackMul: number;
  release: number;
  /** Added to the spectral tilt exponent (positive = darker). */
  darkAdd: number;
  /** Added to the brightness variable. */
  brightAdd: number;
  breathMul: number;
  /** Noise centre multiplier (shifts breath colour). */
  noiseShift: number;
  vibMul: number;
  vibDelay: number;
  /** Amplitude / noise modulation depth from the vibrato (0..1). */
  vibAM: number;
  accent: number;
  /** Fixed pitch offset in cents. */
  pitchCents: number;
  /** Extra pitch offset in cents that decays after the onset (slide into the note). */
  slideCents: number;
  /** Decay tau of the onset slide. */
  slideTau: number;
  /** Muraiki air-cloud burst amount (0 = none). */
  burst: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, ShakuhachiArt> = {
  ro: {
    attackMul: 1,
    release: 0.16,
    darkAdd: 0,
    brightAdd: 0,
    breathMul: 1,
    noiseShift: 1,
    vibMul: 0.3,
    vibDelay: 0.22,
    vibAM: 0.1,
    accent: 0.08,
    pitchCents: 0,
    slideCents: 0,
    slideTau: 0.04,
    burst: 0,
    gainMul: 1,
  },
  meri: {
    attackMul: 1.3,
    release: 0.17,
    darkAdd: 0.5,
    brightAdd: -0.16,
    breathMul: 1.3,
    noiseShift: 0.8,
    vibMul: 0.35,
    vibDelay: 0.24,
    vibAM: 0.12,
    accent: 0.02,
    pitchCents: -165,
    slideCents: 115,
    slideTau: 0.055,
    burst: 0,
    gainMul: 0.82,
  },
  kari: {
    attackMul: 0.55,
    release: 0.14,
    darkAdd: -0.32,
    brightAdd: 0.28,
    breathMul: 0.85,
    noiseShift: 1.2,
    vibMul: 0.25,
    vibDelay: 0.2,
    vibAM: 0.06,
    accent: 0.22,
    pitchCents: 28,
    slideCents: -22,
    slideTau: 0.03,
    burst: 0,
    gainMul: 1.22,
  },
  yuri: {
    attackMul: 0.9,
    release: 0.19,
    darkAdd: 0.04,
    brightAdd: 0,
    breathMul: 1.05,
    noiseShift: 1,
    vibMul: 1.65,
    vibDelay: 0.3,
    vibAM: 0.34,
    accent: 0.06,
    pitchCents: 0,
    slideCents: 0,
    slideTau: 0.04,
    burst: 0,
    gainMul: 1,
  },
  muraiki: {
    attackMul: 1.6,
    release: 0.2,
    darkAdd: 0.12,
    brightAdd: -0.04,
    breathMul: 1.6,
    noiseShift: 1.15,
    vibMul: 0.3,
    vibDelay: 0.3,
    vibAM: 0.14,
    accent: 0,
    pitchCents: 0,
    slideCents: 0,
    slideTau: 0.04,
    burst: 0.75,
    gainMul: 0.9,
  },
};

const DEFAULT_ART: ShakuhachiArt = ARTICULATIONS.ro!;

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

/** Bamboo bore resonances. */
function shakuBody(freq: number, res: number): number {
  const shape =
    1 +
    gauss(freq, 640, 200, 0.72) +
    gauss(freq, 1500, 420, 0.48) +
    gauss(freq, 2900, 700, 0.2) -
    0.3;
  return 1 + res * (shape - 1);
}

function renderShakuhachi(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 120, sr * 0.4);
  const n = ctx.samples;
  const gate = ctx.gate;

  const breath = clamp01(ctx.p('breath', 0.39));
  const brightness = clamp01(ctx.p('brightness', 0.32) + 0.24 * (vel - 0.6) + art.brightAdd);
  const vibDepth = clamp(ctx.p('vibratoDepth', 34), 0, 120);
  const vibRate = clamp(ctx.p('vibratoRate', 4.6), 2.5, 7.5);
  const resonance = clamp01(ctx.p('resonance', 0.39));
  const attackParam = clamp(ctx.p('attack', 0.05), 0.008, 0.22);

  const attack = clamp(attackParam * art.attackMul, 0.004, 0.36);
  const releaseTau = Math.max(0.006, art.release / 4.5);

  const env = new Float32Array(n);
  const noiseEnv = new Float32Array(n);
  const inc = new Float32Array(n);
  const aAtGate = gate < attack ? gate / attack : 1;
  const accAtGate = 1 + art.accent * Math.exp(-gate / 0.045);
  const na = Math.max(0.004, attack * 0.6);
  const naAtGate = gate < na ? gate / na : 1;

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let tone: number;
    let air: number;
    if (t <= gate) {
      const a = t < attack ? t / attack : 1;
      const shaped = 0.4 * a + 0.6 * a * a * (3 - 2 * a);
      tone = shaped * (1 + art.accent * Math.exp(-t / 0.045));
      air = (t < na ? t / na : 1) * (0.9 + 0.1 * Math.exp(-t / 0.12));
    } else {
      const dt = t - gate;
      tone = aAtGate * accAtGate * Math.exp(-dt / releaseTau);
      air = naAtGate * (0.9 + 0.1 * Math.exp(-gate / 0.12)) * Math.exp(-dt / (releaseTau * 0.9));
    }

    // Pitch: fixed offset, onset slide, delayed wide vibrato, slow drift.
    let cents = art.pitchCents + art.slideCents * Math.exp(-t / art.slideTau);
    let lfo = 0;
    if (vibDepth > 0 && art.vibMul > 0) {
      const ve = smoothstep(art.vibDelay, art.vibDelay + 0.36, t);
      lfo = ve * Math.sin(TAU * vibRate * t);
      cents += vibDepth * art.vibMul * lfo;
    }
    cents += 3.5 * Math.sin(TAU * 0.47 * t + 0.3) + 2.2 * Math.sin(TAU * 1.13 * t + 1.7);
    const am = 1 - art.vibAM * (0.5 + 0.5 * lfo);
    env[i] = tone * am;
    // Muraiki: a cloud of air that bursts at the onset and settles into breath.
    const burst = art.burst > 0 ? 1 + art.burst * 1.9 * smoothstep(0, 0.035, t) * Math.exp(-t / 0.17) : 1;
    noiseEnv[i] = Math.max(air, 0) * (1 - art.vibAM * 0.8 * (0.5 + 0.5 * lfo)) * burst;
    inc[i] = (f / sr) * Math.pow(2, cents / 1200);
  }

  // ---- Tone: breathy bamboo harmonic series ---------------------------------
  const nyq = sr * 0.45;
  const slope = clamp(2.15 - brightness * 1.15 + art.darkAdd, 0.8, 3.4);
  const freqs: number[] = [];
  const amps: number[] = [];
  let ampSum = 0;
  let maxAmp = 0;
  for (let k = 1; k <= 20; k++) {
    const fk = k * f;
    if (fk > nyq) break;
    const tilt = k === 1 ? 1.1 : k % 2 === 1 ? 1 : 0.82;
    const amp = (tilt * shakuBody(fk, resonance)) / Math.pow(k, slope);
    freqs.push(fk);
    amps.push(amp);
    ampSum += amp;
    if (amp > maxAmp) maxAmp = amp;
  }
  if (amps.length > 0 && ampSum > 0) {
    const norm = 0.7 / ampSum;
    const toneBuf = new Float32Array(n);
    for (let k = 0; k < amps.length; k++) {
      const amp = amps[k]!;
      if (amp < maxAmp * 0.0015) continue;
      const h = freqs[k]! / f;
      const gain = amp * norm;
      let phase = ctx.rng();
      for (let i = 0; i < n; i++) {
        toneBuf[i]! += Math.sin(TAU * phase) * env[i]! * gain;
        phase += inc[i]! * h;
        if (phase >= 1) phase -= 1;
      }
    }
    const velGain = (0.16 + 0.84 * Math.pow(vel, 1.12)) * art.gainMul;
    ctx.mix(toneBuf, { gain: velGain });
  }

  // ---- Breath: body air + low utaguchi + high hiss --------------------------
  const airBuf = new Float32Array(n);
  const pink = new Noise('pink', ctx.rng.fork());
  const white = new Noise('white', ctx.rng.fork());
  const fBody = clamp(f * 2.15 * art.noiseShift, 900, 4200);
  const fLow = clamp(f * 0.95, 520, 1500);
  const fHiss = clamp(3600 * art.noiseShift + f * 1.2, 2800, 5800);
  const bpBody = new SVF(sr, 'bp');
  const bpLow = new SVF(sr, 'bp');
  const bpHiss = new SVF(sr, 'bp');
  const airDrive = breath * art.breathMul * (0.45 + 0.55 * vel);
  const gBody = airDrive * 1.3;
  const gLow = airDrive * (0.36 + 0.16 * resonance);
  const gHiss = airDrive * (0.2 + 0.4 * brightness);

  for (let i = 0; i < n; i++) {
    const p = pink.next();
    const w = white.next();
    const body = bpBody.process(p * 0.85 + w * 0.25, fBody, 0.8);
    const low = bpLow.process(p, fLow, 0.95);
    const hiss = bpHiss.process(w * 0.8 + p * 0.25, fHiss, 0.9);
    const air = (body * gBody + low * gLow + hiss * gHiss) * noiseEnv[i]!;
    // Soft ceiling so a muraiki breath burst never overwhelms the mix.
    airBuf[i] = Math.tanh(air * 0.85) / 0.85;
  }
  ctx.mix(airBuf, { gain: 1 });
}

const demoHonkyoku: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 3.5, velocity: 0.72, articulation: 'ro' },
  { note: 'F4', at: 3.5, duration: 2, velocity: 0.74, articulation: 'kari' },
  { note: 'A4', at: 5.5, duration: 2.75, velocity: 0.8, articulation: 'yuri' },
  { note: 'G4', at: 8.25, duration: 1.75, velocity: 0.66, articulation: 'meri' },
  { note: 'F4', at: 10, duration: 1, velocity: 0.68, articulation: 'ro' },
  { note: 'A4', at: 11, duration: 2.5, velocity: 0.84, articulation: 'muraiki' },
  { note: 'G4', at: 13.5, duration: 1.5, velocity: 0.64, articulation: 'meri' },
  { note: 'F4', at: 15, duration: 0.75, velocity: 0.66, articulation: 'ro' },
  { note: 'D4', at: 15.75, duration: 2.25, velocity: 0.68, articulation: 'meri' },
  { note: 'A4', at: 18, duration: 2, velocity: 0.8, articulation: 'kari' },
  { note: 'D4', at: 20, duration: 3, velocity: 0.74, articulation: 'yuri' },
];

const demoWind: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 1.5, velocity: 0.7, articulation: 'ro' },
  { note: 'F4', at: 1.5, duration: 1, velocity: 0.76, articulation: 'kari' },
  { note: 'G4', at: 2.5, duration: 1.5, velocity: 0.68, articulation: 'meri' },
  { note: 'A4', at: 4, duration: 3, velocity: 0.8, articulation: 'yuri' },
  { note: 'A4', at: 7, duration: 0.5, velocity: 0.78, articulation: 'kari' },
  { note: 'G4', at: 7.5, duration: 0.5, velocity: 0.66, articulation: 'ro' },
  { note: 'F4', at: 8, duration: 1.5, velocity: 0.68, articulation: 'meri' },
  { note: 'D4', at: 9.5, duration: 1, velocity: 0.68, articulation: 'ro' },
  { note: 'A4', at: 10.5, duration: 1.5, velocity: 0.86, articulation: 'muraiki' },
  { note: 'G4', at: 12, duration: 1, velocity: 0.66, articulation: 'meri' },
  { note: 'F4', at: 13, duration: 1, velocity: 0.7, articulation: 'ro' },
  { note: 'D4', at: 14, duration: 1.5, velocity: 0.66, articulation: 'meri' },
  { note: 'F4', at: 15.5, duration: 1, velocity: 0.78, articulation: 'kari' },
  { note: 'A4', at: 16.5, duration: 2.5, velocity: 0.82, articulation: 'yuri' },
  { note: 'G4', at: 19, duration: 0.75, velocity: 0.68, articulation: 'ro' },
  { note: 'D4', at: 19.75, duration: 3.25, velocity: 0.8, articulation: 'yuri' },
];

export const shakuhachi = defineInstrument({
  id: 'shakuhachi',
  name: 'Shakuhachi',
  family: 'woodwinds',
  description:
    'A meditation shakuhachi of jinashi bamboo: a warm, breath-surrounded tone with strong blowing air, meri bends that sink and darken, kari that brightens, wide late yuri vibrato and muraiki clouds of breath.',
  tags: ['japanese', 'zen', 'meditative', 'bamboo', 'breathy'],
  params: [
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.04,
      step: 0.01,
      description: 'Amount of blowing air noise around the tone',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.21,
      step: 0.01,
      description: 'Dark, covered tone (0) to open, bright and edgy (1)',
    },
    {
      key: 'vibratoDepth',
      label: 'Yuri Depth',
      min: 0,
      max: 120,
      default: 34,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the pitch vibrato in cents',
    },
    {
      key: 'vibratoRate',
      label: 'Yuri Rate',
      min: 2.5,
      max: 7.5,
      default: 4.6,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the vibrato',
    },
    {
      key: 'resonance',
      label: 'Bamboo Resonance',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Strength of the bamboo bore resonances and low air body',
    },
    {
      key: 'attack',
      label: 'Attack Time',
      min: 0.008,
      max: 0.22,
      default: 0.05,
      step: 0.002,
      unit: 's',
      description: 'How gradually the breath gathers into a tone',
    },
  ],
  articulations: [
    { id: 'ro', label: 'Ro', description: 'Standard open tone: balanced breath, gentle late vibrato' },
    { id: 'meri', label: 'Meri', description: 'Sinks about a minor third down with a slide, darker colour and more air' },
    { id: 'kari', label: 'Kari', description: 'Brighter, slightly sharp and stronger, with a quicker attack' },
    { id: 'yuri', label: 'Yuri', description: 'Wide, late pitch-and-air vibrato that deepens as the note blooms' },
    { id: 'muraiki', label: 'Muraiki', description: 'A blown-out burst of breath noise that settles into a breathy tone' },
  ],
  defaultArticulation: 'ro',
  tail: 2.4,
  gain: 1,
  demos: [
    { name: 'Honkyoku at dawn', bpm: 60, environment: 'cave', events: demoHonkyoku },
    { name: 'Wind through the bamboo', bpm: 66, environment: 'ethereal', events: demoWind },
  ],
  render: renderShakuhachi,
});
