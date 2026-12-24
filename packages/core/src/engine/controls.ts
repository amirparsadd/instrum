import { Biquad } from '../dsp/filters';
import type { StereoBuffer } from '../types';

export type Curve = [seconds: number, value: number][];
export type Effect = (
  | { type: 'pitch'; semitones: number }
  | { type: 'drive'; amount: number }
  | { type: 'eq'; hz: number; db: number; q?: number }
  | { type: 'cabinet'; hz: number }
  | { type: 'compressor'; thresholdDb: number; ratio: number }
) & { mix?: number };

export function bounded(value: number, lo: number, hi: number, name: string) {
  if (!Number.isFinite(value) || value < lo || value > hi)
    throw new Error(`${name} must be in [${lo}, ${hi}]`);
  return value;
}

/** Piecewise linear, holding endpoints. Each reader owns its cursor. */
export function curve(points: Curve, lo = -Infinity, hi = Infinity) {
  if (!Array.isArray(points) || !points.length) throw new Error('Empty automation curve');
  let last = -1;
  for (const pair of points) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !Number.isFinite(pair[0]) ||
      pair[0] < 0 ||
      pair[0] <= last
    )
      throw new Error('Expected [seconds, value] pairs in strictly increasing time order');
    last = pair[0];
    bounded(pair[1], lo, hi, 'Curve value');
  }
  let i = 0;
  return (t: number) => {
    while (i && t < points[i][0]) i--;
    while (i + 1 < points.length && t >= points[i + 1][0]) i++;
    const [a, x] = points[i],
      next = points[i + 1];
    return !next || t <= a ? x : x + ((next[1] - x) * (t - a)) / (next[0] - a);
  };
}

// Offline waveform-similarity overlap-add. Every grain follows the pitch curve;
// align it to the previous grain near the desired score time to limit drift.
export function shift(channels: Float32Array[], sr: number, pitch: (time: number) => number, mix = 1) {
  const sources = channels.map((c) => c.slice());
  const hop = Math.round(0.036 * sr),
    radius = Math.round(0.014 * sr);
  const stride = Math.max(1, Math.floor(sr / 6000));
  const offsets = new Float64Array(2 * hop);
  function read(input: Float32Array, pos: number) {
    if (pos < 0 || pos >= input.length) return 0;
    const k = Math.floor(pos);
    return input[k] + ((input[k + 1] ?? 0) - input[k]) * (pos - k);
  }
  for (let start = 0; start < channels[0].length; start += hop) {
    for (let i = 1; i < offsets.length; i++)
      offsets[i] = offsets[i - 1] + 2 ** (pitch((start + i - 1) / sr) / 12);
    let aligned = start;
    if (start) {
      // Use the louder channel for alignment and preserve stereo phase.
      const power = channels.map((c) => {
        let sum = 0;
        for (let i = 0; i < hop && start + i < c.length; i += stride) sum += c[start + i] ** 2;
        return sum;
      });
      const ref = power.indexOf(Math.max(...power));
      if (power[ref] > 1e-10) {
        const score = (delta: number) => {
          let dot = 0,
            energy = 0;
          for (let i = 0; i < hop && start + i < channels[ref].length; i += stride * 2) {
            const a = channels[ref][start + i],
              b = read(sources[ref], start + delta + offsets[i]);
            dot += a * b;
            energy += a * a + b * b;
          }
          return (2 * dot) / (energy + 1e-12) - (0.015 * Math.abs(delta)) / radius;
        };
        let best = score(0);
        const consider = (delta: number) => {
          const s = score(delta);
          if (s > best) {
            best = s;
            aligned = start + delta;
          }
        };
        for (let d = -radius; d <= radius; d += stride) consider(d);
        const center = aligned - start;
        for (let d = center - stride + 1; d < center + stride; d++) consider(d);
      }
    }
    for (let i = 0; i < 2 * hop && start + i < channels[0].length; i++) {
      const weight = start && i < hop ? 0.5 - 0.5 * Math.cos((Math.PI * i) / hop) : 1;
      for (let c = 0; c < channels.length; c++) {
        const data = channels[c],
          value = read(sources[c], aligned + offsets[i]);
        data[start + i] += weight * (value - data[start + i]);
      }
    }
  }
  if (mix !== 1)
    channels.forEach((data, c) => {
      for (let i = 0; i < data.length; i++) data[i] = sources[c][i] + mix * (data[i] - sources[c][i]);
    });
}

export function processChain(audio: StereoBuffer, sr: number, effects: Effect[]) {
  if (!Array.isArray(effects)) throw new Error('Expected an effects array');
  for (const fx of effects) {
    const mix = bounded(fx.mix ?? 1, 0, 1, 'mix');
    if (fx.type === 'pitch') {
      const semis = bounded(fx.semitones, -24, 24, 'semitones');
      if (semis && mix) shift([audio.left, audio.right], sr, () => semis, mix);
      continue;
    }
    if (fx.type === 'compressor') {
      const threshold = 10 ** (bounded(fx.thresholdDb, -96, 0, 'thresholdDb') / 20);
      const power = 1 / bounded(fx.ratio, 1, 100, 'ratio') - 1;
      const attack = Math.exp(-1 / (sr * 0.004)),
        release = Math.exp(-1 / (sr * 0.09));
      let env = 0;
      for (let i = 0; i < audio.left.length; i++) {
        const sample = Math.max(Math.abs(audio.left[i]), Math.abs(audio.right[i]));
        env = sample + (env - sample) * (sample > env ? attack : release);
        const gain = 1 + mix * (Math.max(1, env / threshold) ** power - 1);
        audio.left[i] *= gain;
        audio.right[i] *= gain;
      }
      continue;
    }
    for (const data of [audio.left, audio.right]) {
      let apply: (x: number) => number;
      switch (fx.type) {
        case 'drive': {
          const drive = bounded(fx.amount, 0, 40, 'amount');
          apply = (x) => (drive ? Math.tanh(x * drive) / Math.tanh(drive) : x);
          break;
        }
        case 'eq': {
          const eq = new Biquad(
            sr,
            'peak',
            bounded(fx.hz, 10, 24000, 'hz'),
            bounded(fx.q ?? 1, 0.1, 30, 'q'),
            bounded(fx.db, -36, 36, 'db'),
          );
          apply = (x) => eq.process(x);
          break;
        }
        case 'cabinet': {
          const hp = new Biquad(sr, 'highpass', 58);
          const lp = new Biquad(sr, 'lowpass', bounded(fx.hz, 80, 20000, 'hz'));
          const body = new Biquad(sr, 'peak', 155, 0.85, 3);
          apply = (x) => lp.process(body.process(hp.process(x)));
          break;
        }
        default:
          throw new Error('Unknown track effect');
      }
      for (let i = 0; i < data.length; i++) data[i] += mix * (apply(data[i]) - data[i]);
    }
  }
}
