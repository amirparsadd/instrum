import { Biquad, bounded, curve, defineInstrument, TAU, type VoiceContext } from '@instrum-music/core';

const controls = [
  ['brightness', 'Brightness', 0.9, 'Level of upper string modes'],
  ['damping', 'Damping', 0.05, 'How quickly harmonics lose energy'],
  ['pick', 'Pick', 0.1, 'Contact noise at the start of the note'],
  ['drive', 'Drive', 0.18, 'Pickup saturation'],
  ['release', 'Release', 0.55, 'Time to mute the vibrating string'],
] as const;

function render(ctx: VoiceContext) {
  const { sampleRate: sr, velocity: v, articulation: art, gate, work } = ctx;
  const { automation, harmonics, frets = [] } = ctx.expression ?? {};
  const pitch = curve(automation?.pitch ?? [[0, 0]], -24, 24);
  const params = automation?.params ?? {};
  for (const key of Object.keys(params))
    if (!controls.some(([k]) => k === key)) throw new Error('Unknown string control ' + key);
  const [brightness, damping, pick, drive, release] = controls.map(([key]) =>
    curve(params[key] ?? [[0, ctx.p(key)]], 0, 1),
  );
  let end = 0;
  if (!Array.isArray(frets)) throw new Error('Expected frets array');
  const moves = frets.map((m) => {
    if (!['slide', 'hammer', 'pull'].includes(m.technique)) throw new Error('Unknown fret technique');
    const start = bounded(m.time, end, gate, 'Fret time');
    const span = bounded(
      m.duration ?? (m.technique === 'slide' ? 0.065 : 0.004),
      0.001,
      gate - start,
      'Fret duration',
    );
    end = start + span;
    return { start, span, target: bounded(m.semitones, -36, 36, 'Fret interval'), technique: m.technique };
  });
  const spec: NonNullable<typeof harmonics> =
    harmonics ?? Array.from({ length: 14 }, (_, i) => ({ level: 1 / (1 + i), decay: 0.35 + i * 1.6 }));
  if (!Array.isArray(spec) || !spec.length || spec.length > 64) throw new Error('Expected 1–64 harmonics');
  const modes = spec.map(({ level, decay, envelope }, i) => ({
    level: bounded(level, 0, 8, 'Harmonic level'),
    decay: bounded(decay, 0, 1000, 'Harmonic decay'),
    shape: envelope ? curve(envelope, 0, 8) : undefined,
    phase: ctx.rng.range(-0.16, 0.16) + i * 0.35,
  }));
  const contact = new Biquad(sr, 'bandpass', art === 'finger' ? 780 : 1560, 0.82);
  // Per-sample pick noise on its own stream: the loop runs for gate + tail samples, so
  // drawing from the main RNG here would make later stages depend on the note length.
  const touchNoise = ctx.rng.fork();
  let move = 0,
    base = 0,
    phase = 0,
    loss = 0,
    tail = 1;
  for (let i = 0; i < Math.min(ctx.samples, Math.ceil((gate + 0.45) * sr)); i++) {
    const t = i / sr;
    let interval = base,
      noise = pick(t) * Math.exp(-t / 0.013) * (art === 'finger' ? 0.21 : 1);
    const m = moves[move];
    if (m && t >= m.start) {
      const u = Math.min(1, (t - m.start) / m.span);
      interval += (m.target - base) * u * u * (3 - 2 * u);
      noise +=
        Math.sin(Math.PI * u) * (m.technique === 'slide' ? 0.09 : m.technique === 'hammer' ? 0.52 : 0.28);
      if (u === 1) {
        base = m.target;
        move++;
      }
    }
    const f =
      ctx.frequency *
      2 ** ((pitch(t) + interval + 0.32 * v * Math.exp(-t / 0.024)) / 12) *
      (art === 'harmonic' ? 2 : 1);
    phase = (phase + f / sr) % 1;
    loss += (0.32 + 1.6 * damping(t) + (art === 'muted' ? 21 : 0)) / sr;
    if (t >= gate) tail *= Math.exp(-1 / (sr * (0.003 + 0.04 * release(t))));
    const bright = brightness(t) * (0.68 + 0.42 * v) * (art === 'finger' ? 0.72 : 1);
    let sample = 0;
    for (let k = 0; k < modes.length; k++) {
      const mode = modes[k],
        hz = f * (k + 1);
      if (hz >= sr * 0.47) break;
      const amp = mode.level * Math.exp(-loss * mode.decay) * (mode.shape?.(t) ?? 1);
      sample +=
        amp *
        Math.sin(TAU * phase * (k + 1) + mode.phase) *
        (k ? bright * 1.7 : 1) *
        Math.min(1, (0.47 - hz / sr) * 20);
    }
    const scrape = t >= gate ? 0.15 * Math.sin(Math.PI * Math.min(1, (t - gate) / 0.021)) : 0;
    const touch = contact.process(touchNoise.range(-1, 1)) * (noise * 0.88 + scrape);
    const gain = 1 + drive(t) * 4;
    work[i] =
      (v * tail * Math.min(1, t / 0.003) * Math.tanh((sample + touch) * gain * 0.45)) / Math.sqrt(gain);
    if (t >= gate && tail < 0.00005) break;
  }
  ctx.mix(work);
}

export const electricString = defineInstrument({
  id: 'electric-string',
  name: 'Expressive Electric String',
  family: 'plucked',
  expressiveString: true,
  description:
    'An electric string with continuous fret motion, programmable partials and a velocity-sensitive pickup.',
  tags: ['electric', 'slide', 'guitar', 'bass'],
  gain: 0.85,
  tail: 0.45,
  params: controls.map(([key, label, value, description]) => ({
    key,
    label,
    description,
    min: 0,
    max: 1,
    step: 0.01,
    default: value,
  })),
  articulations: [
    { id: 'pick', label: 'Pick', description: 'Bright plectrum contact' },
    { id: 'finger', label: 'Finger', description: 'Soft fingertip contact' },
    { id: 'muted', label: 'Muted', description: 'Rapid palm damping' },
    { id: 'harmonic', label: 'Harmonic', description: 'Touch the midpoint for an octave harmonic' },
  ],
  defaultArticulation: 'pick',
  demos: [
    {
      name: 'Across the neck',
      bpm: 96,
      environment: 'studio',
      events: [45, 52, 55, 57, 48, 55, 52, 45].map((note, i) => ({
        note,
        at: i * 2,
        duration: 1.75,
        velocity: 0.65 + 0.08 * (i % 4),
        articulation: ['pick', 'finger', 'muted', 'harmonic'][i % 4],
        frets: i % 4 === 0 ? [{ time: 0.32, semitones: 3, technique: 'slide' as const }] : [],
      })),
    },
  ],
  render,
});
