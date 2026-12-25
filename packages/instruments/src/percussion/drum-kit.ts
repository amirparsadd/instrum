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
 * Acoustic Drum Kit.
 *
 * A complete five-piece kit rendered from scratch: a pitch-swept sine kick with
 * beater click, modal shell + wire-noise snares, inharmonic metal banks and
 * high-passed noise for hats, ride, bell and crash, pitch-swept tom shells and
 * a multi-burst handclap stacked on a snare body. The articulation chooses the
 * piece; the note number is ignored. Kraftwork-free, sample-free, deterministic.
 */

type Rng = VoiceContext['rng'];

interface PieceMeta {
  pan: number;
  gain: number;
}

const KIT: Record<string, PieceMeta> = {
  kick: { pan: 0, gain: 1 },
  snare: { pan: 0.02, gain: 0.86 },
  rimshot: { pan: 0.06, gain: 0.72 },
  ghost: { pan: 0.02, gain: 0.42 },
  'closed-hat': { pan: 0.24, gain: 0.52 },
  'open-hat': { pan: 0.26, gain: 0.52 },
  'pedal-hat': { pan: 0.22, gain: 0.44 },
  'low-tom': { pan: -0.34, gain: 0.88 },
  'mid-tom': { pan: -0.14, gain: 0.86 },
  'high-tom': { pan: 0.14, gain: 0.86 },
  crash: { pan: -0.3, gain: 0.62 },
  ride: { pan: 0.32, gain: 0.46 },
  'ride-bell': { pan: 0.3, gain: 0.5 },
  clap: { pan: 0.05, gain: 0.74 },
};

const DEFAULT_PIECE: PieceMeta = KIT.snare!;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function fadeTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.max(1, Math.floor(seconds * sr)));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

/** Soft-saturation "glue" with roughly unity small-signal gain. */
function applyGlue(buf: Float32Array, amount: number): void {
  if (amount <= 0.001) return;
  const drive = 1 + amount * 2.6;
  const inv = (1 + amount * 0.55) / drive;
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i]! * drive) * inv;
}

/** Built-in short room: four deterministic early reflections. */
function applyRoom(buf: Float32Array, sr: number, amount: number, rng: Rng): void {
  if (amount <= 0.001) return;
  const dry = buf.slice();
  const taps: Array<[number, number]> = [
    [0.011, 0.4],
    [0.019, 0.31],
    [0.031, 0.22],
    [0.045, 0.15],
  ];
  const wet = 0.9 * amount;
  for (const [sec, g] of taps) {
    const off = Math.max(1, Math.floor((sec + rng.range(-0.0012, 0.0012)) * sr));
    const gg = g * wet;
    for (let i = off; i < buf.length; i++) buf[i]! += dry[i - off]! * gg;
  }
}

function addInto(dst: Float32Array, src: Float32Array, gain: number, offset = 0): void {
  const n = Math.min(src.length, dst.length - offset);
  for (let i = 0; i < n; i++) dst[offset + i]! += src[i]! * gain;
}

function layerLen(ctx: VoiceContext, ringSec: number, room: number): number {
  const sec = ringSec + 0.06 * room;
  return Math.max(1, Math.min(ctx.samples, Math.ceil(sec * ctx.sampleRate)));
}

/** Inharmonic metal bank: paired, slightly detuned modes (cymbals, hats, bells). */
function metalBank(
  sr: number,
  ringSec: number,
  base: number,
  ratios: readonly number[],
  amps: readonly number[],
  t60: number,
  bright: number,
  rng: Rng,
): Float32Array {
  const modal = new ModalSynth(sr, 0.0008);
  for (let i = 0; i < ratios.length; i++) {
    const f = base * ratios[i]!;
    if (f > sr * 0.46) continue;
    // Darken upper partials when brightness is low, lift them when high.
    const tilt = Math.min(4, Math.pow(1200 / Math.max(f, 400), (0.55 - bright) * 1.5));
    const a = amps[i]! * tilt;
    const dec = t60 / (1 + i * 0.16);
    modal.add(f * (1 + rng.range(-0.004, 0.004)), a * 0.6, dec, rng.range(0, TAU));
    modal.add(f * (1 + rng.range(0.006, 0.014)), a * 0.4, dec * 0.9, rng.range(0, TAU));
  }
  return modal.render(ringSec, { attack: 0.0006 });
}

// ---------------------------------------------------------------------------
// Kick
// ---------------------------------------------------------------------------

function kickLayer(
  sr: number,
  maxN: number,
  vel: number,
  tune: number,
  kickDecay: number,
  punch: number,
  rng: Rng,
): Float32Array {
  const tau = 0.065 + kickDecay * 0.32;
  const ring = Math.min(1.95, tau * 4.8 + 0.14);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const f0 = 47 * tune;
  const frontHead = new Biquad(sr, 'bandpass', f0*rng.range(1.13,1.19), 5);
  // Starts high (beater) and settles on the shell fundamental; harder hits dig deeper.
  const depth = 1.0 + punch * 1.4 + 0.3 * vel;
  const swTau = 0.012 + 0.028 * (1 - punch);
  const swD = Math.exp(-1 / (swTau * sr));
  const eD = Math.exp(-1 / (tau * sr));
  const attN = 12 + Math.floor(26 * (1 - punch));
  const noise = new Noise('white', rng);
  const clickTone = clamp(1900 * tune + punch * 1900 + (vel - 0.5) * 1500, 500, sr * 0.44);
  const clickFilter = new Biquad(sr, 'bandpass', clickTone, 0.85);
  const clickAmt = (0.1 + 0.55 * punch) * (0.3 + 0.9 * Math.pow(vel, 1.4));
  const clickD = Math.exp(-1 / ((0.002 + 0.005 * punch) * sr));
  let sw = 1;
  let e = 1;
  let ce = 1;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const body = Math.sin(ph) + 0.17 * Math.sin(2 * ph) * sw * (0.5 + vel) + 0.05 * Math.sin(3 * ph) * sw * sw;
    let x = Math.tanh(body * 1.25 * e * (0.8 + 0.5 * vel)) * 0.92;
    x += .18*frontHead.process(x);
    x += clickFilter.process(noise.next()) * ce * clickAmt;
    buf[i] = x * (i < attN ? i / attN : 1);
    e *= eD;
    sw *= swD;
    ce *= clickD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Snare / ghost / rimshot
// ---------------------------------------------------------------------------

function snareLayer(
  sr: number,
  maxN: number,
  vel: number,
  tune: number,
  snareTone: number,
  rng: Rng,
): Float32Array {
  const ring = 0.82;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snareTone + (vel - 0.6) * 0.28);

  // Shell modes drive the wires through the bottom head. Harder hits
  // increase head tension briefly before the skin relaxes.
  const modal = new ModalSynth(sr, 0.0006);
  const radius = rng.range(.06,.48);
  const bodyGain = (0.95 - 0.3 * tone)*(1-.48*radius*radius);
  modal.add(181 * tune, 0.56 * bodyGain, 0.5, rng.range(0, TAU));
  modal.add(183.5 * tune, 0.2 * bodyGain, 0.34, rng.range(0, TAU));
  modal.add(329 * tune, (.16+.48*radius) * bodyGain, 0.3, rng.range(0, TAU));
  modal.add(476 * tune, (.08+.27*radius) * bodyGain, 0.2, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0006 }), 1);

  const shell = buf.slice();
  const bottom = new Biquad(sr,'bandpass', 222*tune, 7);
  let response = 0;
  let position = 0;
  let tension = .047 * vel ** 2;
  const relax = Math.exp(-1 / (.019 * sr));
  for (let i=0; i<n; i++) {
    const j = Math.floor(position);
    buf[i] = j+1 < n ? shell[j]! + (shell[j+1]! - shell[j]!) * (position-j) : 0;
    response = bottom.process(buf[i] + .16*response);
    shell[i] = response;
    buf[i] += .23*response;
    position += 1 + tension;
    tension *= relax;
  }

  // Snare wires: resonant band + airy high-passed sizzle.
  const noise = new Noise('white', rng);
  const wireHz = clamp((1550 + tone * 2600) * Math.sqrt(tune), 500, sr * 0.42);
  const bp = new Biquad(sr, 'bandpass', wireHz, 0.75);
  const hp = new Biquad(sr, 'highpass', clamp(4600 + tone * 2200, 1200, sr * 0.44), 0.7);
  const tauWire = 0.058 + tone * 0.065;
  const tauBp = tauWire * 1.25;
  const dWire = Math.exp(-1 / (tauWire * sr));
  const dBp = Math.exp(-1 / (tauBp * sr));
  const wireGain = 0.62 + 0.48 * tone;
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  let eW = 1;
  let eB = 1;
  const delay = Math.round(sr * .0014);
  const contactRate = 1 - Math.exp(-1 / (.001 * sr));
  let contact = 0;
  for (let i = 0; i < n; i++) {
    const displacement = i >= delay ? Math.abs(shell[i-delay]!) : 0;
    contact += contactRate * (Math.min(1,displacement * 5) - contact);
    const x = noise.next();
    const w = bp.process(x) * eB * 0.95 + hp.process(x) * eW * (0.42 + 0.35 * tone);
    buf[i]! += w * wireGain * (.43 + .94 * contact) * (i < attN ? i / attN : 1);
    eW *= dWire;
    eB *= dBp;
  }
  return buf;
}

function ghostLayer(sr: number, maxN: number, vel: number, tune: number, snareTone: number, rng: Rng): Float32Array {
  const ring = 0.26;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snareTone * 0.7 + (vel - 0.6) * 0.25);
  const modal = new ModalSynth(sr, 0.0012);
  modal.add(176 * tune, 0.5, 0.16, rng.range(0, TAU));
  modal.add(318 * tune, 0.24, 0.1, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0012 }), 0.75);
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((1050 + tone * 1500) * Math.sqrt(tune), 400, sr * 0.4), 0.9);
  const d = Math.exp(-1 / ((0.03 + 0.02 * tone) * sr));
  const attN = Math.max(1, Math.floor(0.0015 * sr));
  const g = 0.55 + 0.25 * tone;
  let e = 1;
  for (let i = 0; i < n; i++) {
    buf[i]! += bp.process(noise.next()) * e * g * (i < attN ? i / attN : 1);
    e *= d;
  }
  return buf;
}

function rimshotLayer(sr: number, maxN: number, vel: number, tune: number, snareTone: number, rng: Rng): Float32Array {
  const ring = 0.19;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snareTone + (vel - 0.6) * 0.25);
  const modal = new ModalSynth(sr, 0.0004);
  modal.add(415 * tune, 0.4, 0.14, rng.range(0, TAU));
  modal.add(792 * tune, 0.5, 0.1, rng.range(0, TAU));
  modal.add(1760 * tune, 0.4, 0.075, rng.range(0, TAU));
  modal.add(2670 * tune, 0.28, 0.055, rng.range(0, TAU));
  modal.add(3830 * tune, 0.16, 0.04, rng.range(0, TAU));
  addInto(buf, modal.render(ring, { attack: 0.0004 }), 0.9);
  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((2700 + tone * 1800) * tune, 700, sr * 0.42), 1.0);
  const d = Math.exp(-1 / (0.0085 * sr));
  const attN = Math.max(1, Math.floor(0.0003 * sr));
  let e = 1;
  for (let i = 0; i < n; i++) {
    buf[i]! += bp.process(noise.next()) * e * 1.05 * (i < attN ? i / attN : 1);
    e *= d;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Clap (handclap + snare support)
// ---------------------------------------------------------------------------

function clapLayer(sr: number, maxN: number, vel: number, tune: number, snareTone: number, rng: Rng): Float32Array {
  const ring = 0.62;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const tone = clamp01(snareTone + (vel - 0.6) * 0.25);

  const body = new ModalSynth(sr, 0.0008);
  body.add(188 * tune, 0.5, 0.46, rng.range(0, TAU));
  body.add(338 * tune, 0.3, 0.32, rng.range(0, TAU));
  addInto(buf, body.render(ring, { attack: 0.0008 }), 0.24);

  const noise = new Noise('white', rng);
  const bp = new Biquad(sr, 'bandpass', clamp((950 + 1400 * tone) * Math.sqrt(tune), 350, sr * 0.42), 1.15);
  const hp = new Biquad(sr, 'highpass', 680, 0.7);
  const bursts = [0, 0.0112, 0.0232, 0.0362];
  const bTau = 0.0033;
  const tailTau = 0.07 + 0.065 * clamp01(snareTone);
  const hpMix = 0.3 + 0.45 * tone;
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  const g = 0.9 + 0.3 * tone;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b]!;
      if (dt >= 0) env += Math.exp(-dt / bTau) * (b === bursts.length - 1 ? 0.85 : 0.68);
    }
    if (t > 0.031) env += Math.exp(-(t - 0.031) / tailTau) * 0.8;
    const x = noise.next();
    buf[i]! += (bp.process(x) * 0.95 + hp.process(x) * hpMix) * env * g * (i < attN ? i / attN : 1);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Toms
// ---------------------------------------------------------------------------

function tomLayer(
  sr: number,
  maxN: number,
  vel: number,
  tune: number,
  punch: number,
  baseHz: number,
  baseTau: number,
  rng: Rng,
): Float32Array {
  const pitchMul = tune * clamp(Math.pow(110 / baseHz, 0.25), 0.8, 1.25);
  const f0 = baseHz * pitchMul;
  const tau = baseTau * clamp(Math.pow(110 / baseHz, 0.2), 0.8, 1.2);
  const ring = Math.min(1.85, tau * 5 + 0.14);
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const buf = new Float32Array(n);
  const depth = 0.42 + punch * 0.32;
  const swD = Math.exp(-1 / (0.032 * sr));
  const e1D = Math.exp(-1 / (tau * sr));
  const e2D = Math.exp(-1 / (tau * 0.56 * sr));
  const e3D = Math.exp(-1 / (tau * 0.36 * sr));
  const attN = 14;
  const noise = new Noise('white', rng);
  const stick = new Biquad(sr, 'bandpass', clamp((1250 + punch * 1500) * (baseHz / 110), 400, sr * 0.42), 0.9);
  const stickD = Math.exp(-1 / (0.006 * sr));
  const stickAmt = (0.16 + 0.26 * punch) * (0.5 + 0.6 * vel);
  let sw = 1;
  let e1 = 1;
  let e2 = 1;
  let e3 = 1;
  let es = 1;
  let ph = 0;
  const bottomHead = new Biquad(sr, 'bandpass', f0*1.14, 6);
  const hi = (0.3 + 0.95 * vel)*rng.range(.82,1.22);
  for (let i = 0; i < n; i++) {
    ph += (TAU * f0 * (1 + depth * sw)) / sr;
    const body =
      Math.sin(ph) * e1 +
      0.34 * hi * Math.sin(ph * 1.593) * e2 +
      0.14 * hi * Math.sin(ph * 2.136) * e3 +
      0.06 * hi * Math.sin(ph * 2.296) * e3;
    let x = Math.tanh(body * (1.0 + 0.4 * vel)) * 0.9 + stick.process(noise.next()) * es * stickAmt;
    buf[i] = x * (i < attN ? i / attN : 1);
    buf[i] += .2*bottomHead.process(buf[i]);
    sw *= swD;
    e1 *= e1D;
    e2 *= e2D;
    e3 *= e3D;
    es *= stickD;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Hi-hats, ride, bell, crash
// ---------------------------------------------------------------------------

function hatLayer(
  sr: number,
  maxN: number,
  kind: 'closed' | 'open' | 'pedal',
  vel: number,
  tune: number,
  cymBright: number,
  rng: Rng,
): Float32Array {
  const tau = kind === 'closed' ? 0.027 : kind === 'open' ? 0.2 : 0.03;
  const ring = kind === 'open' ? 1.1 : 0.22;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const bright = clamp01(cymBright + (vel - 0.6) * 0.3);
  const base = (kind === 'pedal' ? 2350 : 2680) * tune;
  const ratios = [1, 1.33, 1.68, 2.05, 2.41, 2.79, 3.16, 3.52, 3.9, 4.33];
  const amps = [1, 0.92, 0.85, 0.78, 0.72, 0.66, 0.6, 0.54, 0.48, 0.42];
  const bank = metalBank(sr, ring, base, ratios, amps, 6.9 * tau, bright, rng);
  const buf = new Float32Array(n);
  addInto(buf, bank, kind === 'pedal' ? 0.3 : 0.36);

  const noise = new Noise('white', rng);
  const hpHz = clamp((kind === 'pedal' ? 3500 + bright * 2400 : 6200 + bright * 3600) * Math.sqrt(tune), 600, sr * 0.44);
  const f1 = new Biquad(sr, kind === 'pedal' ? 'bandpass' : 'highpass', hpHz, kind === 'pedal' ? 1.1 : 0.7);
  const f2 = new Biquad(
    sr,
    'bandpass',
    clamp((kind === 'pedal' ? 5200 : 8600 + bright * 2600) * Math.sqrt(tune), 900, sr * 0.44),
    0.8,
  );
  const eD = Math.exp(-1 / (tau * 0.92 * sr));
  const attN = Math.max(1, Math.floor(0.0006 * sr));
  const nGain = (kind === 'pedal' ? 0.62 : 0.56) * (0.65 + 0.5 * vel);
  let e = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    const w = (f1.process(x) * (kind === 'pedal' ? 0.85 : 0.72) + f2.process(x) * 0.55) * nGain;
    buf[i]! += w * e * (i < attN ? i / attN : 1);
    e *= eD;
  }
  return buf;
}

function rideLayer(
  sr: number,
  maxN: number,
  vel: number,
  tune: number,
  cymBright: number,
  bell: boolean,
  rng: Rng,
): Float32Array {
  const ring = bell ? 1.3 : 1.8;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const bright = clamp01(cymBright + (vel - 0.6) * 0.3);
  const base = (bell ? 1180 : 980) * tune;
  const ratios = bell
    ? [1, 1.47, 2.03, 2.58, 3.12, 3.68, 4.31, 5.02, 5.79, 6.6]
    : [1, 1.49, 2.06, 2.61, 3.17, 3.72, 4.29, 4.85, 5.44, 6.1, 6.9];
  const amps = bell
    ? [0.55, 0.45, 0.38, 0.32, 0.26, 0.21, 0.17, 0.14, 0.11, 0.09]
    : [0.62, 0.52, 0.45, 0.38, 0.33, 0.28, 0.24, 0.2, 0.17, 0.14, 0.11];
  const bank = metalBank(sr, ring, base, ratios, amps, bell ? 2.3 : 2.7, bright, rng);
  const buf = new Float32Array(n);
  addInto(buf, bank, bell ? 0.56 : 0.42);

  const noise = new Noise('white', rng);
  const hp = new Biquad(sr, 'highpass', clamp(5400 + bright * 3000, 1400, sr * 0.44), 0.7);
  const ping = new Biquad(sr, 'bandpass', clamp((bell ? 4300 : 3300) * tune, 800, sr * 0.44), 1.3);
  const d1 = Math.exp(-1 / ((bell ? 0.15 : 0.21) * sr));
  const d2 = Math.exp(-1 / ((bell ? 0.009 : 0.007) * sr));
  const attN = Math.max(1, Math.floor(0.0005 * sr));
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    const w = hp.process(x) * e1 * (bell ? 0.13 : 0.22) + ping.process(x) * e2 * (bell ? 0.36 : 0.34);
    buf[i]! += w * (0.7 + 0.45 * vel) * (i < attN ? i / attN : 1);
    e1 *= d1;
    e2 *= d2;
  }
  return buf;
}

function crashLayer(sr: number, maxN: number, vel: number, tune: number, cymBright: number, rng: Rng): Float32Array {
  const ring = 2.35;
  const n = Math.min(maxN, Math.ceil(ring * sr));
  const bright = clamp01(cymBright + (vel - 0.6) * 0.3);
  const base = 520 * tune;
  const ratios = [1, 1.41, 1.93, 2.38, 2.97, 3.46, 4.12, 4.87, 5.63, 6.41, 7.38, 8.32, 9.5, 10.7, 12.1, 13.8];
  const amps = ratios.map((r, i) => Math.pow(r, -0.35) * (i % 2 === 0 ? 1 : 0.8));
  const bank = metalBank(sr, ring, base, ratios, amps, 4.2, bright, rng);
  const buf = new Float32Array(n);
  addInto(buf, bank, 0.21);

  const noise = new Noise('white', rng);
  const hp = new Biquad(sr, 'highpass', clamp(3600 + bright * 3800, 1200, sr * 0.44), 0.6);
  const bp = new Biquad(sr, 'bandpass', clamp(7400 + bright * 3200, 1800, sr * 0.44), 0.7);
  const low = new Biquad(sr, 'bandpass', clamp(620 * Math.sqrt(tune), 180, 2500), 0.9);
  const d0 = Math.exp(-1 / (0.46 * sr));
  const d1 = Math.exp(-1 / (0.33 * sr));
  const d2 = Math.exp(-1 / (0.2 * sr));
  const attN = Math.max(1, Math.floor(0.0015 * sr));
  const nGain = 0.62 + 0.3 * vel;
  let e0 = 1;
  let e1 = 1;
  let e2 = 1;
  for (let i = 0; i < n; i++) {
    const x = noise.next();
    const w = hp.process(x) * e0 * 0.6 + bp.process(x) * e1 * 0.34 + low.process(x) * e2 * 0.2;
    buf[i]! += w * nGain * (i < attN ? i / attN : 1);
    e0 *= d0;
    e1 *= d1;
    e2 *= d2;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

function renderKit(ctx: VoiceContext): void {
  const sr = ctx.sampleRate;
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;

  const art = ctx.articulation;
  const meta = KIT[art] ?? DEFAULT_PIECE;
  const piece = KIT[art] ? art : 'snare';

  const tune = clamp(ctx.p('tune', 1), 0.5, 2);
  const kickDecay = clamp01(ctx.p('kickDecay', 0.42));
  const snareTone = clamp01(ctx.p('snareTone', 0.39));
  const cymBright = clamp01(ctx.p('cymbalBright', 0.55));
  const room = clamp01(ctx.p('room', 0.32));
  const punch = clamp01(ctx.p('punch', 0.55));
  const glue = clamp01(ctx.p('compression', 0.3));

  // Velocity shapes loudness and brightness on every piece.
  const velGain = 0.16 + 0.84 * Math.pow(vel, 1.25);
  const drive = 0.72 + 0.38 * vel;
  const rng = ctx.rng;

  let buf: Float32Array;
  switch (piece) {
    case 'kick':
      buf = kickLayer(sr, layerLen(ctx, 2.2, room), vel, tune, kickDecay, punch, rng);
      break;
    case 'snare':
      buf = snareLayer(sr, layerLen(ctx, 0.82, room), vel, tune, snareTone, rng);
      break;
    case 'ghost':
      buf = ghostLayer(sr, layerLen(ctx, 0.26, room), vel, tune, snareTone, rng);
      break;
    case 'rimshot':
      buf = rimshotLayer(sr, layerLen(ctx, 0.19, room), vel, tune, snareTone, rng);
      break;
    case 'clap':
      buf = clapLayer(sr, layerLen(ctx, 0.62, room), vel, tune, snareTone, rng);
      break;
    case 'low-tom':
      buf = tomLayer(sr, layerLen(ctx, 1.85, room), vel, tune, punch, 82, 0.32, rng);
      break;
    case 'mid-tom':
      buf = tomLayer(sr, layerLen(ctx, 1.65, room), vel, tune, punch, 114, 0.27, rng);
      break;
    case 'high-tom':
      buf = tomLayer(sr, layerLen(ctx, 1.5, room), vel, tune, punch, 152, 0.22, rng);
      break;
    case 'closed-hat':
      buf = hatLayer(sr, layerLen(ctx, 0.22, room), 'closed', vel, tune, cymBright, rng);
      break;
    case 'open-hat':
      buf = hatLayer(sr, layerLen(ctx, 1.1, room), 'open', vel, tune, cymBright, rng);
      break;
    case 'pedal-hat':
      buf = hatLayer(sr, layerLen(ctx, 0.22, room), 'pedal', vel, tune, cymBright, rng);
      break;
    case 'ride':
      buf = rideLayer(sr, layerLen(ctx, 1.8, room), vel, tune, cymBright, false, rng);
      break;
    case 'ride-bell':
      buf = rideLayer(sr, layerLen(ctx, 1.3, room), vel, tune, cymBright, true, rng);
      break;
    case 'crash':
    default:
      buf = crashLayer(sr, layerLen(ctx, 2.35, room), vel, tune, cymBright, rng);
      break;
  }

  // Reserve a short pad for the room's early reflections.
  const ext = room > 0.001 ? Math.ceil((0.055 * room + 0.004) * sr) : 0;
  if (ext > 0) {
    const padded = new Float32Array(Math.min(ctx.samples, buf.length + ext));
    padded.set(buf);
    buf = padded;
  }

  applyGlue(buf, glue);
  applyRoom(buf, sr, room, rng);
  fadeTail(buf, sr, 0.01);
  // Soft ceiling keeps simultaneous pieces from stacking out of control.
  for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i]! * 0.95) * 1.02;
  ctx.mix(buf, { gain: meta.gain * velGain * drive, pan: meta.pan });
}

// ---------------------------------------------------------------------------
// Demos
// ---------------------------------------------------------------------------

const demoRock: NoteEvent[] = [
  // Bar 1 (beats 0-4): crash + driving kick/snare with eighth-note hats.
  { note: 60, at: 0, velocity: 0.72, articulation: 'crash' },
  { note: 60, at: 0, velocity: 0.96, articulation: 'kick', params: { kickDecay: 0.5 } },
  { note: 60, at: 0.5, velocity: 0.6, articulation: 'closed-hat' },
  { note: 60, at: 1, velocity: 0.9, articulation: 'snare' },
  { note: 60, at: 1, velocity: 0.68, articulation: 'closed-hat' },
  { note: 60, at: 1.5, velocity: 0.55, articulation: 'closed-hat' },
  { note: 60, at: 2, velocity: 0.64, articulation: 'closed-hat' },
  { note: 60, at: 2.5, velocity: 0.85, articulation: 'kick' },
  { note: 60, at: 2.5, velocity: 0.7, articulation: 'closed-hat' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 3, velocity: 0.58, articulation: 'closed-hat' },
  { note: 60, at: 3.5, velocity: 0.62, articulation: 'closed-hat' },
  // Bar 2 (beats 4-8): groove then a three-tom fill into the turnaround.
  { note: 60, at: 4, velocity: 0.95, articulation: 'kick' },
  { note: 60, at: 4, velocity: 0.66, articulation: 'closed-hat' },
  { note: 60, at: 4.5, velocity: 0.58, articulation: 'closed-hat' },
  { note: 60, at: 5, velocity: 0.9, articulation: 'snare' },
  { note: 60, at: 5, velocity: 0.62, articulation: 'closed-hat' },
  { note: 60, at: 5.5, velocity: 0.68, articulation: 'open-hat', params: { cymbalBright: 0.75 } },
  { note: 60, at: 6, velocity: 0.86, articulation: 'kick' },
  { note: 60, at: 6, velocity: 0.6, articulation: 'closed-hat' },
  { note: 60, at: 6.5, velocity: 0.78, articulation: 'high-tom' },
  { note: 60, at: 6.75, velocity: 0.8, articulation: 'mid-tom', pan: -0.1 },
  { note: 60, at: 7, velocity: 0.86, articulation: 'low-tom' },
  { note: 60, at: 7.5, velocity: 0.95, articulation: 'snare', params: { snareTone: 0.75 } },
];

const demoFunk: NoteEvent[] = [
  // Bar 1 (beats 0-4): syncopated kick, ghosted snare, open-hat accent, clap.
  { note: 60, at: 0, velocity: 0.95, articulation: 'kick', params: { punch: 0.8 } },
  { note: 60, at: 0, velocity: 0.74, articulation: 'closed-hat' },
  { note: 60, at: 0.5, velocity: 0.5, articulation: 'pedal-hat' },
  { note: 60, at: 0.75, velocity: 0.8, articulation: 'kick' },
  { note: 60, at: 1, velocity: 0.9, articulation: 'snare', params: { snareTone: 0.7 } },
  { note: 60, at: 1, velocity: 0.8, articulation: 'clap' },
  { note: 60, at: 1.5, velocity: 0.56, articulation: 'closed-hat' },
  { note: 60, at: 2, velocity: 0.55, articulation: 'closed-hat' },
  { note: 60, at: 2.25, velocity: 0.82, articulation: 'kick' },
  { note: 60, at: 2.5, velocity: 0.64, articulation: 'open-hat' },
  { note: 60, at: 3, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 3.5, velocity: 0.62, articulation: 'closed-hat' },
  // Bar 2 (beats 4-8): ride bell pattern, rimshot answer and a ghost flurry.
  { note: 60, at: 4, velocity: 0.95, articulation: 'kick' },
  { note: 60, at: 4, velocity: 0.66, articulation: 'ride-bell', pan: 0.15 },
  { note: 60, at: 4.5, velocity: 0.56, articulation: 'ride-bell' },
  { note: 60, at: 4.75, velocity: 0.78, articulation: 'kick' },
  { note: 60, at: 5, velocity: 0.92, articulation: 'snare' },
  { note: 60, at: 5.5, velocity: 0.6, articulation: 'ride-bell' },
  { note: 60, at: 6, velocity: 0.74, articulation: 'rimshot', pan: 0.12 },
  { note: 60, at: 6.5, velocity: 0.64, articulation: 'ride-bell' },
  { note: 60, at: 7, velocity: 0.94, articulation: 'snare' },
  { note: 60, at: 7.25, velocity: 0.4, articulation: 'ghost' },
  { note: 60, at: 7.5, velocity: 0.64, articulation: 'ride-bell' },
  { note: 60, at: 7.75, velocity: 0.6, articulation: 'ride', pan: 0.2 },
];

export const drumKit = defineInstrument({
  id: 'drum-kit',
  name: 'Acoustic Drum Kit',
  family: 'percussion',
  description:
    'A full five-piece acoustic kit: punchy kick, wired snare with ghost notes and rimshots, three toms, hats, ride, bell, crash and a layered handclap — each piece a separately synthesized acoustic model with built-in room and glue.',
  tags: ['acoustic', 'kit', 'drums', 'rock', 'funk', 'pop'],
  params: [
    {
      key: 'tune',
      label: 'Kit Tune',
      min: 0.75,
      max: 1.35,
      default: 1.0,
      step: 0.01,
      description: 'Global pitch of the whole kit — shells and cymbals alike',
    },
    {
      key: 'kickDecay',
      label: 'Kick Decay',
      min: 0,
      max: 1,
      default: 0.42,
      step: 0.01,
      description: 'How long the bass drum booms after the beater',
    },
    {
      key: 'snareTone',
      label: 'Snare Wires & Tone',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Balance of snare-wire sizzle and shell body; higher is brighter and more wired',
    },
    {
      key: 'cymbalBright',
      label: 'Cymbal Brightness',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'High-frequency sheen of hats, ride and crash',
    },
    {
      key: 'room',
      label: 'Room Ambience',
      min: 0,
      max: 1,
      default: 0.32,
      step: 0.01,
      description: 'Built-in early reflections that place the kit in a live room',
    },
    {
      key: 'punch',
      label: 'Punch / Attack',
      min: 0,
      max: 1,
      default: 0.55,
      step: 0.01,
      description: 'Beater and stick click plus pitch-drop depth for a harder-hitting transient',
    },
    {
      key: 'compression',
      label: 'Glue Compression',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Soft saturation that glues the transients and thickens loud hits',
    },
  ],
  articulations: [
    { id: 'kick', label: 'Kick', description: 'Pitch-swept bass drum with beater click and deep shell boom' },
    { id: 'snare', label: 'Snare', description: 'Crack of modal shell plus singing snare wires' },
    { id: 'rimshot', label: 'Rimshot', description: 'Sharp, high crack of stick on hoop with snare rim' },
    { id: 'ghost', label: 'Ghost Note', description: 'Soft, muted snare tap for subtle in-between rhythm' },
    { id: 'closed-hat', label: 'Closed Hi-Hat', description: 'Tight, crisp metallic chick with short decay' },
    { id: 'open-hat', label: 'Open Hi-Hat', description: 'Washer loose: long, sizzling metallic wash' },
    { id: 'pedal-hat', label: 'Pedal Hi-Hat', description: 'Foot-closed chick — darker, shorter and woody' },
    { id: 'low-tom', label: 'Low Tom', description: 'Deep floor tom with heavy skin and stick attack' },
    { id: 'mid-tom', label: 'Mid Tom', description: 'Rack tom in the middle register' },
    { id: 'high-tom', label: 'High Tom', description: 'Small tom, quick and bright' },
    { id: 'crash', label: 'Crash Cymbal', description: 'Explosive wash of bright metal and noise that rings out' },
    { id: 'ride', label: 'Ride Cymbal', description: 'Stick-defined ping with shimmering sustained metal' },
    { id: 'ride-bell', label: 'Ride Bell', description: 'Clangy, focused bell tone with clear pitch' },
    { id: 'clap', label: 'Clap / Snare Stack', description: 'Multi-burst handclap layered on a snare body for a fat backbeat' },
  ],
  defaultArticulation: 'snare',
  tail: 3.2,
  gain: 0.92,
  demos: [
    { name: 'Rock groove', bpm: 100, environment: 'studio', events: demoRock },
    { name: 'Funk break', bpm: 104, environment: 'room', events: demoFunk },
  ],
  render: renderKit,
});
