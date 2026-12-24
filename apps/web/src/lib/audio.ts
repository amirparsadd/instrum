import type { Composition, RenderedAudio } from './instrum';

let audioCtx: AudioContext | null = null;

function getContext(): AudioContext {
  if (!audioCtx) {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio is not supported in this browser.');
    audioCtx = new Ctor();
  }
  return audioCtx;
}

export interface PlaybackHandle {
  stop(): void;
  release?(): void;
  readonly ended: boolean;
}

/**
 * Play a rendered stereo buffer through Web Audio. Calls onProgress with a
 * 0..1 fraction on each animation frame and onEnded when playback finishes
 * naturally (not when stop() is called).
 */
export function playAudio(
  audio: RenderedAudio,
  onProgress?: (fraction: number) => void,
  onEnded?: () => void,
  audition = false,
): PlaybackHandle {
  const ctx = getContext();
  if (ctx.state === 'suspended') void ctx.resume();

  const buffer = ctx.createBuffer(2, audio.left.length, audio.sampleRate);
  buffer.getChannelData(0).set(audio.left);
  buffer.getChannelData(1).set(audio.right);

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = audition ? 0.55 : 0.92;
  source.connect(gain);
  gain.connect(ctx.destination);

  const startAt = ctx.currentTime + 0.02;
  let stopped = false;
  let raf = 0;
  let finished = false;

  const cleanup = (): void => {
    cancelAnimationFrame(raf);
    source.onended = null;
    try {
      source.disconnect();
      gain.disconnect();
    } catch {
      // already disconnected
    }
  };

  const tick = (): void => {
    if (stopped) return;
    const elapsed = ctx.currentTime - startAt;
    const fraction = Math.min(1, Math.max(0, elapsed / audio.duration));
    onProgress?.(fraction);
    if (fraction < 1) raf = requestAnimationFrame(tick);
  };

  source.onended = (): void => {
    if (stopped || finished) return;
    finished = true;
    cleanup();
    onProgress?.(1);
    onEnded?.();
  };

  source.start(startAt);
  raf = requestAnimationFrame(tick);

  return {
    release() {
      if (stopped || finished) return;
      const at = Math.max(startAt + 0.12, ctx.currentTime);
      gain.gain.setTargetAtTime(0, at, 0.085);
      source.stop(at + 0.65);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cleanup();
      try {
        source.stop();
      } catch {
        // already stopped
      }
    },
    get ended() {
      return finished;
    },
  };
}

/** Await two animation frames so a "rendering…" state can paint before heavy sync work. */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

/** Render audio as quickly as possible without blocking audio input handling. */
export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0:00';
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Keep offline synthesis off the UI thread. A key can be released before its buffer arrives.
let serial = 0;
const pending = new Map<number, (audio?: RenderedAudio, error?: string) => void>();
const queue = new Map<number, Composition>();
const idle: Worker[] = [];
let workers = 0;

// Render simultaneous attacks concurrently, dropping queued notes when the player switches instruments.
function dispatch() {
  const next = queue.entries().next().value;
  if (!next || (!idle.length && workers >= 3)) return;
  const [id, score] = next;
  queue.delete(id);
  let worker = idle.pop();
  if (!worker) {
    try {
      worker = new Worker(new URL('./audition.worker.ts', import.meta.url), { type: 'module' });
      workers++;
    } catch (e) {
      pending.get(id)?.(undefined, String(e));
      return;
    }
  }
  const current = worker;
  current.onmessage = ({ data }) => {
    idle.push(current);
    pending.get(id)?.(data.audio, data.error);
    dispatch();
  };
  current.onerror = (e) => {
    current.terminate();
    workers--;
    pending.get(id)?.(undefined, e.message);
    dispatch();
  };
  current.postMessage({ id, score });
}

export function auditionKey(
  score: Composition,
  voices: Set<PlaybackHandle>,
  onChange: (active: boolean, error?: string) => void,
) {
  const ctx = getContext();
  if (ctx.state === 'suspended') void ctx.resume();
  if (voices.size >= 10) voices.values().next().value?.stop();
  const id = ++serial;
  let playing: PlaybackHandle | undefined;
  let released = false;
  function finish(error?: string) {
    pending.delete(id);
    voices.delete(handle);
    onChange(voices.size > 0, error);
  }
  const handle: PlaybackHandle = {
    stop() {
      playing?.stop();
      queue.delete(id);
      pending.delete(id);
      voices.delete(handle);
    },
    get ended() {
      return !voices.has(handle);
    },
  };
  voices.add(handle);
  pending.set(id, (audio, error) => {
    pending.delete(id);
    if (!audio) return finish(error);
    try {
      playing = playAudio(audio, undefined, () => finish(), true);
      if (released) playing.release?.();
    } catch (e) {
      finish(String(e));
    }
  });
  queue.set(id, score);
  onChange(true);
  dispatch();
  const oneShot = ['drum-kit', 'drum-808'].includes(score.tracks[0].instrument ?? '');
  return () => {
    if (oneShot) return;
    released = true;
    playing?.release?.();
  };
}
