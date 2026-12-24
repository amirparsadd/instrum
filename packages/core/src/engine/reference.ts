import { Biquad } from '../dsp/filters';

/** Decode uncompressed little-endian PCM or IEEE float WAV to mono. */
export function decodeReference(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const id = (p: number) => String.fromCharCode(...bytes.subarray(p, p + 4));
  if (id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('Expected RIFF WAV');
  let fmt = 0,
    start = 0,
    size = 0;
  for (let i = 12; i + 8 <= bytes.length; ) {
    const n = u32(i + 4);
    if (i + 8 + n > bytes.length) throw new Error('Truncated WAV chunk');
    if (id(i) === 'fmt ' && n >= 16) fmt = i + 8;
    if (id(i) === 'data') {
      start = i + 8;
      size = n;
    }
    i += 8 + n + (n % 2);
  }
  if (!fmt || !size) throw new Error('Missing WAV format or audio');
  const channels = u16(fmt + 2),
    sampleRate = u32(fmt + 4),
    width = u16(fmt + 14) / 8;
  const float = u16(fmt) === 3;
  if (
    !(float ? width === 4 : u16(fmt) === 1 && [2, 3, 4].includes(width)) ||
    ![1, 2].includes(channels) ||
    size % (width * channels) ||
    sampleRate < 8000 ||
    sampleRate > 192000
  )
    throw new Error('Expected mono/stereo PCM16/24/32 or float32 WAV at 8–192 kHz');
  const samples = new Float32Array(size / (channels * width));
  for (let i = 0, p = start; i < samples.length; i++) {
    for (let c = 0; c < channels; c++, p += width) {
      const x = float
        ? view.getFloat32(p, true)
        : width === 2
          ? view.getInt16(p, true) / 32768
          : width === 3
            ? ((u16(p) << 8) | (bytes[p + 2] << 24)) / 2147483648
            : view.getInt32(p, true) / 2147483648;
      if (!Number.isFinite(x)) throw new Error('Invalid WAV sample');
      samples[i] += x / channels;
    }
  }
  return { samples, sampleRate };
}

// YIN cumulative mean normalized difference. Reject unvoiced frames.
function fundamental(x: Float32Array, offset: number, sr: number) {
  const max = Math.floor(sr / 40),
    d = new Float64Array(max + 1);
  let sum = 0;
  for (let k = 1; k <= max; k++) {
    let diff = 0;
    for (let i = offset; i < offset + max; i++) diff += (x[i] - x[i + k]) ** 2;
    sum += diff;
    d[k] = sum ? (diff * k) / sum : 1;
    const j = k - 1;
    if (j >= sr / 1200 && d[j] < 0.18 && d[j] <= d[k] && d[j] < d[j - 1]) {
      const delta = (0.5 * (d[j - 1] - d[k])) / (d[j - 1] + d[k] - 2 * d[j]);
      return sr / (j + delta);
    }
  }
  return null;
}

export function analyzeReference(samples: Float32Array, sampleRate: number) {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000)
    throw new Error('Invalid sample rate');
  const step = Math.max(1, Math.floor(sampleRate / 8000)),
    sr = sampleRate / step;
  const filters = [new Biquad(sampleRate, 'lowpass', 3000), new Biquad(sampleRate, 'lowpass', 3000)];
  const x = new Float32Array(Math.ceil(samples.length / step));
  for (let i = 0; i < samples.length; i++) {
    const v = filters[1].process(filters[0].process(samples[i]));
    if (i % step === 0) x[i / step] = v;
  }
  const low = new Biquad(sampleRate, 'lowpass', 200),
    high = new Biquad(sampleRate, 'highpass', 2000);
  const frames = [],
    hop = Math.round(sampleRate * 0.02);
  let prev = 0,
    last = -1,
    previousPitch: number | null = null;
  for (let i = 0; i < samples.length; i += hop) {
    const n = Math.min(hop, samples.length - i);
    let power = 0,
      bass = 0,
      treble = 0;
    for (let j = i; j < i + n; j++) {
      power += samples[j] ** 2;
      bass += low.process(samples[j]) ** 2;
      treble += high.process(samples[j]) ** 2;
    }
    const rms = Math.sqrt(power / n),
      time = i / sampleRate;
    const offset = Math.floor(i / step);
    const hz =
      rms > 0.001 && offset + 2 * Math.floor(sr / 40) <= x.length ? fundamental(x, offset, sr) : null;
    const onset =
      rms > 0.005 &&
      time - last > 0.075 &&
      (rms > prev * 1.9 || !!(hz && previousPitch && Math.abs(12 * Math.log2(hz / previousPitch)) > 0.8));
    if (onset) last = time;
    frames.push({ time, hz, rms, lowRms: Math.sqrt(bass / n), highRms: Math.sqrt(treble / n), onset });
    prev = rms;
    previousPitch = hz;
  }
  return { sampleRate, duration: samples.length / sampleRate, frames };
}
