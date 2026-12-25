// Run after building core and instruments. Render without normalization to expose
// gain and velocity problems, then level-match each example for listening.
import { instruments } from '../dist/index.js';
import { renderComposition, encodeWav, noteToMidi } from '@instrum-music/core';
import { writeFileSync } from 'node:fs';
const sampleRate = 32000;
const output = process.argv[2] ?? 'audition';
const frames = sampleRate * 4;
const left = new Float32Array(frames * instruments.length),
  right = new Float32Array(left.length);
const rows = ['start_s,instrument,note,peak_db,soft_db,hard_db,repeat_correlation'];
const db = (x) => (20 * Math.log10(Math.max(1e-8, x))).toFixed(2);
for (const [i, def] of instruments.entries()) {
  const first = def.demos[0].events[0];
  const note = noteToMidi(first.note);
  const events = [0.38, 0.88, 0.88, 0.68].map((velocity, j) => ({
    note: j === 3 && def.family !== 'percussion' ? note + 7 : note,
    time: j * 0.68,
    durationSec: j === 3 ? 1.15 : 0.32,
    velocity,
    articulation: first.articulation,
  }));
  const audio = renderComposition({ instrument: def.id, events, environment: 'dry' }, { sampleRate, normalize: false });
  const energy = [0, 0, 0];
  let dot = 0;
  for (let k = 0; k < sampleRate * 0.28; k++) {
    const values = energy.map((_, j) => audio.left[k + j * 21760] ?? 0);
    values.forEach((v, j) => (energy[j] += v * v));
    dot += values[1] * values[2];
  }
  rows.push(
    [
      4 * i,
      def.id,
      note,
      db(audio.peak),
      ...energy.slice(0, 2).map((x) => db(Math.sqrt(x / (sampleRate * 0.28)))),
      (dot / Math.sqrt(energy[1] * energy[2])).toFixed(4),
    ].join(',')
  );
  const peak = audio.peak;
  for (let k = 0; k < Math.min(frames, audio.left.length); k++) {
    const scale = (0.8 / Math.max(peak, 1e-7)) * Math.min(1, (frames - k) / 6400);
    left[i * frames + k] = audio.left[k] * scale;
    right[i * frames + k] = audio.right[k] * scale;
  }
}
writeFileSync(output + '.csv', rows.join('\n') + '\n');
writeFileSync(output + '.wav', encodeWav({ sampleRate, left, right }));
