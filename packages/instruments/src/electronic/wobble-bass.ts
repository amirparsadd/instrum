import {
  Noise,
  SVF,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscSaw,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Wobble Bass — dubstep / riddim wobble bass.
 *
 * A stack of two detuned polyBLEP saws and a nasal pulse wave feeds a resonant
 * state-variable low-pass whose cutoff is swung by a tempo-locked LFO. A pure
 * sine sub runs underneath for weight, and everything is pushed into a tanh
 * drive stage. Articulations pick the LFO rate and character: classic 4 Hz
 * "wub", 2 Hz slow, 8 Hz fast, 6 Hz triplet, distorted growl or static sub.
 */

interface WobbleArt {
  /** Base LFO rate in Hz (0 = static filter). */
  rateHz: number;
  /** Multiplies resonance. */
  resMul: number;
  /** Multiplies saturation drive. */
  driveMul: number;
  /** Multiplies LFO filter depth. */
  depthMul: number;
  /** Multiplies the sub level. */
  subMul: number;
  /** Multiplies grit noise. */
  noiseMul: number;
  /** Multiplies the pulse oscillator level. */
  pulseMul: number;
  /** Scales the base cutoff. */
  cutMul: number;
  /** Skews the LFO with a second harmonic (0 = pure sine). */
  shape: number;
  /** Amplitude attack in seconds. */
  attack: number;
  /** Release time constant in seconds. */
  relTau: number;
}

const ARTICULATIONS: Record<string, WobbleArt> = {
  wobble: { rateHz: 4, resMul: 1, driveMul: 1, depthMul: 1, subMul: 1, noiseMul: 1, pulseMul: 1, cutMul: 1, shape: 0, attack: 0.004, relTau: 0.045 },
  slow: { rateHz: 2, resMul: 1.1, driveMul: 1, depthMul: 1.12, subMul: 1.05, noiseMul: 1, pulseMul: 1, cutMul: 0.92, shape: 0, attack: 0.009, relTau: 0.06 },
  fast: { rateHz: 8, resMul: 1.08, driveMul: 1.05, depthMul: 0.9, subMul: 0.95, noiseMul: 1.15, pulseMul: 1.1, cutMul: 1.05, shape: 0, attack: 0.003, relTau: 0.035 },
  triplet: { rateHz: 6, resMul: 1.25, driveMul: 1.1, depthMul: 1.02, subMul: 0.95, noiseMul: 1.1, pulseMul: 1.15, cutMul: 1, shape: 0.42, attack: 0.003, relTau: 0.035 },
  growl: { rateHz: 3.5, resMul: 1.6, driveMul: 1.85, depthMul: 1.15, subMul: 0.82, noiseMul: 2.3, pulseMul: 1.35, cutMul: 0.95, shape: 0.3, attack: 0.002, relTau: 0.045 },
  sub: { rateHz: 0, resMul: 0.55, driveMul: 0.7, depthMul: 0, subMul: 1.85, noiseMul: 0.15, pulseMul: 0.3, cutMul: 0.24, shape: 0, attack: 0.007, relTau: 0.06 },
};

const DEFAULT_ART: WobbleArt = ARTICULATIONS.wobble!;

function renderWobble(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const f0 = clamp(ctx.frequency, 24, 900);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const cutoffVar = clamp01(ctx.p('cutoff', 0.61));
  const resonanceVar = clamp01(ctx.p('resonance', 0.39));
  const rateVar = clamp01(ctx.p('rate', 0.5));
  const driveVar = clamp01(ctx.p('drive', 0.71));
  const depthVar = clamp01(ctx.p('depth', 0.65));
  const subVar = clamp01(ctx.p('sub', 0.55));
  const grit = clamp01(ctx.p('grit', 0.25));

  const baseHz = (85 + Math.pow(cutoffVar, 1.55) * 1150) * art.cutMul;
  const q = clamp(1.05 + resonanceVar * 10.5 * art.resMul, 0.7, 17);
  const depthOct = depthVar * art.depthMul * 3.0;
  const lfoInc = (art.rateHz * (0.5 + rateVar)) / sr;
  const useLfo = art.rateHz > 0 && depthOct > 0.001;

  const inc = f0 / sr;
  const inc1 = inc * Math.pow(2, -7 / 1200);
  const inc2 = inc * Math.pow(2, 7 / 1200);
  const subGain = (0.15 + 0.85 * subVar) * 1.05 * art.subMul;
  const drive = (0.95 + driveVar * 5.2) * art.driveMul;
  const noiseAmt = 0.52 * grit * art.noiseMul * (0.45 + 0.65 * vel);
  const pulseGain = 0.55 * art.pulseMul;
  const resComp = 1 / (0.8 + 0.13 * q);

  const svf = new SVF(sr, 'lp');
  const noise = new Noise('white', ctx.rng.fork());

  const attackN = Math.max(1, Math.floor(art.attack * sr));
  const invAttack = 1 / attackN;
  const gateSample = Math.max(1, Math.floor(ctx.gate * sr));
  const relStep = Math.exp(-1 / (art.relTau * sr));
  const total = ctx.samples;
  const buf = ctx.work;

  let p1 = 0;
  let p2 = 0.33;
  let p3 = 0.61;
  let psub = 0;
  let lp = ctx.rng.range(0, 1);

  const shape = art.shape;
  let released = false;
  let relEnv = 1;
  let envAtGate = 1;
  let cutoff = baseHz;
  let i = 0;
  for (; i < total; i++) {
    let env: number;
    if (!released && i < gateSample) {
      env = i < attackN ? i * invAttack : 1;
    } else {
      if (!released) {
        released = true;
        envAtGate = gateSample < attackN ? gateSample * invAttack : 1;
      }
      env = envAtGate * relEnv;
      relEnv *= relStep;
      if (relEnv < 0.0006) break;
    }

    // Slow LFO on the filter cutoff (control values only change once per sample).
    if (useLfo) {
      lp += lfoInc; if (lp >= 1) lp -= 1;
      const theta = TAU * lp;
      let wave = Math.sin(theta);
      if (shape > 0.01) wave += shape * 0.55 * Math.sin(2 * theta);
      cutoff = baseHz * Math.pow(2, depthOct * wave);
    } else {
      cutoff = baseHz;
    }

    // Detuned saw + pulse stack with optional grit noise.
    p1 += inc1; if (p1 >= 1) p1 -= 1;
    p2 += inc2; if (p2 >= 1) p2 -= 1;
    p3 += inc; if (p3 >= 1) p3 -= 1;
    let osc = 0.48 * oscSaw(p1, inc1) + 0.48 * oscSaw(p2, inc2) + pulseGain * oscPulse(p3, inc, 0.42);
    if (noiseAmt > 0) osc += noise.next() * noiseAmt;

    // Resonant low-pass, then the sine sub added after filtering.
    let sig = svf.process(osc, cutoff, q) * resComp * 0.9;
    psub += inc; if (psub >= 1) psub -= 1;
    sig += Math.sin(TAU * psub) * subGain * 0.75;

    // Drive stage: tanh saturation.
    buf[i] = Math.tanh(sig * drive) * 0.62 * env * (0.15 + 0.85 * Math.pow(vel, 1.15));
  }

  // DC blocker over the written region (tanh can introduce a small offset).
  const used = Math.min(total, i);
  let x1 = 0;
  let y1 = 0;
  for (let k = 0; k < used; k++) {
    const x = buf[k];
    const y = x - x1 + 0.996 * y1;
    x1 = x;
    y1 = y;
    buf[k] = y;
  }
  const fadeN = Math.min(200, used);
  for (let k = 0; k < fadeN; k++) buf[used - 1 - k] *= k / fadeN;
  ctx.mix(buf, { gain: 1, length: used });
}

const demoHalftime: NoteEvent[] = [
  // Half-time dubstep groove in E minor at 140 bpm (4 bars): wobble, slow, fast, triplet and growl.
  { note: 'E1', at: 0, duration: 1.25, velocity: 0.9, articulation: 'wobble' },
  { note: 'E1', at: 1.5, duration: 0.25, velocity: 0.78, articulation: 'fast' },
  { note: 'E1', at: 2, duration: 0.9, velocity: 0.86, articulation: 'wobble', params: { rate: 0.3 } },
  { note: 'G1', at: 3, duration: 0.5, velocity: 0.8, articulation: 'triplet' },
  { note: 'E1', at: 4, duration: 1.5, velocity: 0.92, articulation: 'wobble', params: { cutoff: 0.55 } },
  { note: 'D2', at: 5.75, duration: 0.5, velocity: 0.82, articulation: 'fast' },
  { note: 'E1', at: 6.5, duration: 0.75, velocity: 0.88, articulation: 'growl' },
  { note: 'E1', at: 7.5, duration: 0.4, velocity: 0.8, articulation: 'triplet' },
  { note: 'A1', at: 8, duration: 1, velocity: 0.9, articulation: 'wobble' },
  { note: 'A1', at: 9.25, duration: 0.5, velocity: 0.8, articulation: 'fast' },
  { note: 'E1', at: 10, duration: 1.25, velocity: 0.9, articulation: 'slow' },
  { note: 'E1', at: 11.5, duration: 0.4, velocity: 0.8, articulation: 'triplet' },
  { note: 'E1', at: 12, duration: 1.5, velocity: 0.94, articulation: 'wobble', params: { drive: 0.75 } },
  { note: 'G1', at: 13.75, duration: 0.5, velocity: 0.82, articulation: 'growl' },
  { note: 'E1', at: 14.5, duration: 1.4, velocity: 0.9, articulation: 'fast', params: { rate: 0.4 } },
];

const demoRiddim: NoteEvent[] = [
  // Syncopated riddim wub pattern in F minor at 140 bpm with a static sub underlay (3 bars).
  { note: 'F1', at: 0, duration: 0.75, velocity: 0.9, articulation: 'wobble' },
  { note: 'F1', at: 0, duration: 1.75, velocity: 0.74, articulation: 'sub' },
  { note: 'F1', at: 0.75, duration: 0.25, velocity: 0.8, articulation: 'fast' },
  { note: 'F1', at: 1.25, duration: 0.5, velocity: 0.86, articulation: 'growl' },
  { note: 'F1', at: 1.75, duration: 0.25, velocity: 0.78, articulation: 'triplet' },
  { note: 'Ab1', at: 2, duration: 0.75, velocity: 0.88, articulation: 'wobble' },
  { note: 'Ab1', at: 2, duration: 1.75, velocity: 0.72, articulation: 'sub' },
  { note: 'Ab1', at: 2.75, duration: 0.25, velocity: 0.8, articulation: 'fast' },
  { note: 'F1', at: 3, duration: 0.75, velocity: 0.86, articulation: 'slow' },
  { note: 'F1', at: 4, duration: 0.5, velocity: 0.9, articulation: 'triplet' },
  { note: 'F1', at: 4.5, duration: 0.5, velocity: 0.86, articulation: 'growl' },
  { note: 'F1', at: 5, duration: 0.75, velocity: 0.84, articulation: 'wobble' },
  { note: 'F1', at: 5, duration: 1.75, velocity: 0.74, articulation: 'sub' },
  { note: 'F1', at: 5.75, duration: 0.25, velocity: 0.8, articulation: 'fast' },
  { note: 'Bb1', at: 6, duration: 0.75, velocity: 0.88, articulation: 'wobble' },
  { note: 'Bb1', at: 6.75, duration: 0.5, velocity: 0.82, articulation: 'triplet' },
  { note: 'C2', at: 7.25, duration: 0.25, velocity: 0.8, articulation: 'fast' },
  { note: 'F1', at: 8, duration: 3.5, velocity: 0.92, articulation: 'growl' },
];

export const wobbleBass = defineInstrument({
  id: 'wobble-bass',
  name: 'Wobble Bass',
  family: 'electronic',
  description:
    'Dubstep and riddim wobble bass: detuned saws and a nasal pulse stack drive a resonant state-variable low-pass swung by a tempo-locked LFO, with a sine sub underneath and a heavy tanh drive stage.',
  tags: ['bass', 'dubstep', 'wobble', 'lfo', 'filter', 'aggressive', 'monophonic'],
  params: [
    {
      key: 'cutoff',
      label: 'Base Cutoff',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Centre frequency of the wobbling low-pass, from a dark rumble (0) to a bright, nasal sweep (1)',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0,
      max: 1,
      default: 0.33,
      step: 0.01,
      description: 'Amount of filter feedback at the cutoff; high values give the squelchy talking peak',
    },
    {
      key: 'rate',
      label: 'LFO Rate',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Multiplier on the articulation LFO speed, from half speed (0) through 1× (0.5) to 1.5× (1)',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Saturation into the tanh drive stage: from clean and round to distorted and screaming',
    },
    {
      key: 'depth',
      label: 'LFO Depth',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'How many octaves the LFO sweeps the cutoff; 0 leaves the filter static',
    },
    {
      key: 'sub',
      label: 'Sub Level',
      min: 0,
      max: 1,
      default: 0.16,
      step: 0.01,
      description: 'Level of the clean sine sub oscillator underneath the wobble',
    },
    {
      key: 'grit',
      label: 'Grit',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Noise fed into the oscillator stack before the filter for a dirty, textured growl',
    },
  ],
  articulations: [
    { id: 'wobble', label: 'Wobble', description: 'The classic 4 Hz "wub": deep resonant low-pass sweep with a balanced sub' },
    { id: 'slow', label: 'Slow', description: 'Half-speed 2 Hz wobble that yawns open and closed with a softer attack' },
    { id: 'fast', label: 'Fast', description: 'Rapid 8 Hz chatter with a slightly tighter sweep and snappier pulse' },
    { id: 'triplet', label: 'Triplet', description: '6 Hz skewed, lilting wobble that pushes against straight time' },
    { id: 'growl', label: 'Growl', description: 'Distorted, high-resonance 3.5 Hz growl with extra pulse and heavy grit noise' },
    { id: 'sub', label: 'Sub', description: 'Static deep sub bass with the filter parked low and no wobble at all' },
  ],
  defaultArticulation: 'wobble',
  tail: 0.6,
  gain: 0.95,
  demos: [
    { name: 'Half-Time Wub', bpm: 140, environment: 'studio', events: demoHalftime },
    { name: 'Riddim Wub Pattern', bpm: 140, environment: 'dry', events: demoRiddim },
  ],
  render: renderWobble,
});
