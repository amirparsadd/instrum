import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Singing Bowl.
 *
 * A hand-hammered Tibetan / crystal singing bowl. Each note is a modal bank of
 * five inharmonic bowl partials; every partial is a closely tuned doublet
 * (two slightly detuned modes) so the bowl "sings" with slow beating. The
 * lower doublet side is sent to the left, the upper side to the right, which
 * makes the beating drift across the stereo field. Struck, soft, rim and
 * damped styles are free mallet decays; "rubbed" is a long-sustained singing
 * swell (0.8–1.2 s) with optional rim-washer friction.
 */

interface BowlArt {
  t60Min: number;
  t60Span: number;
  attack: number;
  brightAdd: number;
  overMul: number;
  beatMul: number;
  malletMul: number;
  gain: number;
  rubbed: boolean;
  label: string;
  description: string;
}

const ARTICULATIONS: Record<string, BowlArt> = {
  strike: {
    t60Min: 2.6,
    t60Span: 5.2,
    attack: 0.005,
    brightAdd: 0,
    overMul: 1,
    beatMul: 1,
    malletMul: 1,
    gain: 1,
    rubbed: false,
    label: 'Strike',
    description: 'Gentle mallet strike: deep fundamental, slow beating and a long, singing decay',
  },
  soft: {
    t60Min: 2.4,
    t60Span: 4.8,
    attack: 0.018,
    brightAdd: -0.24,
    overMul: 0.62,
    beatMul: 1.1,
    malletMul: 0.42,
    gain: 0.82,
    rubbed: false,
    label: 'Soft',
    description: 'Distant, padded-mallet tap: dark, soft-edged and ethereal',
  },
  rim: {
    t60Min: 2.0,
    t60Span: 4.0,
    attack: 0.002,
    brightAdd: 0.22,
    overMul: 1.65,
    beatMul: 1.75,
    malletMul: 1.3,
    gain: 0.9,
    rubbed: false,
    label: 'Rim',
    description: 'Lighter edge strike on the rim: brighter overtones, quicker beating and shimmer',
  },
  rubbed: {
    t60Min: 36,
    t60Span: 24,
    attack: 1,
    brightAdd: -0.1,
    overMul: 0.86,
    beatMul: 1.25,
    malletMul: 0.16,
    gain: 0.95,
    rubbed: true,
    label: 'Rubbed',
    description: 'Sustained singing swell: a slow 0.8–1.2 s crescendo of ring-washer friction into a singing tone',
  },
  damped: {
    t60Min: 0.22,
    t60Span: 0.4,
    attack: 0.006,
    brightAdd: -0.16,
    overMul: 0.7,
    beatMul: 0.6,
    malletMul: 0.7,
    gain: 1.08,
    rubbed: false,
    label: 'Damped',
    description: 'Hand on the bowl: a short, rounded, immediately damped chime',
  },
};

const DEFAULT_ART = ARTICULATIONS.strike!;

/** Inharmonic bowl partial ratios and their base levels. */
const RATIOS = [1, 2.71, 5.12, 8.4, 11.9];
const BASE_AMPS = [1, 0.46, 0.2, 0.09, 0.04];

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderBowl(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const sustain = clamp01(ctx.p('sustain', 0.6));
  const beating = clamp01(ctx.p('beating', 0.45));
  const brightness = clamp01(ctx.p('brightness', 0.34) + (vel - 0.55) * 0.28 + art.brightAdd);
  const overtone = clamp01(ctx.p('partials', 0.66));
  const mallet = clamp01(ctx.p('mallet', 0.56));
  const width = clamp01(ctx.p('width', 0.6));
  const attackAmt = clamp01(ctx.p('attack', 0.4));

  const f = clamp(ctx.frequency, 55, sr * 0.16);
  const gate = Math.max(0, ctx.gate);
  const samples = ctx.samples;

  const velGain = (0.16 + 0.84 * Math.pow(vel, 1.2)) * art.gain;
  const centerPan = clamp((ctx.note - 60) / 120, -0.12, 0.12);
  const spread = 0.72 * width;

  // ---- Partial amplitudes (energy-normalised so brightness stays balanced) -
  const hiScale = 0.2 + brightness * 1.75;
  const over = 0.35 + 1.3 * overtone;
  const halfCents = (0.35 + 3.6 * beating) * art.beatMul;

  interface Part {
    fk: number;
    amp: number;
    cents: number;
  }
  const parts: Part[] = [];
  let energy = 0;
  for (let k = 0; k < RATIOS.length; k++) {
    const fk = f * RATIOS[k]!;
    if (fk * 1.03 > sr * 0.45) break;
    let amp = BASE_AMPS[k]! * Math.pow(hiScale, k) * (k === 0 ? 1 : over * art.overMul);
    if (k > 0 && amp < 1e-4) continue;
    parts.push({ fk, amp, cents: halfCents * (1 + 0.28 * k) });
    const pairEnergy = (amp * 0.54) ** 2 + (amp * 0.46) ** 2;
    energy += pairEnergy;
  }
  if (parts.length === 0 || energy <= 0) return;
  const norm = 1.0 / Math.sqrt(energy);

  // ---- Shared timing ------------------------------------------------------
  const pitchScale = clamp(Math.pow(240 / f, 0.28), 0.6, 1.12);
  const swell = 0.8 + (1 - attackAmt) * 0.4; // 0.8–1.2 s rubbed crescendo
  const relTau = 0.5 + 0.9 * sustain;
  // Softer (longer) mallet contact for strike-type articulations.
  const malletAtt = art.attack * (0.4 + 2.2 * attackAmt);

  let seconds: number;
  let t60: number;
  if (art.rubbed) {
    t60 = art.t60Min + sustain * art.t60Span;
    seconds = Math.min(ctx.duration, gate + relTau * 6.5 + 0.12);
  } else {
    t60 = (art.t60Min + sustain * art.t60Span) * pitchScale;
    seconds = Math.min(ctx.duration, malletAtt + t60 * 1.03 + 0.12);
  }
  const n = Math.max(1, Math.floor(seconds * sr));

  // ---- Two modal halves: lower side to the left, upper side to the right ---
  const modalAttack = art.rubbed ? 0.001 : malletAtt;
  const modL = new ModalSynth(sr, modalAttack);
  const modR = new ModalSynth(sr, modalAttack);
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k]!;
    const fL = p.fk * Math.pow(2, -p.cents / 1200);
    const fR = p.fk * Math.pow(2, p.cents / 1200);
    const aL = p.amp * 0.54 * norm;
    const aR = p.amp * 0.46 * norm;
    if (art.rubbed) {
      modL.add(fL, aL, t60, ctx.rng.range(0, TAU));
      modR.add(fR, aR, t60, ctx.rng.range(0, TAU));
    } else {
      const decay = Math.max(0.1, t60 / (1 + 0.55 * k));
      modL.add(fL, aL, decay, ctx.rng.range(0, TAU));
      modR.add(fR, aR, decay * 0.96, ctx.rng.range(0, TAU));
    }
  }

  const bufL = modL.render(n / sr, { attack: modalAttack });
  const bufR = modR.render(n / sr, { attack: modalAttack });
  const len = Math.min(bufL.length, bufR.length, samples);

  if (art.rubbed) {
    // Swelling friction envelope: slow rise to the gate, gentle growth while
    // singing, then an exponential release that rings into the tail.
    const gateLevel =
      smoothstep(0, swell, gate) * (1 + 0.14 * smoothstep(swell, gate + 0.5, gate));
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      let e: number;
      if (t <= gate) {
        e = smoothstep(0, swell, t) * (1 + 0.14 * smoothstep(swell, gate + 0.5, t));
      } else {
        e = gateLevel * Math.exp(-(t - gate) / relTau);
      }
      bufL[i]! *= e;
      bufR[i]! *= e;
    }
  }

  fadeTail(bufL, sr, 0.12);
  fadeTail(bufR, sr, 0.12);

  const mixGain = velGain * 0.55;
  ctx.mix(bufL, { gain: mixGain, pan: clamp(centerPan - spread, -1, 1), length: len });
  ctx.mix(bufR, { gain: mixGain, pan: clamp(centerPan + spread, -1, 1), length: len });

  // ---- Mallet / friction-washer noise --------------------------------------
  const malletLevel = mallet * art.malletMul * (0.1 + 0.62 * Math.pow(vel, 1.5));
  if (malletLevel > 0.0005) {
    const offset = art.rubbed
      ? Math.min(samples - 1, Math.floor(Math.min(swell * 0.55, Math.max(0, gate) * 0.6) * sr))
      : 0;
    const burstLen = Math.min(Math.floor(0.075 * sr), samples - offset);
    if (burstLen > 0) {
      const nf = clamp(210 + f * 0.55 + brightness * 900, 180, 3800);
      const bp = new Biquad(sr, 'bandpass', nf, 0.85);
      const lp = new Biquad(sr, 'lowpass', nf * 2.4, 0.7);
      const noise = new Noise('white', ctx.rng.fork());
      const tau = 0.007 + 0.014 * (1 - vel);
      for (let i = 0; i < burstLen; i++) {
        const t = i / sr;
        ctx.work[i] =
          lp.process(bp.process(noise.next())) * Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0008));
      }
      ctx.mix(ctx.work, {
        gain: malletLevel * velGain * 3.0,
        pan: centerPan,
        offset,
        length: burstLen,
      });
    }
  }
}

const demoMorning: NoteEvent[] = [
  // Sparse meditative bowls at 60 bpm (4/4, 4 bars): D / Bb / D / A, hands and mallets drifting.
  { note: 'D3', at: 0, duration: 4, velocity: 0.72, articulation: 'strike' },
  { note: 'A3', at: 0, duration: 4, velocity: 0.5, articulation: 'soft' },
  { note: 'D4', at: 2, duration: 4, velocity: 0.6, articulation: 'strike' },
  { note: 'Bb2', at: 4, duration: 4, velocity: 0.64, articulation: 'strike' },
  { note: 'F3', at: 4, duration: 4, velocity: 0.5, articulation: 'soft' },
  { note: 'F4', at: 6, duration: 3, velocity: 0.56, articulation: 'rim' },
  { note: 'A2', at: 8, duration: 4, velocity: 0.62, articulation: 'rubbed' },
  { note: 'E4', at: 10, duration: 3, velocity: 0.52, articulation: 'rim' },
  { note: 'D4', at: 12, duration: 4, velocity: 0.66, articulation: 'strike' },
  { note: 'A2', at: 12, duration: 4, velocity: 0.55, articulation: 'soft' },
];

const demoDry: NoteEvent[] = [
  // Close, drier bowl study at 66 bpm showing damped, rubbed, rim and soft touches.
  { note: 'G2', at: 0, duration: 3.5, velocity: 0.7, articulation: 'strike' },
  { note: 'D3', at: 0.5, duration: 3.5, velocity: 0.5, articulation: 'soft' },
  { note: 'G3', at: 2.5, duration: 1.5, velocity: 0.54, articulation: 'rim' },
  { note: 'G3', at: 3.5, duration: 0.5, velocity: 0.56, articulation: 'damped' },
  { note: 'C3', at: 4, duration: 3.5, velocity: 0.66, articulation: 'strike' },
  { note: 'G3', at: 4.5, duration: 3, velocity: 0.48, articulation: 'soft' },
  { note: 'G3', at: 6, duration: 0.5, velocity: 0.52, articulation: 'damped' },
  { note: 'D3', at: 8, duration: 4, velocity: 0.6, articulation: 'rubbed' },
  { note: 'A3', at: 10.5, duration: 1.5, velocity: 0.5, articulation: 'rim' },
  { note: 'G2', at: 12, duration: 4, velocity: 0.7, articulation: 'strike' },
];

export const singingBowl = defineInstrument({
  id: 'singing-bowl',
  name: 'Singing Bowl',
  family: 'experimental',
  description:
    'A hand-hammered singing bowl with long, slowly beating inharmonic partials, drifting across the stereo field. Five touches — mallet strike, soft distant strike, bright rim, rubbed singing swell and damped — for deep, meditative tone.',
  tags: ['meditative', 'ambient', 'acoustic', 'bells', 'overtone', 'spiritual'],
  params: [
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.99,
      step: 0.01,
      description: 'Length of the bowl\u2019s ring — from a short chime (0) to a long, temple-filling decay (1)',
    },
    {
      key: 'beating',
      label: 'Beating',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'Detuning between each partial\u2019s doublet: a steady tone (0) or a slow, singing "wah-wah" pulse (1)',
    },
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.22,
      step: 0.01,
      description: 'Balance of bright upper partials against the warm fundamental',
    },
    {
      key: 'partials',
      label: 'Overtone Balance',
      min: 0,
      max: 1,
      default: 0.85,
      step: 0.01,
      description: 'Level of the inharmonic overtones (the metallic, bell-like cloud above the hum tone)',
    },
    {
      key: 'mallet',
      label: 'Mallet Noise',
      min: 0,
      max: 1,
      default: 0.56,
      step: 0.01,
      description: 'Soft felt mallet contact noise (and ring-washer friction when rubbed)',
    },
    {
      key: 'width',
      label: 'Stereo Width',
      min: 0,
      max: 1,
      default: 0.6,
      step: 0.01,
      description: 'How widely the two beating halves of the bowl are spread across left and right',
    },
    {
      key: 'attack',
      label: 'Attack & Swell',
      min: 0,
      max: 1,
      default: 0.4,
      step: 0.01,
      description: 'Mallet softness for strikes (0 = crisp, hard mallet; 1 = soft, slow contact) and the rubbed crescendo length (1.2 s at 0 to 0.8 s at 1)',
    },
  ],
  articulations: [
    { id: 'strike', label: ARTICULATIONS.strike!.label, description: ARTICULATIONS.strike!.description },
    { id: 'soft', label: ARTICULATIONS.soft!.label, description: ARTICULATIONS.soft!.description },
    { id: 'rim', label: ARTICULATIONS.rim!.label, description: ARTICULATIONS.rim!.description },
    { id: 'rubbed', label: ARTICULATIONS.rubbed!.label, description: ARTICULATIONS.rubbed!.description },
    { id: 'damped', label: ARTICULATIONS.damped!.label, description: ARTICULATIONS.damped!.description },
  ],
  defaultArticulation: 'strike',
  tail: 7,
  gain: 0.92,
  demos: [
    { name: 'Temple morning', bpm: 60, environment: 'ethereal', events: demoMorning },
    { name: 'Close bowls', bpm: 66, environment: 'hall', events: demoDry },
  ],
  render: renderBowl,
});
