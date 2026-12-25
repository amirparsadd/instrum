import { describe, expect, it } from 'vitest';
import { getInstrument, renderComposition, renderNote } from '@instrum-music/core';
import '../src/index';

describe('renderNote', () => {
  it('renders one stereo note deterministically and trims trailing silence', () => {
    const a = renderNote({ instrument: 'piano-grand', note: 'C4', gate: 0.25, velocity: 0.8, sampleRate: 16000 });
    const b = renderNote({ instrument: 'piano-grand', note: 60, gate: 0.25, velocity: 0.8, sampleRate: 16000 });
    expect(a.left).toEqual(b.left);
    expect(a.right).toEqual(b.right);
    expect(a.sampleRate).toBe(16000);
    expect(a.channels).toBe(2);
    expect(a.left.length).toBe(a.right.length);
    // Held for 0.25 s plus the piano tail, but shorter than gate + full tail.
    expect(a.duration).toBeGreaterThan(0.3);
    expect(a.duration).toBeLessThan(0.25 + (getInstrument('piano-grand').tail ?? 1.5));
    expect(a.peak).toBeGreaterThan(0.01);
    expect(a.peak).toBeLessThan(10);
    expect(Math.abs(a.left.at(-1)!)).toBeLessThan(1e-5);
  });

  it('keeps the held portion identical across gates so a note can be re-rendered at note-off', () => {
    const held = renderNote({ instrument: 'synth-lead', note: 60, gate: 0.5, sampleRate: 16000, seed: 7 });
    const long = renderNote({ instrument: 'synth-lead', note: 60, gate: 2, sampleRate: 16000, seed: 7 });
    const short = renderNote({ instrument: 'synth-lead', note: 60, gate: 1, sampleRate: 16000, seed: 7 });
    const half = Math.round(0.5 * 16000);
    expect(held.duration).toBeLessThan(1.5);
    expect(short.left.length).toBeGreaterThan(half);
    expect(long.left.length).toBeGreaterThan(short.left.length);
    for (const [from, to] of [
      [0, half],
      [half, half + 4000],
    ] as const) {
      for (let i = from; i < to; i++) {
        expect(short.left[i]).toBe(long.left[i]);
        expect(short.right[i]).toBe(long.right[i]);
      }
    }
  });

  it('applies gain, pan and instrument trim, and honours articulation and params', () => {
    const base = renderNote({ instrument: 'rhodes', note: 57, gate: 0.4, sampleRate: 16000 });
    const louder = renderNote({ instrument: 'rhodes', note: 57, gate: 0.4, sampleRate: 16000, gain: 2 });
    expect(louder.peak).toBeCloseTo(base.peak * 2, 4);

    const left = renderNote({ instrument: 'rhodes', note: 57, gate: 0.4, sampleRate: 16000, pan: -1 });
    const right = renderNote({ instrument: 'rhodes', note: 57, gate: 0.4, sampleRate: 16000, pan: 1 });
    expect(left.peak).toBeGreaterThan(0);
    expect(right.peak).toBeGreaterThan(0);
    // Same samples until the end-of-voice fade-out (buffers are trimmed differently per pan).
    const leftKeep = Math.min(left.left.length, base.left.length) - 128;
    const rightKeep = Math.min(right.right.length, base.right.length) - 128;
    expect(left.left.subarray(0, leftKeep)).toEqual(base.left.subarray(0, leftKeep));
    expect(right.right.subarray(0, rightKeep)).toEqual(base.right.subarray(0, rightKeep));
    expect(left.right.every((v) => Math.abs(v) < 1e-9)).toBe(true);
    expect(right.left.every((v) => Math.abs(v) < 1e-9)).toBe(true);

    const muted = renderNote({ instrument: 'guitar-electric', note: 52, gate: 0.3, sampleRate: 16000, articulation: 'muted' });
    const clean = renderNote({ instrument: 'guitar-electric', note: 52, gate: 0.3, sampleRate: 16000, articulation: 'clean' });
    expect(muted.peak).not.toBeCloseTo(clean.peak, 3);

    const dark = renderNote({ instrument: 'piano-grand', note: 60, gate: 0.3, sampleRate: 16000, params: { brightness: 0.05 } });
    const bright = renderNote({ instrument: 'piano-grand', note: 60, gate: 0.3, sampleRate: 16000, params: { brightness: 1 } });
    expect(bright.peak).not.toBeCloseTo(dark.peak, 3);

    const bent = renderNote({ instrument: 'synth-lead', note: 60, gate: 0.3, sampleRate: 16000, bend: 7 });
    const plain = renderNote({ instrument: 'synth-lead', note: 60, gate: 0.3, sampleRate: 16000 });
    expect(bent.left).not.toEqual(plain.left);
  });

  it('matches the same note rendered inside a composition before normalization and mixing', () => {
    const note = renderNote({ instrument: 'marimba', note: 72, gate: 0.2, velocity: 0.9, sampleRate: 16000, seed: 3 });
    const score = renderComposition(
      {
        tracks: [
          {
            instrument: 'marimba',
            events: [{ note: 72, time: 0, durationSec: 0.2, velocity: 0.9 }],
          },
        ],
      },
      { sampleRate: 16000, normalize: false, environment: null, tail: 0, seed: 3 },
    );
    expect(score.left.length).toBeGreaterThan(100);
    // The composition trims and fades differently, but the onset must match exactly.
    for (let i = 0; i < 200; i++) expect(score.left[i]).toBe(note.left[i]);
  });

  it('rejects bad requests with descriptive errors', () => {
    expect(() => renderNote({ instrument: 'nope', note: 60, gate: 1 })).toThrow(/Unknown instrument/);
    expect(() => renderNote({ instrument: 'piano-grand', note: 60, gate: 1, articulation: 'wobble' })).toThrow(/wobble/);
    expect(() => renderNote({ instrument: 'piano-grand', note: 60, gate: Number.NaN })).toThrow(/gate/);
    expect(() => renderNote({ instrument: 'piano-grand', note: 60, gate: 1, sampleRate: 100 })).toThrow(/sampleRate/);
    expect(() => renderNote({ instrument: 'piano-grand', note: 'H9', gate: 1 })).toThrow();
  });
});
