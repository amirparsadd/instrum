import type { StereoBuffer } from '../types';

export interface AudioStats {
  /** Duration in seconds. */
  duration: number;
  sampleRate: number;
  /** Peak absolute sample value. */
  peak: number;
  peakDb: number;
  /** RMS across both channels. */
  rms: number;
  rmsDb: number;
  /** Crest factor (peak − RMS) in dB. */
  crestDb: number;
  /** Mean sample value across both channels (should be near 0). */
  dcOffset: number;
  /** Count of NaN / Infinity samples encountered. */
  nonFinite: number;
  /** True when peak is effectively zero. */
  silent: boolean;
}

function toDb(v: number): number {
  return 20 * Math.log10(Math.max(v, 1e-12));
}

/** Compute peak, RMS, DC offset and sanity statistics for a rendered buffer. */
export function analyzeAudio(audio: StereoBuffer & { sampleRate?: number }): AudioStats {
  const left = audio.left;
  const right = audio.right;
  const n = Math.min(left.length, right.length);
  let peak = 0;
  let sumSq = 0;
  let sum = 0;
  let nonFinite = 0;
  for (let i = 0; i < n; i++) {
    const l = left[i]!;
    const r = right[i]!;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      nonFinite += 2;
      continue;
    }
    const al = Math.abs(l);
    const ar = Math.abs(r);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
    sumSq += l * l + r * r;
    sum += l + r;
  }
  const count = Math.max(1, n * 2);
  const rms = Math.sqrt(sumSq / count);
  return {
    duration: n / (audio.sampleRate ?? 48000),
    sampleRate: audio.sampleRate ?? 48000,
    peak,
    peakDb: toDb(peak),
    rms,
    rmsDb: toDb(rms),
    crestDb: toDb(peak) - toDb(rms),
    dcOffset: sum / count,
    nonFinite,
    silent: peak < 1e-6,
  };
}
