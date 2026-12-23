import { useEffect, useRef } from 'react';
import type { RenderedAudio } from '../lib/instrum';

function hash(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Deterministic decorative waveform for the idle state. */
function idleEnvelope(x: number): number {
  const bell = 0.22 + 0.62 * Math.exp(-Math.pow((x - 0.42) * 2.1, 2)) + 0.25 * Math.exp(-Math.pow((x - 0.78) * 4, 2));
  const wobble = 0.35 + 0.65 * Math.abs(Math.sin(x * 31 + Math.sin(x * 11) * 1.7));
  return Math.min(1, bell * wobble * (0.7 + 0.3 * hash(Math.floor(x * 90))));
}

function paintWaveform(
  canvas: HTMLCanvasElement,
  audio: RenderedAudio | null,
  color: string,
  idleColor: string,
): void {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;
  const targetW = Math.round(width * dpr);
  const targetH = Math.round(height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const mid = height / 2;
  const maxAmp = height * 0.44;
  const step = 3;
  const barW = 2;
  const columns = Math.max(1, Math.floor(width / step));

  if (!audio) {
    ctx.fillStyle = idleColor;
    for (let c = 0; c < columns; c++) {
      const x = (c + 0.5) / columns;
      const env = idleEnvelope(x);
      const h = Math.max(1, env * maxAmp);
      ctx.fillRect(c * step, mid - h, barW, h * 2);
    }
    return;
  }

  const n = Math.min(audio.left.length, audio.right.length);
  const peak = Math.max(audio.peak, 1e-6);
  const left = audio.left;
  const right = audio.right;
  ctx.fillStyle = color;
  for (let c = 0; c < columns; c++) {
    const from = Math.floor((c / columns) * n);
    const to = Math.max(from + 1, Math.floor(((c + 1) / columns) * n));
    let localPeak = 0;
    // Sample-sparse max is plenty for a display waveform and keeps this fast.
    const stride = Math.max(1, Math.floor((to - from) / 48));
    for (let i = from; i < to; i += stride) {
      const l = Math.abs(left[i]!);
      const r = Math.abs(right[i]!);
      if (l > localPeak) localPeak = l;
      if (r > localPeak) localPeak = r;
    }
    const env = Math.min(1, localPeak / peak);
    const h = Math.max(0.8, Math.sqrt(env) * maxAmp);
    ctx.fillRect(c * step, mid - h, barW, h * 2);
  }
}

/**
 * Canvas waveform with a progress overlay. Progress is driven by rAF reading
 * `getProgress()` directly into DOM refs, so playback never re-renders the
 * whole Studio tree on every frame.
 */
export function Waveform({
  audio,
  playing,
  stale,
  getProgress,
  accent = 'var(--accent)',
}: {
  audio: RenderedAudio | null;
  playing: boolean;
  stale: boolean;
  getProgress: () => number;
  accent?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);

  const draw = (): void => {
    const base = baseRef.current;
    const overlay = overlayRef.current;
    if (!base || !overlay) return;
    const fresh = Boolean(audio) && !stale;
    paintWaveform(base, audio, fresh ? 'color-mix(in srgb, var(--accent) 30%, transparent)' : 'rgba(238,234,224,0.16)', 'rgba(212,255,79,0.2)');
    paintWaveform(overlay, fresh ? audio : null, accent, 'transparent');
    if (clipRef.current) clipRef.current.style.clipPath = 'inset(0 100% 0 0)';
    if (headRef.current) headRef.current.style.opacity = '0';
  };

  useEffect(() => {
    draw();
    const wrap = wrapRef.current;
    if (!wrap) return;
    const observer = new ResizeObserver(() => draw());
    observer.observe(wrap);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio, stale]);

  useEffect(() => {
    if (!playing) {
      if (clipRef.current) clipRef.current.style.clipPath = 'inset(0 100% 0 0)';
      if (headRef.current) headRef.current.style.opacity = '0';
      return;
    }
    let raf = 0;
    const tick = (): void => {
      const p = Math.min(1, Math.max(0, getProgress()));
      if (clipRef.current) clipRef.current.style.clipPath = `inset(0 ${(1 - p) * 100}% 0 0)`;
      if (headRef.current) {
        headRef.current.style.left = `${p * 100}%`;
        headRef.current.style.opacity = p > 0.001 && p < 0.999 ? '1' : '0';
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, getProgress]);

  return (
    <div className={`wave-wrap ${stale ? 'is-stale' : ''} ${playing ? 'is-playing' : ''}`} ref={wrapRef}>
      <canvas ref={baseRef} className="wave-canvas" />
      <div ref={clipRef} className="wave-clip">
        <canvas ref={overlayRef} className="wave-canvas" />
      </div>
      <div ref={headRef} className="wave-playhead" />
    </div>
  );
}
