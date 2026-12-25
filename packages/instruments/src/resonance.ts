import type { InstrumentDefinition, ResonanceEvent } from '@instrum-music/core';

type Coupling = NonNullable<InstrumentDefinition['resonate']>;
type Contact = { frame: number; held: boolean };

// Each mode sees the bridge signal over the whole track. When a finger or
// damper touches a string it dissipates existing motion and blocks new input.
// Separate L/R state keeps hard-panned tracks isolated.
function resonate(
  data: Float32Array,
  sr: number,
  hz: number,
  seconds: number,
  amount: number,
  contacts: Contact[],
  free: boolean
) {
  const w = (2 * Math.PI * hz) / sr;
  if (w >= Math.PI * 0.92) return;
  const radius = Math.exp(-1 / (seconds * sr));
  const stop = Math.exp(-1 / (0.009 * sr));
  const cosine = Math.cos(w),
    sine = Math.sin(w);
  let real = 0,
    imag = 0,
    index = 0;
  let next = contacts[0]?.frame ?? Infinity;
  for (let i = 0; i < data.length; i++) {
    while (i >= next) {
      free = contacts[index++].held;
      next = contacts[index]?.frame ?? Infinity;
    }
    if (!free && Math.abs(real) + Math.abs(imag) < 1e-10) {
      real = imag = 0;
      i = next - 1;
      continue;
    }
    const r = free ? radius : stop;
    const temp = r * (real * cosine - imag * sine);
    imag = r * (real * sine + imag * cosine);
    real = temp + (free ? 2 * (1 - radius) * data[i] : 0);
    data[i] += amount * real;
  }
}

// Convert overlapping releases into one damper timeline. A pedal-marked
// event frees all strings for its gate; keys still held stay open afterwards.
function switches(events: readonly ResonanceEvent[], sr: number) {
  const changes = events
    .flatMap((e) => [
      { frame: Math.round(sr * e.startSec), delta: 1 },
      { frame: Math.round(sr * (e.startSec + e.gate)), delta: -1 },
    ])
    .sort((a, b) => a.frame - b.frame);
  let count = 0;
  return changes.map(({ frame, delta }) => ({ frame, held: (count += delta) > 0 }));
}

export const sharedStrings: Coupling = (audio, sr, a4, events) => {
  const tuning = [64, 59, 55, 50, 45, 40];
  for (const [i, note] of tuning.entries()) {
    const stopped = events.filter((e) => e.params.string === i + 1 && e.velocity && e.gain);
    const contacts = switches(stopped, sr).map((c) => ({ ...c, held: !c.held }));
    const hz = a4 * 2 ** ((note - 69) / 12);
    for (const channel of [audio.left, audio.right]) {
      resonate(channel, sr, hz, 0.16, 0.135, contacts, true);
      resonate(channel, sr, hz * 2.0003, 0.095, 0.07, contacts, true);
    }
  }
};

export const pianoBoard: Coupling = (audio, sr, a4, events) => {
  const played = events.filter((e) => e.velocity && e.gain);
  const pedal = played.filter((e) => e.articulation === 'pedal');
  // Broad bridge modes couple the summed attacks to the wooden board before
  // the narrower sympathetic modes. The bass strings return a stretched octave.
  for (const channel of [audio.left,audio.right]) {
    resonate(channel,sr,92,.029,.105,[],true);
    resonate(channel,sr,181,.019,.075,[],true);
    resonate(channel,sr,335,.012,.06,[],true);
  }
  // Without a pedal, skip damped pitches that are never played.
  const pitches = new Set(played.map((e) => Math.round(e.note)));
  for (let note = 89; note <= 101; note++) pitches.add(note);
  if (pedal.length) for (let note = 21; note < 89; note++) pitches.add(note);
  for (const note of pitches) {
    if (note < 21 || note > 101) continue;
    const contacts = note >= 89 ? [] : switches([...pedal, ...played.filter((e) => e.note === note)], sr);
    if (!contacts.length && note < 89) continue;
    const hz = a4 * 2 ** ((note - 69) / 12);
    for (const channel of [audio.left, audio.right]) {
      if (note<48) resonate(channel,sr,hz*2.0006,.29,.08,contacts,false);
      resonate(channel, sr, hz, Math.min(0.4, 100 / hz), 0.105, contacts, note >= 89);
    }
  }
};
