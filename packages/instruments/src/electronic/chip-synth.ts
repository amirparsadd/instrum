import {
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscPulse,
  oscTriangle,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * 8-Bit Chip Synth.
 *
 * NES / Game Boy flavoured square-wave synth: band-limited pulse oscillators at
 * 50%, 25% and 12.5% duty, a 4-bit stepped triangle bass, a 15-bit LFSR noise
 * generator clocked at pitch-related rates, fast in-note arpeggios, delayed
 * vibrato and switchable sample-rate / bit-depth crushing. Output is mono like
 * the original consoles, with hard chipsquare edges kept under control by the
 * band-limited oscillators.
 */

const ARP_RATIOS = [1, Math.pow(2, 4 / 12), Math.pow(2, 7 / 12), 2];

interface ChipArt {
  kind: 'pulse' | 'triangle' | 'noise' | 'arp';
  duty: number;
  /** Gain of the slightly detuned second pulse oscillator (0 = single). */
  second: number;
  detuneMul: number;
  envelope: 'decay' | 'hold' | 'perc';
  sustain: number;
  decayMul: number;
  attack: number;
  release: number;
  /** Multiplier applied to the vibratoDepth variable (cents). */
  vibMul: number;
  vibDelay: number;
  vibRate: number;
  gain: number;
  /** Waveform quantisation levels (0 = continuous). */
  quantize: number;
}

const ARTICULATIONS: Record<string, ChipArt> = {
  pulse: {
    kind: 'pulse',
    duty: 0.5,
    second: 0.55,
    detuneMul: 1,
    envelope: 'decay',
    sustain: 0.55,
    decayMul: 1,
    attack: 0.001,
    release: 0.018,
    vibMul: 0.22,
    vibDelay: 0.16,
    vibRate: 6,
    gain: 0.5,
    quantize: 8,
  },
  narrow: {
    kind: 'pulse',
    duty: 0.125,
    second: 0.5,
    detuneMul: 1.6,
    envelope: 'decay',
    sustain: 0.5,
    decayMul: 0.9,
    attack: 0.001,
    release: 0.018,
    vibMul: 0.18,
    vibDelay: 0.2,
    vibRate: 6,
    gain: 0.4,
    quantize: 8,
  },
  triangle: {
    kind: 'triangle',
    duty: 0.5,
    second: 0,
    detuneMul: 1,
    envelope: 'hold',
    sustain: 1,
    decayMul: 1,
    attack: 0.001,
    release: 0.01,
    vibMul: 0,
    vibDelay: 9,
    vibRate: 6,
    gain: 0.62,
    quantize: 16,
  },
  noise: {
    kind: 'noise',
    duty: 0.5,
    second: 0,
    detuneMul: 1,
    envelope: 'perc',
    sustain: 0,
    decayMul: 1,
    attack: 0.001,
    release: 0.02,
    vibMul: 0,
    vibDelay: 9,
    vibRate: 6,
    gain: 0.62,
    quantize: 0,
  },
  arp: {
    kind: 'arp',
    duty: 0.25,
    second: 0.35,
    detuneMul: 0.5,
    envelope: 'decay',
    sustain: 0.62,
    decayMul: 0.9,
    attack: 0.001,
    release: 0.02,
    vibMul: 0,
    vibDelay: 9,
    vibRate: 6,
    gain: 0.46,
    quantize: 8,
  },
  vibrato: {
    kind: 'pulse',
    duty: 0.5,
    second: 0.55,
    detuneMul: 0.6,
    envelope: 'decay',
    sustain: 0.72,
    decayMul: 1.25,
    attack: 0.002,
    release: 0.025,
    vibMul: 2.4,
    vibDelay: 0.12,
    vibRate: 6.2,
    gain: 0.5,
    quantize: 8,
  },
};

function renderChip(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? ARTICULATIONS.pulse;

  const vibratoDepth = clamp(ctx.p('vibratoDepth', 25), 0, 100);
  const decay = clamp(ctx.p('decay', 0.06), 0.04, 1.2);
  const crush = clamp01(ctx.p('crush', 0));
  const detune = clamp(ctx.p('detune', 6), 0, 30);
  const arpSpeed = clamp(ctx.p('arpSpeed', 14), 4, 30);

  const samples = ctx.samples;
  const gateSec = Math.max(0, ctx.gate);
  const gateN = Math.min(samples, Math.max(1, Math.floor(gateSec * sr)));
  const f0 = clamp(ctx.frequency, 20, Math.min(sr * 0.22, 8000));

  // ---- Crush: sample-rate hold + bit-depth reduction ----
  const hold = 1 + Math.round(crush * 11);
  const levels = Math.pow(2, 8.5 - 6.5 * crush);

  // ---- Envelope ----
  const attInc = 1 / Math.max(1, art.attack * sr);
  const sustain = art.sustain;
  const decTau = Math.max(0.008, decay * art.decayMul);
  const decCoef = Math.exp(-1 / (decTau * sr));
  const percTau = 0.03 + decay * 0.35;
  const percCoef = Math.exp(-1 / (percTau * sr));
  const relCoef = Math.exp(-1 / Math.max(0.002, art.release) / sr);

  // ---- Oscillator setup ----
  const pw = art.duty;
  const pwGain = pw <= 0.5 ? 0.5 / (1 - pw) : 1;
  const dRatio = Math.pow(2, (detune * art.detuneMul) / 1200);
  const q = art.quantize;

  // ---- Vibrato ----
  const vibCents = vibratoDepth * art.vibMul;
  const vibOn = vibCents > 0.2;
  const vibDelay = art.vibDelay;
  const vibRate = art.vibRate;

  // ---- LFSR noise setup ----
  let lfsr = ctx.rng.int(1, 32766) | 1;
  const noiseClock = clamp(f0 * 12, 60, sr * 0.33);
  const noiseInc = noiseClock / sr;
  let noiseAcc = 0;
  let noiseVal = lfsr & 1 ? 0.8 : -0.8;

  const start = ctx.rng.range(0, 1);
  let ph1 = start;
  let ph2 = (start + 0.37) % 1;

  const velGain = (0.2 + 0.8 * Math.pow(vel, 1.2)) * art.gain;
  const L = ctx.out.left;
  const R = ctx.out.right;

  let amp = 0;
  let inAttack = true;
  let ramp = 0;
  let dec = 1;
  let last = samples;
  let held = 0;
  let holdCount = 0;

  for (let i = 0; i < samples; i++) {
    const t = i / sr;

    // Amplitude envelope.
    if (art.envelope === 'perc') {
      if (ramp < 1) {
        ramp += 1 / (0.0008 * sr);
        if (ramp > 1) ramp = 1;
      }
      dec *= percCoef;
      amp = ramp * dec;
      if (t > 0.005 && amp < 2e-4) {
        last = i;
        break;
      }
    } else if (art.envelope === 'hold') {
      if (i < gateN) {
        if (amp < 1) {
          amp += attInc;
          if (amp > 1) amp = 1;
        }
      } else {
        amp *= relCoef;
        if (amp < 2e-4) {
          last = i;
          break;
        }
      }
    } else {
      if (i < gateN) {
        if (inAttack) {
          amp += attInc;
          if (amp >= 1) {
            amp = 1;
            inAttack = false;
          }
        } else if (amp > sustain) {
          amp = sustain + (amp - sustain) * decCoef;
        }
      } else {
        inAttack = false;
        amp *= relCoef;
        if (amp < 2e-4) {
          last = i;
          break;
        }
      }
    }

    // Frequency: note pitch, optional arp cycling, optional delayed vibrato.
    let ratio = 1;
    if (art.kind === 'arp') {
      ratio *= ARP_RATIOS[Math.floor(t * arpSpeed) & 3]!;
    }
    if (vibOn) {
      const ve = smoothstep(vibDelay, vibDelay + 0.16, t);
      if (ve > 0) ratio *= 1 + vibCents * 0.000578 * ve * Math.sin(TAU * vibRate * t);
    }
    const inc = (f0 * ratio) / sr;

    let raw = 0;
    if (art.kind === 'noise') {
      noiseAcc += noiseInc;
      while (noiseAcc >= 1) {
        noiseAcc -= 1;
        const fb = (lfsr ^ (lfsr >> 1)) & 1;
        lfsr = (lfsr >> 1) | (fb << 14);
        noiseVal = lfsr & 1 ? 0.8 : -0.8;
      }
      raw = noiseVal * amp * velGain;
    } else if (art.kind === 'triangle') {
      const s = oscTriangle(ph1);
      ph1 += inc;
      if (ph1 >= 1) ph1 -= 1;
      raw = (Math.round(s * q) / q) * amp * velGain;
    } else {
      const inc2 = inc * dRatio;
      const s1 = oscPulse(ph1, inc, pw) * pwGain;
      let s = Math.round(s1 * q) / q;
      ph1 += inc;
      if (ph1 >= 1) ph1 -= 1;
      if (art.second > 0) {
        const s2 = oscPulse(ph2, inc2, pw) * pwGain;
        const s2q = Math.round(s2 * q) / q;
        s = s * (1 - art.second * 0.55) + s2q * art.second;
        ph2 += inc2;
        if (ph2 >= 1) ph2 -= 1;
      }
      raw = s * amp * velGain;
    }

    // Sample-rate / bit-depth crush (latched every `hold` samples).
    if (holdCount <= 0) {
      holdCount = hold;
      let v = Math.round(raw * levels) / levels;
      if (v > 1) v = 1;
      else if (v < -1) v = -1;
      held = v;
    }
    holdCount--;

    L[i] = held;
    R[i] = held;
  }

  const fadeN = Math.min(last, Math.floor(0.008 * sr));
  for (let j = 0; j < fadeN; j++) {
    const k = 1 - j / fadeN;
    const idx = last - 1 - j;
    L[idx] *= k;
    R[idx] *= k;
  }
}

const demoPlatformer: NoteEvent[] = [
  // C major: rising hero motif
  { note: 'E5', at: 0, duration: 0.4, velocity: 0.86, articulation: 'pulse' },
  { note: 'G5', at: 0.5, duration: 0.4, velocity: 0.76, articulation: 'narrow' },
  { note: 'C6', at: 1, duration: 0.9, velocity: 0.9, articulation: 'pulse' },
  { note: 'G5', at: 2, duration: 0.4, velocity: 0.74, articulation: 'narrow' },
  { note: 'E5', at: 2.5, duration: 1.25, velocity: 0.84, articulation: 'pulse' },
  // A minor: answer phrase with vibrato
  { note: 'A4', at: 4, duration: 0.4, velocity: 0.82, articulation: 'pulse' },
  { note: 'C5', at: 4.5, duration: 0.4, velocity: 0.74, articulation: 'narrow' },
  { note: 'E5', at: 5, duration: 0.4, velocity: 0.84, articulation: 'pulse' },
  { note: 'A5', at: 5.5, duration: 0.9, velocity: 0.9, articulation: 'vibrato' },
  { note: 'G5', at: 6.5, duration: 0.9, velocity: 0.82, articulation: 'pulse' },
  // F major: arpeggio flourish
  { note: 'F5', at: 8, duration: 0.4, velocity: 0.86, articulation: 'pulse' },
  { note: 'C5', at: 8.5, duration: 0.4, velocity: 0.74, articulation: 'narrow' },
  { note: 'A4', at: 9, duration: 0.4, velocity: 0.8, articulation: 'pulse' },
  { note: 'A5', at: 9.5, duration: 0.45, velocity: 0.86, articulation: 'arp' },
  { note: 'G5', at: 10, duration: 0.9, velocity: 0.88, articulation: 'vibrato' },
  // G dominant: cadence with arpeggio and vibrato
  { note: 'G4', at: 12, duration: 0.9, velocity: 0.86, articulation: 'arp' },
  { note: 'B4', at: 13, duration: 0.4, velocity: 0.8, articulation: 'arp' },
  { note: 'D5', at: 13.5, duration: 0.4, velocity: 0.82, articulation: 'arp' },
  { note: 'F5', at: 14, duration: 0.4, velocity: 0.8, articulation: 'narrow' },
  { note: 'G5', at: 14.5, duration: 1.4, velocity: 0.92, articulation: 'vibrato' },
];

const ARP_SETTINGS = { arpSpeed: 17, decay: 0.2 };

const demoArpChords: NoteEvent[] = [
  // C — triangle bass, arpeggio chords, pulse melody and noise hit
  { note: 'C3', at: 0, duration: 1.5, velocity: 0.84, articulation: 'triangle' },
  { note: 'C4', at: 0, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  { note: 'C6', at: 1, duration: 0.25, velocity: 0.62, articulation: 'noise' },
  { note: 'E5', at: 1.5, duration: 0.45, velocity: 0.8, articulation: 'pulse' },
  { note: 'G5', at: 2, duration: 0.25, velocity: 0.72, articulation: 'narrow' },
  { note: 'C4', at: 2, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  // A minor
  { note: 'A2', at: 4, duration: 1.5, velocity: 0.84, articulation: 'triangle' },
  { note: 'A3', at: 4, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  { note: 'E5', at: 5, duration: 0.5, velocity: 0.8, articulation: 'pulse' },
  { note: 'A3', at: 6, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  // F major
  { note: 'F2', at: 8, duration: 1.5, velocity: 0.84, articulation: 'triangle' },
  { note: 'F3', at: 8, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  { note: 'F6', at: 9, duration: 0.25, velocity: 0.6, articulation: 'noise' },
  { note: 'C5', at: 10, duration: 0.25, velocity: 0.72, articulation: 'narrow' },
  { note: 'F3', at: 10, duration: 1.75, velocity: 0.78, articulation: 'arp', params: ARP_SETTINGS },
  // G major cadence
  { note: 'G2', at: 12, duration: 1.5, velocity: 0.86, articulation: 'triangle' },
  { note: 'G3', at: 12, duration: 1.75, velocity: 0.8, articulation: 'arp', params: ARP_SETTINGS },
  { note: 'B4', at: 13, duration: 0.45, velocity: 0.8, articulation: 'pulse' },
  { note: 'D5', at: 13.5, duration: 0.25, velocity: 0.74, articulation: 'narrow' },
  { note: 'G3', at: 14, duration: 1.75, velocity: 0.8, articulation: 'arp', params: ARP_SETTINGS },
];

export const chipSynth = defineInstrument({
  id: 'chip-synth',
  name: '8-Bit Chip Synth',
  family: 'electronic',
  description:
    'A console-flavoured 8-bit chip synth: band-limited pulse waves at three duties, a 4-bit stepped triangle bass, pitched 15-bit LFSR noise percussion, fast in-note arpeggios and delayed vibrato — all through switchable sample-rate and bit-depth crush.',
  tags: ['chiptune', '8-bit', 'retro', 'lo-fi', 'game', 'square-wave'],
  params: [
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 100,
      default: 5,
      step: 1,
      unit: 'cents',
      description: 'Base vibrato depth — subtly broadens sustained notes and drives the deep Vibrato articulation',
    },
    {
      key: 'decay',
      label: 'Decay',
      min: 0.04,
      max: 1.2,
      default: 0.08,
      step: 0.01,
      unit: 's',
      description: 'Decay time of the chip envelope after the instant attack (and length of noise hits)',
    },
    {
      key: 'crush',
      label: 'Crush',
      min: 0,
      max: 1,
      default: 0.05,
      step: 0.01,
      description: 'Sample-rate hold and bit-depth reduction — from a crisp 8-bit sheen (0) to crunchy 2-bit mayhem (1)',
    },
    {
      key: 'detune',
      label: 'Detune',
      min: 0,
      max: 30,
      default: 6,
      step: 0.5,
      unit: 'cents',
      description: 'Detuning of the second pulse oscillator for chorus-like beating and thickness',
    },
    {
      key: 'arpSpeed',
      label: 'Arp Speed',
      min: 4,
      max: 30,
      default: 14,
      step: 0.5,
      unit: 'Hz',
      description: 'How fast the Arp articulation steps through root, third, fifth and octave',
    },
  ],
  articulations: [
    { id: 'pulse', label: 'Pulse 50%', description: 'Classic 50% square-wave chip lead with two detuned pulses' },
    { id: 'narrow', label: 'Narrow Pulse', description: 'Thin, nasal 12.5% pulse — reedy and bright' },
    { id: 'triangle', label: 'Triangle Bass', description: 'Soft, stepped 4-bit triangle wave for bass lines' },
    { id: 'noise', label: 'Noise Hit', description: 'Pitched LFSR noise percussion — snare and hi-hat style bursts' },
    { id: 'arp', label: 'Arpeggio', description: 'Rapid root–third–fifth–octave chord arpeggio cycling inside a single note' },
    { id: 'vibrato', label: 'Vibrato', description: 'Delayed, deep warbling vibrato on a sustained square-wave tone' },
  ],
  defaultArticulation: 'pulse',
  tail: 0.8,
  gain: 0.9,
  demos: [
    { name: 'Retro platformer melody', bpm: 138, environment: 'dry', events: demoPlatformer },
    { name: 'Arp chords and triangle bass', bpm: 144, environment: 'lofi', events: demoArpChords },
  ],
  render: renderChip,
});
