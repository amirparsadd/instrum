import { Biquad, type VoiceContext } from '@instrum-music/core';
import { connection } from '../air-column';

// A moving bow changes the balance of the slip pulse against the slower
// sticking portion of the waveform. Both stereo channels share the stroke.
export function bowStroke(ctx: VoiceContext, left: Float32Array, right: Float32Array) {
  const sr = ctx.sampleRate;
  const carry = connection(ctx);
  const pivot = Math.max(350, Math.min(2800, ctx.frequency * 3));
  const l = new Biquad(sr, 'lowpass', pivot, 0.63);
  const r = new Biquad(sr, 'lowpass', pivot, 0.63);
  const close = Math.exp(-1 / (sr * 0.037));
  let pressure = (ctx.previousNote?.gesture?.pressure ?? 0.68) * carry;
  const friction = new Biquad(sr, 'lowpass', 32, 0.7);
  const drag = new Biquad(sr, 'bandpass', 1700, 1.3);
  const strike = 1 - Math.exp(-1 / (sr * (0.048 - 0.033 * ctx.velocity)));
  // One friction draw per sample of the whole buffer: keep it on a forked stream so the
  // caller's main RNG (and the performance model that runs after synthesis) does not
  // depend on the note's total length.
  const roughRng = ctx.rng.fork();
  for (let i = 0; i < left.length; i++) {
    const t = i / sr;
    const rough = roughRng.range(-1, 1);
    // Pressure relaxes over the first ~0.9 s of the stroke (absolute time, not a
    // fraction of the gate) so a held note sounds the same however long it is held.
    const target = 0.72 + friction.process(rough) * 1.6 + 0.43 * ctx.velocity - 0.18 * Math.min(1, t / 0.9);
    if (t < ctx.gate) pressure += (target - pressure) * strike;
    else pressure *= close;
    const a = l.process(left[i]),
      b = r.process(right[i]);
    if (ctx.gesture && i === Math.floor(ctx.gate * sr)) ctx.gesture.pressure = pressure;
    const slip = drag.process(rough) * pressure * Math.abs(left[i] - a) * 0.12;
    const bite = 0.55 + 0.52 * pressure;
    left[i] = a + (left[i] - a) * bite + slip;
    right[i] = b + (right[i] - b) * bite + slip;
  }
}
