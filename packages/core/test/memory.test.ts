import { expect, it } from 'vitest';
import { defineInstrument, renderComposition } from '../src/index';

it('keeps contact history chronological, per string, and local to each track', () => {
  const seen: Array<[number, number | undefined, number | undefined]> = [];
  defineInstrument({
    id: 'memory-test',
    family: 'plucked',
    name: 'History probe',
    description: 'Records previous attacks',
    params: [{ key: 'string', min: 1, max: 6, default: 1 }],
    articulations: [{ id: 'pluck' }],
    render(c) {
      seen.push([c.note, c.previousNote?.note, c.previousNote?.gap]);
      if (c.velocity) c.out.left.fill(1);
    },
  });
  const a = { note: 60, time: 0, durationSec: 0.5 };
  const b = { note: 62, time: 0.25, durationSec: 0.5 };
  renderComposition({
    tracks: [
      {
        instrument: 'memory-test',
        events: [b, { ...a, time: 0.1, params: { string: 2 } }, a, { ...a, time: 0.2, velocity: 0 }],
      },
      { instrument: 'memory-test', events: [b] },
    ],
  });
  expect(seen).toEqual([
    [60, undefined, undefined],
    [60, undefined, undefined],
    [60, undefined, undefined],
    [62, 60, -0.25],
    [62, undefined, undefined],
  ]);
});
