import { describe, expect, it } from 'vitest';
import { renderComposition } from '@instrum-music/core';
import '@instrum-music/instruments';
import { arrange, styles, moods } from '../src/compose';

describe('song generation', () => {
  it.each(Object.keys(styles))('renders %s with a complete band and a cadence', { timeout: 30000 }, (style) => {
    const { score, plan } = arrange({ style, bars: 4 });
    expect(plan.form.at(-1)).toBe('ending');
    for (const track of score.tracks) {
      expect(track.events.length).toBeGreaterThan(0);
      for (const event of track.events) {
        expect(Number.isFinite(event.note)).toBe(true);
        expect(event.at! + event.duration!).toBeLessThanOrEqual(16.001);
      }
    }
    const audio = renderComposition(score, { sampleRate: 16000, normalize: false });
    expect(audio.peak).toBeGreaterThan(0.001);
  });
  it('is repeatable, respects instrument choices and gives moods distinct scores', () => {
    const brief = { instruments: 'piano, bass, drums', seed: 'dusk', seconds: 30, bpm: 96 };
    const a = arrange(brief);
    expect(a.plan.bars).toBe(12);
    expect(a.score.tracks.map((t) => t.instrument)).toEqual(['piano-grand', 'bass-electric', 'drum-kit']);
    expect(arrange(brief)).toEqual(a);
    expect(arrange({ ...brief, seed: 'dawn' }).score.tracks).not.toEqual(a.score.tracks);
    const variants = moods.map((mood) => JSON.stringify(arrange({ ...brief, mood }).score.tracks));
    expect(new Set(variants).size).toBe(moods.length);
  });
  it('uses playable drum articulations with a custom kit', () => {
    const { score } = arrange({ style: 'jazz', instruments: '808', bars: 4 });
    expect(score.tracks[0].events.some(e=>e.articulation==='ride')).toBe(false);
  });
  it('rejects invalid requests before rendering', () => {
    expect(() => arrange({ style: 'constructor' })).toThrow(/style/);
    expect(() => arrange({ instruments: 'piano,unknown' })).toThrow(/Unknown instrument/);
    expect(() => arrange({ bars: 5, seconds: 30 })).toThrow(/either/);
    expect(() => arrange({ bars: 0 })).toThrow(/Bars/);
  });
});
