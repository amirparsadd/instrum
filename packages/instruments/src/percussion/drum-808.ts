import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  oscSquare,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * TR-808-style analog drum machine.
 *
 * Every voice is an homage to the classic transistor drum circuits: a booming
 * bridged-T kick, twin-oscillator snare, noisy handclap with a long tail, six
 * detuned square oscillators for the metallic hats, a two-pair square cowbell,
 * sine toms and a snapping rimshot. A global drive stage adds transistor grit.
 */

type Rng = VoiceContext['rng'];

interface VoiceMeta {
  pan: number;
  gain: number;
}

const VOICES: Record<string, VoiceMeta> = {
  kick: { pan: 0, gain: 1 },
  snare: { pan: 0.02, gain: 0.78 },
  clap: { pan: 0.06, gain: 0.72 },
  'closed-hat': { pan: 0.26, gain: 0.5 },
  'open-hat': { pan: 0.28, gain: 0.5 },
  cowbell: { pan: -0.22, gain: 0.6 },
  'low-tom': { pan: -0.3, gain: 0.82 },
  'high-tom': { pan: 0.22, gain: 0.82 },
  rimshot: { pan: 0.12, gain: 0.66 },
};

const DEFAULT_VOICE: VoiceMeta = VOICES.kick!;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Transistor-style drive: asymmetric-free tanh waveshaping with level make-up. */
function applyDrive(buf: Float32Array, amount: number): void {
  const d = 1 + clamp01(amount) * 3.4;
  const post = 0.72 + 0.2 * clamp01(amount);
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i]! * d) * post;
}

// ---------------------------------------------------------------------------
// Kick — long, boomy bridged-T with click
// ---------------------------------------------------------------------------

function kickLayer(sr: number, maxN: number, vel: number, tune: number, kickTune: number, kickDecay: number, rng: Rng): Float32Array {
  const tau = 0.15 + kickDecay * 0.56;
  const ring = Math.min(2.45, tau * 5 + 0.14);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = clamp(46 * tune * kickTune, 22, 120);
  const depth = 1.45 + 0.25 * vel;
  const swD = Math.exp(-1 / ((0.024 + 0.02 * kickDecay) * sr));
  const eD = Math.exp(-1 / (tau * sr));
  const knockD = Math.exp(-1 / (0.022 * sr));
  const clickD = Math.exp(-1 / (0.0022 * sr));
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp(2300 * tune, 700, sr * 0.42), 0.9);
  const clickAmt = 0.06 + 0.22 * vel;
  const attN = 20;
  let sw = 1;
  let e = 1;
  let ek = 1;
  let ec = 1;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const body = Math.sin(ph) * e + 0.22 * Math.sin(2 * ph) * e * ek;
    const x = Math.tanh(body * (1.45 + 0.65 * vel)) * 0.88 + bp.process(noise.next()) * ec * clickAmt;
    buf[i] = x * (i < attN ? i / attN : 1);
    sw *= swD;
    e *= eD;
    ek *= knockD;
    ec *= clickD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Snare — twin oscillators + noise
// ---------------------------------------------------------------------------

function snareLayer(sr: number, maxN: number, vel: number, tune: number, snap: number, rng: Rng): Float32Array {
  const ring = 0.5;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snap + (vel - 0.6) * 0.25);
  const f1 = 178 * tune;
  const f2 = 326 * tune;
  const d1 = Math.exp(-1 / ((0.072 - 0.026 * tone) * sr));
  const d2 = Math.exp(-1 / ((0.055 - 0.018 * tone) * sr));
  const swD = Math.exp(-1 / (0.009 * sr));
  const bodyGain = 0.66 - 0.3 * tone;
  const noiseGain = 0.42 + 0.52 * tone;
  const noise = new Noise('white', rng);
  const hp = new Biquad(sr, 'highpass', clamp((1050 + tone * 1800) * Math.sqrt(tune), 350, sr * 0.44), 0.8);
  const bp = new Biquad(sr, 'bandpass', clamp((3000 + tone * 2300) * Math.sqrt(tune), 800, sr * 0.44), 0.8);
  const nD = Math.exp(-1 / ((0.055 + 0.06 * tone) * sr));
  const attN = 14;
  let sw = 1;
  let e1 = 1;
  let e2 = 1;
  let en = 1;
  let p1 = 0;
  let p2 = 0.25;
  for (let i = 0; i < n; i++) {
    p1 += (TAU * f1 * (1 + 0.09 * sw)) / sr;
    p2 += (TAU * f2 * (1 + 0.07 * sw)) / sr;
    const body = (Math.sin(p1) * e1 * 0.62 + Math.sin(p2) * e2 * 0.52) * bodyGain;
    const x = noise.next();
    const wires = (hp.process(x) * 0.78 + bp.process(x) * 0.52) * en * noiseGain;
    buf[i] = (body + wires) * 0.8 * (i < attN ? i / attN : 1);
    sw *= swD;
    e1 *= d1;
    e2 *= d2;
    en *= nD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Clap — resonant multi-burst with reverb-like tail
// ---------------------------------------------------------------------------

function clapLayer(sr: number, maxN: number, vel: number, tune: number, snap: number, rng: Rng): Float32Array {
  const ring = 0.8;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snap + (vel - 0.6) * 0.2);
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((950 + 820 * tone) * Math.sqrt(tune), 400, sr * 0.42), 1.6);
  const hp = new Biquad(sr, 'highpass', 560, 0.7);
  const bursts = [0, 0.0104, 0.021, 0.0316];
  const bTau = 0.0029;
  const tailTau = 0.08 + 0.1 * clamp01(snap);
  const hpMix = 0.3 + 0.5 * tone;
  const attN = 10;
  const g = 1.05;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b]!;
      if (dt >= 0) env += Math.exp(-dt / bTau) * (b === bursts.length - 1 ? 0.9 : 0.65);
    }
    if (t > 0.03) env += Math.exp(-(t - 0.03) / tailTau) * 0.92;
    const x = noise.next();
    buf[i] = (bp.process(x) * 1.0 + hp.process(x) * hpMix) * env * g * (i < attN ? i / attN : 1);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Hats — six detuned square oscillators + air noise
// ---------------------------------------------------------------------------

function hatLayer(sr: number, maxN: number, open: boolean, vel: number, tune: number, hatDecay: number, metallic: number, rng: Rng): Float32Array {
  const tau = open ? 0.14 + hatDecay * 0.36 : 0.018 + hatDecay * 0.05;
  const ring = open ? Math.min(1.7, tau * 5.2 + 0.1) : Math.min(0.34, tau * 6.5 + 0.05);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const base = 41.2 * tune;
  const ratios = [2, 3, 4.16, 5.43, 6.79, 8.21];
  const i0 = (base * ratios[0]!) / sr;
  const i1 = (base * ratios[1]!) / sr;
  const i2 = (base * ratios[2]!) / sr;
  const i3 = (base * ratios[3]!) / sr;
  const i4 = (base * ratios[4]!) / sr;
  const i5 = (base * ratios[5]!) / sr;
  let p0 = rng.range(0, 1);
  let p1 = rng.range(0, 1);
  let p2 = rng.range(0, 1);
  let p3 = rng.range(0, 1);
  let p4 = rng.range(0, 1);
  let p5 = rng.range(0, 1);
  // Harder hits open the filters and lean toward the metallic oscillator bank.
  const vShift = (vel - 0.5) * 2400;
  const hpHz = clamp(6200 * Math.sqrt(tune) + metallic * 1500 + 0.9 * vShift, 1800, sr * 0.45);
  const hp = new Biquad(sr, 'highpass', hpHz, 0.85);
  const bp = new Biquad(sr, 'bandpass', clamp(9300 * tune + vShift, 2500, sr * 0.45), 1.1);
  const nHp = new Biquad(sr, 'highpass', clamp(6900 * Math.sqrt(tune) + 0.8 * vShift, 1800, sr * 0.45), 0.7);
  const nBp = new Biquad(sr, 'bandpass', clamp(9900 * tune + vShift, 2500, sr * 0.45), 0.9);
  const noise = new Noise('white', rng);
  const oscMix = 0.14 + 0.86 * metallic;
  const airMix = (0.35 + 0.65 * (1 - metallic)) * (0.85 + 0.3 * vel);
  const eD = Math.exp(-1 / (tau * sr));
  const attN = Math.max(1, Math.floor(0.0004 * sr));
  let e = 1;
  for (let i = 0; i < n; i++) {
    const s =
      oscSquare(p0, i0) +
      oscSquare(p1, i1) +
      oscSquare(p2, i2) +
      oscSquare(p3, i3) +
      oscSquare(p4, i4) +
      oscSquare(p5, i5);
    p0 += i0;
    if (p0 >= 1) p0 -= 1;
    p1 += i1;
    if (p1 >= 1) p1 -= 1;
    p2 += i2;
    if (p2 >= 1) p2 -= 1;
    p3 += i3;
    if (p3 >= 1) p3 -= 1;
    p4 += i4;
    if (p4 >= 1) p4 -= 1;
    p5 += i5;
    if (p5 >= 1) p5 -= 1;
    const metal = hp.process(s) * 0.5 + bp.process(s) * 0.34;
    const x = noise.next();
    const air = nHp.process(x) * 0.62 + nBp.process(x) * 0.34;
    buf[i] = (metal * oscMix + air * airMix) * e * 0.62 * (i < attN ? i / attN : 1);
    e *= eD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Cowbell — two detuned pairs of square oscillators through a band-pass
// ---------------------------------------------------------------------------

function cowbellLayer(sr: number, maxN: number, vel: number, tune: number, metallic: number, rng: Rng): Float32Array {
  const ring = 0.95;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f1 = 562 * tune;
  const f2 = 845 * tune;
  const f3 = f1 * 1.0085;
  const f4 = f2 * 0.992;
  const i1 = f1 / sr;
  const i2 = f2 / sr;
  const i3 = f3 / sr;
  const i4 = f4 / sr;
  const tau = 0.075 + 0.055 * metallic;
  const eD = Math.exp(-1 / (tau * sr));
  const attN = Math.max(1, Math.floor(0.0006 * sr));
  // Harder strikes open the band-pass and let more upper harmonics through.
  const vShift = (vel - 0.5) * 2;
  const bp = new Biquad(sr, 'bandpass', clamp((640 + 140 * metallic + 170 * vShift) * tune, 250, sr * 0.42), 2.0);
  const hp = new Biquad(sr, 'highpass', clamp((360 + 170 * vShift) * tune, 120, sr * 0.4), 0.7);
  const lp = new Biquad(sr, 'lowpass', clamp((2300 + 1600 * vShift) * tune, 800, sr * 0.44), 0.7);
  let p1 = 0;
  let p2 = 0.31;
  let p3 = 0.57;
  let p4 = 0.13;
  let e = 1;
  let e2 = 1;
  const e2D = Math.exp(-1 / (tau * 0.35 * sr));
  for (let i = 0; i < n; i++) {
    const s =
      (oscSquare(p1, i1) + oscSquare(p2, i2)) * 0.46 + (oscSquare(p3, i3) + oscSquare(p4, i4)) * 0.22 * e2;
    p1 += i1;
    if (p1 >= 1) p1 -= 1;
    p2 += i2;
    if (p2 >= 1) p2 -= 1;
    p3 += i3;
    if (p3 >= 1) p3 -= 1;
    p4 += i4;
    if (p4 >= 1) p4 -= 1;
    const filt = bp.process(s) * 1.35 + hp.process(s) * 0.18;
    buf[i] = lp.process(filt) * e * 0.9 * (i < attN ? i / attN : 1);
    e *= eD;
    e2 *= e2D;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Toms
// ---------------------------------------------------------------------------

function tomLayer(sr: number, maxN: number, vel: number, tune: number, baseHz: number, tau: number, rng: Rng): Float32Array {
  const ring = Math.min(1.7, tau * 5.2 + 0.1);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = baseHz * tune;
  const depth = 0.62;
  const swD = Math.exp(-1 / (0.036 * sr));
  const eD = Math.exp(-1 / (tau * sr));
  const e2D = Math.exp(-1 / (tau * 0.4 * sr));
  const noise = new Noise('white', rng);
  const snap = new Biquad(sr, 'bandpass', clamp(1900 * tune, 500, sr * 0.42), 0.9);
  const snapD = Math.exp(-1 / (0.0045 * sr));
  const attN = 16;
  let sw = 1;
  let e = 1;
  let e2 = 1;
  let es = 1;
  let ph = 0;
  const hi = 0.3 + 0.95 * vel;
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const body = Math.sin(ph) * e + 0.18 * hi * Math.sin(2 * ph) * e * e2 + 0.055 * hi * Math.sin(3 * ph) * e2;
    buf[i] =
      (Math.tanh(body * (1.3 + 0.5 * vel)) * 0.88 + snap.process(noise.next()) * es * (0.07 + 0.17 * vel)) *
      (i < attN ? i / attN : 1);
    sw *= swD;
    e *= eD;
    e2 *= e2D;
    es *= snapD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Rimshot — short two-tone click
// ---------------------------------------------------------------------------

function rimLayer(sr: number, maxN: number, vel: number, tune: number, rng: Rng): Float32Array {
  const ring = 0.14;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f1 = 452 * tune;
  const f2 = 1730 * tune;
  const e1D = Math.exp(-1 / (0.013 * sr));
  const e2D = Math.exp(-1 / (0.006 * sr));
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((2900 + 1800 * vel) * tune, 900, sr * 0.44), 1.1);
  const e3D = Math.exp(-1 / (0.0055 * sr));
  let p1 = 0;
  let p2 = 0;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  const hi = 0.35 + 0.6 * vel;
  const click = 0.35 + 0.65 * vel;
  for (let i = 0; i < n; i++) {
    // tiny pitch tick downward on the low tone
    p1 += (TAU * f1 * (1 + 0.12 * e2)) / sr;
    p2 += (TAU * f2) / sr;
    const body = Math.sin(p1) * e1 * 0.7 + Math.sin(p2) * e2 * hi;
    buf[i] = Math.tanh((body + bp.process(noise.next()) * e3 * click * 0.8) * 1.3) * 0.8;
    e1 *= e1D;
    e2 *= e2D;
    e3 *= e3D;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function render808(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const voice = VOICES[art] ? art : 'kick';
  const meta = VOICES[voice] ?? DEFAULT_VOICE;

  const tune = clamp(ctx.p('tune', 1), 0.5, 1.6);
  const kickTune = clamp(ctx.p('kickTune', 1), 0.5, 1.6);
  const kickDecay = clamp01(ctx.p('kickDecay', 0.34));
  const snareSnap = clamp01(ctx.p('snareSnap', 0.55));
  const hatDecay = clamp01(ctx.p('hatDecay', 0.45));
  const metallic = clamp01(ctx.p('metallic', 0.7));
  const drive = clamp01(ctx.p('drive', 0.19));

  const velGain = 0.16 + 0.84 * Math.pow(vel, 1.22);
  const rng = ctx.rng;
  const maxN = ctx.samples;
  let buf: Float32Array;

  switch (voice) {
    case 'kick':
      buf = kickLayer(sr, maxN, vel, tune, kickTune, kickDecay, rng);
      break;
    case 'snare':
      buf = snareLayer(sr, maxN, vel, tune, snareSnap, rng);
      break;
    case 'clap':
      buf = clapLayer(sr, maxN, vel, tune, snareSnap, rng);
      break;
    case 'closed-hat':
      buf = hatLayer(sr, maxN, false, vel, tune, hatDecay, metallic, rng);
      break;
    case 'open-hat':
      buf = hatLayer(sr, maxN, true, vel, tune, hatDecay, metallic, rng);
      break;
    case 'cowbell':
      buf = cowbellLayer(sr, maxN, vel, tune, metallic, rng);
      break;
    case 'low-tom':
      buf = tomLayer(sr, maxN, vel, tune, 96, 0.23, rng);
      break;
    case 'high-tom':
      buf = tomLayer(sr, maxN, vel, tune, 142, 0.18, rng);
      break;
    case 'rimshot':
    default:
      buf = rimLayer(sr, maxN, vel, tune, rng);
      break;
  }

  applyDrive(buf, drive);
  fadeTail(buf, sr, 0.012);
  // Global tune subtly widens the stereo spread of the machine's voices.
  const pan = clamp(meta.pan + (tune - 1) * 0.12, -0.6, 0.6);
  ctx.mix(buf, { gain: meta.gain * velGain * (0.72 + 0.38 * vel), pan });
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoElectro: NoteEvent[] = [
  // Bar 1 (beats 0-4): thumping four-on-the-floor electro with clap on 3.
  { note: 60, at: 0, velocity: 0.95, articulation: 'kick', params: { kickDecay: 0.62 } },
  { note: 60, at: 0.5, velocity: 0.62, articulation: 'closed-hat' },
  { note: 60, at: 1, velocity: 0.9, articulation: 'snare' },
  { note: 60, at: 1, velocity: 0.58, articulation: 'closed-hat' },
  { note: 60, at: 1.5, velocity: 0.82, articulation: 'kick' },
  { note: 60, at: 1.5, velocity: 0.56, articulation: 'closed-hat' },
  { note: 60, at: 2, velocity: 0.6, articulation: 'closed-hat' },
  { note: 60, at: 2.5, velocity: 0.85, articulation: 'kick' },
  { note: 60, at: 2.5, velocity: 0.62, articulation: 'closed-hat' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 3, velocity: 0.82, articulation: 'clap' },
  { note: 60, at: 3, velocity: 0.56, articulation: 'closed-hat' },
  { note: 60, at: 3.5, velocity: 0.64, articulation: 'closed-hat' },
  // Bar 2 (beats 4-8): cowbell hook, syncopated kick and an open-hat lift.
  { note: 60, at: 4, velocity: 0.95, articulation: 'kick', params: { kickDecay: 0.62 } },
  { note: 60, at: 4.5, velocity: 0.6, articulation: 'closed-hat' },
  { note: 60, at: 4.75, velocity: 0.8, articulation: 'kick' },
  { note: 60, at: 5, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 5, velocity: 0.8, articulation: 'clap' },
  { note: 60, at: 5.5, velocity: 0.58, articulation: 'closed-hat' },
  { note: 60, at: 6, velocity: 0.86, articulation: 'kick' },
  { note: 60, at: 6.5, velocity: 0.72, articulation: 'cowbell', params: { metallic: 0.85 } },
  { note: 60, at: 6.5, velocity: 0.56, articulation: 'closed-hat' },
  { note: 60, at: 7, velocity: 0.94, articulation: 'snare' },
  { note: 60, at: 7.5, velocity: 0.68, articulation: 'open-hat', params: { hatDecay: 0.55 } },
];

const demoTrap: NoteEvent[] = [
  // Half-time feel, bar 1 (beats 0-4): sparse kick, layered snare/clap, hat rolls into toms.
  { note: 60, at: 0, velocity: 0.98, articulation: 'kick', params: { kickDecay: 0.75, kickTune: 0.9 } },
  { note: 60, at: 0.75, velocity: 0.82, articulation: 'kick' },
  { note: 60, at: 0.5, velocity: 0.6, articulation: 'closed-hat' },
  { note: 60, at: 0.75, velocity: 0.5, articulation: 'closed-hat' },
  { note: 60, at: 1.0, velocity: 0.55, articulation: 'closed-hat' },
  { note: 60, at: 1.25, velocity: 0.48, articulation: 'closed-hat' },
  { note: 60, at: 1.5, velocity: 0.56, articulation: 'closed-hat' },
  { note: 60, at: 1.75, velocity: 0.64, articulation: 'open-hat', params: { hatDecay: 0.6 } },
  { note: 60, at: 2, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 2, velocity: 0.8, articulation: 'clap' },
  { note: 60, at: 3.0, velocity: 0.55, articulation: 'closed-hat' },
  { note: 60, at: 3.25, velocity: 0.5, articulation: 'closed-hat' },
  { note: 60, at: 3.5, velocity: 0.78, articulation: 'low-tom' },
  { note: 60, at: 3.75, velocity: 0.84, articulation: 'high-tom' },
  // Bar 2 (beats 4-8): answer phrase with hat flurry and a late kick push.
  { note: 60, at: 4, velocity: 0.98, articulation: 'kick', params: { kickDecay: 0.75, kickTune: 0.9 } },
  { note: 60, at: 4.75, velocity: 0.82, articulation: 'kick' },
  { note: 60, at: 4.5, velocity: 0.58, articulation: 'closed-hat' },
  { note: 60, at: 5.25, velocity: 0.5, articulation: 'closed-hat' },
  { note: 60, at: 5.5, velocity: 0.52, articulation: 'closed-hat' },
  { note: 60, at: 5.75, velocity: 0.62, articulation: 'open-hat', params: { hatDecay: 0.6 } },
  { note: 60, at: 6, velocity: 0.94, articulation: 'snare' },
  { note: 60, at: 6, velocity: 0.78, articulation: 'clap' },
  { note: 60, at: 7.25, velocity: 0.84, articulation: 'kick' },
  { note: 60, at: 7.5, velocity: 0.6, articulation: 'open-hat' },
];

export const drum808 = defineInstrument({
  id: 'drum-808',
  name: 'TR-808 Drum Machine',
  family: 'percussion',
  description:
    'The legendary analog drum machine recreated in math: a sub-heavy booming kick, twin-oscillator snare, resonant handclap with a long tail, six square-wave metallic hats, clanging cowbell and sine toms, all pushed through a drive stage.',
  tags: ['electronic', 'analog', 'drum-machine', 'hip-hop', 'electro', 'boom'],
  params: [
    {
      key: 'tune',
      label: 'Global Tune',
      min: 0.75,
      max: 1.35,
      default: 1.0,
      step: 0.01,
      description: 'Master pitch of the whole machine — oscillators, filters and voices',
    },
    {
      key: 'kickTune',
      label: 'Kick Tune',
      min: 0.75,
      max: 1.35,
      default: 1.0,
      step: 0.01,
      description: 'Fundamental of the boom kick; lower is deeper and subbier',
    },
    {
      key: 'kickDecay',
      label: 'Kick Decay',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Length of the kick boom — tight punch (0) to long sub tail (1)',
    },
    {
      key: 'snareSnap',
      label: 'Snare Snap',
      min: 0,
      max: 1,
      default: 0.16,
      step: 0.01,
      description: 'Snare and clap balance — tonal and short (0) to noisy, snappy and bright (1)',
    },
    {
      key: 'hatDecay',
      label: 'Hat Decay',
      min: 0,
      max: 1,
      default: 0.06,
      step: 0.01,
      description: 'Decay time of both closed and open hats',
    },
    {
      key: 'metallic',
      label: 'Metallic Tone',
      min: 0,
      max: 1,
      default: 0.31,
      step: 0.01,
      description: 'Crossfade in the hats and cowbell from airy noise to clangy square wave metal',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Transistor-style saturation that adds grit, warmth and level',
    },
  ],
  articulations: [
    { id: 'kick', label: 'Kick', description: 'Long, sub-heavy boom with a fast pitch sweep and click' },
    { id: 'snare', label: 'Snare', description: 'Twin detuned oscillators with bright noise wires' },
    { id: 'clap', label: 'Handclap', description: 'Resonant multi-burst clap with a long reverb-like tail' },
    { id: 'closed-hat', label: 'Closed Hat', description: 'Six-oscillator metallic tick with noise sizzle' },
    { id: 'open-hat', label: 'Open Hat', description: 'Long clangy metallic wash that rings out' },
    { id: 'cowbell', label: 'Cowbell', description: 'Two detuned square pairs through a band-pass: the classic clonk' },
    { id: 'low-tom', label: 'Low Tom', description: 'Deep sine tom with a sweeping pitch drop and snap' },
    { id: 'high-tom', label: 'High Tom', description: 'Tighter, higher pitched analog tom' },
    { id: 'rimshot', label: 'Rimshot', description: 'Ultra-short two-tone click with a bright noise tick' },
  ],
  defaultArticulation: 'kick',
  tail: 2.5,
  gain: 0.9,
  demos: [
    { name: 'Electro 808', bpm: 96, environment: 'studio', events: demoElectro },
    { name: 'Trap half-time', bpm: 72, environment: 'plate', events: demoTrap },
  ],
  render: render808,
});
