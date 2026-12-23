import type { RenderedAudio } from './instrum';

let audioCtx: AudioContext | null = null;

function getContext(): AudioContext {
  if (!audioCtx) {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error('Web Audio is not supported in this browser.');
    audioCtx = new Ctor();
  }
  return audioCtx;
}

export interface PlaybackHandle {
  stop(): void;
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
): PlaybackHandle {
  const ctx = getContext();
  if (ctx.state === 'suspended') void ctx.resume();

  const buffer = ctx.createBuffer(2, audio.left.length, audio.sampleRate);
  buffer.getChannelData(0).set(audio.left);
  buffer.getChannelData(1).set(audio.right);

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  gain.gain.value = 0.92;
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
