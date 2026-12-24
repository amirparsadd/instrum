/**
 * Standard MIDI File (SMF) parser.
 *
 * Supports format 0 and 1 files with PPQ timing, running status, SysEx skipping
 * and the meta events importers care about (tempo, time signature, track name,
 * end of track). Format 2 and SMPTE timecode files are rejected with a clear
 * error instead of being silently mis-timed.
 */

export interface MidiBaseEvent {
  /** Absolute tick from the start of the file. */
  tick: number;
}

export interface MidiNoteOn extends MidiBaseEvent {
  type: 'noteOn';
  channel: number;
  note: number;
  velocity: number;
}

export interface MidiNoteOff extends MidiBaseEvent {
  type: 'noteOff';
  channel: number;
  note: number;
  velocity: number;
}

export interface MidiProgramChange extends MidiBaseEvent {
  type: 'programChange';
  channel: number;
  program: number;
}

export interface MidiControlChange extends MidiBaseEvent {
  type: 'controlChange';
  channel: number;
  controller: number;
  value: number;
}

export interface MidiPitchBend extends MidiBaseEvent {
  type: 'pitchBend';
  channel: number;
  /** -8192 (down) … 8191 (up); 0 is the centre. */
  value: number;
}

export interface MidiTempo extends MidiBaseEvent {
  type: 'tempo';
  microsecondsPerQuarter: number;
}

export interface MidiTimeSignature extends MidiBaseEvent {
  type: 'timeSignature';
  numerator: number;
  denominator: number;
}

export interface MidiTrackName extends MidiBaseEvent {
  type: 'trackName';
  text: string;
}

export interface MidiEndOfTrack extends MidiBaseEvent {
  type: 'endOfTrack';
}

export type MidiEvent =
  | MidiNoteOn
  | MidiNoteOff
  | MidiProgramChange
  | MidiControlChange
  | MidiPitchBend
  | MidiTempo
  | MidiTimeSignature
  | MidiTrackName
  | MidiEndOfTrack;

export interface MidiTrackData {
  name?: string;
  events: MidiEvent[];
}

export interface ParsedMidi {
  format: 0 | 1;
  /** Ticks per quarter note (PPQ). */
  ticksPerQuarter: number;
  tracks: MidiTrackData[];
}

export class MidiParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MidiParseError';
  }
}

const META_TRACK_NAME = 0x03;
const META_END_OF_TRACK = 0x2f;
const META_TEMPO = 0x51;
const META_TIME_SIGNATURE = 0x58;

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\0+$/g, '').trim();
  } catch {
    // Many sequencers write Latin-1 / Windows-1252 track names. Keep it readable.
    let out = '';
    for (const b of bytes) out += b >= 0x80 && b <= 0x9f ? '?' : String.fromCharCode(b);
    return out.replace(/\0+$/g, '').trim();
  }
}

/** Parse Standard MIDI File bytes into tracks of absolute-tick events. */
export function parseMidi(input: Uint8Array | ArrayBuffer): ParsedMidi {
  const data = input instanceof Uint8Array ? input : new Uint8Array(input);
  let pos = 0;
  let limit = data.length;
  let where = 'file header';

  function need(count: number): void {
    if (pos + count > limit) {
      throw new MidiParseError(`Unexpected end of MIDI data in ${where}`);
    }
  }
  function u8(): number {
    need(1);
    return data[pos++]!;
  }
  function u16(): number {
    need(2);
    const value = (data[pos]! << 8) | data[pos + 1]!;
    pos += 2;
    return value;
  }
  function u32(): number {
    need(4);
    const value = ((data[pos]! << 24) | (data[pos + 1]! << 16) | (data[pos + 2]! << 8) | data[pos + 3]!) >>> 0;
    pos += 4;
    return value;
  }
  function ascii(length: number): string {
    need(length);
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(data[pos + i]!);
    pos += length;
    return text;
  }
  function bytes(count: number): Uint8Array {
    need(count);
    const slice = data.subarray(pos, pos + count);
    pos += count;
    return slice;
  }
  function varLen(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = u8();
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new MidiParseError(`Invalid variable-length quantity in ${where}`);
  }

  if (data.length < 8) throw new MidiParseError('Not a MIDI file: data is too short');
  const magic = ascii(4);
  if (magic !== 'MThd') {
    throw new MidiParseError(`Not a Standard MIDI File (expected "MThd", found ${JSON.stringify(magic)})`);
  }
  const headerLength = u32();
  if (headerLength < 6) throw new MidiParseError(`Invalid MIDI header length ${headerLength}`);
  need(headerLength);
  const format = u16();
  const declaredTracks = u16();
  const division = u16();
  pos += headerLength - 6;

  if (format !== 0 && format !== 1) {
    if (format === 2) {
      throw new MidiParseError(
        'MIDI format 2 (independent patterns) is not supported; convert it to format 0 or 1 first',
      );
    }
    throw new MidiParseError(`Unsupported MIDI format ${format}`);
  }
  if (division & 0x8000) {
    throw new MidiParseError('SMPTE timecode MIDI files are not supported; re-export with PPQ timing');
  }
  if (division <= 0) throw new MidiParseError('MIDI time division must be greater than zero');
  const ticksPerQuarter = division;

  if (declaredTracks === 0) throw new MidiParseError('MIDI file declares no tracks');

  const tracks: MidiTrackData[] = [];
  while (pos < limit && tracks.length < declaredTracks) {
    where = 'chunk header';
    const chunkType = ascii(4);
    const chunkLength = u32();
    need(chunkLength);
    if (chunkType !== 'MTrk') {
      // Unknown chunks (e.g. sequencer-specific) are skipped, as the SMF spec requires.
      pos += chunkLength;
      continue;
    }
    const trackEnd = pos + chunkLength;
    where = `track ${tracks.length + 1}`;
    limit = trackEnd;
    tracks.push(parseTrack());
    limit = data.length;
    pos = trackEnd;
  }
  if (tracks.length === 0) throw new MidiParseError('MIDI file contains no track chunks');
  return { format: format as 0 | 1, ticksPerQuarter, tracks };

  function parseTrack(): MidiTrackData {
    const events: MidiEvent[] = [];
    let tick = 0;
    let runningStatus = 0;
    let name: string | undefined;

    while (pos < limit) {
      tick += varLen();
      const first = data[pos]!;
      let status: number;
      if (first & 0x80) {
        status = first;
        pos++;
      } else {
        if (!runningStatus) {
          throw new MidiParseError(`Running status used before any status byte in ${where} at tick ${tick}`);
        }
        status = runningStatus;
      }

      if (status === 0xff) {
        runningStatus = 0;
        const metaType = u8();
        const length = varLen();
        const payload = bytes(length);
        if (metaType === META_TRACK_NAME) {
          const text = decodeText(payload);
          if (text && name === undefined) name = text;
          events.push({ tick, type: 'trackName', text });
        } else if (metaType === META_TEMPO) {
          if (length === 3) {
            const us = (payload[0]! << 16) | (payload[1]! << 8) | payload[2]!;
            if (us > 0) events.push({ tick, type: 'tempo', microsecondsPerQuarter: us });
          }
        } else if (metaType === META_TIME_SIGNATURE) {
          if (length >= 2) {
            const numerator = payload[0]!;
            const denominator = 2 ** payload[1]!;
            if (numerator > 0 && denominator > 0) {
              events.push({ tick, type: 'timeSignature', numerator, denominator });
            }
          }
        } else if (metaType === META_END_OF_TRACK) {
          events.push({ tick, type: 'endOfTrack' });
          pos = limit;
          break;
        }
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        runningStatus = 0;
        bytes(varLen()); // SysEx payload — ignored
        continue;
      }

      if (status >= 0xf0) {
        // System common / real-time bytes do not belong in a MIDI file; skip safely.
        runningStatus = 0;
        if (status === 0xf1) pos += 1;
        else if (status === 0xf2) pos += 2;
        else if (status === 0xf3) pos += 1;
        continue;
      }

      runningStatus = status;
      const kind = status & 0xf0;
      const channel = status & 0x0f;

      if (kind === 0x80 || kind === 0x90) {
        const note = u8();
        const velocity = u8();
        if (kind === 0x90 && velocity > 0) {
          events.push({ tick, type: 'noteOn', channel, note, velocity });
        } else {
          events.push({ tick, type: 'noteOff', channel, note, velocity });
        }
      } else if (kind === 0xb0) {
        const controller = u8();
        const value = u8();
        events.push({ tick, type: 'controlChange', channel, controller, value });
      } else if (kind === 0xc0) {
        const program = u8();
        events.push({ tick, type: 'programChange', channel, program });
      } else if (kind === 0xe0) {
        const lsb = u8();
        const msb = u8();
        events.push({ tick, type: 'pitchBend', channel, value: ((msb << 7) | lsb) - 8192 });
      } else if (kind === 0xa0) {
        // Polyphonic key pressure: 2 data bytes, not needed for playback.
        u8();
        u8();
      } else if (kind === 0xd0) {
        // Channel pressure: 1 data byte.
        u8();
      }
    }

    // Tolerate files that omit End of Track: the chunk end acts as the end of the track.
    const last = events[events.length - 1];
    if (!last || last.type !== 'endOfTrack') events.push({ tick, type: 'endOfTrack' });
    return { name, events };
  }
}
