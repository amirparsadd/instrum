import {
  Noise,
  SVF,
  TAU,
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
 * Didgeridoo (yidaki).
 *
 * Lip-buzzed drone: a band-limited saw + pulse pair (the vibrating lips) feeds
 * a vocal-tract filter bank — a chesty low-pass and two resonant band-pass
 * formants that the player's mouth sweeps to make the "wah". A gentle drive
 * stage gives the growl. "Toot" overblows up an octave as a punchy burst,
 * "growl" adds vocal-fry amplitude roughness, and "drop" slackens the lips to
 * fall in pitch and darken at the end of the note.
 */

interface DidgArt {
  attack: number;
  release: number;
  /** Formant-centre multiplier. */
  centerMul: number;
  /** Depth of the "wah" formant sweep (0..1). */
  wahDepth: number;
  /** LFO rate as a multiple of the wobbleRate variable. */
  wahRateMul: number;
  /** Amplitude modulation depth of the wah (0..1). */
  amDepth: number;
  /** Pitch wobble in cents. */
  pitchWobble: number;
  brightAdd: number;
  driveAdd: number;
  dirtMul: number;
  /** Overblown octave burst amount (0..1). */
  toot: number;
  /** Vocal-fry growl amount (0..1). */
  growl: number;
  /** Semitones to fall at the end of the note. */
  drop: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, DidgArt> = {
  drone: {
    attack: 0.028,
    release: 0.1,
    centerMul: 1,
    wahDepth: 0.24,
    wahRateMul: 0.5,
    amDepth: 0.1,
    pitchWobble: 5,
    brightAdd: 0,
    driveAdd: 0,
    dirtMul: 1,
    toot: 0,
    growl: 0,
    drop: 0,
    gainMul: 1,
  },
  wobble: {
    attack: 0.03,
    release: 0.11,
    centerMul: 1.05,
    wahDepth: 1,
    wahRateMul: 1,
    amDepth: 0.62,
    pitchWobble: 16,
    brightAdd: 0.05,
    driveAdd: 0.1,
    dirtMul: 1.05,
    toot: 0,
    growl: 0,
    drop: 0,
    gainMul: 1.05,
  },
  toot: {
    attack: 0.012,
    release: 0.1,
    centerMul: 1.3,
    wahDepth: 0.2,
    wahRateMul: 0.7,
    amDepth: 0.1,
    pitchWobble: 5,
    brightAdd: 0.34,
    driveAdd: 0.32,
    dirtMul: 0.8,
    toot: 1,
    growl: 0,
    drop: 0,
    gainMul: 1.02,
  },
  growl: {
    attack: 0.03,
    release: 0.12,
    centerMul: 0.94,
    wahDepth: 0.42,
    wahRateMul: 0.9,
    amDepth: 0.3,
    pitchWobble: 9,
    brightAdd: 0.06,
    driveAdd: 0.5,
    dirtMul: 1.85,
    toot: 0,
    growl: 1,
    drop: 0,
    gainMul: 1.02,
  },
  drop: {
    attack: 0.028,
    release: 0.12,
    centerMul: 1,
    wahDepth: 0.26,
    wahRateMul: 0.5,
    amDepth: 0.12,
    pitchWobble: 5,
    brightAdd: -0.03,
    driveAdd: 0,
    dirtMul: 1.05,
    toot: 0,
    growl: 0,
    drop: 2.9,
    gainMul: 1,
  },
};

const DEFAULT_ART: DidgArt = ARTICULATIONS.drone!;

function renderDidgeridoo(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const n = ctx.samples;
  const gate = ctx.gate;

  // Didgeridoos live at 60–130 Hz. Keep low written notes as-is and fold notes
  // from around Bb3 upward down an octave so the drone always sounds deep.
  let f = ctx.frequency;
  if (ctx.note >= 58) f *= 0.5;
  f = clamp(f, 35, sr * 0.1);

  const formant = clamp01(ctx.p('formant', 0.55));
  const wobbleRate = clamp(ctx.p('wobbleRate', 2.8), 0.8, 8);
  const brightness = clamp01(ctx.p('brightness', 0.29) + 0.2 * (vel - 0.6) + art.brightAdd);
  const dirt = clamp01(ctx.p('dirt', 0.24));
  const drive = clamp01(ctx.p('drive', 0.34) + 0.3 * (vel - 0.6) + art.driveAdd);
  const fifth = clamp01(ctx.p('fifth', 0.25));

  const attack = art.attack * (1.15 - 0.3 * vel);
  const releaseTau = Math.max(0.005, art.release / 4.5);

  // ---- Envelope table -------------------------------------------------------
  const env = new Float32Array(n);
  const gateLevel = smoothstep(0, attack, gate);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t <= gate) {
      env[i] = smoothstep(0, attack, t) * (1 + 0.12 * Math.exp(-t / 0.03));
    } else {
      env[i] = gateLevel * Math.exp(-(t - gate) / releaseTau);
    }
  }

  // ---- Sources, formants, envelope -------------------------------------------
  const out = ctx.work;
  const pink = new Noise('pink', ctx.rng.fork());
  const white = new Noise('white', ctx.rng.fork());
  const svfLow = new SVF(sr, 'lp');
  const svfF1 = new SVF(sr, 'bp');
  const svfF2 = new SVF(sr, 'bp');
  const svfFry = new SVF(sr, 'lp');
  const svfGrowlMod = new SVF(sr, 'lp');

  // Fixed relative phases keep the lip-buzz spectrum consistent from note to
  // note (random phases can notch individual harmonics).
  let phSaw = 0.5;
  let phPulse = 0.25;
  let phFifth = 0;
  let phSub = 0.25;

  const pulseWidth = clamp(0.4 - 0.1 * brightness, 0.28, 0.44);
  const f1Base = (330 + 380 * formant) * art.centerMul;
  const q1 = 2.1 + 2.5 * formant;
  const q2 = 3.0;
  const wahRate = wobbleRate * art.wahRateMul;
  const tootLen = Math.min(0.27, Math.max(0.06, gate * 0.55));
  const dropStart = gate * 0.48;
  const fifthGain = fifth * 0.55;
  const noiseGain = dirt * art.dirtMul * 0.5;
  const preGain = 0.5 + drive * 1.75;

  for (let i = 0; i < n; i++) {
    const t = i / sr;

    // Wah LFO + (for growl) a rough vocal-fry modulator.
    const lfo = -Math.cos(TAU * wahRate * t);
    let semis = art.pitchWobble * 0.01 * lfo * art.wahDepth;
    let growlAm = 1;
    let growlF1 = 0;
    if (art.growl > 0) {
      const fry = clamp(svfFry.process(white.next(), 42, 0.7) * 9, -1, 1);
      growlAm = 1 + art.growl * (0.92 * fry - 0.08);
      growlF1 = clamp(svfGrowlMod.process(pink.next(), 13, 0.8) * 5, -1, 1) * art.growl;
    }

    // Toot: overblow an octave, open the formant and brighten for a burst.
    let tootAmt = 0;
    if (art.toot > 0) {
      tootAmt = smoothstep(0, 0.012, t) * (1 - smoothstep(tootLen, tootLen + 0.09, t)) * art.toot;
      semis += 12 * tootAmt;
    }
    // Drop: slacken the lips toward the end of the gate.
    let dropAmt = 0;
    if (art.drop > 0) {
      dropAmt = smoothstep(dropStart, gate, t);
      semis -= art.drop * dropAmt;
    }

    const inc = (f / sr) * Math.pow(2, semis / 12);

    // Lip-buzz source: saw + pulse (slightly detuned fifth layer, sub sine).
    const saw = oscSaw(phSaw, inc);
    phSaw += inc;
    if (phSaw >= 1) phSaw -= 1;
    const pulse = oscPulse(phPulse, inc, pulseWidth);
    phPulse += inc;
    if (phPulse >= 1) phPulse -= 1;
    // The sub adds weight to the fundamental without needing high oversampling.
    const sub = Math.sin(TAU * phSub);
    phSub += inc;
    if (phSub >= 1) phSub -= 1;

    let src = saw * 0.5 + pulse * (0.34 + 0.24 * brightness) + sub * 0.28;
    if (fifthGain > 0.001) {
      const incF = inc * 1.5;
      const fifthWave = oscPulse(phFifth, incF, 0.5);
      phFifth += incF;
      if (phFifth >= 1) phFifth -= 1;
      src += fifthWave * fifthGain * 0.7;
    }

    // Lip dirt / breath noise straight into the tract.
    const w = white.next();
    const p = pink.next();
    src += (w * 0.55 + p * 0.75) * noiseGain * (1 + 0.3 * lfo * art.amDepth);

    // Vocal tract: chest low-pass + two swept formant band-passes.
    const open = 1 + art.wahDepth * 0.55 * lfo + growlF1 * 0.16;
    const f1 = clamp(f1Base * open * (1 + 0.42 * tootAmt) * (1 - 0.24 * dropAmt), 120, sr * 0.4);
    const f2 = clamp(f1 * 2.55 + 70, 300, sr * 0.42);
    const low = svfLow.process(src, 150 + 130 * formant + 90 * tootAmt, 0.8);
    const r1 = svfF1.process(src, f1, q1);
    const r2 = svfF2.process(src, f2, q2);

    let y =
      low * 0.58 +
      r1 * (0.46 + 0.34 * formant) +
      r2 * (0.12 + 0.16 * brightness) +
      src * (0.18 - 0.08 * formant);
    // Reed-like saturation, stronger with drive and the growl articulation.
    y = Math.tanh(y * preGain * (1 + 0.25 * tootAmt) * growlAm);

    // Wobble louder as the mouth opens; bloom slightly during the toot.
    const am = 1 + art.amDepth * 0.45 * lfo * (1 - tootAmt * 0.6);
    out[i] = y * env[i]! * am * (1 + 0.28 * tootAmt) * (1 - 0.16 * dropAmt) * 0.74;
  }

  const velGain = (0.18 + 0.82 * Math.pow(vel, 1.1)) * art.gainMul;
  ctx.mix(out, { gain: velGain });
}

const demoTrance: NoteEvent[] = [
  { note: 'C2', at: 0, duration: 0.75, velocity: 0.88, articulation: 'drone' },
  { note: 'C2', at: 0.75, duration: 0.25, velocity: 0.62, articulation: 'drone' },
  { note: 'C2', at: 1, duration: 0.75, velocity: 0.8, articulation: 'wobble' },
  { note: 'C2', at: 1.75, duration: 0.25, velocity: 0.62, articulation: 'drone' },
  { note: 'C2', at: 2, duration: 0.5, velocity: 0.86, articulation: 'toot' },
  { note: 'C2', at: 2.5, duration: 0.5, velocity: 0.66, articulation: 'drone' },
  { note: 'C2', at: 3, duration: 0.5, velocity: 0.82, articulation: 'growl' },
  { note: 'C2', at: 3.5, duration: 0.5, velocity: 0.68, articulation: 'drone' },
  { note: 'C2', at: 4, duration: 0.75, velocity: 0.86, articulation: 'drone' },
  { note: 'C2', at: 4.75, duration: 0.25, velocity: 0.62, articulation: 'drone' },
  { note: 'C2', at: 5, duration: 1, velocity: 0.84, articulation: 'wobble' },
  { note: 'C2', at: 6, duration: 0.25, velocity: 0.7, articulation: 'drone' },
  { note: 'C2', at: 6.25, duration: 0.25, velocity: 0.72, articulation: 'drone' },
  { note: 'C2', at: 6.5, duration: 0.5, velocity: 0.86, articulation: 'toot' },
  { note: 'C2', at: 7, duration: 0.5, velocity: 0.8, articulation: 'growl' },
  { note: 'C2', at: 7.5, duration: 0.5, velocity: 0.7, articulation: 'drop' },
  { note: 'C2', at: 8, duration: 1.5, velocity: 0.86, articulation: 'wobble' },
  { note: 'C2', at: 9.5, duration: 0.5, velocity: 0.7, articulation: 'drone' },
  { note: 'C2', at: 10, duration: 1, velocity: 0.84, articulation: 'toot' },
  { note: 'C2', at: 11, duration: 5, velocity: 0.82, articulation: 'wobble' },
];

const demoOutback: NoteEvent[] = [
  { note: 'D2', at: 0, duration: 2, velocity: 0.84, articulation: 'drone' },
  { note: 'D2', at: 2, duration: 2, velocity: 0.82, articulation: 'wobble' },
  { note: 'D2', at: 4, duration: 1, velocity: 0.86, articulation: 'growl' },
  { note: 'A2', at: 5, duration: 0.5, velocity: 0.88, articulation: 'toot' },
  { note: 'D2', at: 5.5, duration: 1.5, velocity: 0.8, articulation: 'wobble' },
  { note: 'D2', at: 7, duration: 0.75, velocity: 0.82, articulation: 'drop' },
  { note: 'C2', at: 8, duration: 1.5, velocity: 0.84, articulation: 'drone' },
  { note: 'C2', at: 9.5, duration: 2.5, velocity: 0.86, articulation: 'wobble' },
  { note: 'D2', at: 12, duration: 1.25, velocity: 0.86, articulation: 'growl' },
  { note: 'D2', at: 13.25, duration: 2.75, velocity: 0.84, articulation: 'wobble' },
];

export const didgeridoo = defineInstrument({
  id: 'didgeridoo',
  name: 'Didgeridoo',
  family: 'woodwinds',
  description:
    'An Australian didgeridoo drone: lip-buzz saw and pulse sources driven through a swept vocal-tract formant for the wah-wobble, with overblown toot bursts, vocal-fry growls and falling pitch drops.',
  tags: ['australian', 'drone', 'world', 'didgeridoo', 'primal'],
  params: [
    {
      key: 'formant',
      label: 'Vocal Formant',
      min: 0,
      max: 1,
      default: 0.15,
      step: 0.01,
      description: 'Mouth-cavity formant position: deep "oo" (0) to open "ah" (1), plus resonance',
    },
    {
      key: 'wobbleRate',
      label: 'Wobble Rate',
      min: 0.8,
      max: 8,
      default: 2.8,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the wah formant wobble and the drone movement',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.03,
      step: 0.01,
      description: 'Dull, round drone (0) to bright, buzzy and pointed (1)',
    },
    {
      key: 'dirt',
      label: 'Breath / Dirt',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Lip noise and throat dirt mixed into the buzz',
    },
    {
      key: 'drive',
      label: 'Drive / Growl',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Saturation of the buzz: clean (0) to snarling (1)',
    },
    {
      key: 'fifth',
      label: 'Fifth Drone',
      min: 0,
      max: 1,
      default: 0.25,
      step: 0.01,
      description: 'Level of a parallel fifth (1.5×) layer humming alongside the fundamental',
    },
  ],
  articulations: [
    { id: 'drone', label: 'Drone', description: 'Steady lip buzz through a warm, gently moving formant' },
    { id: 'wobble', label: 'Wobble', description: 'Pulsing "wah-wah" formant sweep with pitch and level movement' },
    { id: 'toot', label: 'Toot', description: 'Overblown octave burst that punches in before settling back to the drone' },
    { id: 'growl', label: 'Growl', description: 'Rough vocal-fry growl with noisy amplitude pulsing and extra drive' },
    { id: 'drop', label: 'Drop', description: 'Pitch and formant sag downward at the end of the note' },
  ],
  defaultArticulation: 'drone',
  tail: 1.8,
  gain: 1,
  demos: [
    { name: 'Cave trance loop', bpm: 100, environment: 'cave', events: demoTrance },
    { name: 'Outback sunset', bpm: 84, environment: 'outdoor', events: demoOutback },
  ],
  render: renderDidgeridoo,
});
