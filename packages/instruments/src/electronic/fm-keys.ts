import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  panGains,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * FM Tine Keys — DX7-style digital electric piano.
 *
 * Two parallel FM paths per voice: a warm self-modulated 1:1 sine body for the
 * electric-piano weight, and a glassy tine carrier (mostly 14× the note) that
 * is phase-modulated by the same fundamental modulator and snaps away within
 * tens of milliseconds — the classic "ping" of digital tine keys. A pure
 * two-octave bell partial adds sparkle. Two voices are detuned left/right for
 * stereo chorus, with a band-passed noise click for the hammer.
 */

interface KeysArt {
  /** Scales the tine modulation index. */
  tineMul: number;
  /** Scales the tine amplitude. */
  tineLevel: number;
  /** Scales the tine decay time. */
  tineTauMul: number;
  /** Scales the body decay time. */
  decayMul: number;
  /** Sustain floor while the key is held. */
  sus: number;
  /** Scales the hammer click noise. */
  clickMul: number;
  /** Scales detune between the two stereo voices. */
  detuneMul: number;
  /** Scales stereo width. */
  widthMul: number;
  /** Release time constant in seconds. */
  relTau: number;
  /** Attack ramp in seconds. */
  attack: number;
  /** Scales the glassy bell partial. */
  bellMul: number;
}

const ARTICULATIONS: Record<string, KeysArt> = {
  natural: { tineMul: 1, tineLevel: 1, tineTauMul: 1, decayMul: 1, sus: 0.09, clickMul: 1, detuneMul: 1, widthMul: 1, relTau: 0.075, attack: 0.0015, bellMul: 1 },
  bright: { tineMul: 1.55, tineLevel: 1.3, tineTauMul: 1.25, decayMul: 1.05, sus: 0.1, clickMul: 1.35, detuneMul: 1.1, widthMul: 1.05, relTau: 0.065, attack: 0.001, bellMul: 1.5 },
  soft: { tineMul: 0.38, tineLevel: 0.45, tineTauMul: 0.7, decayMul: 1.12, sus: 0.075, clickMul: 0.22, detuneMul: 0.8, widthMul: 0.8, relTau: 0.12, attack: 0.004, bellMul: 0.3 },
  bell: { tineMul: 1.25, tineLevel: 1.7, tineTauMul: 3.4, decayMul: 1.45, sus: 0.035, clickMul: 1.45, detuneMul: 1.25, widthMul: 1.2, relTau: 0.3, attack: 0.001, bellMul: 2.3 },
  muted: { tineMul: 0.9, tineLevel: 0.9, tineTauMul: 0.38, decayMul: 0.2, sus: 0, clickMul: 0.9, detuneMul: 0.6, widthMul: 0.7, relTau: 0.05, attack: 0.0015, bellMul: 0.5 },
  chorus: { tineMul: 0.88, tineLevel: 0.95, tineTauMul: 1.35, decayMul: 1.15, sus: 0.1, clickMul: 0.65, detuneMul: 2.7, widthMul: 1.5, relTau: 0.13, attack: 0.003, bellMul: 0.85 },
};

const DEFAULT_ART: KeysArt = ARTICULATIONS.natural!;

function renderKeys(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const nyq = sr * 0.5;
  const f0 = clamp(ctx.frequency, 20, sr * 0.2);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const tineVar = clamp01(ctx.p('tine', 0.66));
  const decay = clamp01(ctx.p('decay', 0.55));
  const tone = clamp01(ctx.p('tone', 0.71));
  const detune = clamp01(ctx.p('detune', 0.3));
  const click = clamp01(ctx.p('click', 0.35));
  const bellVar = clamp01(ctx.p('bell', 0.35));
  const width = clamp01(ctx.p('width', 0.55)) * art.widthMul;

  const total = ctx.samples;
  const left = ctx.out.left;
  const right = ctx.out.right;

  // Tine carrier ratio: 14:1 classic tine, folded down for very high notes.
  let tineRatio = 14;
  if (f0 * tineRatio > nyq * 0.82) tineRatio = Math.floor((nyq * 0.82) / f0);
  const tineOn = tineRatio >= 4;
  const tineFreq = f0 * Math.max(1, tineRatio);
  const maxTineIdx = Math.max(0.1, (nyq * 0.9 - tineFreq) / f0 - 1);
  const idxTineBase = clamp((0.35 + 2.7 * tineVar + 1.25 * vel) * art.tineMul, 0, Math.min(6.5, maxTineIdx));
  const idxBodyBase = clamp(0.32 + 1.1 * (0.35 + 0.65 * tone) + 0.6 * vel, 0.2, 2.6);

  const bellOn = f0 * 4 <= nyq * 0.82;
  const bellGain = bellOn ? 0.32 * bellVar * art.bellMul * (0.4 + 0.6 * vel) : 0;
  const tineGain = tineOn ? 0.54 * art.tineLevel * (0.35 + 0.65 * tineVar) * (0.4 + 0.6 * vel) : 0;

  // Decay times.
  const pitchScale = clamp(Math.pow(262 / f0, 0.32), 0.42, 1.9);
  const bodyTau = clamp((0.3 + 1.65 * decay) * art.decayMul * pitchScale, 0.05, 5);
  const tineAmpTau = clamp((0.03 + 0.085 * tineVar + 0.06 * bellVar) * art.tineTauMul * pitchScale, 0.012, 2.6);
  const tineIdxTau = clamp(0.018 + 0.055 * tineVar, 0.008, 0.4);
  const bodyIdxTau = clamp(0.07 + 0.4 * decay, 0.025, 0.9);
  const bellTau = clamp(bodyTau * 0.42, 0.08, 3);
  const sus = art.sus;

  const ampStep = Math.exp(-1 / (bodyTau * sr));
  const tineAmpStep = Math.exp(-1 / (tineAmpTau * sr));
  const tineIdxStep = Math.exp(-1 / (tineIdxTau * sr));
  const bodyIdxStep = Math.exp(-1 / (bodyIdxTau * sr));
  const bellStep = Math.exp(-1 / (bellTau * sr));
  const relTau = art.relTau * (0.65 + 0.7 * decay);
  const relStep = Math.exp(-1 / (relTau * sr));
  const gateSample = Math.max(1, Math.floor(ctx.gate * sr));

  const attackN = Math.max(1, Math.floor(art.attack * sr));
  const invAttack = 1 / attackN;

  // Tone: low-pass on both voices.
  const cutoff = clamp(420 + Math.pow(tone, 1.4) * 8200, 300, nyq * 0.92);
  const lpA = new Biquad(sr, 'lowpass', cutoff, 0.72);
  const lpB = new Biquad(sr, 'lowpass', cutoff, 0.72);

  // Detuned stereo pair.
  const cents = (0.8 + detune * 12) * art.detuneMul;
  const spread = clamp01(width) * 0.95;
  const [glA, grA] = panGains(-spread);
  const [glB, grB] = panGains(spread);
  const incA = (f0 * Math.pow(2, -cents / 1200)) / sr;
  const incB = (f0 * Math.pow(2, cents / 1200)) / sr;
  const incTineA = tineOn ? incA * tineRatio : 0;
  const incTineB = tineOn ? incB * tineRatio : 0;
  const incBellA = bellOn ? incA * 4 : 0;
  const incBellB = bellOn ? incB * 4 : 0;

  const rng = ctx.rng;
  let pcA = rng.range(0, 1);
  let pcB = pcA + 0.35 + rng.range(-0.05, 0.05);
  let ptA = rng.range(0, 1);
  let ptB = ptA + 0.27;
  let pbA = rng.range(0, 1);
  let pbB = pbA + 0.33;
  pcB -= Math.floor(pcB);

  const master = 0.36 * (0.15 + 0.85 * Math.pow(vel, 1.15));

  let ampDecay = 1;
  let tineAmp = 1;
  let tineIdxEnv = 1;
  let bodyIdxEnv = 1;
  let bellEnv = 1;
  let released = false;
  let relEnv = 1;
  let envAtGate = 0;

  const sine = Math.sin;
  let i = 0;
  for (; i < total; i++) {
    // Envelope.
    let env: number;
    if (!released && i < gateSample) {
      env = (i < attackN ? i * invAttack : 1) * (sus + (1 - sus) * ampDecay);
      ampDecay *= ampStep;
    } else {
      if (!released) {
        released = true;
        envAtGate = (gateSample < attackN ? gateSample * invAttack : 1) * (sus + (1 - sus) * ampDecay);
      }
      env = envAtGate * relEnv;
      relEnv *= relStep;
    }
    if (
      i > attackN &&
      tineAmp < 0.003 &&
      ((released && relEnv < 0.0005) || (!released && sus <= 0.001 && ampDecay < 0.0005))
    ) {
      break;
    }

    // Phases (all increments are < 1 after frequency clamping).
    pcA += incA; if (pcA >= 1) pcA -= 1;
    pcB += incB; if (pcB >= 1) pcB -= 1;

    // 1:1 body modulation uses the carrier phase as its own modulator: the
    // classic zero-mean "PM saw" shape that gives the tine EP its warm body.
    const idxB = idxBodyBase * (0.18 + 0.82 * bodyIdxEnv);
    const mA = sine(TAU * pcA);
    const mB = sine(TAU * pcB);
    let a = sine(TAU * pcA + idxB * mA);
    let b = sine(TAU * pcB + idxB * mB);

    if (tineOn) {
      ptA += incTineA; if (ptA >= 1) ptA -= 1;
      ptB += incTineB; if (ptB >= 1) ptB -= 1;
      const idxT = idxTineBase * (0.12 + 0.88 * tineIdxEnv);
      const tg = tineGain * tineAmp;
      a += sine(TAU * ptA + idxT * mA) * tg;
      b += sine(TAU * ptB + idxT * mB) * tg;
    }

    if (bellOn) {
      pbA += incBellA; if (pbA >= 1) pbA -= 1;
      pbB += incBellB; if (pbB >= 1) pbB -= 1;
      const bg = bellGain * bellEnv;
      a += sine(TAU * pbA + 0.6 * idxB * mA) * bg;
      b += sine(TAU * pbB + 0.6 * idxB * mB) * bg;
    }

    const fa = lpA.process(a);
    const fb = lpB.process(b);
    const envMaster = env * master * (i < attackN ? i * invAttack : 1);
    left[i] += (glA * fa + glB * fb) * envMaster;
    right[i] += (grA * fa + grB * fb) * envMaster;

    tineAmp *= tineAmpStep;
    tineIdxEnv *= tineIdxStep;
    bodyIdxEnv *= bodyIdxStep;
    bellEnv *= bellStep;
  }

  // Hammer / tine click.
  const clickAmt = click * art.clickMul * (0.25 + 0.75 * vel);
  if (clickAmt > 0.01) {
    const burstLen = Math.min(total, Math.floor(0.036 * sr));
    const band = new Biquad(sr, 'bandpass', clamp(2100 + 2400 * tineVar, 1200, Math.min(6500, nyq * 0.8)), 0.9);
    const noise = new Noise('white', rng);
    const work = ctx.work;
    const tau = 0.0038;
    for (let k = 0; k < burstLen; k++) {
      const t = k / sr;
      const e = Math.exp(-t / tau) * (1 - Math.exp(-t / 0.00025));
      work[k] = band.process(noise.next()) * e;
    }
    ctx.mix(work, { gain: 1.25 * clickAmt, pan: 0, length: burstLen });
  }

  // Smooth fade over the final fraction of a second so long ringing keys that
  // reach the buffer end never cut off abruptly.
  const fadeN = Math.min(total, Math.floor(0.32 * sr));
  for (let k = 0; k < fadeN; k++) {
    const g = k / fadeN;
    const idx = total - 1 - k;
    left[idx] *= g;
    right[idx] *= g;
  }
}

const demoBallad: NoteEvent[] = [
  // Fmaj7 → Dm7 → Bbmaj7 → C: 80s ballad chords with a bell-tine arpeggio on top (bpm 88, 4 bars).
  { note: 'F2', at: 0, duration: 3.5, velocity: 0.64, articulation: 'natural' },
  { note: 'A3', at: 0, duration: 3.5, velocity: 0.54, articulation: 'soft', pan: -0.15 },
  { note: 'E4', at: 0, duration: 3.5, velocity: 0.58, articulation: 'natural', pan: 0.15 },
  { note: 'C5', at: 1.5, duration: 1, velocity: 0.68, articulation: 'bell', pan: 0.25 },
  { note: 'D2', at: 4, duration: 3.5, velocity: 0.64, articulation: 'natural' },
  { note: 'F3', at: 4, duration: 3.5, velocity: 0.55, articulation: 'soft', pan: -0.15 },
  { note: 'C4', at: 4, duration: 3.5, velocity: 0.58, articulation: 'natural', pan: 0.1 },
  { note: 'D5', at: 6, duration: 1.25, velocity: 0.68, articulation: 'chorus', pan: -0.2 },
  { note: 'Bb1', at: 8, duration: 3.5, velocity: 0.66, articulation: 'natural' },
  { note: 'D3', at: 8, duration: 3.5, velocity: 0.55, articulation: 'soft', pan: -0.15 },
  { note: 'A3', at: 8, duration: 3.5, velocity: 0.57, articulation: 'natural', pan: 0.12 },
  { note: 'D5', at: 9.5, duration: 1, velocity: 0.66, articulation: 'bell', pan: 0.25 },
  { note: 'C5', at: 10.5, duration: 1.5, velocity: 0.62, articulation: 'soft', pan: -0.1 },
  { note: 'C2', at: 12, duration: 3.5, velocity: 0.64, articulation: 'natural' },
  { note: 'G3', at: 12, duration: 3.5, velocity: 0.55, articulation: 'soft', pan: -0.15 },
  { note: 'Bb3', at: 12, duration: 3.5, velocity: 0.57, articulation: 'natural', pan: 0.12 },
  { note: 'E4', at: 13.5, duration: 1, velocity: 0.64, articulation: 'chorus', pan: -0.15 },
  { note: 'A4', at: 14.5, duration: 1.5, velocity: 0.68, articulation: 'bright', pan: 0.2 },
];

const demoArp: NoteEvent[] = [
  // D-minor tine arpeggio with widescreen chorus and a glassy bell cadence (bpm 88, 3 bars).
  { note: 'D3', at: 0, duration: 0.5, velocity: 0.66, articulation: 'bright' },
  { note: 'A3', at: 0.5, duration: 0.5, velocity: 0.56, articulation: 'soft', pan: -0.2 },
  { note: 'D4', at: 1, duration: 0.5, velocity: 0.64, articulation: 'natural', pan: 0.1 },
  { note: 'F4', at: 1.5, duration: 0.5, velocity: 0.68, articulation: 'bright', pan: 0.2 },
  { note: 'A4', at: 2, duration: 0.5, velocity: 0.7, articulation: 'bell', pan: -0.15 },
  { note: 'F4', at: 2.5, duration: 0.5, velocity: 0.58, articulation: 'soft', pan: 0.25 },
  { note: 'D4', at: 3, duration: 0.5, velocity: 0.62, articulation: 'natural', pan: -0.1 },
  { note: 'A3', at: 3.5, duration: 0.5, velocity: 0.56, articulation: 'soft', pan: 0.2 },
  { note: 'G2', at: 4, duration: 0.75, velocity: 0.68, articulation: 'chorus' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.62, articulation: 'natural', pan: 0.15 },
  { note: 'B4', at: 5, duration: 0.5, velocity: 0.68, articulation: 'bell', pan: -0.25 },
  { note: 'G4', at: 5.5, duration: 0.5, velocity: 0.58, articulation: 'soft', pan: 0.2 },
  { note: 'Bb2', at: 6, duration: 0.75, velocity: 0.66, articulation: 'natural' },
  { note: 'F4', at: 6.5, duration: 0.5, velocity: 0.62, articulation: 'natural', pan: 0.15 },
  { note: 'C5', at: 7, duration: 0.5, velocity: 0.68, articulation: 'bright', pan: -0.2 },
  { note: 'C4', at: 7.5, duration: 0.5, velocity: 0.58, articulation: 'soft', pan: 0.2 },
  { note: 'D5', at: 8, duration: 4, velocity: 0.7, articulation: 'bell', pan: 0.05 },
  { note: 'A3', at: 8, duration: 4, velocity: 0.6, articulation: 'chorus', pan: -0.1 },
];

export const fmKeys = defineInstrument({
  id: 'fm-keys',
  name: 'FM Tine Keys',
  family: 'electronic',
  description:
    'DX7-style digital electric piano: a glassy 14:1 tine ping snaps over a warm self-modulated sine body, with a pure bell partial, hammer click and detuned stereo chorus voices.',
  tags: ['fm', 'keys', 'electric-piano', 'tine', 'glassy', 'polyphonic'],
  params: [
    {
      key: 'tine',
      label: 'Tine Brightness',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How hard the high 14:1 tine is modulated: from soft and rounded to bright, glassy and bell-like',
    },
    {
      key: 'decay',
      label: 'Body Decay',
      min: 0,
      max: 1,
      default: 0.9,
      step: 0.01,
      description: 'Length of the warm body ring-out and the release tail',
    },
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'Low-pass cutoff and body modulation depth: dark and mellow (0) to open and brilliant (1)',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 1,
      default: 0.02,
      step: 0.01,
      description: 'Detune between the paired left/right voices, producing chorus beating and width',
    },
    {
      key: 'click',
      label: 'Tine Click',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'Band-passed hammer noise at the attack that gives the tine its percussive bite',
    },
    {
      key: 'bell',
      label: 'Bell Layer',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'Level of the pure two-octave glassy bell partial that shimmers over the body',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.95,
      step: 0.01,
      description: 'How far the detuned voices spread across the stereo field',
    },
  ],
  articulations: [
    { id: 'natural', label: 'Natural', description: 'Balanced digital electric piano: round body with a clean glassy tine attack' },
    { id: 'bright', label: 'Bright', description: 'Hotter tine index, louder ping and a harder click for cutting solos' },
    { id: 'soft', label: 'Soft', description: 'Mellow tine dialled back, gentle attack and a rounded, darker body' },
    { id: 'bell', label: 'Bell', description: 'Long ringing glassy tine with a boosted two-octave bell partial and a slow release' },
    { id: 'muted', label: 'Muted', description: 'Short, damped tine key that dies away quickly regardless of how long it is held' },
    { id: 'chorus', label: 'Chorus', description: 'Wide, strongly detuned stereo pair with slow lush beating for pads and chords' },
  ],
  defaultArticulation: 'natural',
  tail: 3.5,
  gain: 0.9,
  demos: [
    { name: 'Ballad Tines', bpm: 88, environment: 'plate', events: demoBallad },
    { name: 'Glass Arpeggio', bpm: 88, environment: 'studio', events: demoArp },
  ],
  render: renderKeys,
});
