import { expect, it } from 'vitest';
import { renderComposition, renderNote } from '@instrum-music/core';
import '../src/index';

const base = {
  instrument: 'guitar-electric', note: 57, sampleRate: 24000, velocity: 0.8, seed: 19,
};

it('keeps both takes identical before the player releases the string', () => {
  const params = { width: 1, fret: 12, bendTo: 4, vibrato: 60 };
  const short = renderNote({ ...base, gate: 0.3, params });
  const held = renderNote({ ...base, gate: 1, params });
  for (const channel of ['left', 'right'] as const) {
    expect(short[channel].slice(0, 7100)).toEqual(held[channel].slice(0, 7100));
    expect(held[channel].every(Number.isFinite)).toBe(true);
  }
});

it('bends the sustained fundamental while keeping the attack in tune', () => {
  const { left } = renderNote({ ...base, gate: 1, params: { width: 0, bendTo: 2, vibrato: 0 } });
  function power(start: number, hz: number) {
    let re = 0, im = 0;
    for (let i = start; i < start + 2160; i++) {
      const phase = i * 2 * Math.PI * hz / base.sampleRate;
      re += left[i]! * Math.cos(phase);
      im += left[i]! * Math.sin(phase);
    }
    return re * re + im * im;
  }
  expect(power(0, 220)).toBeGreaterThan(5 * power(0, 247));
  expect(power(12000, 247)).toBeGreaterThan(20 * power(12000, 220));
});

it('preserves pick dynamics through the driven amp at low gain', () => {
  const { left } = renderNote({
    ...base, note: 73, gate: 0.35, articulation: 'drive',
    params: { width: 0, drive: 0.17, pickup: 0.33, fret: 15, pickPosition: 0.76 },
  });
  const energy = (start: number) =>
    left.slice(start, start + 480).reduce((sum, x) => sum + x * x, 0);
  expect(energy(0)).toBeGreaterThan(1.7 * energy(2400));
});

it('keeps the standard voicing as default and gives hot leads more sustain', () => {
  function sustain(voicing?: string) {
    const { left } = renderNote({
      ...base, note: 61, gate: 0.5, articulation: 'drive',
      params: { width: 0, drive: 0.17, pickup: 0.16, fret: 12, ...(voicing ? { voicing } : {}) },
    });
    return left.slice(4800, 9600).reduce((sum, x) => sum + x * x, 0);
  }
  expect(sustain()).toBe(sustain('standard'));
  expect(sustain('hot')).toBeGreaterThan(sustain() * 1.5);
});

function gap(notes: number[], electricalNoise: number, mains = '50', gain = 1) {
  const events = [...notes.map(note => ({ note, time: 0, durationSec: 0.1 })),
    { note: 57, time: 1.4, durationSec: 0.2 }];
  const audio = renderComposition({ tracks: [{
    instrument: base.instrument, gain, pan: -1, articulation: 'drive',
    params: { electricalNoise, mains, pickup: 1, width: 0 }, events,
  }] }, { sampleRate: 16000, seed: 33, normalize: false, environment: null });
  expect(audio.right.every(x => x === 0)).toBe(true);
  return audio.left.slice(11200, 20800);
}

it('runs one deterministic circuit through rests, independent of chord size', () => {
  const single = gap([57], 1);
  expect(single.some(x => Math.abs(x) > 0.001)).toBe(true);
  expect(gap([57, 61, 64], 1)).toEqual(single);
  expect(gap([57], 0).every(x => x === 0)).toBe(true);
  expect(gap([57], 1, '50', 0).every(x => x === 0)).toBe(true);
});

it.each(['50', '60'])('places magnetic hum at %s Hz', mains => {
  const audio = gap([57], 1, mains);
  function power(hz: number) {
    let x = 0, y = 0;
    for (let i = 0; i < audio.length; i++) {
      const phase = i * 2 * Math.PI * hz / 16000;
      x += audio[i]! * Math.sin(phase);
      y += audio[i]! * Math.cos(phase);
    }
    return x * x + y * y;
  }
  expect(power(Number(mains))).toBeGreaterThan(30 * power(110 - Number(mains)));
});

it('only excites fret chatter when excursion exceeds the clearance', () => {
  const play = (velocity: number, fretBuzz: number) => renderNote({
    ...base, gate: 0.3, velocity, params: { fretBuzz, electricalNoise: 0, width: 0 },
  }).left.slice(0, 1000);
  expect(play(0.2, 1)).toEqual(play(0.2, 0));
  expect(play(0.95, 1)).not.toEqual(play(0.95, 0));
});
