import { DelayLine } from './delay';
import { Biquad } from './filters';
import { clamp, TAU } from './math';

export interface ReverbOptions {
  sampleRate: number;
  /** RT60 reverberation time in seconds (approximately). Default 2. */
  rt60?: number;
  /** High-frequency damping 0..1 (0 = bright, 1 = dark). Default 0.4. */
  damping?: number;
  /** Pre-delay in seconds (default 0.02). */
  preDelay?: number;
  /** All-pass diffusion 0..1 (default 0.7). */
  diffusion?: number;
  /** Stereo width 0..1 (default 1). */
  width?: number;
  /** High-pass on the reverb input in Hz (default 80). */
  lowCut?: number;
  /** Low-pass on the reverb input in Hz (default 12000). */
  highCut?: number;
  /** Subtle modulation of the tail 0..1 (default 0.15). */
  modulation?: number;
  /** Output gain of the wet signal (default 1). */
  wet?: number;
}

const COMB_LENGTHS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_LENGTHS = [556, 441, 341, 225];
const STEREO_SPREAD = 23;
/**
 * Input scale per comb, derived from feedback so the steady-state wet RMS of
 * noise-like input is roughly independent of RT60 when wet = 1.
 */
const WET_CALIBRATION = 0.5;

/**
 * Stereo algorithmic reverb (Freeverb topology: 8 damped feedback combs +
 * 4 all-pass diffusers per channel, with RT60-based feedback, pre-delay,
 * input filtering, optional modulation and width control).
 *
 * Returns newly allocated wet-only stereo arrays with the same length as the
 * inputs. The dry signal is not included.
 */
export function reverb(
  left: Float32Array,
  right: Float32Array,
  options: ReverbOptions,
): { left: Float32Array; right: Float32Array } {
  const sr = options.sampleRate;
  const n = Math.min(left.length, right.length);
  const rt60 = clamp(options.rt60 ?? 2, 0.05, 20);
  const damping = clamp(options.damping ?? 0.4, 0, 1);
  const preDelaySec = Math.max(0, options.preDelay ?? 0.02);
  const diffusion = clamp(options.diffusion ?? 0.7, 0, 1);
  const width = clamp(options.width ?? 1, 0, 1);
  const lowCut = Math.max(0, options.lowCut ?? 80);
  const highCut = clamp(options.highCut ?? 12000, 500, sr * 0.48);
  const modulation = clamp(options.modulation ?? 0.15, 0, 1);
  const wetGain = options.wet ?? 1;

  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  if (n === 0) return { left: outL, right: outR };

  // --- Input conditioning: cross-feed slightly, filter, pre-delay ---------
  const hpL = lowCut > 0 ? new Biquad(sr, 'highpass', lowCut, 0.707) : null;
  const hpR = lowCut > 0 ? new Biquad(sr, 'highpass', lowCut, 0.707) : null;
  const lpL = new Biquad(sr, 'lowpass', highCut, 0.707);
  const lpR = new Biquad(sr, 'lowpass', highCut, 0.707);

  const preSamples = preDelaySec * sr;
  const preL = preSamples >= 1 ? new DelayLine(preDelaySec + 8 / sr, sr) : null;
  const preR = preSamples >= 1 ? new DelayLine(preDelaySec + 8 / sr, sr) : null;

  const inL = new Float32Array(n);
  const inR = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let l = left[i]! * 0.8 + right[i]! * 0.2;
    let r = right[i]! * 0.8 + left[i]! * 0.2;
    if (hpL) l = hpL.process(l);
    if (hpR) r = hpR.process(r);
    l = lpL.process(l);
    r = lpR.process(r);
    if (preL && preR) {
      const dl = preL.tick(l, preSamples);
      const dr = preR.tick(r, preSamples);
      inL[i] = dl;
      inR[i] = dr;
    } else {
      inL[i] = l;
      inR[i] = r;
    }
  }

  // --- Comb banks ---------------------------------------------------------
  const scale = sr / 44100;
  const damp = damping * 0.9;

  interface Comb {
    buf: Float32Array;
    idx: number;
    store: number;
    fb: number;
    inGain: number;
  }
  const makeCombs = (spread: number): Comb[] =>
    COMB_LENGTHS.map((base) => {
      const size = Math.max(2, Math.round(base * scale + spread));
      const fb = Math.min(0.985, Math.pow(10, (-3 * (size / sr)) / rt60));
      const inGain = WET_CALIBRATION * Math.sqrt(8 * (1 - fb * fb));
      return { buf: new Float32Array(size), idx: 0, store: 0, fb, inGain };
    });

  const combsL = makeCombs(0);
  const combsR = makeCombs(STEREO_SPREAD * scale);

  const runCombs = (input: Float32Array, combs: Comb[], output: Float32Array): void => {
    const count = combs.length;
    for (let i = 0; i < n; i++) {
      const x = input[i]!;
      let acc = 0;
      for (let c = 0; c < count; c++) {
        const comb = combs[c]!;
        const delayed = comb.buf[comb.idx]!;
        const store = delayed * (1 - damp) + comb.store * damp;
        comb.store = store;
        comb.buf[comb.idx] = x * comb.inGain + store * comb.fb;
        comb.idx++;
        if (comb.idx >= comb.buf.length) comb.idx = 0;
        acc += store;
      }
      output[i] = acc / count;
    }
  };

  runCombs(inL, combsL, outL);
  runCombs(inR, combsR, outR);

  // --- All-pass diffusers -------------------------------------------------
  const apFeedback = clamp(0.35 + diffusion * 0.25, 0, 0.72);

  interface Allpass {
    buf: Float32Array;
    idx: number;
  }
  const makeAllpasses = (spread: number): Allpass[] =>
    ALLPASS_LENGTHS.map((base) => ({
      buf: new Float32Array(Math.max(2, Math.round(base * scale + spread))),
      idx: 0,
    }));

  const runAllpasses = (signal: Float32Array, allpasses: Allpass[]): void => {
    for (const ap of allpasses) {
      const buf = ap.buf;
      const size = buf.length;
      let idx = ap.idx;
      for (let i = 0; i < n; i++) {
        const input = signal[i]!;
        const bufout = buf[idx]!;
        const output = -input + bufout;
        buf[idx] = input + bufout * apFeedback;
        idx++;
        if (idx >= size) idx = 0;
        signal[i] = output;
      }
      ap.idx = idx;
    }
  };

  runAllpasses(outL, makeAllpasses(0));
  runAllpasses(outR, makeAllpasses(STEREO_SPREAD * scale));

  // --- Width (mid/side) ---------------------------------------------------
  if (width < 0.999) {
    for (let i = 0; i < n; i++) {
      const mid = (outL[i]! + outR[i]!) * 0.5;
      const side = (outL[i]! - outR[i]!) * 0.5 * width;
      outL[i] = mid + side;
      outR[i] = mid - side;
    }
  }

  // --- Subtle tail modulation --------------------------------------------
  if (modulation > 0.001) {
    const base = 0.012 * sr;
    const depth = modulation * 0.0022 * sr;
    const modL = new DelayLine(0.05, sr);
    const modR = new DelayLine(0.05, sr);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const dL = base + depth * Math.sin(TAU * 0.31 * t + 0.3);
      const dR = base + depth * Math.sin(TAU * 0.43 * t + 1.7);
      outL[i] = modL.tick(outL[i]!, Math.max(1, dL));
      outR[i] = modR.tick(outR[i]!, Math.max(1, dR));
    }
  }

  if (wetGain !== 1) {
    for (let i = 0; i < n; i++) {
      outL[i]! *= wetGain;
      outR[i]! *= wetGain;
    }
  }
  return { left: outL, right: outR };
}
