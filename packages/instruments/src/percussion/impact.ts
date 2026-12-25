import { clamp, type VoiceContext } from '@instrum-music/core';

/** Approximate the force spectrum of a finite, rounded hammer or mallet pulse.
 * Contact shortens as felt compresses. On a quick restrike the shorter travel
 * reduces impact speed. Keep this tied to the same key/piece, not its neighbours.
 */
export function impact(
  ctx: Pick<VoiceContext, 'previousNote' | 'note' | 'velocity' | 'rng'>,
  fundamental: number,
  hardness: number,
  contactMs: number
) {
  const prior = ctx.previousNote;
  const rebound = prior && prior.note === ctx.note ? prior.velocity * Math.exp(-Math.max(0, prior.gap) / 0.062) : 0;
  const speed = ctx.velocity * (1 - 0.16 * rebound);
  const duration = Math.min(0.38 / fundamental, 0.001 * contactMs * (1.42 - 0.74 * hardness) * (1.23 - 0.47 * speed));
  // Gaussian approximation to the contact force, specified by its duration
  // at +/- 3 sigma. Normalize to the fundamental while retaining the floor
  // from the hard core of the mallet underneath the covering.
  const scale = (2 * Math.PI * duration) / 6;
  const core = 0.11 + 0.29 * hardness;
  const strike = ctx.rng.range(-0.08, 0.08);
  return {
    duration,
    rebound,
    weight(hz: number) {
      const exponent = Math.max(0, hz * hz - fundamental * fundamental) * scale * scale * 0.5;
      const position = Math.cos(strike * Math.PI * Math.sqrt(hz / fundamental));
      return (core + (1 - core) * Math.exp(-exponent)) * clamp(position, 0.32, 1);
    },
  };
}
