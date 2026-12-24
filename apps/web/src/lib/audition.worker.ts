import { renderComposition, type Composition } from './instrum';

self.onmessage = ({ data }: MessageEvent<{ id: number; score: Composition }>) => {
  const { id, score } = data;
  try {
    const { left, right, sampleRate, duration } = renderComposition(score, {
      sampleRate: 32000,
      normalize: false,
      tail: 0.05,
      seed: id,
    });
    self.postMessage(
      { id, audio: { left, right, sampleRate, duration } },
      { transfer: [left.buffer, right.buffer] },
    );
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
