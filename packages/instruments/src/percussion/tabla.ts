import {
  Biquad,
  ModalSynth,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Tabla — North Indian hand drums (dayan + bayan).
 *
 * The right-hand dayan is a tuned, syahi-loaded drum whose ringing partials
 * follow the played note (so it can be tuned to the raga), with na (open ring),
 * tin (short ring) and te (dry closed click). The left-hand bayan is a low
 * membrane drum with the signature upward "boing" glide on tun, the steady ge
 * boom, and dha which strikes both drums together.
 */

type Rng = VoiceContext['rng'];

const DAYAN_PAN = 0.14;
const BAYAN_PAN = -0.12;

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function addInto(dst: Float32Array, src: Float32Array, gain: number, offset = 0): void {
  const n = Math.min(src.length, dst.length - offset);
  for (let i = 0; i < n; i++) dst[offset + i]! += src[i]! * gain;
}

/** Hand / finger stroke noise: a band-passed burst plus a short airy top. */
function addHandNoise(
  buf: Float32Array,
  sr: number,
  level: number,
  bright: number,
  tau: number,
  rng: Rng,
  lowHz = 900,
): void {
  if (level <= 0.001) return;
  const n = Math.min(buf.length, Math.ceil(tau * 8 * sr) + 64);
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp(lowHz + 2600 * bright, 400, sr * 0.42), 1.05);
  const hp = new Biquad(sr, 'highpass', clamp(2400 + 2600 * bright, 800, sr * 0.44), 0.7);
  const d1 = Math.exp(-1 / (tau * sr));
  const d2 = Math.exp(-1 / (tau * 0.5 * sr));
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    buf[i]! += (bp.process(x) * e1 + hp.process(x) * e2 * (0.22 + 0.4 * bright)) * level * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
}

// ---------------------------------------------------------------------------
// Dayan (right hand, tuned)
// ---------------------------------------------------------------------------

function dayanNa(sr: number, maxN: number, f: number, ring: number, bright: number, handNoise: number, vel: number, rng: Rng): Float32Array {
  const baseT60 = 0.8 * ring;
  const ringSec = Math.min(1.65, baseT60 * 1.45 + 0.08);
  const n = Math.min(maxN, Math.ceil(ringSec * sr));
  const buf = new Float32Array(n);
  const modal = new ModalSynth(sr, 0.0008);
  const ratios = [1, 2.004, 3.012, 4.028, 5.06, 6.1, 7.2, 8.45];
  const baseAmps = [0.82, 0.5, 0.34, 0.24, 0.17, 0.12, 0.08, 0.05];
  for (let i = 0; i < ratios.length; i++) {
    const fq = f * ratios[i]!;
    if (fq > sr * 0.46) break;
    const hi = i === 0 ? 1 : 0.4 + 1.05 * bright;
    const a = baseAmps[i]! * hi / Math.pow(1 + i * 0.08, 0.6);
    modal.add(fq, a, baseT60 / (1 + 0.36 * i), rng.range(0, TAU));
  }
  // Soft shell / air support an octave below.
  modal.add(f * 0.5, 0.13, baseT60 * 0.8, rng.range(0, TAU));
  addInto(buf, modal.render(ringSec, { attack: 0.0008 }), 0.7);
  addHandNoise(buf, sr, handNoise * (0.56 + 0.38 * vel) * (0.55 + 0.6 * bright), bright, 0.007 + 0.004 * (1 - bright), rng, 900 + f * 1.2);
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.1) * 0.88;
  return buf;
}

function dayanTin(sr: number, maxN: number, f: number, ring: number, bright: number, handNoise: number, vel: number, rng: Rng): Float32Array {
  const baseT60 = 0.24 * ring;
  const ringSec = Math.min(0.6, baseT60 * 1.7 + 0.07);
  const n = Math.min(maxN, Math.ceil(ringSec * sr));
  const buf = new Float32Array(n);
  const modal = new ModalSynth(sr, 0.0008);
  const ratios = [1, 2.005, 3.02, 4.05, 5.1];
  const baseAmps = [0.82, 0.44, 0.22, 0.11, 0.06];
  for (let i = 0; i < ratios.length; i++) {
    const fq = f * ratios[i]!;
    if (fq > sr * 0.46) break;
    const hi = i === 0 ? 1 : 0.4 + 0.95 * bright;
    modal.add(fq, baseAmps[i]! * hi, baseT60 / (1 + 0.5 * i), rng.range(0, TAU));
  }
  addInto(buf, modal.render(ringSec, { attack: 0.0008 }), 0.66);
  addHandNoise(buf, sr, handNoise * (0.52 + 0.36 * vel) * (0.5 + 0.55 * bright), bright, 0.0055, rng, 1100 + f * 1.4);
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.1) * 0.88;
  return buf;
}

function dayanTe(sr: number, maxN: number, f: number, bright: number, handNoise: number, vel: number, rng: Rng): Float32Array {
  const ringSec = 0.17;
  const n = Math.min(maxN, Math.ceil(ringSec * sr));
  const buf = new Float32Array(n);
  const modal = new ModalSynth(sr, 0.0004);
  const f0 = f * 1.06;
  modal.add(f0, 0.34, 0.11, rng.range(0, TAU));
  modal.add(clamp(f * 3.1, 700, sr * 0.4), 0.5 + 0.15 * bright, 0.07, rng.range(0, TAU));
  modal.add(clamp(f * 4.7, 1000, sr * 0.42), 0.42 + 0.25 * bright, 0.05, rng.range(0, TAU));
  modal.add(clamp(f * 6.4, 1500, sr * 0.43), 0.3 + 0.3 * bright, 0.036, rng.range(0, TAU));
  modal.add(clamp(f * 8.1, 2000, sr * 0.44), 0.18 + 0.25 * bright, 0.026, rng.range(0, TAU));
  addInto(buf, modal.render(ringSec, { attack: 0.0005 }), 0.72);
  addHandNoise(buf, sr, handNoise * (0.72 + 0.5 * vel) * (0.6 + 0.6 * bright), bright, 0.0068, rng, 1800 + f * 2.0);
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * 1.25) * 0.86;
  return buf;
}

// ---------------------------------------------------------------------------
// Bayan (left hand, bass with glide)
// ---------------------------------------------------------------------------

function bayanLayer(
  sr: number,
  maxN: number,
  mode: 'tun' | 'ge',
  ring: number,
  bend: number,
  resonance: number,
  bright: number,
  handNoise: number,
  vel: number,
  rng: Rng,
): Float32Array {
  const res = resonance;
  const baseT60 = (mode === 'tun' ? 0.62 : 1.05) * ring * (0.85 + 0.22 * res);
  const ringSec = Math.min(2.05, baseT60 * 1.4 + 0.08);
  const n = Math.min(maxN, Math.ceil(ringSec * sr));
  const buf = new Float32Array(n);
  const f = 92 * (0.94 + 0.09 * res);
  // Upward glide for tun (freq(t) = f * (1 - depth * e^{-t/tau})), tiny settle for ge.
  const depth = mode === 'tun' ? 0.16 + 0.34 * bend : 0.05 + 0.06 * bend;
  const tauBend = mode === 'tun' ? 0.05 + 0.075 * bend : 0.03;
  const swD = Math.exp(-1 / (tauBend * sr));
  const ratios = [1, 1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.52];
  const ampsBase = [1, 0.3, 0.19, 0.13, 0.095, 0.07, 0.05, 0.035];
  const upperGain = 0.55 + 0.9 * res;
  const upperDecay = 0.62 + 0.55 * res;
  const activeN = Math.min(n, Math.ceil((baseT60 * 1.6 + 0.05) * sr));

  for (let m = 0; m < ratios.length; m++) {
    const fm = f * ratios[m]!;
    if (fm > sr * 0.45) break;
    const hiScale = m === 0 ? 0.9 : (upperGain * (0.35 + 1.25 * bright)) / (1 + 0.2 * m);
    let e = ampsBase[m]! * hiScale;
    const t60 = m === 0 ? baseT60 : (baseT60 / (1.7 + 0.8 * m)) * upperDecay;
    const d = Math.exp(-6.9078 / (Math.max(0.01, t60) * sr));
    let sw = 1;
    let ph = rng.range(0, TAU);
    for (let i = 0; i < activeN; i++) {
      buf[i]! += Math.sin(ph) * e;
      ph += (TAU * fm * (1 - depth * sw)) / sr;
      sw *= swD;
      e *= d;
      if (e < 1e-4) break;
    }
  }

  // Palm / skin thump on impact.
  const hn = Math.min(activeN, Math.ceil(0.16 * sr));
  const noise = new Noise('white', rng);
  const lp = new Biquad(sr, 'lowpass', clamp(280 + 260 * res, 120, 1200), 1.1);
  const bp = new Biquad(sr, 'bandpass', clamp(560 + 480 * bright, 200, 3200), 0.9);
  const tick = new Biquad(sr, 'bandpass', clamp(1300 + 1800 * bright, 500, 5000), 0.9);
  const d1 = Math.exp(-1 / (0.021 * sr));
  const d2 = Math.exp(-1 / (0.007 * sr));
  const d3 = Math.exp(-1 / (0.0055 * sr));
  const hnGain = handNoise * (0.58 + 0.44 * vel);
  const tickGain = handNoise * (0.2 + 0.65 * vel) * (0.35 + 0.85 * bright);
  const attN = Math.max(1, Math.floor(0.001 * sr));
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  for (let i = 0; i < hn; i++) {
    const x = noise.next();
    const att = i < attN ? i / attN : 1;
    buf[i]! +=
      ((lp.process(x) * e1 * 0.95 + bp.process(x) * e2 * (0.45 + 0.4 * bright)) * hnGain + tick.process(x) * e3 * tickGain) * att;
    e1 *= d1;
    e2 *= d2;
    e3 *= d3;
  }

  // Smooth onset so the random-phase modes never start with a step.
  const onsetN = Math.min(n, Math.max(1, Math.floor(0.0008 * sr)));
  for (let i = 0; i < onsetN; i++) buf[i]! *= i / onsetN;

  const drive = 1.1 + 0.35 * res;
  for (let i = 0; i < n; i++) buf[i] = Math.tanh(buf[i]! * drive) * 0.84;
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function renderTabla(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const dayanTune = clamp(ctx.p('dayanTune', 1), 0.6, 1.6);
  const bayanBend = clamp01(ctx.p('bayanBend', 0.65));
  const ring = Math.pow(2, (clamp(ctx.p('ring', 1), 0.5, 1.8) - 1) * 1.4);
  const bright = clamp01(ctx.p('brightness', 0.5) + (vel - 0.6) * 0.3);
  const resonance = clamp01(ctx.p('resonance', 0.55));
  const handNoise = clamp01(ctx.p('handNoise', 0.45));

  // Dayan pitch follows the played note (clamped to a realistic tabla range).
  const f = clamp(ctx.frequency, 150, 640) * dayanTune;
  const velGain = 0.15 + 0.85 * Math.pow(vel, 1.22);
  const rng = ctx.rng;
  const maxN = ctx.samples;

  const finish = (buf: Float32Array, gain: number, pan: number): void => {
    fadeTail(buf, sr, 0.014);
    ctx.mix(buf, { gain: gain * velGain * (0.74 + 0.32 * vel), pan });
  };

  switch (art) {
    case 'na':
      finish(dayanNa(sr, maxN, f, ring, bright, handNoise, vel, rng), 0.94, DAYAN_PAN);
      break;
    case 'tin':
      finish(dayanTin(sr, maxN, f, ring, bright, handNoise, vel, rng), 0.9, DAYAN_PAN);
      break;
    case 'tun':
      finish(bayanLayer(sr, maxN, 'tun', ring, bayanBend, resonance, bright, handNoise, vel, rng), 0.96, BAYAN_PAN);
      break;
    case 'ge':
      finish(bayanLayer(sr, maxN, 'ge', ring, bayanBend, resonance, bright, handNoise, vel, rng), 0.96, BAYAN_PAN);
      break;
    case 'dha': {
      // Both hands together: open bayan ge under a ringing dayan na.
      const bayan = bayanLayer(sr, maxN, 'ge', ring, bayanBend, resonance, bright, handNoise, vel, rng);
      finish(bayan, 0.9, BAYAN_PAN);
      const dayan = dayanNa(sr, maxN, f, ring, bright, handNoise, vel, rng);
      finish(dayan, 0.84, DAYAN_PAN);
      break;
    }
    case 'te':
    default:
      finish(dayanTe(sr, maxN, f, bright, handNoise, vel, rng), 0.82, DAYAN_PAN);
      break;
  }
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoKeherwa: NoteEvent[] = [
  // Cycle 1 (beats 0-8): theka — Dha Ge Na Ti | Na Ka Dhi Na.
  { note: 60, at: 0, velocity: 0.9, articulation: 'dha' },
  { note: 60, at: 1, velocity: 0.78, articulation: 'ge' },
  { note: 60, at: 2, velocity: 0.84, articulation: 'na' },
  { note: 60, at: 3, velocity: 0.72, articulation: 'te' },
  { note: 60, at: 4, velocity: 0.82, articulation: 'na' },
  { note: 60, at: 5, velocity: 0.78, articulation: 'tin' },
  { note: 60, at: 6, velocity: 0.88, articulation: 'dha' },
  { note: 60, at: 7, velocity: 0.82, articulation: 'na' },
  // Cycle 2 (beats 8-16): variation with bendy bayan, extra te/tin flourishes and a tun.
  { note: 60, at: 8, velocity: 0.9, articulation: 'dha' },
  { note: 60, at: 8.5, velocity: 0.72, articulation: 'ge', params: { bayanBend: 0.9 } },
  { note: 60, at: 9, velocity: 0.78, articulation: 'ge' },
  { note: 60, at: 9.5, velocity: 0.6, articulation: 'te' },
  { note: 60, at: 10, velocity: 0.84, articulation: 'na' },
  { note: 60, at: 10.5, velocity: 0.66, articulation: 'tin' },
  { note: 60, at: 11, velocity: 0.72, articulation: 'te' },
  { note: 60, at: 11.5, velocity: 0.7, articulation: 'na' },
  { note: 60, at: 12, velocity: 0.82, articulation: 'na' },
  { note: 60, at: 13, velocity: 0.78, articulation: 'tin' },
  { note: 60, at: 14, velocity: 0.9, articulation: 'tun', params: { bayanBend: 0.85 } },
  { note: 60, at: 15, velocity: 0.86, articulation: 'dha' },
];

const demoBends: NoteEvent[] = [
  // Bar 1 (beats 0-4): ge/tun dialogue with ringing dayan answers.
  { note: 60, at: 0, velocity: 0.92, articulation: 'ge' },
  { note: 60, at: 0.5, velocity: 0.86, articulation: 'tun', params: { bayanBend: 0.85 } },
  { note: 60, at: 1, velocity: 0.8, articulation: 'na' },
  { note: 60, at: 1.5, velocity: 0.66, articulation: 'te' },
  { note: 60, at: 2, velocity: 0.9, articulation: 'tun', params: { bayanBend: 0.4 } },
  { note: 60, at: 2.5, velocity: 0.8, articulation: 'ge' },
  { note: 60, at: 3, velocity: 0.82, articulation: 'na' },
  { note: 60, at: 3.5, velocity: 0.88, articulation: 'dha' },
  // Bar 2 (beats 4-8): faster bend pairs and a closing dha.
  { note: 60, at: 4, velocity: 0.92, articulation: 'ge' },
  { note: 60, at: 4.25, velocity: 0.8, articulation: 'tun', params: { bayanBend: 0.95 } },
  { note: 60, at: 4.5, velocity: 0.86, articulation: 'tun' },
  { note: 60, at: 5, velocity: 0.82, articulation: 'na' },
  { note: 60, at: 5.5, velocity: 0.74, articulation: 'tin' },
  { note: 60, at: 6, velocity: 0.9, articulation: 'tun', params: { bayanBend: 0.75 } },
  { note: 60, at: 6.5, velocity: 0.9, articulation: 'dha' },
  { note: 60, at: 7, velocity: 0.84, articulation: 'na' },
  { note: 60, at: 7.5, velocity: 0.7, articulation: 'te' },
  { note: 60, at: 7.75, velocity: 0.9, articulation: 'dha' },
];

export const tabla = defineInstrument({
  id: 'tabla',
  name: 'Tabla',
  family: 'percussion',
  description:
    'The North Indian hand-drum pair: a tuned, ringing dayan that follows the played note for na, tin and te, and a deep bayan whose tun stroke bends upward with the heel of the hand, plus dha where both drums speak together.',
  tags: ['acoustic', 'indian', 'hand-drum', 'world', 'classical', 'percussion'],
  params: [
    {
      key: 'dayanTune',
      label: 'Dayan Tune',
      min: 0.85,
      max: 1.2,
      default: 1.0,
      step: 0.01,
      description: 'Tuning offset of the right-hand dayan relative to the played note',
    },
    {
      key: 'bayanBend',
      label: 'Bayan Glide',
      min: 0,
      max: 1,
      default: 0.65,
      step: 0.01,
      description: 'Depth and speed of the bayan pressure bend — the classic upward tun glide',
    },
    {
      key: 'ring',
      label: 'Ring / Decay',
      min: 0.4,
      max: 1.6,
      default: 1.47,
      step: 0.01,
      description: 'How long dayan tones and bayan booms sustain',
    },
    {
      key: 'brightness',
      label: 'Skin Brightness',
      min: 0,
      max: 1,
      default: 0.61,
      step: 0.01,
      description: 'Upper-partial energy of the heads; brighter and more open at high values',
    },
    {
      key: 'resonance',
      label: 'Bayan Resonance',
      min: 0,
      max: 1,
      default: 0.86,
      step: 0.01,
      description: 'Depth of the bayan cavity: low-end weight and length of the bass bloom',
    },
    {
      key: 'handNoise',
      label: 'Hand Noise',
      min: 0,
      max: 1,
      default: 0.45,
      step: 0.01,
      description: 'Amount of finger and palm stroke noise in the attack',
    },
  ],
  articulations: [
    { id: 'na', label: 'Na', description: 'Open, ringing dayan stroke — bright and tuned to the played note' },
    { id: 'tin', label: 'Tin', description: 'Short, closed-ring dayan stroke with a quick, drier decay' },
    { id: 'tun', label: 'Tun', description: 'Bayan bass stroke that bends upward as the heel presses the head' },
    { id: 'ge', label: 'Ge', description: 'Open bayan bass boom with a deep, steady ring' },
    { id: 'dha', label: 'Dha', description: 'Both drums struck together: ringing dayan over open bayan bass' },
    { id: 'te', label: 'Te', description: 'Dry, closed dayan click off the rim of the head' },
  ],
  defaultArticulation: 'na',
  tail: 2.0,
  gain: 0.93,
  demos: [
    { name: 'Keherwa cycle', bpm: 120, environment: 'room', events: demoKeherwa },
    { name: 'Bayan bend study', bpm: 96, environment: 'studio', events: demoBends },
  ],
  render: renderTabla,
});
