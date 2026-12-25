import { connection } from '../air-column';
import {
  Biquad,
  Noise,
  TAU,
  clamp,
  clamp01,
  defineInstrument,
  karplusStrong,
  smoothstep,
  type NoteEvent,
  type VoiceContext,
} from '@instrum-music/core';

/**
 * Solo violin.
 *
 * Bowed-string additive synthesis: a band-limited harmonic series shaped by
 * the violin's body resonances (A0 air mode, B1 wood modes, the 2.6 kHz bridge
 * hill), with a delayed, expressive vibrato, pressure-dependent bow
 * response and rosin noise that follows the bow. Pizzicato and
 * spiccato are modelled separately for a plucked / bounced response.
 */

interface ViolinArt {
  /** Added to the spectral tilt exponent (positive = darker, fewer highs). */
  slopeAdd: number;
  attack: number;
  release: number;
  vibDelay: number;
  vibDepthMul: number;
  vibRateAdd: number;
  bowNoiseMul: number;
  /** Percussive exponential decay tau (spiccato). */
  percussiveTau?: number;
  /** Amplitude modulation rate in Hz (tremolo). */
  tremoloRate?: number;
  /** Plucked string (pizzicato). */
  pizz?: boolean;
  /** Accent amount on the attack (marcato). */
  accent?: number;
  /** Bow position along the string (0..0.5). */
  bowPos: number;
  /** Extra exponential rolloff per harmonic (flautando). */
  rolloff?: number;
  /** Concert-mute nasal colour. */
  nasal?: boolean;
  gainMul: number;
}

const ARTICULATIONS: Record<string, ViolinArt> = {
  arco: {
    slopeAdd: 0,
    attack: 0.085,
    release: 0.16,
    vibDelay: 0.32,
    vibDepthMul: 1,
    vibRateAdd: 0,
    bowNoiseMul: 1,
    bowPos: 0.12,
    gainMul: 1,
  },
  legato: {
    slopeAdd: -0.07,
    attack: 0.05,
    release: 0.15,
    vibDelay: 0.13,
    vibDepthMul: 1.15,
    vibRateAdd: -0.2,
    bowNoiseMul: 0.75,
    bowPos: 0.11,
    gainMul: 1,
  },
  marcato: {
    slopeAdd: -0.2,
    attack: 0.022,
    release: 0.1,
    vibDelay: 0.24,
    vibDepthMul: 0.8,
    vibRateAdd: 0,
    bowNoiseMul: 1.9,
    accent: 0.7,
    bowPos: 0.1,
    gainMul: 1.02,
  },
  spiccato: {
    slopeAdd: -0.14,
    attack: 0.007,
    release: 0.06,
    vibDelay: 99,
    vibDepthMul: 0.1,
    vibRateAdd: 0,
    bowNoiseMul: 1.6,
    percussiveTau: 0.075,
    bowPos: 0.09,
    gainMul: 1.05,
  },
  tremolo: {
    slopeAdd: -0.12,
    attack: 0.14,
    release: 0.15,
    vibDelay: 0.45,
    vibDepthMul: 0.7,
    vibRateAdd: 0,
    bowNoiseMul: 1.25,
    tremoloRate: 12.5,
    accent: 0,
    bowPos: 0.1,
    gainMul: 0.95,
  },
  pizzicato: {
    slopeAdd: 0,
    attack: 0.004,
    release: 0.08,
    vibDelay: 99,
    vibDepthMul: 0,
    vibRateAdd: 0,
    bowNoiseMul: 0.25,
    pizz: true,
    bowPos: 0.14,
    gainMul: 1.05,
  },
  flautando: {
    slopeAdd: 0.8,
    attack: 0.1,
    release: 0.22,
    vibDelay: 0.4,
    vibDepthMul: 0.85,
    vibRateAdd: -0.3,
    bowNoiseMul: 2.8,
    rolloff: 0.1,
    bowPos: 0.21,
    gainMul: 0.9,
  },
  ponticello: {
    slopeAdd: -0.4,
    attack: 0.06,
    release: 0.13,
    vibDelay: 0.3,
    vibDepthMul: 0.9,
    vibRateAdd: 0.1,
    bowNoiseMul: 2.4,
    bowPos: 0.035,
    gainMul: 0.92,
  },
  sordino: {
    slopeAdd: 0.34,
    attack: 0.08,
    release: 0.16,
    vibDelay: 0.3,
    vibDepthMul: 0.9,
    vibRateAdd: 0,
    bowNoiseMul: 0.7,
    bowPos: 0.13,
    rolloff: 0.045,
    nasal: true,
    gainMul: 0.9,
  },
};

const DEFAULT_ART: ViolinArt = ARTICULATIONS.arco!;

function fadeOutTail(buf: Float32Array, sr: number, seconds: number): void {
  const n = Math.min(buf.length, Math.floor(seconds * sr));
  for (let i = 0; i < n; i++) buf[buf.length - n + i]! *= 1 - i / n;
}

function renderPizzicato(ctx: VoiceContext, art: ViolinArt, vel: number, brightness: number, body: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 55, sr * 0.42);
  const decay = (1.35 + brightness * 0.9) * clamp(Math.pow(196 / f, 0.25), 0.5, 1.6);
  const buf = karplusStrong({
    sampleRate: sr,
    frequency: f,
    duration: Math.min(ctx.duration, Math.max(0.4, ctx.gate + 0.3)),
    decay,
    damping: 0.55 - brightness * 0.25,
    brightness: clamp01(brightness * 0.9),
    pickPosition: art.bowPos + 0.12,
    excitationGain: 1,
    rng: ctx.rng,
  });
  // Reuse the tail of the voice buffer with a copy so we can apply body EQ.
  const out = new Float32Array(ctx.samples);
  out.set(buf.subarray(0, Math.min(buf.length, out.length)));
  const filters = [
    new Biquad(sr, 'highpass', 170, 0.72),
    new Biquad(sr, 'peak', 280, 1.1, 4.2 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'peak', 470, 1.6, 3.2 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'peak', 1050, 2.0, 2.0 * body),
    new Biquad(sr, 'peak', 2700, 1.4, 3.8 * (0.4 + 0.6 * body)),
    new Biquad(sr, 'lowpass', 5200 + brightness * 4500, 0.62),
  ];
  for (let i = 0; i < out.length; i++) {
    let x = out[i]!;
    for (const flt of filters) x = flt.process(x);
    out[i] = x;
  }
  fadeOutTail(out, sr, 0.25);
  const velGain = .66 * (0.18 + 0.82 * Math.pow(vel, 1.2)) * art.gainMul;
  ctx.mix(out, { gain: velGain, pan: clamp((ctx.note - 62) / 120, -0.2, 0.2) });

  // Bow/string snap noise.
  const burstLen = Math.min(ctx.samples, Math.floor(0.025 * sr));
  const noise = new Noise('white', ctx.rng.fork());
  const bp = new Biquad(sr, 'bandpass', 1800 + brightness * 2000, 0.9);
  for (let i = 0; i < burstLen; i++) {
    const t = i / sr;
    ctx.work[i] = bp.process(noise.next()) * Math.exp(-t / 0.0022) * (1 - Math.exp(-t / 0.0003));
  }
  ctx.mix(ctx.work, { gain: 0.09 * (0.4 + 0.6 * vel) * art.gainMul, pan: 0, length: burstLen });
}

function renderBowed(ctx: VoiceContext, art: ViolinArt, vel: number, brightness: number, body: number, rosin: number): void {
  const sr = ctx.sampleRate;
  const f = clamp(ctx.frequency, 55, sr * 0.42);
  const carry = connection(ctx);
  const attack = art.attack * (1 - .76 * carry);
  const samples = Math.min(ctx.samples, Math.ceil((ctx.gate + .2 + 2 * art.release)*sr));
  const gateSec = ctx.gate;
  const tremolo = art.tremoloRate;
  const accent = art.accent ?? 0;
  const levelAtGate = attack > 0 && gateSec < attack ? gateSec / attack : 1;
  const releaseTau = art.release / 4.5;

  // Envelope table.
  const env = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const t = i / sr;
    let e: number;
    if (art.percussiveTau !== undefined) {
      e = t < attack ? t / attack : Math.exp(-(t - attack) / art.percussiveTau);
    } else {
      let mod = 1;
      if (tremolo) mod = 0.36 + 0.64 * Math.pow(Math.abs(Math.sin(Math.PI * tremolo * t + 0.15)), 0.62);
      if (accent > 0) mod *= 1 + accent * Math.exp(-t * 15);
      if (t <= gateSec) {
        e = (attack > 0 && t < attack ? t / attack : 1) * mod;
      } else {
        e = levelAtGate * mod * Math.exp(-(t - gateSec) / releaseTau);
      }
    }
    env[i] = e;
  }

  // The Helmholtz corner passes the bridge once per cycle. A rounded
  // slip pulse has a finite width that depends on contact and bow force.
  const vibAmount = 2 ** (clamp(ctx.p('vibratoDepth',20),0,120)*art.vibDepthMul/1200)-1;
  const vibRate = clamp(ctx.p('vibratoRate',5.6)+art.vibRateAdd,3,9);
  const vibDelay = art.vibDelay*(1-.65*carry);
  const grip = (.032-.022*vel)*(1-.55*carry);
  const direction = clamp((ctx.previousNote?.note ?? ctx.note)-ctx.note,-3,3);
  let slip = .013*direction*carry + ctx.rng.range(-.012,.003)*(1-carry);
  const settle=Math.exp(-1/(grip*sr));
  const force = new Float32Array(samples);
  const cycles = new Float32Array(samples);
  const prior = carry ? ctx.previousNote?.gesture : undefined;
  let phase=prior?.phase ?? 0;
  let vibrato=prior?.vibrato ?? ctx.rng.range(0,TAU);
  const friction = new Biquad(sr,'lowpass',38,.65);
  // Per-sample noise loops draw once per sample of the whole voice, so each gets its
  // own forked stream: the held part stays identical whatever the gate is.
  const noise = new Noise('white',ctx.rng.fork());
  const scrapeNoise = new Noise('white',ctx.rng.fork());
  for(let i=0;i<samples;i++){
    const t=i/sr;
    const grain=friction.process(noise.next());
    const contact=1-(1-carry*(prior?.pressure ?? 1))*Math.exp(-t/(grip*4));
    const pressure=contact*(1+.13*smoothstep(.04,.31,t)-.15*smoothstep(.45,.9,t))+grain;
    if (ctx.gesture && i===Math.floor(gateSec*sr)) {
      Object.assign(ctx.gesture, {phase, vibrato, pressure:contact});
    }
    force[i]=pressure*Math.exp(-Math.max(0,t-gateSec)/.043);
    const depth=art.percussiveTau ? 0 : carry*.65+(1-carry*.65)*smoothstep(vibDelay,vibDelay+.23,t);
    vibrato+=TAU*vibRate*(.938+.082*depth+.18*grain)/sr;
    cycles[i]=phase;
    phase+=f/sr*(1+slip+vibAmount*depth*Math.sin(vibrato)+.016*grain);
    phase-=Math.floor(phase);
    slip*=settle;
  }
  const tone=new Float32Array(samples);
  const slope=1.14-.51*brightness+art.slopeAdd;
  const width=art.bowPos*(1.12-.45*vel);
  const limit=Math.min(56,Math.floor(sr*.45/f));
  for(let n=1;n<=limit;n++){
    const cutoff = Math.exp(-n*((art.rolloff??0)+.015));
    const base = cutoff/n**slope * (art.nasal && n*f>2800 ? .4 : 1);
    const k=Math.PI*n*width;
    for(let i=0;i<samples;i++){
      const w=k*(1.36-.67*force[i]);
      const rounding=Math.abs(w)<.001?1:Math.sin(w)/w;
      const pulse=rounding*(1-(1-force[i])*(1-1/n));
      tone[i]+=Math.sin(TAU*n*cycles[i])*pulse*base;
    }
  }

  // The moving fundamental sweeps across fixed resonances of the top,
  // back and air cavity. Bow friction travels through the same bridge.
  const modes = [[276,10,.56],[454,13,.83],[542,11,1.04],[710,12,-.36],
    [886,11,1.14],[1000,15,.45],[1260,14,.49],[1745,10,1.27],[2410,5,1.24],[3070,6,.86],[4270,6,.36]]
    .filter(([hz])=>hz<sr*.45)
    .map(([hz,q,gain])=>({res:new Biquad(sr,'bandpass',hz,q),gain}));
  const hair = new Biquad(sr,'bandpass',2350+brightness*1150,.84);
  const rumble = new Biquad(sr,'highpass',210,.68);
  const hiss = (.013+.13*rosin*art.bowNoiseMul)*(1-.25*vel);
  for(let i=0;i<samples;i++){
    const t=i/sr;
    const scrape=hair.process(scrapeNoise.next())*hiss*(.48+Math.abs(force[i])*.5+
      3*(1-carry)*Math.exp(-t/.033));
    const x=rumble.process((tone[i]+scrape)*env[i]);
    let response=0;
    for(const mode of modes) response+=mode.res.process(x)*mode.gain;
    tone[i]=x*(1-.7*body)+body*response;
  }
  ctx.mix(tone,{gain:.245*(.16+.84*vel**1.25)*art.gainMul,pan:clamp((ctx.note-62)/150,-.2,.2)});
}

function renderViolin(ctx: VoiceContext): void {
  const vel = clamp01(ctx.velocity);
  if (vel <= 0.0005) return;
  const art = ARTICULATIONS[ctx.articulation] ?? DEFAULT_ART;
  const brightness = clamp01(ctx.p('brightness', 0.39) + (vel - 0.6) * 0.22);
  const body = clamp01(ctx.p('body', 0.76));
  const rosin = clamp01(ctx.p('rosin', 0.61));

  if (art.pizz) {
    renderPizzicato(ctx, art, vel, brightness, body);
    return;
  }
  renderBowed(ctx, art, vel, brightness, body, rosin);
}

const demoStudy: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'F4', at: 1, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'G4', at: 1.5, duration: 0.5, velocity: 0.72, articulation: 'legato' },
  { note: 'A4', at: 2, duration: 0.75, velocity: 0.8, articulation: 'arco' },
  { note: 'G4', at: 2.75, duration: 0.25, velocity: 0.6, articulation: 'spiccato' },
  { note: 'F4', at: 3, duration: 0.25, velocity: 0.6, articulation: 'spiccato' },
  { note: 'E4', at: 3.25, duration: 0.25, velocity: 0.62, articulation: 'spiccato' },
  { note: 'D4', at: 3.5, duration: 0.5, velocity: 0.66, articulation: 'legato' },
  { note: 'A3', at: 4, duration: 0.5, velocity: 0.64, articulation: 'legato' },
  { note: 'D4', at: 4.5, duration: 0.5, velocity: 0.7, articulation: 'legato' },
  { note: 'F4', at: 5, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'A4', at: 5.5, duration: 0.5, velocity: 0.78, articulation: 'legato' },
  { note: 'D5', at: 6, duration: 1.5, velocity: 0.9, articulation: 'marcato' },
  { note: 'A4', at: 6, duration: 1.5, velocity: 0.6, articulation: 'arco' },
  { note: 'C5', at: 7.5, duration: 0.75, velocity: 0.78, articulation: 'tremolo' },
  { note: 'Bb4', at: 8.25, duration: 0.75, velocity: 0.74, articulation: 'tremolo' },
  { note: 'A4', at: 9, duration: 0.5, velocity: 0.74, articulation: 'legato' },
  { note: 'G4', at: 9.5, duration: 0.5, velocity: 0.68, articulation: 'legato' },
  { note: 'F4', at: 10, duration: 0.5, velocity: 0.64, articulation: 'sordino' },
  { note: 'E4', at: 10.5, duration: 1, velocity: 0.62, articulation: 'sordino' },
  { note: 'D4', at: 11.5, duration: 2, velocity: 0.7, articulation: 'flautando' },
  { note: 'A3', at: 11.5, duration: 2, velocity: 0.58, articulation: 'flautando' },
  { note: 'D4', at: 14, duration: 0.5, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'A4', at: 14.5, duration: 0.5, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'D5', at: 15, duration: 1, velocity: 0.86, articulation: 'pizzicato' },
];

const demoJig: NoteEvent[] = [
  { note: 'D4', at: 0, duration: 0.33, velocity: 0.8, articulation: 'marcato' },
  { note: 'E4', at: 0.34, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'F4', at: 0.5, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'A4', at: 0.67, duration: 0.5, velocity: 0.8, articulation: 'arco' },
  { note: 'G4', at: 1.17, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'F4', at: 1.34, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'E4', at: 1.5, duration: 0.33, velocity: 0.74, articulation: 'marcato' },
  { note: 'D4', at: 1.84, duration: 0.16, velocity: 0.62, articulation: 'spiccato' },
  { note: 'F4', at: 2, duration: 0.16, velocity: 0.7, articulation: 'spiccato' },
  { note: 'A4', at: 2.17, duration: 0.16, velocity: 0.72, articulation: 'spiccato' },
  { note: 'B4', at: 2.34, duration: 0.16, velocity: 0.74, articulation: 'spiccato' },
  { note: 'A4', at: 2.5, duration: 0.7, velocity: 0.86, articulation: 'marcato' },
  { note: 'F4', at: 2.5, duration: 0.7, velocity: 0.6, articulation: 'arco' },
  { note: 'D5', at: 3.25, duration: 0.2, velocity: 0.84, articulation: 'spiccato' },
  { note: 'C5', at: 3.5, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'B4', at: 3.67, duration: 0.16, velocity: 0.68, articulation: 'spiccato' },
  { note: 'A4', at: 3.84, duration: 0.16, velocity: 0.66, articulation: 'spiccato' },
  { note: 'G4', at: 4, duration: 0.33, velocity: 0.76, articulation: 'marcato' },
  { note: 'F4', at: 4.34, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'E4', at: 4.5, duration: 0.16, velocity: 0.64, articulation: 'spiccato' },
  { note: 'D4', at: 4.67, duration: 0.7, velocity: 0.8, articulation: 'arco' },
  { note: 'D4', at: 5.5, duration: 0.2, velocity: 0.82, articulation: 'pizzicato' },
  { note: 'A4', at: 5.75, duration: 0.2, velocity: 0.8, articulation: 'pizzicato' },
  { note: 'D5', at: 6, duration: 0.4, velocity: 0.88, articulation: 'ponticello' },
];

export const violin = defineInstrument({
  id: 'violin',
  name: 'Solo Violin',
  family: 'strings',
  description:
    'An expressive solo violin with a modelled wooden body, delayed vibrato, rosin noise and nine bowing techniques — from silky legato and trembling arco to bouncing spiccato, pizzicato and sul ponticello.',
  tags: ['acoustic', 'orchestral', 'classical', 'folk', 'fiddle', 'solo', 'expressive'],
  params: [
    {
      key: 'brightness',
      label: 'Brightness',
      min: 0,
      max: 1,
      default: 0.39,
      step: 0.01,
      description: 'Bow pressure and upper-harmonic energy — dark and sweet (0) to brilliant and edgy (1)',
    },
    {
      key: 'vibratoRate',
      label: 'Vibrato Rate',
      min: 4,
      max: 8.5,
      default: 5.6,
      step: 0.05,
      unit: 'Hz',
      description: 'Speed of the left-hand vibrato',
    },
    {
      key: 'vibratoDepth',
      label: 'Vibrato Depth',
      min: 0,
      max: 60,
      default: 20,
      step: 0.5,
      unit: 'cents',
      description: 'Width of the vibrato in cents (0 = straight tone)',
    },
    {
      key: 'rosin',
      label: 'Rosin / Bow Noise',
      min: 0,
      max: 1,
      default: 0.61,
      step: 0.01,
      description: 'Amount of bow-hair noise and bite in the attack',
    },
    {
      key: 'body',
      label: 'Body Resonance',
      min: 0,
      max: 1,
      default: 0.76,
      step: 0.01,
      description: 'Strength of the wooden body modes and bridge-hill resonance',
    },
  ],
  articulations: [
    { id: 'arco', label: 'Arco', description: 'Sustained, singing bowed tone with delayed vibrato' },
    { id: 'legato', label: 'Legato', description: 'Smooth, connected bowing with a softer start and earlier vibrato' },
    { id: 'marcato', label: 'Marcato', description: 'Strong accented bow attack with a bright bite' },
    { id: 'spiccato', label: 'Spiccato', description: 'Short bouncing bow stroke with quick decay' },
    { id: 'tremolo', label: 'Tremolo', description: 'Rapid bowed tremolo — tense, shimmering and dramatic' },
    { id: 'pizzicato', label: 'Pizzicato', description: 'Plucked string with a woody, resonant snap' },
    { id: 'flautando', label: 'Flautando', description: 'Airy, flute-like bow over the fingerboard: soft, breathy and pure' },
    { id: 'ponticello', label: 'Sul Ponticello', description: 'Bowing near the bridge: glassy, nasal, harmonic-rich and eerie' },
    { id: 'sordino', label: 'Con Sordino', description: 'With a practice mute: veiled, nasal and intimate' },
  ],
  defaultArticulation: 'arco',
  tail: 2.2,
  gain: 0.95,
  demos: [
    { name: 'Study in D', bpm: 84, environment: 'chamber', events: demoStudy },
    { name: 'Fiddle jig', bpm: 126, environment: 'hall', events: demoJig },
  ],
  render: renderViolin,
});
