// Analysis-only bridge. One isolated measurement per line, never a sequence.
import { createInterface } from 'node:readline';
import { getInstrument, renderComposition } from '@instrum-music/core';
import '../dist/index.js';

for await (const line of createInterface({ input: process.stdin })) {
  const { instrument, note, velocity, durationSec, articulation, params } = JSON.parse(line);
  if (!params) {
    console.log(JSON.stringify(getInstrument(instrument).params));
    continue;
  }
  const { left, right } = renderComposition(
    {
      instrument,
      environment: 'dry',
      events: [{ note, velocity, durationSec, articulation, params }],
    },
    { sampleRate: 32000, normalize: false },
  );
  const mono = left.map((x, i) => (x + right[i]) / 2);
  console.log(Buffer.from(mono.buffer).toString('base64'));
}
