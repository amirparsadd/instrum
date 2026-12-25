import {
  SVF,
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
 * Synth Brass Stack — classic polyphonic analog brass.
 *
 * Three detuned polyBLEP saws plus a nasal pulse wave run through a resonant
 * low-pass with a slow filter envelope ("brass bloom"): the cutoff opens with
 * the attack and settles back as the note sustains. Left/right saws are mixed
 * with opposite offsets for a built-in chorus width, and a soft tanh stage
 * glues the stack together.
 */

interface BrassArt {
  /** Multiplies the base filter cutoff. */
  cutMul: number;
  /** Multiplies the filter envelope depth. */
  fenvMul: number;
  /** Base bloom attack in seconds. */
  bloomTime: number;
  /** How many seconds the Attack variable adds to the bloom. */
  bloomVar: number;
  /** Filter envelope sustain level. */
  fSus: number;
  /** Multiplies the filter envelope decay time. */
  fTauMul: number;
  /** Amplitude sustain level. */
  ampSus: number;
  /** Multiplies the amplitude decay time. */
  ampTauMul: number;
  /** Release time constant in seconds. */
  relTau: number;
  /** Pulse oscillator level. */
  pulseMix: number;
  /** Multiplies stereo width. */
  widthMul: number;
  /** Output saturation drive. */
  drive: number;
  /** Per-articulation loudness trim so cuts stay balanced across a mix. */
  level: number;
}

const ARTICULATIONS: Record<string, BrassArt> = {
  brass: { cutMul: 1, fenvMul: 1, bloomTime: 0.018, bloomVar: 0.16, fSus: 0.3, fTauMul: 1, ampSus: 0.82, ampTauMul: 1, relTau: 0.07, pulseMix: 1, widthMul: 1, drive: 1.15, level: 1 },
  stab: { cutMul: 1.1, fenvMul: 1.35, bloomTime: 0.004, bloomVar: 0.035, fSus: 0.12, fTauMul: 0.45, ampSus: 0.42, ampTauMul: 0.5, relTau: 0.045, pulseMix: 1.2, widthMul: 1.05, drive: 1.35, level: 0.95 },
  swell: { cutMul: 0.9, fenvMul: 1.15, bloomTime: 0.28, bloomVar: 0.5, fSus: 0.55, fTauMul: 1.4, ampSus: 0.88, ampTauMul: 1.3, relTau: 0.2, pulseMix: 0.9, widthMul: 1.25, drive: 1.05, level: 0.9 },
  soft: { cutMul: 0.56, fenvMul: 0.5, bloomTime: 0.035, bloomVar: 0.18, fSus: 0.35, fTauMul: 1.1, ampSus: 0.85, ampTauMul: 1.1, relTau: 0.12, pulseMix: 0.5, widthMul: 0.95, drive: 0.9, level: 0.9 },
  lead: { cutMul: 1.28, fenvMul: 1.2, bloomTime: 0.008, bloomVar: 0.07, fSus: 0.45, fTauMul: 1.2, ampSus: 0.86, ampTauMul: 1.2, relTau: 0.06, pulseMix: 1.45, widthMul: 0.82, drive: 1.5, level: 0.68 },
};

const DEFAULT_ART: BrassArt = ARTICULATIONS.brass!;

function renderBrass(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const nyq = sr * 0.5;
  const f0 = clamp(ctx.frequency, 24, sr * 0.22);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const cutoffVar = clamp01(ctx.p('cutoff', 0.5));
  const filterEnv = clamp01(ctx.p('filterEnv', 0.6));
  const attackVar = clamp01(ctx.p('attack', 0.5));
  const detune = clamp01(ctx.p('detune', 0.4));
  const resonance = clamp01(ctx.p('resonance', 0.3));
  const decayVar = clamp01(ctx.p('decay', 0.45));
  const width = clamp01(ctx.p('width', 0.5));

  // Filter: the base cutoff tracks pitch gently, the envelope adds up to ~3.7 octaves.
  const keyTrack = clamp(Math.pow(f0 / 261.63, 0.38), 0.48, 2.6);
  const baseCut = clamp((110 + Math.pow(cutoffVar, 1.5) * 1750) * art.cutMul * keyTrack, 70, nyq * 0.9);
  const fenvOct = (0.35 + filterEnv * 3.3) * art.fenvMul;
  const q = 0.75 + resonance * 4.3;

  const attackSec = clamp(art.bloomTime + attackVar * art.bloomVar, 0.002, 3.5);
  const attackN = Math.max(1, Math.floor(attackSec * sr));
  const invAttack = 1 / attackN;
  const ampTau = clamp((0.07 + decayVar * 1.05) * art.ampTauMul, 0.04, 6);
  const fTau = clamp((0.08 + decayVar * 0.85) * art.fTauMul, 0.03, 5);
  const ampStep = Math.exp(-1 / (ampTau * sr));
  const fStep = Math.exp(-1 / (fTau * sr));
  const relStep = Math.exp(-1 / (art.relTau * sr));
  const gateSample = Math.max(1, Math.floor(ctx.gate * sr));
  const total = ctx.samples;

  // Detuned oscillator set: left saw, centre saw, right saw, pulse.
  const cents = 1.5 + detune * 22;
  const incC = f0 / sr;
  const incL = incC * Math.pow(2, -cents / 1200);
  const incR = incC * Math.pow(2, cents / 1200);
  const incP = incC * Math.pow(2, (cents * 0.35) / 1200);

  let pC = ctx.rng.range(0, 1);
  let pL = ctx.rng.range(0, 1);
  let pR = ctx.rng.range(0, 1);
  let pP = ctx.rng.range(0, 1);

  const w = clamp(width * art.widthMul, 0, 1.3);
  const gCenter = 0.6;
  const gSide = 0.56 * w;
  const gCross = 0.2 * w;
  const gPulse = 0.4 * art.pulseMix * (0.55 + 0.45 * width);
  const pulseWidth = 0.42;

  const fSus = art.fSus;
  const aSus = art.ampSus;
  const svfL = new SVF(sr, 'lp');
  const svfR = new SVF(sr, 'lp');
  const drive = art.drive * (0.9 + 0.35 * vel);
  const master = 0.42 * art.level * (0.16 + 0.84 * Math.pow(vel, 1.2));

  const left = ctx.out.left;
  const right = ctx.out.right;

  let ampDecay = 1;
  let fDecay = 1;
  let released = false;
  let relEnv = 1;
  let envAtGate = 0;
  let fEnvAtGate = 0;
  let ampCur = 0;
  let fenvCur = 0;
  // DC-blocker state for the asymmetric tanh stage.
  let dcxL = 0;
  let dcyL = 0;
  let dcxR = 0;
  let dcyR = 0;

  let i = 0;
  for (; i < total; i++) {
    // --- Envelopes (control values) ---
    let env: number;
    if (!released && i < gateSample) {
      if (i < attackN) {
        const ramp = smoothstep(0, 1, i * invAttack);
        ampCur = ramp;
        fenvCur = ramp;
      } else {
        ampCur = aSus + (1 - aSus) * ampDecay;
        fenvCur = fSus + (1 - fSus) * fDecay;
        ampDecay *= ampStep;
        fDecay *= fStep;
      }
      env = ampCur;
    } else {
      if (!released) {
        released = true;
        envAtGate = ampCur;
        fEnvAtGate = fenvCur;
        // Advance the decay one step so the held value doesn't freeze on a flat spot.
        ampDecay *= ampStep;
        fDecay *= fStep;
      }
      env = envAtGate * relEnv;
      fenvCur = fEnvAtGate * (0.3 + 0.7 * relEnv);
      relEnv *= relStep;
      if (relEnv < 0.0007) break;
    }

    const cutoff = clamp(baseCut * Math.pow(2, fenvOct * fenvCur), 25, nyq * 0.92);

    // --- Oscillators ---
    pC += incC; if (pC >= 1) pC -= 1;
    pL += incL; if (pL >= 1) pL -= 1;
    pR += incR; if (pR >= 1) pR -= 1;
    pP += incP; if (pP >= 1) pP -= 1;
    const sC = oscSaw(pC, incC);
    const sL = oscSaw(pL, incL);
    const sR = oscSaw(pR, incR);
    const pul = oscPulse(pP, incP, pulseWidth);

    const rawL = gCenter * sC + gSide * sL + gCross * sR + gPulse * pul;
    const rawR = gCenter * sC + gSide * sR + gCross * sL + gPulse * pul;

    const fl = svfL.process(rawL, cutoff, q);
    const fr = svfR.process(rawR, cutoff, q);

    const g = env * master;
    // Soft saturation before the gain stage keeps peaks controlled and adds
    // analog warmth; a DC blocker after the asymmetric tanh removes any offset.
    const nl = Math.tanh(fl * drive);
    const dcl = nl - dcxL + 0.995 * dcyL;
    dcxL = nl;
    dcyL = dcl;
    const nr = Math.tanh(fr * drive);
    const dcr = nr - dcxR + 0.995 * dcyR;
    dcxR = nr;
    dcyR = dcr;
    left[i] += dcl * g;
    right[i] += dcr * g;
  }

  // Safety fade on the final milliseconds of the buffer.
  const fadeN = Math.min(420, total);
  for (let k = 0; k < fadeN; k++) {
    const g = k / fadeN;
    const idx = total - 1 - k;
    left[idx] *= g;
    right[idx] *= g;
  }
}

const demoStabs: NoteEvent[] = [
  // 80s chord-stab riff in D minor at 108 bpm (4 bars): stab chords, brass answers and a lead top line.
  { note: 'D3', at: 0, duration: 0.5, velocity: 0.82, articulation: 'stab' },
  { note: 'A3', at: 0, duration: 0.5, velocity: 0.78, articulation: 'stab', pan: -0.15 },
  { note: 'F4', at: 0, duration: 0.5, velocity: 0.82, articulation: 'stab', pan: 0.15 },
  { note: 'A4', at: 1.25, duration: 0.75, velocity: 0.86, articulation: 'lead', pan: 0.1 },
  { note: 'D4', at: 2.5, duration: 1, velocity: 0.82, articulation: 'brass' },
  { note: 'Bb2', at: 4, duration: 0.5, velocity: 0.82, articulation: 'stab' },
  { note: 'F3', at: 4, duration: 0.5, velocity: 0.78, articulation: 'stab', pan: -0.15 },
  { note: 'D4', at: 4, duration: 0.5, velocity: 0.84, articulation: 'stab', pan: 0.15 },
  { note: 'Bb4', at: 5, duration: 0.75, velocity: 0.86, articulation: 'lead', pan: 0.1 },
  { note: 'G4', at: 6.5, duration: 1, velocity: 0.82, articulation: 'brass' },
  { note: 'C3', at: 8, duration: 0.5, velocity: 0.82, articulation: 'stab' },
  { note: 'G3', at: 8, duration: 0.5, velocity: 0.78, articulation: 'stab', pan: -0.15 },
  { note: 'E4', at: 8, duration: 0.5, velocity: 0.82, articulation: 'stab', pan: 0.15 },
  { note: 'C5', at: 9, duration: 1, velocity: 0.86, articulation: 'lead', pan: 0.1 },
  { note: 'D3', at: 12, duration: 0.5, velocity: 0.84, articulation: 'stab' },
  { note: 'A3', at: 12, duration: 0.5, velocity: 0.78, articulation: 'stab', pan: -0.15 },
  { note: 'F4', at: 12, duration: 0.5, velocity: 0.84, articulation: 'stab', pan: 0.15 },
  { note: 'D5', at: 13.25, duration: 2, velocity: 0.86, articulation: 'lead', pan: 0.05 },
];

const demoLead: NoteEvent[] = [
  // Soulful brass melody in D minor at 108 bpm (3 bars) with soft pad swells and a swelling answer chord.
  { note: 'D3', at: 0, duration: 3, velocity: 0.62, articulation: 'soft', pan: -0.1 },
  { note: 'A4', at: 0.5, duration: 0.5, velocity: 0.8, articulation: 'lead' },
  { note: 'C5', at: 1, duration: 0.5, velocity: 0.82, articulation: 'lead', pan: 0.1 },
  { note: 'D5', at: 1.5, duration: 0.75, velocity: 0.86, articulation: 'lead', pan: 0.15 },
  { note: 'C5', at: 2.5, duration: 0.25, velocity: 0.8, articulation: 'brass', pan: 0.1 },
  { note: 'A4', at: 2.75, duration: 0.25, velocity: 0.78, articulation: 'brass' },
  { note: 'F4', at: 3, duration: 0.75, velocity: 0.8, articulation: 'brass', pan: -0.1 },
  { note: 'Bb2', at: 4, duration: 3, velocity: 0.62, articulation: 'soft', pan: -0.1 },
  { note: 'D5', at: 4.25, duration: 0.5, velocity: 0.84, articulation: 'lead', pan: 0.1 },
  { note: 'F5', at: 4.75, duration: 0.75, velocity: 0.88, articulation: 'lead', pan: 0.15 },
  { note: 'E5', at: 5.5, duration: 0.25, velocity: 0.8, articulation: 'brass', pan: 0.1 },
  { note: 'D5', at: 5.75, duration: 0.25, velocity: 0.82, articulation: 'brass', pan: 0.05 },
  { note: 'C5', at: 6, duration: 0.75, velocity: 0.84, articulation: 'brass' },
  { note: 'C3', at: 8, duration: 3, velocity: 0.7, articulation: 'swell' },
  { note: 'G4', at: 8, duration: 3, velocity: 0.62, articulation: 'swell', pan: 0.2 },
  { note: 'E5', at: 8.5, duration: 0.75, velocity: 0.86, articulation: 'lead', pan: 0.1 },
  { note: 'C5', at: 9.25, duration: 0.5, velocity: 0.8, articulation: 'brass' },
  { note: 'D5', at: 9.75, duration: 1.75, velocity: 0.84, articulation: 'brass', pan: 0.05 },
];

export const synthBrass = defineInstrument({
  id: 'synth-brass',
  name: 'Synth Brass Stack',
  family: 'electronic',
  description:
    'Classic polyphonic analog brass: three detuned saws and a nasal pulse stack feed a resonant low-pass with a slow filter-envelope bloom, wide stereo chorus offsets and a warm drive stage.',
  tags: ['analog', 'brass', 'polyphonic', 'saw', 'filter', '80s', 'retro'],
  params: [
    {
      key: 'cutoff',
      label: 'Cutoff',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Base low-pass cutoff before the envelope opens it; low is dark and mellow, high is open and biting',
    },
    {
      key: 'filterEnv',
      label: 'Filter Env',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'How many octaves the filter envelope opens the cutoff for the brass bloom',
    },
    {
      key: 'attack',
      label: 'Bloom Time',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Length of the slow brass bloom — the time the filter and amplitude take to open',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 1,
      default: 0.7,
      step: 0.01,
      description: 'Detune in cents between the stacked saws; adds thick analog chorus beating',
    },
    {
      key: 'resonance',
      label: 'Resonance',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Emphasis at the filter cutoff; pushes the bloom into a vocal "bwah"',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0,
      max: 1,
      default: 0.2,
      step: 0.01,
      description: 'How quickly the filter bloom settles and the held note decays toward its sustain level',
    },
    {
      key: 'width',
      label: 'Chorus Width',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Stereo spread of the detuned saw stack: 0 is a tight mono brass section, 1 is wide and lush',
    },
  ],
  articulations: [
    { id: 'brass', label: 'Brass', description: 'Classic warm poly brass with a medium bloom and steady sustain' },
    { id: 'stab', label: 'Stab', description: 'Short, bright filter-envelope hit that punches and ducks away quickly' },
    { id: 'swell', label: 'Swell', description: 'Very slow filter and amplitude bloom for swelling pads and crescendos' },
    { id: 'soft', label: 'Soft', description: 'Mellow low-cutoff brass with a gentle attack and almost no buzz' },
    { id: 'lead', label: 'Lead', description: 'Bright, cutting saw brass with more pulse and drive for solos' },
  ],
  defaultArticulation: 'brass',
  tail: 1.6,
  gain: 0.9,
  demos: [
    { name: 'Brass Stab Riff', bpm: 108, environment: 'plate', events: demoStabs },
    { name: 'Soulful Brass Lead', bpm: 108, environment: 'studio', events: demoLead },
  ],
  render: renderBrass,
});
