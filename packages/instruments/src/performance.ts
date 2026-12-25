import { Biquad, type InstrumentDefinition, type InstrumentFamily, type VoiceContext } from '@instrum-music/core';

// Pitch scatter (cents), pressure fluctuation, spectral pivot (Hz),
// soft-to-hard shelf range (dB), and additional velocity exponent.
type Response = [number, number, number, number, number];
const response: Record<InstrumentFamily, Response> = {
  brass: [4, 0.065, 1450, 10, 0.36],
  strings: [3, 0.055, 2150, 7, 0.31],
  woodwinds: [3.2, 0.045, 1850, 6, 0.22],
  voice: [4, 0.07, 2700, 6, 0.24],
  percussion: [1, 0, 2500, 8, 0.13],
  keys: [0, 0, 2100, 6, 0.22],
  plucked: [0.7, 0, 2200, 5, 0.15],
  electronic: [0, 0, 3200, 3, 0.1],
  experimental: [0.5, 0.018, 3100, 4, 0.18],
};
const drums = new Set(['djembe', 'tabla', 'timpani', 'cajon', 'taiko', 'drum-kit']);
const damped = new Set(['guitar-electric', 'bass-electric', 'ukulele', 'banjo']);
const level: Record<string, number> = {
  'string-ensemble': 1.65,
  'brass-section': 1.45,
  bassoon: 1.55,
  contrabass: 0.74,
  cello: 0.8,
  timpani: 0.58,
  taiko: 0.66,
  'drum-808': 0.68,
  'tubular-bells': 0.72,
  'pad-ambient': 1.65,
  vocoder: 1.3,
};

export function withPerformance(def: InstrumentDefinition) {
  const synthesize = def.render;
  const [scatter, movement, pivot, range, exponent] = response[def.family];
  const membrane = drums.has(def.id);
  const fixed = def.family === 'electronic' || def.id === 'drum-808';
  return (ctx: VoiceContext) => {
    const { velocity, rng, sampleRate: sr, out, samples } = ctx;
    if (!velocity) return;
    // The impact excites a different part of a head each time. Tuned bars
    // and fixed-pitch keyboards keep their tuning across repeated strokes.
    const cents = membrane ? rng.range(-5, 5) + 6 * (velocity - 0.65) : rng.range(-scatter, scatter);
    synthesize({ ...ctx, frequency: ctx.frequency * 2 ** (cents / 1200) });
    const force = fixed ? 0 : rng.range(-1, 1);
    const gain = (level[def.id] ?? 1) * velocity ** exponent * (1 + 0.035 * force);
    const shelf = range * (velocity - 0.76) + force * (membrane ? 2 : 0.8);
    const l = new Biquad(sr, 'highshelf', pivot, 0.71, shelf);
    const r = new Biquad(sr, 'highshelf', pivot, 0.71, shelf);
    // Air and bow pressure vary continuously. Couple changes in level and
    // high partials without restarting a periodic LFO on every note.
    const block = Math.round(sr * rng.range(0.055, 0.105));
    let pressure = 0,
      step = 0;
    const darkL = new Biquad(sr, 'lowpass', pivot, 0.7);
    const darkR = new Biquad(sr, 'lowpass', pivot, 0.7);
    const gate = damped.has(def.id) ? Math.round(sr * ctx.gate) : samples;
    const decay = Math.exp(-1 / (sr * (def.id === 'bass-electric' ? 0.027 : 0.048)));
    let envelope = gain;
    const fade = Math.max(1, Math.floor(sr * 0.00035));
    for (let i = 0; i < samples; i++) {
      if (i >= gate) envelope *= decay;
      let a = l.process(out.left[i]),
        b = r.process(out.right[i]);
      if (movement) {
        if (i % block === 0) step = (rng.range(-movement, movement) - pressure) / block;
        pressure += step;
        a += pressure * (2 * a - darkL.process(a));
        b += pressure * (2 * b - darkR.process(b));
      }
      const g = envelope * Math.min(1, i / fade, (samples - 1 - i) / fade);
      out.left[i] = a * g;
      out.right[i] = b * g;
    }
  };
}
