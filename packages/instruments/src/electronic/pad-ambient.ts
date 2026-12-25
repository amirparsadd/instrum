import {
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSaw,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Ambient Drone Pad — slow, evolving cinematic soundscape.
 *
 * Each stereo side carries two slightly detuned band-limited saws through a
 * cheap Chamberlin state-variable low-pass whose cutoff and resonance drift on
 * slow, unsynchronised LFOs. A pair of glassy sine partials (octave + twelfth)
 * breathes in and out with a slow tremolo, band-limited noise provides an air
 * wash, and a pure sub octave anchors the low end. Filter coefficients, LFO
 * values and noise bands update at control rate (every 32 samples) so even
 * ten-second notes stay light.
 */

interface PadArt {
  /** Scales the base filter cutoff. */
  cutMul: number;
  /** Scales the warm detuned saw body. */
  bodyGain: number;
  /** Scales the high octave/twelfth shimmer partials. */
  shimmerMul: number;
  /** Scales the breathy noise wash. */
  airMul: number;
  /** Scales the attack (bloom) time. */
  attackMul: number;
  /** Scales the release time constant. */
  releaseMul: number;
  /** Sub-octave sine amount. */
  subGain: number;
  /** Extra filter opening in octaves that follows the attack envelope. */
  bloom: number;
  /** Scales LFO rates and filter drift. */
  lfoMul: number;
  /** Scales the shimmer tremolo depth. */
  tremMul: number;
}

const ARTICULATIONS: Record<string, PadArt> = {
  evolve: { cutMul: 1, bodyGain: 1, shimmerMul: 0.75, airMul: 0.9, attackMul: 1, releaseMul: 1, subGain: 0.35, bloom: 0.35, lfoMul: 1, tremMul: 0.45 },
  shimmer: { cutMul: 1.5, bodyGain: 0.6, shimmerMul: 1.75, airMul: 0.65, attackMul: 0.6, releaseMul: 0.95, subGain: 0.2, bloom: 0.25, lfoMul: 1.25, tremMul: 0.72 },
  deep: { cutMul: 0.48, bodyGain: 1.05, shimmerMul: 0.2, airMul: 0.55, attackMul: 1.25, releaseMul: 1.15, subGain: 0.95, bloom: 0.2, lfoMul: 0.7, tremMul: 0.2 },
  air: { cutMul: 1.15, bodyGain: 0.42, shimmerMul: 0.55, airMul: 2.1, attackMul: 1.15, releaseMul: 1.05, subGain: 0.15, bloom: 0.3, lfoMul: 1.1, tremMul: 0.5 },
  swell: { cutMul: 1.05, bodyGain: 1, shimmerMul: 1, airMul: 0.9, attackMul: 2.1, releaseMul: 1, subGain: 0.35, bloom: 1.1, lfoMul: 0.85, tremMul: 0.55 },
};

const DEFAULT_ART: PadArt = ARTICULATIONS.evolve!;

function renderPad(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const nyq = sr * 0.5;
  const f0 = clamp(ctx.frequency, 20, sr * 0.06);
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;

  const brightness = clamp01(ctx.p('brightness', 0.29));
  const movement = clamp01(ctx.p('movement', 0.5));
  const shimmerVar = clamp01(ctx.p('shimmer', 0.51));
  const detuneVar = clamp01(ctx.p('detune', 0.45));
  const airVar = clamp01(ctx.p('air', 0.35));
  const attackVar = clamp01(ctx.p('attack', 0.56));
  const widthVar = clamp01(ctx.p('width', 0.65));

  const total = ctx.samples;
  const left = ctx.out.left;
  const right = ctx.out.right;
  const rng = ctx.rng;

  // --- Envelope timing ---
  const attackSec = clamp((0.22 + attackVar * 3.2) * art.attackMul, 0.05, 8);
  const attackN = Math.max(1, Math.floor(attackSec * sr));
  const invAttack = 1 / attackN;
  const relTau = 0.85 * art.releaseMul * (0.85 + 0.3 * attackVar);
  const relStep = Math.exp(-1 / (relTau * sr));
  const gateSample = Math.max(1, Math.floor(ctx.gate * sr));

  // --- Filter ---
  const baseCut = (170 + Math.pow(brightness, 1.55) * 2700) * art.cutMul;
  const maxCut = Math.min(5200, nyq * 0.24);
  const minCut = 45;
  const damp = 1 / (0.85 + 0.55 * movement);
  const cutDepth = movement * 1.3 * art.lfoMul;

  // --- Slow LFO rates / phases ---
  const rateF = (0.045 + 0.075 * movement) * art.lfoMul;
  const rateT = (0.09 + 0.14 * movement) * art.lfoMul;
  const rateP = 0.035 + 0.06 * movement;
  const phF = rng.range(0, TAU);
  const phT = rng.range(0, TAU);
  const phP = rng.range(0, TAU);

  // --- Oscillator gains ---
  const velTone = 0.45 + 0.55 * vel;
  const gSaw = 0.33 * art.bodyGain;
  const shGain = (0.04 + 0.44 * shimmerVar) * art.shimmerMul * velTone;
  const tremDepth = (0.18 + 0.32 * movement) * art.tremMul;
  const airGain = (0.05 + 0.34 * airVar) * art.airMul * velTone;
  const subAmp = 0.44 * art.subGain * velTone;
  // Width scales every left/right difference: 0 collapses the pad to true mono.
  const ws = widthVar;
  const panDepth = (0.1 + 0.16 * movement) * ws;
  const master = 0.52 * (0.2 + 0.8 * Math.pow(vel, 1.2));

  // --- Detuned oscillator increments (all < 1 after the f0 clamp) ---
  const c = (1.5 + detuneVar * 15) * ws;
  const cents = (x: number): number => Math.pow(2, x / 1200);
  const inc = f0 / sr;
  const iL1 = inc * cents(-c);
  const iL2 = inc * cents(0.45 * c);
  const iR1 = inc * cents(c);
  const iR2 = inc * cents(-0.45 * c);
  const iOctL = 2 * inc * cents(-0.3 * c);
  const iOctR = 2 * inc * cents(0.3 * c);
  const iFifL = 3 * inc * cents(0.2 * c);
  const iFifR = 3 * inc * cents(-0.2 * c);
  const iSub = 0.5 * inc;

  const warp = (p: number): number => p - Math.floor(p);
  let pL1 = rng.range(0, 1);
  let pL2 = rng.range(0, 1);
  let pR1 = warp(pL1 + 0.23 * ws);
  let pR2 = warp(pL2 + 0.41 * ws);
  let pOctL = rng.range(0, 1);
  let pOctR = warp(pOctL + 0.31 * ws);
  let pFifL = rng.range(0, 1);
  let pFifR = warp(pFifL + 0.17 * ws);
  let pSub = rng.range(0, 1);

  // Phase offsets between L and R shrink to zero with stereo width.
  const cosF = Math.cos(0.7 * ws);
  const sinF = Math.sin(0.7 * ws);
  const cosT = Math.cos(2.1 * ws);
  const sinT = Math.sin(2.1 * ws);

  // --- Filter states (per channel) ---
  let lpL = 0;
  let bpL = 0;
  let lpR = 0;
  let bpR = 0;
  // --- Air noise filter states ---
  let hiL = 0;
  let loL = 0;
  let hiR = 0;
  let loR = 0;

  // Control-rate values.
  let gL = 0.05;
  let gR = 0.05;
  let ampL = 1;
  let ampR = 1;
  let tremL = 0.65;
  let tremR = 0.65;
  let airHiA = 0.8;
  let airLoA = 0.98;
  let airHiGain = 1 - airHiA;
  let airLoGain = 1 - airLoA;

  let relEnv = 1;
  let released = false;
  let envAtGate = 0;

  for (let i = 0; i < total; i++) {
    // ---------- Control-rate updates (every 32 samples) ----------
    if ((i & 31) === 0) {
      const t = i / sr;
      const rampC = i < attackN ? smoothstep(0, 1, i * invAttack) : 1;
      const slow = released ? rampC * (0.3 + 0.7 * relEnv) : rampC;

      const thF = TAU * rateF * t + phF;
      const sF = Math.sin(thF);
      const cF = Math.cos(thF);
      const modL = sF;
      const modR = sF * cosF + cF * sinF; // sin(thF + 0.7 * width)
      const cutL = Math.min(maxCut, Math.max(minCut, baseCut * Math.pow(2, art.bloom * slow + cutDepth * modL)));
      const cutR = Math.min(maxCut, Math.max(minCut, baseCut * Math.pow(2, art.bloom * slow + cutDepth * modR)));
      gL = 2 * Math.sin((Math.PI * cutL) / sr);
      gR = 2 * Math.sin((Math.PI * cutR) / sr);

      const thT = TAU * rateT * t + phT;
      const sT = Math.sin(thT);
      const cT = Math.cos(thT);
      const tL = sT;
      const tR = sT * cosT + cT * sinT; // sin(thT + 2.1 * width)
      tremL = 0.62 + tremDepth * tL;
      tremR = 0.62 + tremDepth * tR;

      const thP = TAU * rateP * t + phP;
      const sP = Math.sin(thP);
      ampL = 1 + panDepth * sP;
      ampR = 1 - panDepth * sP;

      const airHi = clamp((1300 + brightness * 2600) * (0.55 + 0.45 * slow) * (art.airMul > 1.5 ? 1.15 : 1), 500, nyq * 0.42);
      const airLo = 160;
      airHiA = Math.exp((-TAU * airHi) / sr);
      airLoA = Math.exp((-TAU * airLo) / sr);
      airHiGain = 1 - airHiA;
      airLoGain = 1 - airLoA;
    }

    // ---------- Amplitude envelope ----------
    let env: number;
    if (!released && i < gateSample) {
      if (i < attackN) {
        const x = i * invAttack;
        env = x * x * (3 - 2 * x);
      } else {
        env = 1;
      }
    } else {
      if (!released) {
        released = true;
        if (gateSample < attackN) {
          const x = gateSample * invAttack;
          envAtGate = x * x * (3 - 2 * x);
        } else {
          envAtGate = 1;
        }
      }
      env = envAtGate * relEnv;
      relEnv *= relStep;
    }

    // ---------- Left channel ----------
    pL1 += iL1; if (pL1 >= 1) pL1 -= 1;
    pL2 += iL2; if (pL2 >= 1) pL2 -= 1;
    const xL = (oscSaw(pL1, iL1) + oscSaw(pL2, iL2)) * gSaw;
    lpL += gL * bpL;
    const hpL = xL - lpL - damp * bpL;
    bpL += gL * hpL;

    // ---------- Right channel ----------
    pR1 += iR1; if (pR1 >= 1) pR1 -= 1;
    pR2 += iR2; if (pR2 >= 1) pR2 -= 1;
    const xR = (oscSaw(pR1, iR1) + oscSaw(pR2, iR2)) * gSaw;
    lpR += gR * bpR;
    const hpR = xR - lpR - damp * bpR;
    bpR += gR * hpR;

    // ---------- Shimmer partials (octave + twelfth) ----------
    pOctL += iOctL; if (pOctL >= 1) pOctL -= 1;
    pOctR += iOctR; if (pOctR >= 1) pOctR -= 1;
    pFifL += iFifL; if (pFifL >= 1) pFifL -= 1;
    pFifR += iFifR; if (pFifR >= 1) pFifR -= 1;
    const shBaseL = (0.75 * Math.sin(TAU * pOctL) + 0.32 * Math.sin(TAU * pFifL)) * shGain;
    const shBaseR = (0.75 * Math.sin(TAU * pOctR) + 0.32 * Math.sin(TAU * pFifR)) * shGain;

    // ---------- Air noise wash (band-passed white noise) ----------
    let airL = 0;
    let airR = 0;
    if (airGain > 0.001) {
      // Two noise draws; the right channel blends toward the left as width → 0.
      const wl = rng() * 2 - 1;
      const wrDraw = rng() * 2 - 1;
      const wr = wl + (wrDraw - wl) * ws;
      hiL += (wl - hiL) * airHiGain;
      loL += (wl - loL) * airLoGain;
      airL = (hiL - loL) * airGain * 2.1;
      hiR += (wr - hiR) * airHiGain;
      loR += (wr - loR) * airLoGain;
      airR = (hiR - loR) * airGain * 2.1;
    }

    // ---------- Sub octave ----------
    pSub += iSub; if (pSub >= 1) pSub -= 1;
    const sub = Math.sin(TAU * pSub) * subAmp;

    const g = env * master;
    left[i] += ((lpL + shBaseL * tremL) * ampL + airL + sub) * g;
    right[i] += ((lpR + shBaseR * tremR) * ampR + airR + sub) * g;
  }

  // Long fade so the final samples always land on zero.
  const fadeN = Math.min(total, Math.floor(0.4 * sr));
  for (let k = 0; k < fadeN; k++) {
    const g = k / fadeN;
    const idx = total - 1 - k;
    left[idx] *= g;
    right[idx] *= g;
  }
}

const demoCathedral: NoteEvent[] = [
  // Cadd9 → Am9 → Fmaj7(add9) → Gsus: long overlapping pad tones at 60 bpm (4 bars, 6–8 s each).
  { note: 'C2', at: 0, duration: 7, velocity: 0.68, articulation: 'evolve' },
  { note: 'G3', at: 0.5, duration: 7, velocity: 0.58, articulation: 'evolve', pan: -0.15 },
  { note: 'E4', at: 1, duration: 6.5, velocity: 0.56, articulation: 'evolve', pan: 0.15 },
  { note: 'D5', at: 2, duration: 5, velocity: 0.5, articulation: 'shimmer', pan: 0.25 },
  { note: 'A1', at: 7.5, duration: 7.5, velocity: 0.66, articulation: 'evolve' },
  { note: 'E3', at: 8, duration: 7, velocity: 0.56, articulation: 'evolve', pan: 0.12 },
  { note: 'C4', at: 8.5, duration: 6.5, velocity: 0.56, articulation: 'evolve', pan: -0.15 },
  { note: 'B4', at: 9.5, duration: 5, velocity: 0.5, articulation: 'shimmer', pan: -0.25 },
  { note: 'F1', at: 15, duration: 7.5, velocity: 0.68, articulation: 'deep' },
  { note: 'C3', at: 15.5, duration: 7, velocity: 0.56, articulation: 'evolve', pan: 0.14 },
  { note: 'A3', at: 16, duration: 6.5, velocity: 0.56, articulation: 'evolve', pan: -0.14 },
  { note: 'G4', at: 17, duration: 5, velocity: 0.52, articulation: 'shimmer', pan: 0.25 },
  { note: 'G1', at: 22, duration: 8, velocity: 0.66, articulation: 'swell', params: { attack: 0.35 } },
  { note: 'B3', at: 22.5, duration: 7, velocity: 0.56, articulation: 'evolve', pan: -0.1 },
];

const demoAir: NoteEvent[] = [
  // G minor / Ebmaj7 air wash at 62 bpm: breathy 'air' drones, deep swells and glassy shimmer (3+ bars).
  { note: 'G1', at: 0, duration: 9, velocity: 0.66, articulation: 'air' },
  { note: 'D3', at: 0.5, duration: 8.5, velocity: 0.56, articulation: 'evolve', pan: -0.15 },
  { note: 'Bb3', at: 1, duration: 8, velocity: 0.54, articulation: 'evolve', pan: 0.15 },
  { note: 'A4', at: 2, duration: 6.5, velocity: 0.52, articulation: 'shimmer', pan: 0.25 },
  { note: 'Eb2', at: 9, duration: 8.5, velocity: 0.64, articulation: 'air', pan: 0.08 },
  { note: 'Bb2', at: 9.5, duration: 8, velocity: 0.56, articulation: 'evolve', pan: -0.12 },
  { note: 'G3', at: 10, duration: 7.5, velocity: 0.54, articulation: 'evolve', pan: 0.12 },
  { note: 'D4', at: 11, duration: 6, velocity: 0.56, articulation: 'swell' },
  { note: 'F2', at: 17.5, duration: 8, velocity: 0.66, articulation: 'swell', params: { attack: 0.3 } },
  { note: 'C4', at: 18, duration: 7, velocity: 0.54, articulation: 'evolve', pan: 0.15 },
  { note: 'A4', at: 19, duration: 6, velocity: 0.5, articulation: 'shimmer', pan: -0.2 },
];

export const padAmbient = defineInstrument({
  id: 'pad-ambient',
  name: 'Ambient Drone Pad',
  family: 'electronic',
  description:
    'Cinematic evolving ambient pad: slow-beating detuned saws drift through a LFO-swept low-pass, glassy octave and twelfth partials breathe in slow tremolo, and a filtered noise wash plus sub octave fill the air.',
  tags: ['pad', 'ambient', 'drone', 'cinematic', 'evolving', 'lush', 'polyphonic'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.29,
      step: 0.01,
      description: 'Base low-pass cutoff and air band: dark, veiled drones (0) to bright, open skies (1)',
    },
    {
      key: 'movement',
      label: 'Movement',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Depth and speed of the drifting filter LFO, tremolo and slow stereo panning',
    },
    {
      key: 'shimmer',
      label: 'Shimmer',
      min: 0,
      max: 1,
      default: 0.86,
      step: 0.01,
      description: 'Level of the glassy high octave and twelfth partial layer floating above the drone',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Spread in cents between the detuned voices; produces slow beating and chorus width',
    },
    {
      key: 'air',
      label: 'Air',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Amount of filtered noise wash breathing through the pad like wind or breath',
    },
    {
      key: 'attack',
      label: 'Attack',
      min: 0,
      max: 1,
      default: 0.17,
      step: 0.01,
      description: 'How slowly the pad blooms in, from a quick quarter-second fade to a long multi-second swell',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'Stereo detune offset between the left and right voice pairs, from mono to wide and enveloping',
    },
  ],
  articulations: [
    { id: 'evolve', label: 'Evolve', description: 'Slow morphing drone: balanced body, glassy shimmer and air with drifting filter movement' },
    { id: 'shimmer', label: 'Shimmer', description: 'Bright, glassy high layer leads while the body recedes and tremolo glistens' },
    { id: 'deep', label: 'Deep', description: 'Dark low drone with a strong sub-octave, closed filter and minimal highs' },
    { id: 'air', label: 'Air', description: 'Breathy noise wash dominates a soft, reduced tone - wind through a cathedral' },
    { id: 'swell', label: 'Swell', description: 'Very slow crescendo where the filter and amplitude bloom together over several seconds' },
  ],
  defaultArticulation: 'evolve',
  tail: 4.5,
  gain: 0.9,
  demos: [
    { name: 'Cathedral of Glass', bpm: 60, environment: { id: 'ethereal', params: { mix: 0.45 } }, events: demoCathedral },
    { name: 'Air Drone in G minor', bpm: 62, environment: { id: 'cathedral', params: { mix: 0.36 } }, events: demoAir },
  ],
  render: renderPad,
});
