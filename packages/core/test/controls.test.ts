import { it, expect } from 'vitest';
import { analyzeReference, decodeReference, encodeWav, processChain, curve, type Effect } from '../src/index';

const sr = 16000;
function tone() {
  const left = Float32Array.from({ length: sr }, (_, i) =>
    i < 1600 ? 0 : 0.55 * Math.sin((2 * Math.PI * 165 * i) / sr),
  );
  return { left, right: left.slice(), sampleRate: sr };
}
it('holds endpoints, interpolates, rewinds and rejects malformed curves', () => {
  const f = curve([
    [0.1, 2],
    [0.5, 4],
  ]);
  expect([f(0), f(0.3), f(1), f(0.1)]).toEqual([2, 3, 4, 2]);
  expect(() =>
    curve([
      [0, 1],
      [0, 2],
    ]),
  ).toThrow();
  expect(() => curve([[0, NaN]])).toThrow();
});
it.each([16, 24, 32] as const)('measures %i bit WAV pitch, onset, RMS and spectral balance', (bitDepth) => {
  const { samples, sampleRate } = decodeReference(encodeWav(tone(), { bitDepth }));
  const { frames } = analyzeReference(samples, sampleRate);
  expect(frames[0].hz).toBeNull();
  expect(frames[5].onset).toBe(true);
  expect(frames[10].hz).toBeCloseTo(165, 0);
  expect(frames[10].rms).toBeCloseTo(0.39, 1);
  expect(frames[10].lowRms).toBeGreaterThan(frames[10].highRms);
});
it('rejects truncated audio and invalid effects', () => {
  expect(() => decodeReference(encodeWav(tone()).slice(0, 55))).toThrow();
  expect(() => processChain(tone(), sr, [{ type: 'compressor', ratio: 0, thresholdDb: -3 }])).toThrow();
});
it('shifts down an octave and preserves duration', () => {
  const audio = tone();
  processChain(audio, sr, [{ type: 'pitch', semitones: -12 }]);
  expect(audio.left.length).toBe(sr);
  const f = analyzeReference(audio.left, sr).frames[25];
  expect(Math.abs((f.hz ?? 0) - 82.5)).toBeLessThan(2);
});
it('respects bypass and stage order', () => {
  const a = tone(),
    b = tone(),
    fx: Effect[] = [
      { type: 'drive', amount: 3 },
      { type: 'eq', hz: 165, db: -12 },
      { type: 'compressor', thresholdDb: -10, ratio: 4 },
      { type: 'cabinet', hz: 900 },
    ];
  processChain(
    a,
    sr,
    fx.map((e) => ({ ...e, mix: 0 })),
  );
  expect(a.left).toEqual(b.left);
  processChain(a, sr, fx);
  processChain(b, sr, fx.reverse());
  expect(a.left[4999]).not.toBeCloseTo(b.left[4999], 4);
});
it.each([110, 196, 220, 330, 440])('stays in tune on a %i Hz input', (hz) => {
  const audio = tone();
  for (let i = 0; i < sr; i++) audio.left[i] = audio.right[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / sr);
  processChain(audio, sr, [{ type: 'pitch', semitones: -12 }]);
  const frames = analyzeReference(audio.left, sr).frames;
  expect(Math.abs((frames[20].hz ?? 0) - hz / 2)).toBeLessThan(0.5);
});
