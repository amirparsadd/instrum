import { connection, radiate, settleAirColumn } from '../air-column';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Tight brass section.
 *
 * Four detuned, slightly time-offset players — two Bb trumpets, a French horn
 * and a trombone — each with its own bell formants, attack response, vibrato
 * rate and stereo seat. The section is built for punchy funk stabs, swelling
 * pads, heroic fanfares, muted distant beds and classic big-band falls.
 */

interface SectionArt {
  attack: number;
  release: number;
  softAttack: boolean;
  brightAdd: number;
  bloomTau: number;
  bloomDepth: number;
  accent: number;
  accentTau: number;
  scoopCents: number;
  scoopTau: number;
  vibDepthMul: number;
  vibDelay: number;
  breathMul: number;
  sat: number;
  /** Crescendo time in seconds (swell); 0 = normal attack. */
  swell?: number;
  /** Seconds falling at the end of the note (0 = no fall). */
  fallSemis?: number;
  /** Scales the ensemble timing spread (stabs tighter). */
  timingMul: number;
  /** Exponential amplitude decay tau (stabs). */
  percTau?: number;
  /** Spectral reshape (muted). */
  specMul?: (freq: number) => number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, SectionArt> = {
  stab: {
    attack: 0.007,
    release: 0.07,
    softAttack: false,
    brightAdd: 0.16,
    bloomTau: 0.014,
    bloomDepth: 1,
    accent: 0.52,
    accentTau: 0.062,
    scoopCents: -38,
    scoopTau: 0.018,
    vibDepthMul: 0.15,
    vibDelay: 99,
    breathMul: 1.7,
    sat: 1.25,
    timingMul: 0.55,
    percTau: 0.13,
    gainMul: 1.06,
  },
  swell: {
    attack: 0.02,
    release: 0.22,
    softAttack: true,
    brightAdd: 0.02,
    bloomTau: 0.05,
    bloomDepth: 0.95,
    accent: 0,
    accentTau: 0.1,
    scoopCents: -8,
    scoopTau: 0.04,
    vibDepthMul: 1.1,
    vibDelay: 0.3,
    breathMul: 1,
    sat: 0.3,
    swell: 0.4,
    timingMul: 1.15,
    gainMul: 1,
  },
  fanfare: {
    attack: 0.011,
    release: 0.13,
    softAttack: false,
    brightAdd: 0.22,
    bloomTau: 0.017,
    bloomDepth: 1,
    accent: 0.44,
    accentTau: 0.085,
    scoopCents: -46,
    scoopTau: 0.03,
    vibDepthMul: 0.85,
    vibDelay: 0.32,
    breathMul: 1.9,
    sat: 1.1,
    timingMul: 0.75,
    gainMul: 1.05,
  },
  sustained: {
    attack: 0.045,
    release: 0.19,
    softAttack: true,
    brightAdd: 0,
    bloomTau: 0.055,
    bloomDepth: 0.88,
    accent: 0.1,
    accentTau: 0.1,
    scoopCents: -12,
    scoopTau: 0.035,
    vibDepthMul: 1,
    vibDelay: 0.26,
    breathMul: 1,
    sat: 0,
    timingMul: 1,
    gainMul: 1,
  },
  muted: {
    attack: 0.05,
    release: 0.18,
    softAttack: true,
    brightAdd: -0.26,
    bloomTau: 0.08,
    bloomDepth: 0.5,
    accent: 0.03,
    accentTau: 0.1,
    scoopCents: -8,
    scoopTau: 0.04,
    vibDepthMul: 1.1,
    vibDelay: 0.2,
    breathMul: 0.8,
    sat: 0,
    timingMul: 1,
    specMul: mutedShape,
    gainMul: 0.86,
  },
  fall: {
    attack: 0.026,
    release: 0.2,
    softAttack: false,
    brightAdd: 0.04,
    bloomTau: 0.035,
    bloomDepth: 0.92,
    accent: 0.2,
    accentTau: 0.08,
    scoopCents: -20,
    scoopTau: 0.025,
    vibDepthMul: 0.9,
    vibDelay: 0.26,
    breathMul: 1.1,
    sat: 0.4,
    timingMul: 0.9,
    fallSemis: 6,
    gainMul: 1.02,
  },
};

const DEFAULT_ART: SectionArt = ARTICULATIONS.sustained!;

const SINE_N = 4096;
const SINE = new Float32Array(SINE_N + 1);
for (let i = 0; i <= SINE_N; i++) SINE[i] = Math.sin((TAU * i) / SINE_N);

function gauss(freq: number, center: number, width: number, amount: number): number {
  const x = (freq - center) / width;
  return amount * Math.exp(-x * x);
}

function shape(x: number, drive: number): number {
  const y = clamp(x * drive, -3, 3);
  const y2 = y * y;
  return (y * (27 + y2)) / (27 + 9 * y2);
}

/** Muted / distant: dark rolled-off top with a little nasal 700 Hz colour. */
function mutedShape(freq: number): number {
  const lp = 1 / (1 + Math.pow(freq / 1300, 2.2));
  return lp * (0.85 + 0.45 * gauss(freq, 720, 300, 1));
}

interface VoiceProfile {
  /** Bell / body formant response. */
  formant: (freq: number) => number;
  maxN: number;
  /** Added to effective brightness (positive = darker/warmer). */
  slopeAdd: number;
  detuneCents: number;
  /** Pan at full width. */
  pan: number;
  gain: number;
  /** Timing lag at full width in milliseconds. */
  delayMs: number;
  attackMul: number;
  vibDelayAdd: number;
  vibRateAdd: number;
  vibPhase: number;
  group: 'high' | 'low';
  fundBoost: number;
}

const VOICES: VoiceProfile[] = [
  {
    // Lead trumpet — bright and heroic.
    formant: (freq) =>
      0.36 +
      gauss(freq, 820, 270, 0.42) +
      gauss(freq, 1250, 330, 0.46) +
      gauss(freq, 2250, 520, 0.46) +
      gauss(freq, 3350, 850, 0.4),
    maxN: 24,
    slopeAdd: 0,
    detuneCents: -6,
    pan: -0.55,
    gain: 0.98,
    delayMs: 0,
    attackMul: 0.9,
    vibDelayAdd: -0.02,
    vibRateAdd: 0.12,
    vibPhase: 0,
    group: 'high',
    fundBoost: 1,
  },
  {
    // Second trumpet — slightly covered, a touch behind the beat.
    formant: (freq) =>
      0.4 +
      gauss(freq, 760, 260, 0.4) +
      gauss(freq, 1420, 340, 0.44) +
      gauss(freq, 2080, 520, 0.38) +
      gauss(freq, 3100, 850, 0.3),
    maxN: 24,
    slopeAdd: 0.07,
    detuneCents: 6.5,
    pan: 0.58,
    gain: 0.88,
    delayMs: 7,
    attackMul: 1.18,
    vibDelayAdd: 0.02,
    vibRateAdd: -0.1,
    vibPhase: 0.27,
    group: 'high',
    fundBoost: 1.04,
  },
  {
    // French horn — warm, round glue in the middle.
    formant: (freq) =>
      0.58 +
      gauss(freq, 350, 150, 0.5) +
      gauss(freq, 690, 260, 0.42) +
      gauss(freq, 1200, 380, 0.26) +
      gauss(freq, 1950, 600, 0.14) +
      gauss(freq, 2900, 900, 0.06),
    maxN: 20,
    slopeAdd: 0.13,
    detuneCents: 2.5,
    pan: -0.3,
    gain: 0.84,
    delayMs: 3,
    attackMul: 1.6,
    vibDelayAdd: 0,
    vibRateAdd: -0.04,
    vibPhase: 0.55,
    group: 'low',
    fundBoost: 1.16,
  },
  {
    // Trombone — low-mid weight and broad bloom.
    formant: (freq) =>
      0.48 +
      gauss(freq, 320, 150, 0.52) +
      gauss(freq, 620, 260, 0.5) +
      gauss(freq, 1150, 350, 0.42) +
      gauss(freq, 1900, 520, 0.3) +
      gauss(freq, 2750, 760, 0.2),
    maxN: 26,
    slopeAdd: 0.06,
    detuneCents: -3.5,
    pan: 0.34,
    gain: 0.88,
    delayMs: 5,
    attackMul: 1.35,
    vibDelayAdd: 0.01,
    vibRateAdd: 0.07,
    vibPhase: 0.8,
    group: 'low',
    fundBoost: 1.12,
  },
];

function renderBrassSection(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const invSr = 1 / sr;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const f = clamp(ctx.frequency, 35, sr * 0.38);
  const nyquist = sr * 0.5;

  const brightness = clamp01(ctx.p('brightness', 0.71));
  const width = clamp01(ctx.p('width', 0.6));
  const vibratoDepth = clamp(ctx.p('vibratoDepth', 12), 0, 100);
  const breath = clamp01(ctx.p('breath', 0.3));
  const balance = clamp01(ctx.p('balance', 0.5));
  const bloom = clamp01(ctx.p('bloom', 0.71));

  const balanceHigh = 0.42 + 0.86 * balance;
  const balanceLow = 0.42 + 0.86 * (1 - balance);

  const gate = Math.max(0.01, ctx.gate);
  const releaseTau = art.release / 4.5;
  const attackBase = clamp(art.attack * (1 - .78 * connection(ctx)) * ctx.rng.range(.83, 1.16) * clamp(Math.pow(200 / f, 0.16), 0.88, 1.35), 0.003, 0.4);
  const relDecay = Math.exp(-invSr / releaseTau);
  const gateSample = gate * sr;

  let effectiveHold = gate;
  if (art.percTau !== undefined) effectiveHold = Math.min(gate, attackBase + art.percTau * 6.5);
  const needed = Math.min(ctx.samples, Math.ceil((effectiveHold + releaseTau * 7 + 0.012) * sr));
  if (needed <= 0) return;

  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.12)) * art.gainMul;
  const bloomDepthBase = clamp(art.bloomDepth * (0.28 + 0.78 * bloom) * (0.72 + 0.32 * vel), 0, 1);
  const tauFast = Math.max(0.004, art.bloomTau * (0.6 + 0.9 * bloom));
  const tauSlow = tauFast * 2.5;
  const fastMul = Math.exp(-invSr / tauFast);
  const slowMul = Math.exp(-invSr / tauSlow);
  const accentBase = art.accent * (0.55 + 0.6 * vel);
  const accentDecayBase = Math.exp(-invSr / Math.max(0.005, art.accentTau));
  const percDecay = art.percTau !== undefined ? Math.exp(-invSr / art.percTau) : 1;
  const scoopCents = art.scoopCents * (0.6 + 0.5 * vel) * ctx.rng.range(.72, 1.27);
  const scoopAmt = scoopCents !== 0 ? Math.pow(2, scoopCents / 1200) - 1 : 0;
  const scoopDecay = scoopAmt !== 0 ? Math.exp(-invSr / Math.max(0.004, art.scoopTau)) : 1;
  const vibBaseAmt = Math.pow(2, (vibratoDepth * art.vibDepthMul) / 1200) - 1;
  const hasVibBase = vibBaseAmt > 0.0002 && art.vibDelay < 10;
  const fallSemis = art.fallSemis ?? 0;
  const fallRatio = fallSemis > 0 ? 1 - (1 - Math.pow(2, -fallSemis / 12)) : 1;
  const fallStart = gate * 0.62;
  const fallDur = Math.max(0.03, gate * 0.38);
  const swellT = art.swell ? Math.min(art.swell, gate * 0.85) : 0;
  const sweepUp = 0.15 + 0.85 * width;

  let noiseTabA: Float32Array | null = null;
  let noiseTabB: Float32Array | null = null;
  let noiseLen = 0;
  let noiseAttack = attackBase;

  for (const v of VOICES) {
    const jitterCents = ctx.rng.range(-0.9, 0.9) * width;
    const detune = v.detuneCents * sweepUp + jitterCents;
    const fVoice = f * Math.pow(2, detune / 1200);
    const delayMs = v.delayMs * width * art.timingMul + ctx.rng.range(0, 1.1) * width * art.timingMul;
    const delaySamples = Math.max(0, Math.round(delayMs * 0.001 * sr));
    const voiceLen = Math.min(needed, ctx.samples - delaySamples);
    if (voiceLen <= 16) continue;

    const attack = clamp(attackBase * v.attackMul, 0.003, 0.45);
    const effBright = clamp01(brightness + (vel - 0.6) * 0.34 + art.brightAdd + v.slopeAdd);
    const slopeDark = 2.72 - 0.72 * effBright;
    const slopeBright = 1.56 - 0.9 * effBright;

    // Harmonic tables for this player.
    const harmonics: Array<{ n: number; dark: number; bright: number }> = [];
    let maxRaw = 0;
    for (let n = 1; n <= v.maxN; n++) {
      const fn = n * fVoice;
      if (fn > nyquist * 0.9) break;
      let form = v.formant(fn);
      if (art.specMul) form *= art.specMul(fn);
      let dark = form * Math.pow(n, -slopeDark);
      let bright = form * Math.pow(n, -slopeBright);
      if (n === 1) {
        dark *= v.fundBoost;
        bright *= v.fundBoost;
      }
      const m = Math.max(dark, bright);
      if (m > maxRaw) maxRaw = m;
      harmonics.push({ n, dark, bright });
    }
    const cutoffAmp = maxRaw * 0.004;
    let ampSum = 0;
    const kept: Array<{ n: number; dark: number; bright: number }> = [];
    for (const h of harmonics) {
      if (Math.max(h.dark, h.bright) >= cutoffAmp) {
        kept.push(h);
        ampSum += Math.max(h.dark, h.bright);
      }
    }
    if (kept.length === 0 || ampSum <= 0) continue;
    const norm = 0.55 / ampSum;

    // Envelope / pitch-modulation tables.
    const inc = new Float32Array(voiceLen);
    const tabAF = new Float32Array(voiceLen);
    const tabBF = new Float32Array(voiceLen);
    const tabAS = new Float32Array(voiceLen);
    const tabBS = new Float32Array(voiceLen);

    const bloomDepth = bloomDepthBase;
    const accent = accentBase * (v.attackMul > 1.2 ? 0.85 : 1);
    const accentDecay = accentDecayBase;
    const vibAmt = vibBaseAmt;
    const vibDelay = art.vibDelay + v.vibDelayAdd;
    const hasVib = hasVibBase && vibDelay < 10;
    // Per-player vibrato rate offsets give the section a natural shimmer.
    const vibStep = clamp(4.6 + v.vibRateAdd, 2.5, 8.5) * invSr;

    const baseInc = fVoice * invSr;
    let accentCur = 1;
    let percCur = 1;
    let relCur = 1;
    let fastCur = 1;
    let slowCur = 1;
    let scoopCur = 1;
    let vPh = v.vibPhase;

    for (let i = 0; i < voiceLen; i++) {
      const t = i * invSr;
      let a: number;
      let bloomProgF = -1;
      let bloomProgS = -1;
      if (swellT > 0) {
        if (t < swellT) {
          const u = t / swellT;
          const s = u * u * (3 - 2 * u);
          a = s * s;
          bloomProgF = s;
          bloomProgS = s * s;
        } else {
          a = 1;
          bloomProgF = 1;
          bloomProgS = 1;
        }
      } else if (t < attack) {
        const u = t / attack;
        a = art.softAttack ? u * u * (3 - 2 * u) : u;
      } else {
        a = 1;
      }
      if (i > gateSample) relCur *= relDecay;
      accentCur *= accentDecay;
      percCur *= percDecay;
      fastCur *= fastMul;
      slowCur *= slowMul;
      if (scoopCur > 0.0005) scoopCur *= scoopDecay;
      else scoopCur = 0;

      let env = a * (1 + accent * accentCur) * percCur * relCur;
      let ratio = 1;
      if (scoopCur > 0) ratio += scoopAmt * scoopCur;
      if (fallSemis > 0 && t > fallStart) {
        const u = Math.min(1, (t - fallStart) / fallDur);
        ratio *= 1 + (fallRatio - 1) * u * u;
        env *= 1 - 0.5 * u * u;
      }
      if (hasVib && t > vibDelay) {
        const vv = Math.min(1, (t - vibDelay) / 0.2);
        vPh += vibStep;
        if (vPh >= 1) vPh -= 1;
        ratio += vibAmt * vv * vv * (3 - 2 * vv) * SINE[(vPh * SINE_N) | 0]!;
      }
      if (ratio < 0.25) ratio = 0.25;
      else if (ratio > 1.12) ratio = 1.12;

      const bF = bloomProgF >= 0 ? bloomDepth * bloomProgF : bloomDepth * (1 - fastCur);
      const bS = bloomProgS >= 0 ? bloomDepth * bloomProgS : bloomDepth * (1 - slowCur);
      inc[i] = baseInc * ratio;
      tabAF[i] = env * (1 - bF);
      tabBF[i] = env * bF;
      tabAS[i] = env * (1 - bS);
      tabBS[i] = env * bS;
    }

    if (noiseTabA === null) {
      noiseTabA = tabAF;
      noiseTabB = tabBF;
      noiseLen = voiceLen;
      noiseAttack = attack;
    }

    // Additive render.
    const tone = new Float32Array(voiceLen);
    const pressure = settleAirColumn(ctx, inc, .65);
    for (const h of kept) {
      const dAmp = h.dark * norm;
      const bAmp = h.bright * norm;
      const mult = h.n;
      const slow = mult * fVoice > 900;
      const tA = slow ? tabAS : tabAF;
      const tB = slow ? tabBS : tabBF;
      let phase = ctx.rng.range(0, .08);
      for (let i = 0; i < voiceLen; i++) {
        phase += inc[i]! * mult;
        if (phase >= 1) phase -= 1;
        const p = phase * SINE_N;
        const idx = p | 0;
        const fr = p - idx;
        const s = SINE[idx]! + (SINE[idx + 1]! - SINE[idx]!) * fr;
        tone[i]! += s * (dAmp * tA[i]! + bAmp * tB[i]!);
      }
    }

    if (art.sat > 0) {
      for (let i = 0; i < voiceLen; i++) tone[i] = shape(tone[i]!, art.sat);
    }
    radiate(ctx, tone, pressure, 'lip');
    const fadeN = Math.min(voiceLen, Math.floor(0.006 * sr));
    for (let i = 0; i < fadeN; i++) tone[voiceLen - 1 - i]! *= i / fadeN;

    const gain = velGain * (v.group === 'high' ? balanceHigh : balanceLow) * v.gain;
    const pan = clamp(v.pan * width, -0.85, 0.85);
    ctx.mix(tone, { gain, pan, offset: delaySamples });
  }

  // Ensemble breath / air layer (single centered noise bed).
  if (breath > 0.001 && noiseTabA !== null && noiseTabB !== null) {
    const effBright = clamp01(brightness + (vel - 0.6) * 0.34 + art.brightAdd);
    const noise = new Noise('white', ctx.rng.fork());
    const center = clamp(1500 + effBright * 1800, 450, 7000);
    const bp = new Biquad(sr, 'bandpass', center, 0.62);
    const chiffDecay = Math.exp(-invSr / (0.02 + 0.014 * (1 - effBright)));
    const noiseGain = breath * art.breathMul * (0.3 + 0.7 * vel) * 0.075;
    const steady = 0.15 + 0.1 * vel;
    const rampInc = invSr / Math.max(0.002, noiseAttack * 0.8);
    let chiff = 1;
    let ramp = 0;
    const tabA = noiseTabA;
    const tabB = noiseTabB;
    for (let i = 0; i < noiseLen; i++) {
      chiff *= chiffDecay;
      ramp += rampInc;
      if (ramp > 1) ramp = 1;
      const e = tabA[i]! + tabB[i]!;
      ctx.work[i] = bp.process(noise.next()) * ramp * (e * steady + chiff * 1.05);
    }
    ctx.mix(ctx.work, { gain: noiseGain, pan: 0, length: noiseLen });
  }
}

const demoStabs: NoteEvent[] = [
  { note: 'Bb3', at: 0, duration: 0.25, velocity: 0.88, articulation: 'stab' },
  { note: 'Bb3', at: 0.5, duration: 0.25, velocity: 0.84, articulation: 'stab' },
  { note: 'F4', at: 0.75, duration: 0.5, velocity: 0.92, articulation: 'fanfare' },
  { note: 'D4', at: 1.5, duration: 0.5, velocity: 0.88, articulation: 'fanfare' },
  { note: 'F4', at: 2.5, duration: 0.5, velocity: 0.9, articulation: 'fanfare' },
  { note: 'Eb4', at: 3, duration: 0.5, velocity: 0.86, articulation: 'stab' },
  { note: 'F4', at: 4, duration: 1.5, velocity: 0.86, articulation: 'swell' },
  { note: 'D4', at: 5.5, duration: 0.5, velocity: 0.86, articulation: 'stab' },
  { note: 'Bb3', at: 6, duration: 1.5, velocity: 0.84, articulation: 'sustained' },
  { note: 'D4', at: 7.5, duration: 0.5, velocity: 0.9, articulation: 'fanfare' },
  { note: 'G4', at: 8, duration: 0.75, velocity: 0.92, articulation: 'fanfare' },
  { note: 'F4', at: 9, duration: 0.25, velocity: 0.86, articulation: 'stab' },
  { note: 'Eb4', at: 9.25, duration: 0.25, velocity: 0.84, articulation: 'stab' },
  { note: 'D4', at: 9.5, duration: 0.5, velocity: 0.86, articulation: 'stab' },
  { note: 'C4', at: 10, duration: 0.5, velocity: 0.88, articulation: 'stab' },
  { note: 'D4', at: 10.5, duration: 0.5, velocity: 0.72, articulation: 'muted' },
  { note: 'F4', at: 11, duration: 1, velocity: 0.84, articulation: 'swell', params: { width: 0.9 } },
  { note: 'Bb3', at: 12, duration: 0.5, velocity: 0.9, articulation: 'fanfare' },
  { note: 'D4', at: 12.5, duration: 0.5, velocity: 0.9, articulation: 'fanfare' },
  { note: 'F4', at: 13, duration: 3, velocity: 0.92, articulation: 'fall' },
];

const demoFanfare: NoteEvent[] = [
  { note: 'F3', at: 0, duration: 0.5, velocity: 0.84, articulation: 'fanfare' },
  { note: 'Bb3', at: 0.5, duration: 0.25, velocity: 0.86, articulation: 'fanfare' },
  { note: 'D4', at: 0.75, duration: 0.25, velocity: 0.88, articulation: 'fanfare' },
  { note: 'F4', at: 1, duration: 0.5, velocity: 0.92, articulation: 'fanfare' },
  { note: 'Bb4', at: 1.5, duration: 1.5, velocity: 0.88, articulation: 'sustained', params: { balance: 0.62 } },
  { note: 'A4', at: 3, duration: 0.25, velocity: 0.86, articulation: 'stab' },
  { note: 'G4', at: 3.25, duration: 0.25, velocity: 0.84, articulation: 'stab' },
  { note: 'F4', at: 3.5, duration: 0.5, velocity: 0.88, articulation: 'fanfare' },
  { note: 'G4', at: 4, duration: 1.5, velocity: 0.84, articulation: 'swell', params: { bloom: 0.75 } },
  { note: 'F4', at: 5.5, duration: 0.5, velocity: 0.86, articulation: 'stab' },
  { note: 'D4', at: 6, duration: 0.5, velocity: 0.86, articulation: 'fanfare' },
  { note: 'Bb4', at: 7, duration: 1, velocity: 0.94, articulation: 'fanfare' },
  { note: 'D4', at: 8, duration: 0.5, velocity: 0.72, articulation: 'muted' },
  { note: 'F4', at: 8.5, duration: 0.5, velocity: 0.74, articulation: 'muted' },
  { note: 'Bb4', at: 9, duration: 1, velocity: 0.76, articulation: 'muted' },
  { note: 'D5', at: 10, duration: 0.5, velocity: 0.9, articulation: 'fanfare' },
  { note: 'C5', at: 10.5, duration: 0.5, velocity: 0.88, articulation: 'fanfare' },
  { note: 'Bb4', at: 11, duration: 1.5, velocity: 0.86, articulation: 'sustained' },
  { note: 'A4', at: 12.5, duration: 0.5, velocity: 0.86, articulation: 'fanfare' },
  { note: 'F4', at: 13.5, duration: 2.5, velocity: 0.92, articulation: 'fall' },
];

export const brassSection = defineInstrument({
  id: 'brass-section',
  name: 'Brass Section',
  family: 'brass',
  description:
    'A tight four-piece horn section — two trumpets, French horn and trombone — with ensemble detune, stereo seating and staggered attacks. Built for punchy funk stabs, swelling pads, bright fanfares and smoky muted beds.',
  tags: ['brass', 'ensemble', 'funk', 'soul', 'fanfare', 'big-band'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.9,
      step: 0.01,
      description: 'Overall brilliance of the section — warm and covered (0) to blazing and cutting (1)',
    },
    {
      key: 'width',
      label: 'Ensemble Width',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'Stereo spread, detune and attack looseness between the players (0 = tight, centered stack)',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 40,
      default: 12,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the section vibrato in cents (0 = straight tones)',
    },
    {
      key: 'breath',
      label: 'Breath / Air',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Collective breath noise and attack air across the section',
    },
    {
      key: 'balance',
      label: 'High / Low Balance',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'Favours the low voices — horn and trombone (0) — or the two trumpets on top (1)',
    },
    {
      key: 'bloom',
      label: 'Brass Bloom',
      min: 0,
      max: 1,
      default: 1,
      step: 0.01,
      description: 'How strongly the section overtones open up after each attack',
    },
  ],
  articulations: [
    { id: 'stab', label: 'Stab', description: 'Short, punchy accented funk stab with scooped pitch and quick decay' },
    { id: 'swell', label: 'Swell', description: 'Crescendo swelling into a bright sustained ensemble tone' },
    { id: 'fanfare', label: 'Fanfare', description: 'Bright, heroic marcato attack with sizzle and bloom' },
    { id: 'sustained', label: 'Sustained', description: 'Even, full section tone with a smooth round attack' },
    { id: 'muted', label: 'Muted', description: 'Dark, distant and soft — a veiled ensemble bed' },
    { id: 'fall', label: 'Fall', description: 'Held section chord that slides downward and fades at the end' },
  ],
  defaultArticulation: 'sustained',
  tail: 1.5,
  gain: 0.92,
  demos: [
    { name: 'Soul horn stabs', bpm: 104, environment: 'studio', events: demoStabs },
    { name: 'Fanfare & fade', bpm: 92, environment: 'hall', events: demoFanfare },
  ],
  render: renderBrassSection,
});
