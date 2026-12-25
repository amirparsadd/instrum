import {
  DCBlocker,
  Noise,
  SVF,
  TAU,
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
 * Great Highland bagpipes.
 *
 * One call produces the whole instrument: a nasal double-reed chanter at the
 * written pitch plus three steady drones (two tenor drones an octave below the
 * chanter, slightly detuned against each other and spread left/right, and a
 * bass drone two octaves below). The drones ring for the whole gate while the
 * chanter is gated. "Grace" plays a short high-G grace note (minor seventh
 * above) before the main note; "birl" splices three rapid low-octave taps into
 * the end of the note; "drones" mutes the chanter entirely.
 */

interface BagpipeArt {
  attackMul: number;
  release: number;
  brightAdd: number;
  driveAdd: number;
  /** Chanter sounds. */
  chanter: boolean;
  /** Grace-note ornament at the onset. */
  grace: boolean;
  /** Birl ornament at the end of the gate. */
  birl: boolean;
  droneGainMul: number;
  chanterGainMul: number;
  gainMul: number;
}

const ARTICULATIONS: Record<string, BagpipeArt> = {
  chanter: {
    attackMul: 1,
    release: 0.14,
    brightAdd: 0,
    driveAdd: 0,
    chanter: true,
    grace: false,
    birl: false,
    droneGainMul: 1,
    chanterGainMul: 1,
    gainMul: 1,
  },
  drones: {
    attackMul: 1.35,
    release: 0.2,
    brightAdd: 0.04,
    driveAdd: 0,
    chanter: false,
    grace: false,
    birl: false,
    droneGainMul: 1.18,
    chanterGainMul: 1,
    gainMul: 1,
  },
  grace: {
    attackMul: 0.8,
    release: 0.14,
    brightAdd: 0.05,
    driveAdd: 0.08,
    chanter: true,
    grace: true,
    birl: false,
    droneGainMul: 1,
    chanterGainMul: 1,
    gainMul: 1,
  },
  birl: {
    attackMul: 1,
    release: 0.14,
    brightAdd: 0.02,
    driveAdd: 0.06,
    chanter: true,
    grace: false,
    birl: true,
    droneGainMul: 1,
    chanterGainMul: 0.98,
    gainMul: 1,
  },
};

const DEFAULT_ART: BagpipeArt = ARTICULATIONS.chanter!;

/** Render one double-reed chanter voice through the chanter formants. */
function renderChanterVoice(
  sr: number,
  n: number,
  incArr: Float32Array,
  ampEnv: Float32Array,
  brightness: number,
  drive: number,
): Float32Array {
  const buf = new Float32Array(n);
  let phA = 0.11;
  let phB = 0.37;
  let phC = 0.63;
  const hp = new SVF(sr, 'hp');
  const bp1 = new SVF(sr, 'bp');
  const bp2 = new SVF(sr, 'bp');
  const bp3 = new SVF(sr, 'bp');
  const dc = new DCBlocker(0.996);
  const f1 = clamp(1250 + 420 * (brightness - 0.5), 900, 1800);
  const f2 = clamp(2650 + 700 * (brightness - 0.5), 2000, 3400);
  const f3 = clamp(3700 + 700 * (brightness - 0.5), 3000, 4600);
  const norm = Math.tanh(drive);
  const w1 = 0.26 + 0.42 * brightness;
  const w2 = 0.08 + 0.32 * brightness;
  const w3 = 0.02 + 0.2 * brightness;
  for (let i = 0; i < n; i++) {
    const inc = incArr[i]!;
    const incB = inc * 1.0045;
    // Two slightly detuned pulses (the two blades of the double reed) + saw.
    const a = oscPulse(phA, inc, 0.3);
    phA += inc;
    if (phA >= 1) phA -= 1;
    const b = oscPulse(phB, incB, 0.44);
    phB += incB;
    if (phB >= 1) phB -= 1;
    const c = oscSaw(phC, inc);
    phC += inc;
    if (phC >= 1) phC -= 1;
    const raw = a * 0.5 + b * 0.4 + c * 0.32;
    const high = hp.process(raw, 235, 0.8);
    const r1 = bp1.process(raw, f1, 2.3);
    const r2 = bp2.process(raw, f2, 2.0);
    const r3 = bp3.process(raw, f3, 1.6);
    let y = high * 0.56 + r1 * w1 + r2 * w2 + r3 * w3 + c * 0.24;
    y = Math.tanh(y * drive) / norm;
    buf[i] = dc.process(y) * ampEnv[i]!;
  }
  return buf;
}

/** Render one steady drone reed: square + saw through a resonant low-pass. */
function renderDroneVoice(
  sr: number,
  n: number,
  freq: number,
  env: Float32Array,
  cutoff: number,
  q: number,
  drive: number,
): Float32Array {
  const buf = new Float32Array(n);
  const inc = clamp(freq, 20, sr * 0.2) / sr;
  let phP = 0.2;
  let phS = 0.71;
  const lp = new SVF(sr, 'lp');
  const norm = Math.tanh(drive * 0.8);
  for (let i = 0; i < n; i++) {
    const p = oscPulse(phP, inc, 0.5);
    phP += inc;
    if (phP >= 1) phP -= 1;
    const s = oscSaw(phS, inc);
    phS += inc;
    if (phS >= 1) phS -= 1;
    const raw = p * 0.5 + s * 0.5;
    const y = lp.process(raw, cutoff, q);
    buf[i] = (Math.tanh(y * drive) / norm) * env[i]!;
  }
  return buf;
}

function renderBagpipes(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const sr = ctx.sampleRate;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const n = ctx.samples;
  const gate = ctx.gate;

  const dronesLvl = clamp01(ctx.p('drones', 0.7));
  const chanterLvl = clamp01(ctx.p('chanter', 0.91));
  const brightness = clamp01(ctx.p('brightness', 0.34) + 0.22 * (vel - 0.6) + art.brightAdd);
  const detune = clamp(ctx.p('detune', 6), 0, 30);
  const blow = clamp01(ctx.p('blow', 0.39) + 0.15 * (vel - 0.6));
  const attackParam = clamp(ctx.p('attack', 0.02), 0.004, 0.1);

  const f = clamp(ctx.frequency, 140, sr * 0.3);
  const attack = clamp(attackParam * art.attackMul, 0.003, 0.15);
  const releaseTau = Math.max(0.006, art.release / 4.5);
  const drive = 0.85 + 2.1 * blow + 1.2 * (vel - 0.5);

  // ---- Base gate envelope ---------------------------------------------------
  const env = new Float32Array(n);
  const levelAtGate = smoothstep(0, attack, gate);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    if (t <= gate) env[i] = smoothstep(0, attack, t);
    else env[i] = levelAtGate * Math.exp(-(t - gate) / releaseTau);
  }

  // ---- Drones: two tenors (slightly detuned, left/right) + bass -------------
  if (dronesLvl > 0.0005) {
    const droneBright = clamp01(brightness * 0.9 + 0.1);
    const cutoffTenor = clamp(430 + 620 * droneBright, 300, 1500);
    const cutoffBass = clamp(260 + 360 * droneBright, 200, 900);
    const dGain = (0.2 + 0.8 * Math.pow(vel, 1.1)) * art.gainMul * dronesLvl * art.droneGainMul;
    const droneDrive = 1.1 + 1.2 * (0.4 + 0.6 * blow);
    const dMinus = Math.pow(2, -detune / 1200);
    const dPlus = Math.pow(2, detune / 1200);
    const twoTenors = detune > 0.05;
    const tenorGain = twoTenors ? 0.22 : 0.42;
    const tenorA = renderDroneVoice(sr, n, (f / 2) * dMinus, env, cutoffTenor, 2.0, droneDrive);
    ctx.mix(tenorA, { gain: dGain * tenorGain, pan: -0.3 });
    if (twoTenors) {
      const tenorB = renderDroneVoice(sr, n, (f / 2) * dPlus, env, cutoffTenor, 2.0, droneDrive);
      ctx.mix(tenorB, { gain: dGain * tenorGain, pan: 0.3 });
    }
    const bass = renderDroneVoice(sr, n, (f / 4) * Math.pow(2, (detune * 0.4) / 1200), env, cutoffBass, 1.7, droneDrive);
    ctx.mix(bass, { gain: dGain * 0.27, pan: 0 });
  }

  // ---- Chanter --------------------------------------------------------------
  const chanterActive = art.chanter && chanterLvl > 0.0005;
  const incC = new Float32Array(n);
  const ampC = new Float32Array(n);
  const baseInc = f / sr;
  let graceBuf: Float32Array | null = null;

  if (chanterActive) {
    // Grace-note ornament: a high G (minor seventh up) blip before the note.
    const graceLen = Math.min(0.066, Math.max(0.03, gate * 0.3));
    if (art.grace) {
      const incG = new Float32Array(n);
      const ampG = new Float32Array(n);
      const graceRatio = Math.pow(2, 10.85 / 12);
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        incG[i] = baseInc * graceRatio;
        if (t <= graceLen) ampG[i] = smoothstep(0, 0.005, t);
        else ampG[i] = Math.exp(-(t - graceLen) / 0.018) * env[Math.min(i, n - 1)]!;
        if (t > graceLen + 0.12) ampG[i] = 0;
      }
      graceBuf = renderChanterVoice(sr, n, incG, ampG, brightness, drive * 1.08);
    }

    // Birl taps: three rapid low-octave notes at the end of the gate.
    const birlScale = Math.min(1, gate / 0.2);
    const tl = 0.042 * birlScale;
    const tg = 0.016 * birlScale;
    const ornStart = art.birl ? Math.max(0, gate - (3 * tl + 2 * tg)) : Infinity;

    for (let i = 0; i < n; i++) {
      const t = i / sr;
      let ratio = 1;
      let amp = env[i]!;
      if (art.grace) {
        // Main note speaks just after the grace blip.
        amp *= smoothstep(graceLen, graceLen + 0.011, t);
      }
      if (art.birl && t >= ornStart) {
        const u = t - ornStart;
        for (let k = 0; k < 3; k++) {
          const s = k * (tl + tg);
          if (u >= s && u < s + tl) {
            ratio = 0.5;
            amp *= 0.84;
          }
          // brief grip-cut at each tap so every tap re-articulates
          if (u >= s && u < gate) amp *= 1 - 0.55 * Math.exp(-(u - s) / 0.006);
        }
      }
      incC[i] = baseInc * ratio;
      ampC[i] = amp;
    }
  }

  if (chanterActive) {
    const chanterBuf = renderChanterVoice(sr, n, incC, ampC, brightness, drive);
    const cGain = (0.2 + 0.8 * Math.pow(vel, 1.1)) * art.gainMul * chanterLvl * art.chanterGainMul;
    ctx.mix(chanterBuf, { gain: cGain * 0.48 });
    if (graceBuf) ctx.mix(graceBuf, { gain: cGain * 0.5 });
  }

  // ---- Blow noise: chanter reed air + a breath of air around the drones -----
  const airAmt = blow * (0.4 + 0.6 * vel);
  const white = new Noise('white', ctx.rng.fork());
  if (airAmt > 0.001 && (chanterActive || dronesLvl > 0.0005)) {
    const airBuf = new Float32Array(n);
    const pink = new Noise('pink', ctx.rng.fork());
    const bpReed = new SVF(sr, 'bp');
    const bpDrone = new SVF(sr, 'bp');
    const gReed = chanterActive ? chanterLvl * airAmt * 0.34 : 0;
    const gDrone = dronesLvl * airAmt * 0.4;
    const fReed = clamp(2400 + 500 * (brightness - 0.5), 1800, 3200);
    for (let i = 0; i < n; i++) {
      const w = white.next();
      let v = 0;
      if (gReed > 0) v += bpReed.process(w * 0.7 + pink.next() * 0.3, fReed, 0.9) * gReed;
      if (gDrone > 0) v += bpDrone.process(pink.next() + w * 0.25, 520, 0.8) * gDrone;
      airBuf[i] = v * env[i]!;
    }
    ctx.mix(airBuf, { gain: 1 });
  }
}

const demoMarch: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.75, velocity: 0.82, articulation: 'grace' },
  { note: 'G4', at: 0.75, duration: 0.25, velocity: 0.7, articulation: 'chanter' },
  { note: 'A4', at: 1, duration: 0.5, velocity: 0.74, articulation: 'chanter' },
  { note: 'B4', at: 1.5, duration: 0.5, velocity: 0.76, articulation: 'chanter' },
  { note: 'G4', at: 2, duration: 0.75, velocity: 0.8, articulation: 'birl' },
  { note: 'D4', at: 2.75, duration: 0.25, velocity: 0.7, articulation: 'chanter' },
  { note: 'G4', at: 3, duration: 0.5, velocity: 0.74, articulation: 'chanter' },
  { note: 'A4', at: 3.5, duration: 0.5, velocity: 0.78, articulation: 'grace' },
  { note: 'B4', at: 4, duration: 0.5, velocity: 0.8, articulation: 'chanter' },
  { note: 'G4', at: 4.5, duration: 0.5, velocity: 0.74, articulation: 'chanter' },
  { note: 'B4', at: 5, duration: 0.5, velocity: 0.78, articulation: 'chanter' },
  { note: 'D5', at: 5.5, duration: 1.5, velocity: 0.86, articulation: 'birl' },
  { note: 'G4', at: 7, duration: 0.75, velocity: 0.78, articulation: 'grace' },
  { note: 'A4', at: 7.75, duration: 0.75, velocity: 0.74, articulation: 'chanter' },
  { note: 'B4', at: 8.5, duration: 0.5, velocity: 0.76, articulation: 'chanter' },
  { note: 'A4', at: 9, duration: 0.5, velocity: 0.74, articulation: 'chanter' },
  { note: 'G4', at: 9.5, duration: 1, velocity: 0.82, articulation: 'birl' },
  { note: 'D4', at: 10.5, duration: 5.5, velocity: 0.84, articulation: 'drones' },
];

const demoLament: NoteEvent[] = [
  { note: 'A4', at: 0, duration: 1.5, velocity: 0.74, articulation: 'grace' },
  { note: 'G4', at: 1.5, duration: 1, velocity: 0.7, articulation: 'chanter' },
  { note: 'A4', at: 2.5, duration: 0.5, velocity: 0.72, articulation: 'chanter' },
  { note: 'B4', at: 3, duration: 1.5, velocity: 0.78, articulation: 'birl' },
  { note: 'D5', at: 4.5, duration: 1.25, velocity: 0.82, articulation: 'grace' },
  { note: 'B4', at: 5.75, duration: 0.75, velocity: 0.74, articulation: 'chanter' },
  { note: 'A4', at: 6.5, duration: 1.5, velocity: 0.76, articulation: 'birl' },
  { note: 'G4', at: 8, duration: 1, velocity: 0.7, articulation: 'chanter' },
  { note: 'A4', at: 9, duration: 0.5, velocity: 0.72, articulation: 'grace' },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.68, articulation: 'chanter' },
  { note: 'A4', at: 10, duration: 6, velocity: 0.8, articulation: 'drones' },
];

export const bagpipes = defineInstrument({
  id: 'bagpipes',
  name: 'Great Highland Bagpipes',
  family: 'woodwinds',
  description:
    'Great Highland bagpipes: a nasal double-reed chanter over three steady drones (two detuned tenors and a bass) that ring for the whole note, with high-G grace notes, rapid low-octave birl taps and a drones-only mode.',
  tags: ['scottish', 'celtic', 'march', 'drone', 'double-reed'],
  params: [
    {
      key: 'drones',
      label: 'Drones Level',
      min: 0,
      max: 1,
      default: 0.7,
      step: 0.01,
      description: 'Level of the three drones humming underneath the chanter',
    },
    {
      key: 'chanter',
      label: 'Chanter Level',
      min: 0,
      max: 1,
      default: 0.91,
      step: 0.01,
      description: 'Level of the melody chanter',
    },
    {
      key: 'brightness',
      label: 'Reed Brightness',
      min: 0,
      max: 1,
      default: 0.73,
      step: 0.01,
      description: 'Mellow, covered reeds (0) to piercing, buzzy reeds (1)',
    },
    {
      key: 'detune',
      label: 'Drone Detune',
      min: 0,
      max: 30,
      default: 6,
      step: 0.1,
      unit: 'cents',
      description: 'Detune between the two tenor drones — beating width',
    },
    {
      key: 'blow',
      label: 'Blow / Air',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'Bag pressure: reed drive and the audible breath of air around the reeds',
    },
    {
      key: 'attack',
      label: 'Attack Time',
      min: 0.004,
      max: 0.1,
      default: 0.02,
      step: 0.002,
      unit: 's',
      description: 'How abruptly the bag pressure brings the pipes in',
    },
  ],
  articulations: [
    { id: 'chanter', label: 'Chanter', description: 'Melody chanter with the full drone accompaniment' },
    { id: 'drones', label: 'Drones Only', description: 'The three drones alone, with the chanter silent' },
    { id: 'grace', label: 'Grace Note', description: 'A short high-G grace blip before the main note' },
    { id: 'birl', label: 'Birl', description: 'Three rapid low-octave taps spliced into the end of the note' },
  ],
  defaultArticulation: 'chanter',
  tail: 1.8,
  gain: 1,
  demos: [
    { name: 'March over the glen', bpm: 104, environment: 'outdoor', events: demoMarch },
    { name: 'Lament for the pipes', bpm: 76, environment: 'hall', events: demoLament },
  ],
  render: renderBagpipes,
});
