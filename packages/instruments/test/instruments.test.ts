import { describe, expect, it } from 'vitest';
import {
  INSTRUMENT_FAMILIES,
  analyzeAudio,
  hasInstrument,
  listInstruments,
  renderComposition,
} from '@instrum-music/core';
import { instruments } from '../src/index';

const SR = 24000;

describe('instrument library', () => {
  const registered = listInstruments();

  it('registers every exported instrument', () => {
    expect(registered.length).toBe(instruments.length);
    expect(registered.length).toBeGreaterThanOrEqual(70);
    for (const inst of instruments) expect(hasInstrument(inst.id)).toBe(true);
  });

  it('has unique ids and covers every family', () => {
    const ids = instruments.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const families = new Set(instruments.map((i) => i.family));
    for (const family of INSTRUMENT_FAMILIES) expect(families.has(family)).toBe(true);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it('meets the metadata quality bar', () => {
    for (const inst of instruments) {
      expect(inst.name.length, `${inst.id}: name`).toBeGreaterThan(2);
      expect(inst.description.length, `${inst.id}: description`).toBeGreaterThanOrEqual(60);
      expect((inst.tags?.length ?? 0), `${inst.id}: tags`).toBeGreaterThanOrEqual(3);
      for (const tag of inst.tags ?? []) expect(tag, `${inst.id}: tag "${tag}"`).toBe(tag.toLowerCase());

      expect(inst.params?.length ?? 0, `${inst.id}: variables`).toBeGreaterThanOrEqual(4);
      const paramKeys = new Set<string>();
      for (const spec of inst.params ?? []) {
        expect(paramKeys.has(spec.key), `${inst.id}: duplicate variable ${spec.key}`).toBe(false);
        paramKeys.add(spec.key);
        expect(spec.label, `${inst.id}.${spec.key}: label`).toBeTruthy();
        expect(spec.description, `${inst.id}.${spec.key}: description`).toBeTruthy();
        if (spec.type === 'enum') {
          expect(spec.options.length, `${inst.id}.${spec.key}: enum options`).toBeGreaterThanOrEqual(2);
          expect(spec.options, `${inst.id}.${spec.key}: enum default`).toContain(spec.default);
        } else if (spec.type === 'boolean') {
          expect(typeof spec.default).toBe('boolean');
        } else {
          expect(spec.min).toBeLessThan(spec.max);
          expect(spec.default).toBeGreaterThanOrEqual(spec.min);
          expect(spec.default).toBeLessThanOrEqual(spec.max);
        }
      }

      expect(inst.articulations.length, `${inst.id}: articulations`).toBeGreaterThanOrEqual(4);
      const artIds = new Set(inst.articulations.map((a) => a.id));
      expect(artIds.size, `${inst.id}: duplicate articulations`).toBe(inst.articulations.length);
      for (const art of inst.articulations) {
        expect(art.label, `${inst.id}.${art.id}: label`).toBeTruthy();
        expect(art.description, `${inst.id}.${art.id}: description`).toBeTruthy();
      }
      expect(artIds.has(inst.defaultArticulation ?? ''), `${inst.id}: defaultArticulation`).toBe(true);

      expect(inst.demos?.length ?? 0, `${inst.id}: demos`).toBeGreaterThanOrEqual(1);
      for (const demo of inst.demos ?? []) {
        expect(demo.name, `${inst.id}: demo name`).toBeTruthy();
        expect(demo.events.length, `${inst.id}/${demo.name}: events`).toBeGreaterThanOrEqual(8);
        expect(demo.events.length, `${inst.id}/${demo.name}: events`).toBeLessThanOrEqual(40);
        expect(demo.bpm ?? 100).toBeGreaterThanOrEqual(40);
        expect(demo.bpm ?? 100).toBeLessThanOrEqual(200);
      }
      expect(inst.tail, `${inst.id}: tail`).toBeGreaterThan(0);
      expect(inst.tail, `${inst.id}: tail`).toBeLessThanOrEqual(12);
    }
  });

  it(
    'renders every instrument cleanly (single note)',
    { timeout: 180000 },
    () => {
      for (const inst of instruments) {
        const audio = renderComposition(
          {
            instrument: inst.id,
            bpm: 100,
            environment: 'dry',
            events: [{ note: 60, at: 0, duration: 0.5, velocity: 0.8 }],
          },
          { sampleRate: SR, normalize: false },
        );
        const stats = analyzeAudio(audio);
        expect(stats.nonFinite, `${inst.id}: non-finite samples`).toBe(0);
        expect(stats.silent, `${inst.id}: silent output`).toBe(false);
        expect(stats.peak, `${inst.id}: excessive raw peak ${stats.peak}`).toBeLessThan(6);
        expect(stats.duration, `${inst.id}: duration`).toBeGreaterThan(0.1);
        expect(stats.duration, `${inst.id}: duration`).toBeLessThan(30);
      }
    },
  );

  it(
    'renders every instrument demo cleanly',
    { timeout: 240000 },
    () => {
      for (const inst of instruments) {
        const demo = inst.demos![0]!;
        const audio = renderComposition(
          {
            instrument: inst.id,
            bpm: demo.bpm ?? 100,
            environment: demo.environment ?? 'dry',
            events: demo.events,
          },
          { sampleRate: SR },
        );
        const stats = analyzeAudio(audio);
        expect(stats.nonFinite, `${inst.id}/${demo.name}: non-finite samples`).toBe(0);
        expect(stats.silent, `${inst.id}/${demo.name}: silent demo`).toBe(false);
        expect(stats.peak, `${inst.id}/${demo.name}: normalized peak`).toBeCloseTo(0.891, 3);
        expect(stats.duration, `${inst.id}/${demo.name}: duration`).toBeGreaterThan(1);
        expect(stats.duration, `${inst.id}/${demo.name}: duration`).toBeLessThan(90);
      }
    },
  );

  it('silences velocity 0', () => {
    for (const id of ['piano-grand', 'violin', 'drum-kit', 'synth-pad', 'choir']) {
      const audio = renderComposition(
        { instrument: id, environment: 'dry', events: [{ note: 60, duration: 1, velocity: 0 }] },
        { sampleRate: 16000, normalize: false },
      );
      expect(analyzeAudio(audio).peak, id).toBeLessThan(1e-9);
    }
  });

  it('is deterministic across repeated renders', () => {
    for (const id of ['piano-grand', 'guitar-acoustic', 'violin', 'drum-kit', 'synth-pad', 'choir']) {
      const inst = listInstruments().find((i) => i.id === id)!;
      const demo = inst.demos![0]!;
      const input = {
        instrument: id,
        bpm: demo.bpm ?? 100,
        environment: demo.environment ?? 'dry',
        events: demo.events.slice(0, 4),
      };
      const a = renderComposition(input, { sampleRate: 16000, seed: 'determinism' });
      const b = renderComposition(input, { sampleRate: 16000, seed: 'determinism' });
      expect(Array.from(a.left), `${id} left`).toEqual(Array.from(b.left));
      expect(Array.from(a.right), `${id} right`).toEqual(Array.from(b.right));
    }
  });
});

describe('instrument response', () => {
  it('releases stopped strings while a held string still rings', () => {
    for (const instrument of ['guitar-nylon', 'guitar-acoustic', 'bass-electric', 'ukulele']) {
      const energy = (durationSec: number) => {
        const { left } = renderComposition(
          { instrument, environment: 'dry', events: [{ note: 55, durationSec }] },
          { sampleRate: SR, normalize: false },
        );
        return left.slice(SR * .42, SR * .52).reduce((sum, x) => sum + x*x, 0);
      };
      const held = energy(.8);
      expect(held, instrument).toBeGreaterThan(1e-6);
      expect(energy(.08), instrument).toBeLessThan(held * .01);
    }
  });

  it('preserves dynamics across all built-in families', { timeout: 60000 }, () => {
    for (const def of instruments) {
      const first = def.demos![0]!.events[0]!;
      const energy = (velocity: number) => {
        const { left, right } = renderComposition(
          { instrument: def.id, environment: 'dry', events: [
            { note: first.note, articulation: first.articulation, durationSec: .45, velocity },
          ] },
          { sampleRate: SR, normalize: false },
        );
        let sum = 0;
        for (let i=0; i<left.length; i++) sum += left[i]! ** 2 + right[i]! ** 2;
        return sum;
      };
      expect(energy(.9), def.id).toBeGreaterThan(energy(.35));
    }
  });
});
