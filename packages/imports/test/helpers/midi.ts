/**
 * Tiny Standard MIDI File encoder used only by the import tests.
 * Events carry complete status + data bytes; the encoder sorts them by tick,
 * writes delta times and appends End of Track.
 */

export interface TestMidiEvent {
  tick: number;
  data: number[];
}

export interface TestMidiTrack {
  events: TestMidiEvent[];
}

export interface TestMidiOptions {
  format?: 0 | 1;
  tpq?: number;
  tracks: TestMidiTrack[];
}

export function varLen(value: number): number[] {
  if (!Number.isInteger(value) || value < 0) throw new Error(`varLen expects a non-negative integer, got ${value}`);
  const bytes = [value & 0x7f];
  let rest = value >>> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  return bytes;
}

function u16(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0) & 0xff);
}

export function encodeMidi(options: TestMidiOptions): Uint8Array {
  const format = options.format ?? 1;
  const tpq = options.tpq ?? 480;
  const body: number[] = [];
  for (const track of options.tracks) {
    const trackBytes: number[] = [];
    let lastTick = 0;
    const sorted = track.events
      .map((event, index) => ({ ...event, index }))
      .sort((a, b) => a.tick - b.tick || a.index - b.index);
    for (const event of sorted) {
      trackBytes.push(...varLen(event.tick - lastTick), ...event.data);
      lastTick = event.tick;
    }
    trackBytes.push(...varLen(0), 0xff, 0x2f, 0x00);
    body.push(...ascii('MTrk'), ...u32(trackBytes.length), ...trackBytes);
  }
  return new Uint8Array([
    ...ascii('MThd'),
    ...u32(6),
    ...u16(format),
    ...u16(options.tracks.length),
    ...u16(tpq),
    ...body,
  ]);
}

// --- event builders ---------------------------------------------------------

export function trackName(tick: number, text: string): TestMidiEvent {
  return { tick, data: [0xff, 0x03, text.length, ...ascii(text)] };
}

export function tempo(tick: number, bpm: number): TestMidiEvent {
  const us = Math.round(60_000_000 / bpm);
  return { tick, data: [0xff, 0x51, 0x03, (us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff] };
}

export function timeSignature(tick: number, numerator: number, denominator: number): TestMidiEvent {
  const dd = Math.round(Math.log2(denominator));
  return { tick, data: [0xff, 0x58, 0x04, numerator, dd, 24, 8] };
}

export function programChange(tick: number, channel: number, program: number): TestMidiEvent {
  return { tick, data: [0xc0 | channel, program & 0x7f] };
}

export function controlChange(tick: number, channel: number, controller: number, value: number): TestMidiEvent {
  return { tick, data: [0xb0 | channel, controller & 0x7f, value & 0x7f] };
}

export function pitchBend(tick: number, channel: number, value: number): TestMidiEvent {
  const raw = Math.max(0, Math.min(16383, value + 8192));
  return { tick, data: [0xe0 | channel, raw & 0x7f, (raw >> 7) & 0x7f] };
}

/** A note-on at `tick` lasting `duration` ticks. `velocity` is 1–127. */
export function note(
  tick: number,
  channel: number,
  pitch: number,
  velocity: number,
  duration: number,
): TestMidiEvent[] {
  return [
    { tick, data: [0x90 | channel, pitch & 0x7f, velocity & 0x7f] },
    { tick: tick + duration, data: [0x80 | channel, pitch & 0x7f, 0x40] },
  ];
}
