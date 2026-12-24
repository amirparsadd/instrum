import { expect, it, vi } from 'vitest';
import { auditionKey, type PlaybackHandle } from './audio';
import { getInstrument } from './instrum';
import { buildKeyboardNote } from './patterns';

it('keeps strength, room, gate and drum selection on the audition path', () => {
  const score = buildKeyboardNote(getInstrument('cello'), {}, 'auto', 60, 0.4, false);
  expect(score.environment).toBe('dry');
  expect(score.tracks[0].events[0]).toMatchObject({ velocity: 0.4, durationSec: 4 });
  const kit = getInstrument('drum-kit');
  const hits = [60, 61].map((n) => buildKeyboardNote(kit, {}, 'auto', n).tracks[0].events[0].articulation);
  expect(hits).toEqual(['kick', 'snare']);
});

it('bounds concurrent work, drops canceled keys and releases a key lifted during rendering', () => {
  const stop = vi.fn();
  const workers: FakeWorker[] = [];
  class FakeWorker {
    onmessage!: (event: unknown) => void;
    postMessage = vi.fn();
    constructor() {
      workers.push(this);
    }
  }
  class Context {
    currentTime = 0;
    createBuffer() {
      return { getChannelData: () => new Float32Array(2) };
    }
    createBufferSource() {
      return { start: vi.fn(), stop, connect: vi.fn(), disconnect: vi.fn() };
    }
    createGain() {
      return { gain: { setTargetAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() };
    }
  }
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('window', { AudioContext: Context });
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const voices = new Set<PlaybackHandle>();
    const press = () => auditionKey(buildKeyboardNote(getInstrument('cello'), {}, 'auto', 60), voices, vi.fn());
    const release = press();
    press();
    press();
    press();
    expect(workers).toHaveLength(3);
    [...voices][3].stop();
    release();
    workers[0].onmessage({ data: { audio: { left: [0], right: [0], sampleRate: 32000, duration: 1 } } });
    expect(stop).toHaveBeenCalledOnce();
    expect(workers[0].postMessage).toHaveBeenCalledOnce();
    for (const voice of voices) voice.stop();
    expect(voices.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});
