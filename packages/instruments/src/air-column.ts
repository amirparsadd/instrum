import { Biquad, clamp, type VoiceContext } from '@instrum-music/core';

// The previous note supplies energy only across a short, connected gesture.
// A long overlap is a separate polyphonic voice. Detached attacks reset it.
export function connection(ctx: VoiceContext): number {
  const prior = ctx.previousNote;
  if (!prior || prior.gap < -0.08 || prior.gap > 0.055 || Math.abs(prior.note - ctx.note) > 12) return 0;
  if (/stacc|pizz|spicc|stab|marcato|pluck|slap/.test(prior.articulation)) return 0;
  const joined = ctx.articulation === 'legato' || ctx.articulation === 'slur';
  if (!joined && !['arco', 'natural', 'sustained'].includes(ctx.articulation)) return 0;
  const remaining = Math.exp(-Math.max(0, prior.gap) / 0.021);
  return remaining * Math.sqrt(prior.velocity) * (joined ? 1 : 0.45);
}

// Jet/reed/lip pitch settles as the pressure locks onto a bore resonance.
// Store the same pressure curve for the radiation stage to use for timbre.
export function settleAirColumn(ctx: VoiceContext, inc: Float32Array, depth: number) {
  const { sampleRate: sr, velocity } = ctx;
  // The drift walk below draws once per 21 ms of the *whole* buffer. Using a
  // forked stream keeps those length-dependent draws from shifting the main
  // RNG, so the held part of a note is identical whatever the gate is.
  const rng = ctx.rng.fork();
  const carry = connection(ctx);
  const approach = clamp((ctx.previousNote?.note ?? ctx.note) - ctx.note, -3, 3);
  let offset =
    rng.range(-0.012, 0.003) * depth * (1.25 - 0.45 * velocity) * (1 - carry) + carry * approach * 0.008;
  const settle = Math.exp(-1 / (sr * rng.range(0.014, 0.047) * (1 - 0.55 * carry)));
  let drift = 0;
  let slope = 0;
  const span = Math.ceil(sr * 0.021);
  const pressure = new Float32Array(inc.length);
  const rise = 0.025 + depth * 0.018;
  let unfilled = 1 - carry * (ctx.previousNote?.gesture?.pressure ?? 1);
  const recharge = Math.exp(-1 / (sr * rise));
  const drop = Math.exp(-1 / (sr * 0.04));
  let vent = 1;
  for (let i = 0; i < inc.length; i++) {
    if (i % span === 0) slope = (rng.range(-1, 1) - drift) / span;
    drift += slope;
    if (i > ctx.gate * sr) vent *= drop;
    const flow = (1 - unfilled) * vent;
    pressure[i] = flow * (1 + 0.095 * drift);
    if (ctx.gesture && i === Math.floor(ctx.gate * sr)) ctx.gesture.pressure = flow;
    inc[i] *= 1 + offset + 0.0014 * depth * drift - 0.004 * (1 - vent);
    offset *= settle;
    unfilled *= recharge;
  }
  return pressure;
}

// Higher partials build after the air column speaks and fade first on release.
export function radiate(
  ctx: VoiceContext,
  tone: Float32Array,
  pressure: Float32Array,
  valve: 'lip' | 'reed' | 'jet',
) {
  const cutoff = clamp(ctx.frequency * 1.65, 330, 2400);
  const alpha = 1 - Math.exp((-2 * Math.PI * cutoff) / ctx.sampleRate);
  // The returning bore wave modulates the aperture. Use a bounded feedback
  // path and a low-passed drive to keep the nonlinear component band limited in practice.
  const bore = new Biquad(ctx.sampleRate, 'bandpass', Math.min(ctx.frequency, ctx.sampleRate * 0.4), 4);
  const key = new Biquad(ctx.sampleRate, 'bandpass', 1900, 1.8);
  const keyFrames =
    valve !== 'lip' && ctx.previousNote?.note !== ctx.note ? Math.floor(0.018 * ctx.sampleRate) : 0;
  let low = 0,
    reflected = 0;
  for (let i = 0; i < tone.length; i++) {
    low += alpha * (tone[i] - low);
    const p = pressure[i] ?? 0;
    const drive = low - 0.23 * reflected;
    const opening = valve === 'lip' ? Math.tanh(2 * drive) : valve === 'reed' ? -Math.tanh(2.7 * drive) : 0;
    const flow = low * (1 + 0.21 * p * opening);
    reflected = bore.process(flow);
    tone[i] = flow + (tone[i] - low) * (0.35 + (0.5 + 0.25 * ctx.velocity) * p);
    if (i < keyFrames)
      tone[i] +=
        key.process(ctx.rng.range(-1, 1)) * 0.012 * ctx.velocity * Math.sin((Math.PI * i) / keyFrames) ** 3;
  }
}
