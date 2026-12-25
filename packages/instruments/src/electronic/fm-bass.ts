import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  softClip,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * FM Bass — punchy digital FM bass with a sine sub layer.
 *
 * A single carrier/modulator pair with a fast-decaying modulation index gives
 * the bite; optional modulator feedback (growl) roughens it, a low-pass tames
 * it, and a phase-locked sine sub guarantees weight on small speakers. The
 * slide articulation bends the pitch up from an octave below with a smooth
 * exponential glide.
 */

interface BassArt {
  /** Scales the modulation index. */
  idxMul: number;
  /** Modulator self-feedback (0..1). */
  fb: number;
  /** Scales the sine sub level. */
  subMul: number;
  /** Scales the amplitude decay time. */
  decayMul: number;
  /** Scales the modulation-index decay time. */
  idxTauMul: number;
  /** Scales the saturation drive. */
  driveMul: number;
  /** Band-limited noise mixed into the FM path (growl grit). */
  noise: number;
  /** Sustain level while the key is held (0 = percussive). */
  sus: number;
  /** Amplitude attack in seconds. */
  attack: number;
  /** Ignore the key release and let the note decay percussively. */
  pluck: boolean;
  /** Release time constant after key-up in seconds. */
  relTau: number;
  /** Pitch glide start offset in semitones below the target note. */
  glideSemis: number;
}

const ARTICULATIONS: Record<string, BassArt> = {
  natural: { idxMul: 1, fb: 0, subMul: 1, decayMul: 1, idxTauMul: 1, driveMul: 1, noise: 0, sus: 0.72, attack: 0.003, pluck: false, relTau: 0.035, glideSemis: 0 },
  growl: { idxMul: 1.9, fb: 0.72, subMul: 0.85, decayMul: 1.05, idxTauMul: 1.25, driveMul: 1.8, noise: 0.24, sus: 0.8, attack: 0.002, pluck: false, relTau: 0.04, glideSemis: 0 },
  sub: { idxMul: 0.16, fb: 0, subMul: 1.65, decayMul: 1.25, idxTauMul: 0.6, driveMul: 0.72, noise: 0, sus: 0.86, attack: 0.006, pluck: false, relTau: 0.055, glideSemis: 0 },
  pluck: { idxMul: 1.3, fb: 0.18, subMul: 0.78, decayMul: 0.3, idxTauMul: 0.42, driveMul: 1.05, noise: 0, sus: 0, attack: 0.001, pluck: true, relTau: 0.02, glideSemis: 0 },
  slide: { idxMul: 1.08, fb: 0.04, subMul: 1.05, decayMul: 1.05, idxTauMul: 0.9, driveMul: 1.05, noise: 0, sus: 0.76, attack: 0.004, pluck: false, relTau: 0.04, glideSemis: 12 },
};

const DEFAULT_ART: BassArt = ARTICULATIONS.natural!;

function renderBass(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const f0 = clamp(ctx.frequency, 20, 1400);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const ratio = clamp(ctx.p('ratio', 1), 0.5, 4);
  const indexParam = clamp01(ctx.p('index', 0.66));
  const decay = clamp01(ctx.p('decay', 0.61));
  const drive = clamp01(ctx.p('drive', 0.35));
  const subLevel = clamp01(ctx.p('sub', 0.5));
  const tone = clamp01(ctx.p('tone', 0.34));

  const nyq = sr * 0.5;
  const modFreq = f0 * ratio;
  const maxIdx = Math.max(0.3, (sr * 0.44 - f0) / Math.max(1, modFreq) - 1);
  const idxBase = clamp((0.55 + 4.2 * indexParam + 1.5 * vel) * art.idxMul * (0.55 + 0.45 * vel), 0, Math.min(11, maxIdx));

  const tauAmp = art.pluck
    ? clamp(0.06 + decay * 0.22, 0.03, 0.9)
    : clamp((0.05 + decay * 0.75) * art.decayMul, 0.025, 2.5);
  const tauIdx = clamp((0.025 + 0.15 * indexParam + 0.06 * decay) * art.idxTauMul, 0.008, 0.8);
  const ampStep = Math.exp(-1 / (tauAmp * sr));
  const idxStep = Math.exp(-1 / (tauIdx * sr));
  const relStep = Math.exp(-1 / (art.relTau * sr));
  const glideStep = Math.exp(-1 / (0.03 * sr));

  const attackN = Math.max(1, Math.floor(art.attack * sr));
  const invAttack = 1 / attackN;

  const cutoff = clamp((85 + Math.pow(tone, 1.35) * 3600) * (0.65 + 0.5 * vel), 75, nyq * 0.9);
  const lp = new Biquad(sr, 'lowpass', cutoff, 0.82 + 0.3 * tone);

  // Decay also shapes how far the held note settles: short decay = plucky, long = full sustain.
  const sus = art.sus * (0.5 + 0.55 * decay);

  const subGain = (0.25 + 0.75 * subLevel) * 0.95 * art.subMul;
  const d = (0.95 + drive * 4.2) * art.driveMul;
  const outGain = 0.66 * (0.15 + 0.85 * Math.pow(vel, 1.15));

  const noiseAmt = art.noise * (0.45 + 0.75 * vel);
  const noise = noiseAmt > 0 ? new Noise('white', ctx.rng.fork()) : null;

  const gateSample = Math.max(1, Math.floor(ctx.gate * sr));
  const total = ctx.samples;
  const buf = ctx.work;

  const baseInc = f0 / sr;
  const useGlide = art.glideSemis > 0;
  const glideDepth = useGlide ? 1 - Math.pow(2, -art.glideSemis / 12) : 0;

  let pc = 0;
  let pm = 0;
  let prevM = 0;
  let ampDecay = 1;
  let idxEnv = 1;
  let glide = 1;
  let released = false;
  let envAtGate = 0;
  let relEnv = 1;

  let i = 0;
  for (; i < total; i++) {
    // Gliding phase increments (linear-in-frequency rise from the start pitch).
    let inc = baseInc;
    if (useGlide) {
      inc = baseInc * (1 - glideDepth * glide);
      glide *= glideStep;
    }
    const mi = inc * ratio;
    pc += inc; if (pc >= 1) pc -= 1;
    pm += mi; if (pm >= 1) pm -= 1;

    // Amplitude envelope.
    let env: number;
    if (art.pluck) {
      env = i < attackN ? i * invAttack : (ampDecay > 1e-5 ? ampDecay : 0);
      if (i >= attackN) ampDecay *= ampStep;
    } else {
      const shaped = sus + (1 - sus) * ampDecay;
      if (!released && i < gateSample) {
        env = (i < attackN ? i * invAttack : 1) * shaped;
        if (i >= attackN) ampDecay *= ampStep;
      } else {
        if (!released) {
          released = true;
          envAtGate = (gateSample < attackN ? gateSample * invAttack : 1) * shaped;
        }
        env = envAtGate * relEnv;
        relEnv *= relStep;
      }
    }
    if (env < 2e-4 && i > attackN) break;

    const idx = idxBase * (0.1 + 0.9 * idxEnv);
    idxEnv *= idxStep;

    // 2-op FM with optional feedback on the modulator.
    const m = Math.sin(TAU * pm + art.fb * 1.35 * prevM);
    prevM = m;
    const carrier = Math.sin(TAU * pc + idx * m);
    const sub = Math.sin(TAU * pc);

    let sig = lp.process(carrier) * 0.85 + sub * subGain;
    if (noise) sig += noise.next() * noiseAmt;

    buf[i] = softClip(sig, d) * outGain * env;
  }

  // DC blocker over the written region (FM and tanh can leave a small offset).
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
  // Safety fade on the last few milliseconds that were actually written.
  const fadeN = Math.min(240, used);
  for (let k = 0; k < fadeN; k++) {
    buf[used - 1 - k] *= k / fadeN;
  }
  ctx.mix(buf, { gain: 1, length: used });
}

const demoFunk: NoteEvent[] = [
  // Syncopated E-dorian bass groove at 104 bpm (4 bars): natural, pluck, slide, growl.
  { note: 'E2', at: 0, duration: 0.75, velocity: 0.86, articulation: 'natural' },
  { note: 'G2', at: 1.25, duration: 0.25, velocity: 0.7, articulation: 'pluck' },
  { note: 'A2', at: 1.75, duration: 0.5, velocity: 0.78, articulation: 'slide' },
  { note: 'D2', at: 2.5, duration: 0.25, velocity: 0.64, articulation: 'pluck' },
  { note: 'E2', at: 3.25, duration: 0.5, velocity: 0.82, articulation: 'growl' },
  { note: 'E2', at: 4, duration: 0.5, velocity: 0.84, articulation: 'natural' },
  { note: 'B2', at: 4.5, duration: 0.25, velocity: 0.68, articulation: 'pluck' },
  { note: 'A2', at: 5, duration: 0.75, velocity: 0.78, articulation: 'slide' },
  { note: 'G2', at: 5.75, duration: 0.25, velocity: 0.64, articulation: 'pluck' },
  { note: 'E2', at: 6.5, duration: 0.5, velocity: 0.84, articulation: 'growl' },
  { note: 'A1', at: 8, duration: 0.75, velocity: 0.84, articulation: 'natural' },
  { note: 'D2', at: 9, duration: 0.25, velocity: 0.68, articulation: 'pluck' },
  { note: 'A2', at: 9.75, duration: 0.5, velocity: 0.76, articulation: 'slide' },
  { note: 'G2', at: 10.5, duration: 0.25, velocity: 0.66, articulation: 'pluck' },
  { note: 'E2', at: 11.25, duration: 0.75, velocity: 0.82, articulation: 'growl' },
  { note: 'E2', at: 12.5, duration: 0.5, velocity: 0.86, articulation: 'natural' },
  { note: 'G2', at: 13.25, duration: 0.25, velocity: 0.72, articulation: 'pluck' },
  { note: 'A2', at: 13.75, duration: 1.5, velocity: 0.8, articulation: 'slide' },
];

const demoSub: NoteEvent[] = [
  // Sub-heavy 808-style line in F minor at 128 bpm: sliding 808 sweeps with sub and growl answers.
  { note: 'F1', at: 0, duration: 1.5, velocity: 0.86, articulation: 'slide' },
  { note: 'F1', at: 1.5, duration: 0.5, velocity: 0.8, articulation: 'sub' },
  { note: 'Ab1', at: 2, duration: 1.25, velocity: 0.82, articulation: 'sub' },
  { note: 'F1', at: 3.25, duration: 0.5, velocity: 0.76, articulation: 'growl' },
  { note: 'F1', at: 4, duration: 1.5, velocity: 0.86, articulation: 'slide' },
  { note: 'C2', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'sub' },
  { note: 'Db2', at: 6, duration: 1, velocity: 0.82, articulation: 'sub', params: { ratio: 1.5 } },
  { note: 'Ab1', at: 7, duration: 0.75, velocity: 0.8, articulation: 'growl' },
  { note: 'F1', at: 8, duration: 1.75, velocity: 0.88, articulation: 'slide' },
  { note: 'F1', at: 9.75, duration: 0.25, velocity: 0.7, articulation: 'pluck' },
  { note: 'Eb1', at: 10, duration: 0.75, velocity: 0.84, articulation: 'sub' },
  { note: 'F1', at: 10.75, duration: 0.75, velocity: 0.8, articulation: 'sub' },
  { note: 'Ab1', at: 11.5, duration: 0.5, velocity: 0.78, articulation: 'growl' },
  { note: 'C2', at: 12, duration: 1, velocity: 0.8, articulation: 'sub' },
  { note: 'Db2', at: 13, duration: 0.75, velocity: 0.82, articulation: 'slide' },
  { note: 'F1', at: 13.75, duration: 1.5, velocity: 0.86, articulation: 'slide' },
];

export const fmBass = defineInstrument({
  id: 'fm-bass',
  name: 'FM Bass',
  family: 'electronic',
  description:
    'Punchy digital FM bass: a two-operator carrier and modulator with a snapping index decay, optional feedback growl, tone-shaping low-pass and a phase-locked sine sub for weight.',
  tags: ['fm', 'bass', 'digital', 'punchy', 'monophonic', 'sub'],
  params: [
    {
      key: 'ratio',
      label: 'Modulator Ratio',
      min: 0.5,
      max: 4,
      default: 1,
      step: 0.01,
      description: 'Frequency ratio of the modulator to the carrier: 1 is round and hollow, 2 is metallic and 1.5 is funky and nasal',
    },
    {
      key: 'index',
      label: 'FM Index',
      min: 0,
      max: 1,
      default: 0.66,
      step: 0.01,
      description: 'How hard the modulator drives the carrier at the attack; decays quickly for that digital snap',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 0.61,
      step: 0.01,
      description: 'Length of the amplitude decay while the note is held',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.35,
      step: 0.01,
      description: 'Saturation amount after the oscillator and sub mix; adds warmth and aggression',
    },
    {
      key: 'sub',
      label: 'Sub Level',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Level of the pure sine sub oscillator locked to the note fundamental',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.34,
      step: 0.01,
      description: 'Low-pass cutoff on the FM carrier: from dark and muffled (0) to open and biting (1)',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Rounded FM bass with a quick bite and a steady, warm sustain' },
    { id: 'growl', label: 'Growl', description: 'Aggressive high-index FM with modulator feedback, heavy drive and gritty noise' },
    { id: 'sub', label: 'Sub', description: 'Deep, sine-heavy sub bass with almost no FM edge and a long, solid sustain' },
    { id: 'pluck', label: 'Pluck', description: 'Short percussive FM pluck that decays to silence regardless of key hold' },
    { id: 'slide', label: 'Slide', description: 'Portamento bass that bends up into pitch from an octave below' },
  ],
  defaultArticulation: 'natural',
  tail: 0.7,
  gain: 0.95,
  demos: [
    { name: 'Funk Servo', bpm: 104, environment: 'studio', events: demoFunk },
    { name: '808 Sub Glide', bpm: 128, environment: 'dry', events: demoSub },
  ],
  render: renderBass,
});
