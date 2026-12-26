import {
  Biquad, ModalSynth, TAU, clamp, clamp01, defineInstrument, smoothstep,
  type InstrumentDefinition, type NoteEvent, type VoiceContext,
} from '@instrum-music/core';

// The coil integrates string velocity over its magnetic aperture. Distances
// from the saddle and half-widths are fractions of the open scale length.
function coil(k: number, position: number, radius: number): number {
  return Math.sin(k * position) * Math.sin(k * radius) / (k * radius);
}

// The pickup winding (R + sL) drives the volume pot in parallel with
// the cable capacitance. H(s) = 1 / [1 + (R+sL)(1/Rload+sC)].
// Match the pole and Q of this second-order network with a biquad.
function pickupCircuit(sr: number, bridge: number, tone: number, cable: number) {
  const inductance = 4.3 - 1.9 * bridge;
  const resistance = 8200 - 2100 * bridge;
  const load = 115000 + 72000 * tone;
  const capacitance = (180 + 96 * cable + 3200 * (1 - tone) ** 3) * 1e-12;
  const a = inductance * capacitance;
  const b = resistance * capacitance + inductance / load;
  const c = 1 + resistance / load;
  return new Biquad(sr, 'lowpass', Math.min(0.43 * sr, Math.sqrt(c / a) / TAU), Math.sqrt(a * c) / b);
}

function ampDrive(value: number, art: string, hot: boolean): number {
  const boost = art === 'drive' ? (hot ? 0.39 : 0.19)
    : art === 'harmonic' ? (hot ? 0.32 : 0.28)
    : art === 'muted' ? (hot ? 0.18 : 0.08)
    : art === 'clean' ? -0.22 : 0;
  return clamp01(value + boost);
}

function pickupBlend(value: number, art: string): number {
  return clamp01(value + (art === 'bridge' ? 0.64 : art === 'harmonic' ? 0.5 : art === 'clean' ? -0.18 : 0));
}

// One powered rig per track. Keep the oscillator, noise source and filter
// memory running through rests, independently of note duration/polyphony.
const electronics: NonNullable<InstrumentDefinition['processOutput']> = (audio, sr, events, gain, rng) => {
  const active = events.filter(e => e.velocity && e.gain);
  if (!gain || !active.some(e => e.params.electricalNoise)) return;
  const first = active[0]!;
  const start = Math.max(0, Math.round((first.startSec - 0.02) * sr));
  const stop = active.reduce((end, e) => Math.max(end, e.startSec + e.gate), 0);
  const end = Math.min(audio.left.length, Math.ceil((stop + 0.5) * sr));
  const bandwidth = Math.sqrt(sr / 48000);
  const hiss = new Biquad(sr, 'highpass', 750, 0.7);
  const speaker = new Biquad(sr, 'lowpass', Math.min(4800, sr * 0.41), 0.68);
  const rumble = new Biquad(sr, 'highpass', 72, 0.82);
  let coilLoad: Biquad;
  let phase = rng.range(0, TAU);
  const smooth = 1 - Math.exp(-1 / (0.008 * sr));
  let index = 0, step = 0, hum = 0, floor = 0, targetL = 0, targetR = 0;
  let left = 0, right = 0, lastCircuit = '';
  for (let i = start; i < end; i++) {
    while (index < active.length && (!index || i >= Math.round(active[index]!.startSec * sr))) {
      const e = active[index++]!;
      const p = e.params;
      const bridge = pickupBlend(Number(p.pickup), e.articulation);
      const drive = ampDrive(Number(p.drive), e.articulation, p.voicing === 'hot');
      const circuit = [bridge, p.tone, p.cable].join('/');
      if (circuit !== lastCircuit) {
        coilLoad = pickupCircuit(sr, bridge, Number(p.tone), Number(p.cable));
        lastCircuit = circuit;
      }
      step = TAU * Number(p.mains) / sr;
      // Opposed humbucker coils reject most common magnetic interference.
      hum = 0.014 * (0.16 + 0.84 * bridge);
      floor = 0.004 + 0.017 * drive ** 2;
      const level = Number(p.electricalNoise) * gain * e.gain * (0.45 + 1.8 * drive);
      targetL = level * (1 - Math.max(0, e.pan));
      targetR = level * (1 + Math.min(0, e.pan));
    }
    left += smooth * (targetL - left);
    right += smooth * (targetR - right);
    const line = Math.sin(phase);
    const ripple = Math.sin(2 * phase + 0.37);
    const buzz = line + 0.55 * ripple + 0.36 * Math.sin(3 * phase) + 0.17 * Math.sin(5 * phase);
    phase = (phase + step) % TAU;
    // Magnetic interference enters before the cable. The input stage adds
    // broadband noise after it. Supply ripple modulates the amplified signal.
    const input = coilLoad!.process(hum * buzz + 0.0025 * bandwidth * (2 * rng() - 1));
    const noise = speaker.process(rumble.process(input + floor * bandwidth * hiss.process(2 * rng() - 1)));
    const fade = smoothstep(0, 0.012 * sr, i - start) * smoothstep(0, 0.09 * sr, end - 1 - i);
    audio.left[i] += fade * left * (noise + 0.009 * ripple * audio.left[i] / gain);
    audio.right[i] += fade * right * (noise + 0.009 * ripple * audio.right[i] / gain);
  }
};

function renderTake(ctx: VoiceContext, second: boolean): Float32Array {
  const { sampleRate: sr, velocity: v, articulation: art, rng } = ctx;
  const muted = art === 'muted';
  const pinch = art === 'harmonic';
  const swell = art === 'swell';
  const hot = ctx.s('voicing', 'standard') === 'hot';
  const drive = ampDrive(ctx.p('drive'), art, hot);
  const pickup = pickupBlend(ctx.p('pickup'), art);
  const tone = ctx.p('tone');
  const sustain = ctx.p('sustain');
  const damping = ctx.p('damping');
  const presence = ctx.p('presence');
  const bend = ctx.p('bendTo');
  const vibrato = ctx.p('vibrato');
  const f = clamp(ctx.frequency * (second ? rng.range(1.0016, 1.004) : 1), 32, sr * 0.41);
  const scale = 2 ** (ctx.p('fret') / 12);
  const wound = ctx.p('string') ? ctx.p('string') >= 4 : f < 190;
  const stiffness = (wound ? 0.000018 : 0.000047) * scale ** 2;
  const pick = clamp((0.26 - 0.21 * ctx.p('pickPosition') + rng.range(-0.012, 0.012)) * scale, 0.035, 0.46);
  const contact = (0.000085 - v * 0.000056) * rng.range(0.85, 1.15);
  const modes = new ModalSynth(sr, contact * 22);
  const buzz = ctx.p('fretBuzz');
  const atFret = new ModalSynth(sr, 0);
  // One semitone up the neck, measured from the bridge. Unlike the
  // velocity-sensitive coil, fret contact depends on local displacement.
  const nextFret = 2 ** (-1 / 12);
  const speed = 1.055 * 2 ** (Math.max(0, bend) / 12);
  const length = Math.ceil(sr * Math.min(ctx.gate + 0.48, muted ? 0.65 : ctx.duration));
  const baseLoss = muted ? 26 - sustain * 11 : (6.91 / (3 + 9 * sustain)) * (f / 220) ** 0.24;
  const split = rng.range(0.00035, 0.0011);
  for (let n = 1; n <= 32; n++) {
    const hz = f * n * Math.sqrt(1 + stiffness * (n * n - 1));
    if (hz * speed > sr * 0.45 || hz > 11500) break;
    const k = Math.PI * n * scale;
    const neck = coil(k, 0.235, 0.023);
    const bridge = coil(k, 0.063, 0.012);
    const sensed = neck * (1 - pickup) + 1.85 * pickup * bridge;
    // Triangular displacement contributes 1/n², velocity restores one n.
    const pluck = Math.sin(n * Math.PI * pick) / (n * Math.sin(Math.PI * pick));
    const edge = TAU * hz * contact;
    // A rounded pick releases the highest modes first. Their short burst
    // separates the contact from the sustained, warmer string vibration.
    const level = pluck * sensed / Math.sqrt(1 + edge * edge);
    const sustained = hot ? 1 : 1 / Math.sqrt(1 + (n - 1) ** 2 * (0.32 + damping));
    // Loss into neck and body is strongest near their bending resonances.
    const mobility = 1 / (1 + ((hz - 117) / 12) ** 2) + 1 / (1 + ((hz - 287) / 24) ** 2);
    const loss = baseLoss + mobility * 0.54 + (n - 1) * (muted ? 5 : 0.056)
      + (0.26 + 2.4 * damping) * (hz / 1600) ** 2 + (pinch && n % 2 ? 110 : 0);
    const phase = -Math.atan(edge) + rng.range(-0.09, 0.09);
    if (buzz && n <= 8) {
      const shape = Math.sin(n * Math.PI * nextFret) / Math.sin(Math.PI * nextFret);
      atFret.add(hz, shape * pluck / n, 6.91 / loss, phase + Math.PI / 2);
    }
    if (n > 1) modes.add(hz, level * (1 - sustained) * v, 0.11, phase);
    modes.add(hz, level * sustained * 0.81, 6.91 / loss, phase);
    if (n <= 8) modes.add(hz * (1 + split), level * sustained * 0.19, 8 / loss, phase + 0.68);
  }

  const raw = modes.render((length * speed + 3) / sr);
  const out = new Float32Array(length);
  const noise = rng.fork();
  const scrape = new Biquad(sr, 'bandpass', Math.min(sr * 0.4, wound ? 2050 : 3270), 1.2);
  const body = new Biquad(sr, 'bandpass', 117, 5);
  const neckMode = new Biquad(sr, 'bandpass', 287, 7);
  const pickupLoad = pickupCircuit(sr, pickup, tone, ctx.p('cable'));
  const fretMotion = atFret.render(raw.length / sr);
  const fretRing = new Biquad(sr, 'bandpass', Math.min(sr * 0.41, wound ? 1850 : 3150), 3.2);
  // Model the fret as a unilateral stop. Only the approaching edge
  // injects an impulse. Contact dissipates energy on successive strikes.
  const clearance = 1.13 - 0.53 * buzz;
  let excursion = v * (wound ? 1.13 : 1), penetration = 0;
  const bassCut = new Biquad(sr, 'highpass', 65 + drive * 93, 0.67);
  const mids = new Biquad(sr, 'peak', 830, 0.8, drive * 2);
  const coupling = new Biquad(sr * 2, 'highpass', 48, 0.7);
  // Oversampled saturation: keep the anti-alias filter above the audible band
  // (in the 2× domain) so the pickup's upper harmonics reach the cabinet.
  const antiAlias = new Biquad(sr * 2, 'lowpass', Math.min(18000, sr * 0.8), 0.71);
  const cabinet = [
    new Biquad(sr, 'highpass', 74, 0.85),
    new Biquad(sr, 'peak', 112, 1.7, 3.8),
    new Biquad(sr, 'peak', 170, 1.3, 7),
    new Biquad(sr, 'peak', 410, 1.1, -3),
    // Cardboard mid-scoop between the low-mid body and the pickup presence.
    new Biquad(sr, 'peak', Math.min(860, sr * 0.4), 1.0, -7),
    new Biquad(sr, 'peak', Math.min(2350, sr * 0.4), 1.3, 4 * presence),
    new Biquad(sr, 'peak', Math.min(3650, sr * 0.41), 2.2, -4 + 6 * presence),
    new Biquad(sr, 'lowpass', Math.min(sr * 0.42, 3900 + presence * 3000), 0.72),
    new Biquad(sr, 'lowpass', Math.min(sr * 0.43, 8000), 0.65),
  ];
  // The hot input carries the upper modes into the clipping stage for
  // the full note. Keep the pick accent after saturation on both paths.
  const gain = hot ? 0.65 + 12 * drive ** 2.6 : 0.44 + 6.5 * drive ** 3;
  const trim = 1 / (1 + (hot ? 0.79 : 0.94) * drive);
  // A brief, level-dependent pick accent survives even on driven notes.
  const attackDecay = Math.exp(-1 / (sr * 0.019));
  let accent = (hot ? 0.56 : 0.82) * v;
  const sagRate = 1 - Math.exp(-1 / (sr * 0.041));
  const vibratoRate = TAU * rng.range(4.7, 5.7);
  const relax = Math.exp(-1 / (sr * 0.035));
  let stretch = v * v * (muted ? 0.014 : 0.005);
  let cursor = 0, previous = 0, sag = 0;
  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const j = Math.floor(cursor);
    const motion = raw[j]! + (cursor - j) * (raw[j + 1]! - raw[j]!);
    const position = fretMotion[j]! + (cursor - j) * (fretMotion[j + 1]! - fretMotion[j]!);
    const cents = vibrato * smoothstep(0.16, 0.44, t) * Math.sin(t * vibratoRate);
    cursor += (1 + stretch) * 2 ** ((bend * smoothstep(0.035, 0.22, t) + cents / 100) / 12);
    stretch *= relax;
    const rake = t < 0.028 ? scrape.process(noise() * 2 - 1) * Math.exp(-t / 0.0048) * (0.32 + 0.72 * v) : 0;
    const contactDepth = Math.max(0, excursion * position - clearance);
    const strike = Math.max(0, contactDepth - penetration);
    excursion *= Math.max(0, 1 - 0.016 * strike * buzz);
    penetration = contactDepth;
    const chatter = fretRing.process(strike * sr / (TAU * f) * buzz * 0.65);
    const force = motion * (1 + accent * 0.42) + rake + chatter;
    const signal = force + (muted ? 0.85 : 0.14) * body.process(force) - 0.12 * neckMode.process(force);
    const input = mids.process(bassCut.process(pickupLoad.process(signal))) * v * gain;
    // Two samples per frame through biased preamp, DC coupling and power
    // stage. The supply follows recent output current and softens peaks.
    let y = 0;
    for (let sub = 0; sub < 2; sub++) {
      const x = sub ? input : (previous + input) * 0.5;
      const pre = coupling.process(Math.tanh(x + 0.14) - Math.tanh(0.14));
      y = antiAlias.process(Math.tanh(pre * (1.3 + drive) / (1 + sag * drive)));
    }
    previous = input;
    sag += sagRate * (Math.abs(y) - sag);
    for (const filter of cabinet) y = filter.process(y);
    const attack = swell ? smoothstep(0, 0.38, t) : smoothstep(0, 0.0006, t);
    out[i] = y * (1 + accent * 0.62) * trim * attack * Math.min(1, (length - 1 - i) / (0.012 * sr));
    accent *= attackDecay;
  }
  return out;
}

function renderElectricGuitar(ctx: VoiceContext): void {
  if (!ctx.velocity) return;
  const width = ctx.p('width');
  const gain = (0.92 - 0.24 * width) * Math.sqrt(ctx.velocity);
  ctx.mix(renderTake(ctx, false), { pan: -width * width * 0.78, gain });
  if (width > 0) {
    ctx.mix(renderTake(ctx, true), {
      pan: width * 0.78, gain: gain * width, offset: Math.round(ctx.sampleRate * 0.011),
    });
  }
}

const demoBlues: NoteEvent[] = [
  // Slow minor-blues turnaround: clean neck lines, a touch of bridge, mute and swell.
  { note: 'A2', at: 0, duration: 1.5, velocity: 0.82, articulation: 'clean' },
  { note: 'E3', at: 1.5, duration: 0.5, velocity: 0.62, articulation: 'clean' },
  { note: 'A3', at: 2, duration: 1, velocity: 0.66, articulation: 'clean' },
  { note: 'C4', at: 3, duration: 1, velocity: 0.68, articulation: 'clean' },
  { note: 'B3', at: 4, duration: 0.5, velocity: 0.66, articulation: 'clean' },
  { note: 'G3', at: 5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'E3', at: 5.5, duration: 0.5, velocity: 0.6, articulation: 'muted' },
  { note: 'D3', at: 6, duration: 1.5, velocity: 0.76, articulation: 'clean' },
  { note: 'A3', at: 7.5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'C4', at: 8, duration: 1, velocity: 0.72, articulation: 'bridge', params: { pickup: 0.85, tone: 0.75 } },
  { note: 'B3', at: 9, duration: 0.5, velocity: 0.66, articulation: 'clean' },
  { note: 'A3', at: 9.5, duration: 0.5, velocity: 0.64, articulation: 'clean' },
  { note: 'E3', at: 11, duration: 1, velocity: 0.62, articulation: 'clean' },
  { note: 'A2', at: 12, duration: 2, velocity: 0.84, articulation: 'clean' },
  { note: 'E3', at: 13.5, duration: 0.5, velocity: 0.64, articulation: 'swell' },
  { note: 'A3', at: 14, duration: 1, velocity: 0.66, articulation: 'swell' },
  { note: 'A4', at: 15, duration: 1, velocity: 0.82, articulation: 'harmonic' },
  { note: 'A2', at: 15, duration: 1, velocity: 0.72, articulation: 'clean' },
];

const demoRock: NoteEvent[] = [
  // Driven E-minor rock riff with palm-muted chugs and a closing pinch harmonic.
  { note: 'E2', at: 0, duration: 0.75, velocity: 0.88, articulation: 'drive' },
  { note: 'E2', at: 0.75, duration: 0.25, velocity: 0.7, articulation: 'muted' },
  { note: 'G2', at: 1, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'A2', at: 1.5, duration: 0.5, velocity: 0.82, articulation: 'drive' },
  { note: 'Bb2', at: 2, duration: 0.5, velocity: 0.84, articulation: 'drive' },
  { note: 'G2', at: 3, duration: 0.5, velocity: 0.78, articulation: 'drive' },
  { note: 'E2', at: 3.5, duration: 0.5, velocity: 0.8, articulation: 'muted' },
  { note: 'E2', at: 4, duration: 1, velocity: 0.9, articulation: 'drive' },
  { note: 'B2', at: 5, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'D3', at: 5.5, duration: 0.5, velocity: 0.82, articulation: 'drive' },
  { note: 'E3', at: 6, duration: 1, velocity: 0.86, articulation: 'drive' },
  { note: 'G2', at: 8, duration: 1, velocity: 0.84, articulation: 'drive' },
  { note: 'D3', at: 9, duration: 0.5, velocity: 0.8, articulation: 'drive' },
  { note: 'E3', at: 9.5, duration: 0.5, velocity: 0.84, articulation: 'drive' },
  { note: 'G3', at: 10, duration: 1, velocity: 0.88, articulation: 'drive' },
  { note: 'A3', at: 11, duration: 1, velocity: 0.86, articulation: 'drive' },
  { note: 'E3', at: 12, duration: 2, velocity: 0.9, articulation: 'drive' },
  { note: 'E4', at: 14, duration: 2, velocity: 0.9, articulation: 'harmonic', params: { drive: 0.8, presence: 0.8 } },
];

export const guitarElectric = defineInstrument({
  id: 'guitar-electric',
  name: 'Electric Guitar',
  family: 'plucked',
  description:
    'A six-string electric guitar with modellable neck and bridge pickups, dispersive steel strings, a sagging two-stage amp and a resonant cabinet. Go from glassy clean blues and single-coil twang to saturated rock drive, palm mutes, pinch-harmonic squeals and violin-like volume swells.',
  tags: ['electric', 'rock', 'blues', 'drive', 'twang', 'band'],
  params: [
    {
      key: 'tone',
      label: 'Tone',
      min: 0,
      max: 1,
      default: 0.56,
      step: 0.01,
      description: 'Overall tone control — dark and round (0) to bright and cutting (1)',
    },
    {
      key: 'drive',
      label: 'Drive',
      min: 0,
      max: 1,
      default: 0.32,
      step: 0.01,
      description: 'Overdrive / distortion amount; pushes the string into the tanh clipping stage',
    },
    {
      key: 'pickup',
      label: 'Pickup Blend',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Neck pickup (0, warm and round) to bridge single-coil (1, twangy and bright)',
    },
    {
      key: 'sustain',
      label: 'Sustain',
      min: 0,
      max: 1,
      default: 0.5,
      step: 0.01,
      description: 'How long the strings ring; higher values feed the overdrive into long singing notes',
    },
    {
      key: 'damping',
      label: 'String Damping',
      min: 0,
      max: 1,
      default: 0,
      step: 0.01,
      description: 'High-frequency damping in the string — more damping gives a woodier, shorter decay',
    },
    {
      key: 'presence',
      label: 'Presence',
      min: 0,
      max: 1,
      default: 0.23,
      step: 0.01,
      description: 'Mid/high bite around 2.3 kHz and upper cutoff of the cabinet',
    },
    {
      key: 'width',
      label: 'Double-Track Width',
      min: 0,
      max: 1,
      default: 0.3,
      step: 0.01,
      description: 'Stereo double-tracking: a slightly detuned second string panned opposite (0 = single mono string)',
    },
    { key: 'string', label: 'String', min: 0, max: 6, default: 0, step: 1, description: 'High E (1) through low E (6), or automatic (0)' },
    { key: 'fret', label: 'Fret', min: 0, max: 24, default: 0, step: 1, description: 'Changes speaking length and pickup nodes at the supplied pitch' },
    { key: 'pickPosition', label: 'Pick Position', min: 0, max: 1, default: 0.55, step: 0.01, description: 'From the neck (0) toward the saddle (1)' },
    { key: 'bendTo', label: 'Bend', min: -4, max: 4, default: 0, step: 0.1, description: 'Pitch change in semitones after the attack' },
    { key: 'vibrato', label: 'Vibrato', min: 0, max: 60, default: 4, step: 1, description: 'Delayed finger vibrato depth in cents' },
    {
      key: 'voicing', label: 'Amp Voicing', type: 'enum',
      options: ['standard', 'hot'], default: 'standard',
      description: 'Hot retains upper harmonics and pushes the preamp harder for sustained crunch',
    },
    { key: 'electricalNoise', label: 'Electrical Noise', min: 0, max: 1, default: 0.18, step: 0.01,
      description: 'Magnetic hum, supply ripple and amplifier hiss shared across the track' },
    { key: 'mains', label: 'Mains Frequency', type: 'enum', options: ['50', '60'], default: '50',
      description: 'Power line frequency in Hz for pickup hum and rectifier ripple' },
    { key: 'cable', label: 'Cable Length', min: 0.5, max: 12, default: 4, step: 0.1, unit: 'm',
      description: 'Longer cable adds capacitance and lowers the pickup resonance' },
    { key: 'fretBuzz', label: 'Fret Buzz', min: 0, max: 1, default: 0.35, step: 0.01,
      description: 'Lower string clearance increases contact with the next fret on hard attacks' },
  ],
  articulations: [
    { id: 'clean', label: 'Clean', description: 'Round neck-pickup clean tone with a soft pick attack' },
    { id: 'bridge', label: 'Bridge Twang', description: 'Bright, snappy single-coil bridge pickup with extra twang and pick click' },
    { id: 'drive', label: 'Overdrive', description: 'Saturated rock lead/rhythm tone with long sustain and singing harmonics' },
    { id: 'muted', label: 'Palm Mute', description: 'Palm resting on the bridge: short, damped chug with a low thump' },
    { id: 'harmonic', label: 'Pinch Harmonic', description: 'Octave-up squealing harmonic pushed hard into the overdrive' },
    { id: 'swell', label: 'Volume Swell', description: 'Soft violin-like swell that fades in under the pick and rings out smoothly' },
  ],
  defaultArticulation: 'clean',
  tail: 0.52,
  gain: 0.9,
  demos: [
    { name: 'Blue midnight', bpm: 84, environment: 'studio', events: demoBlues },
    { name: 'Driven riff in E', bpm: 104, environment: 'room', events: demoRock },
  ],
  render: renderElectricGuitar,
  processOutput: electronics,
});
