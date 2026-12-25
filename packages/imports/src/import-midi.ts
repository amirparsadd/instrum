import type { Composition, NoteEvent, Track } from '@instrum-music/core';
import { gmDrumArticulation, gmInstrument, gmProgramName } from './gm';
import { parseMidi, type MidiEvent, type MidiTrackData, type ParsedMidi } from './midi/parse';

export type ScoreFormat = 'midi' | 'guitar-pro' | 'musicxml';

export interface ImportOptions {
  /** Override the composition title (defaults to the file / score title). */
  title?: string;
  /**
   * Built-in drum kit used for GM channel 10 (0-based channel 9).
   * `drum-kit` (default) and `drum-808` have dedicated GM drum mappings.
   */
  drumKit?: string;
  /** 0-based MIDI channel treated as percussion (default 9, i.e. channel 10). */
  drumChannel?: number;
  /** Instrument used when a program number is outside the General MIDI range. */
  fallbackInstrument?: string;
}

export interface ImportedTrack {
  /** Track label written to the composition. */
  name: string;
  instrument: string;
  /** Track-level articulation, when one was chosen. */
  articulation?: string;
  /** Number of note events in the track. */
  notes: number;
  /** 0-based source MIDI channel. */
  channel: number;
  /** 0-based GM program (melodic tracks only). */
  program?: number;
  /** GM program name (melodic tracks only). */
  programName?: string;
  drums: boolean;
}

export interface ImportedScore {
  format: ScoreFormat;
  title?: string;
  artist?: string;
  /** Tempo of the composition (first tempo of the source). */
  bpm: number;
  timeSignature: { numerator: number; denominator: number };
  /**
   * `beats`: note times are in beats at a single tempo (`at` / `duration`).
   * `seconds`: the source changes tempo, so note times are absolute seconds
   * (`time` / `durationSec`) to preserve the original playback timing.
   */
  timing: 'beats' | 'seconds';
  composition: Composition;
  tracks: ImportedTrack[];
  warnings: string[];
  source: {
    bytes: number;
    midiFormat?: 0 | 1;
    ticksPerQuarter?: number;
  };
}

export interface ImportSourceInfo {
  format: ScoreFormat;
  /** Title from the source file (score metadata). */
  title?: string;
  artist?: string;
  bytes: number;
}

const DEFAULT_US_PER_QUARTER = 500_000; // 120 BPM
const round = (value: number, digits = 6): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

interface RawNote {
  startTick: number;
  endTick: number;
  note: number;
  velocity: number;
  channel: number;
  program: number;
  order: number;
}

interface PendingNote {
  startTick: number;
  velocity: number;
  program: number;
}

interface TempoPoint {
  tick: number;
  usPerQuarter: number;
}

interface TempoInfo {
  /** Constant tempo (beats mode) or the first tempo (seconds mode). */
  bpm: number;
  /** True when every tempo point has the same value. */
  constant: boolean;
  /** Sorted tempo points, always starting at tick 0. */
  points: TempoPoint[];
}

function buildTempoInfo(tempos: TempoPoint[]): TempoInfo {
  const sorted = [...tempos].sort((a, b) => a.tick - b.tick);
  const points: TempoPoint[] = [];
  if (sorted.length === 0 || sorted[0]!.tick > 0) points.push({ tick: 0, usPerQuarter: DEFAULT_US_PER_QUARTER });
  for (const tempo of sorted) {
    const last = points[points.length - 1];
    if (last && last.tick === tempo.tick) points[points.length - 1] = { ...tempo };
    else points.push({ ...tempo });
  }
  const constant = points.every((p) => p.usPerQuarter === points[0]!.usPerQuarter);
  return { bpm: round(60_000_000 / points[0]!.usPerQuarter, 3), constant, points };
}

function tickToSeconds(tick: number, points: TempoPoint[], tpq: number): number {
  // points must start at tick 0 and be sorted; integrate each tempo segment.
  let seconds = 0;
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    if (point.tick >= tick) break;
    const next = points[i + 1];
    const endTick = next ? Math.min(next.tick, tick) : tick;
    seconds += ((endTick - point.tick) / tpq) * (point.usPerQuarter / 1_000_000);
  }
  return seconds;
}

/** Collect notes from one MIDI track, honouring program changes and the sustain pedal. */
function extractNotes(
  track: MidiTrackData | undefined,
  trackLabel: string,
  drumChannel: number,
  warnings: string[],
): RawNote[] {
  if (!track) return [];
  const notes: RawNote[] = [];
  const programs = new Map<number, number>();
  const active = new Map<number, PendingNote[]>();
  const sustained: Array<Array<Omit<RawNote, 'endTick'>> | undefined> = new Array(16);
  const pedal = new Array<boolean>(16).fill(false);
  let endTick = 0;
  let order = 0;
  let unmatchedOffs = 0;
  let hanging = 0;

  const keyOf = (channel: number, note: number) => channel * 128 + note;

  const closeNote = (channel: number, note: number, pending: PendingNote, tick: number): void => {
    const raw: Omit<RawNote, 'endTick'> = {
      startTick: pending.startTick,
      note,
      velocity: pending.velocity,
      channel,
      // The program that was active at note-on, even if it changed while held.
      program: pending.program,
      order: order++,
    };
    if (pedal[channel]) {
      (sustained[channel] ??= []).push(raw);
    } else {
      notes.push({ ...raw, endTick: Math.max(tick, raw.startTick) });
    }
  };

  const flushSustained = (channel: number, tick: number): void => {
    const held = sustained[channel];
    if (!held?.length) return;
    for (const raw of held) notes.push({ ...raw, endTick: Math.max(tick, raw.startTick) });
    sustained[channel] = [];
  };

  const releaseChannel = (channel: number, tick: number): void => {
    for (const [key, queue] of [...active.entries()]) {
      if (Math.floor(key / 128) !== channel) continue;
      const note = key % 128;
      for (const pending of queue) {
        hanging++;
        notes.push({
          startTick: pending.startTick,
          endTick: Math.max(tick, pending.startTick),
          note,
          velocity: pending.velocity,
          channel,
          program: pending.program,
          order: order++,
        });
      }
      active.delete(key);
    }
    flushSustained(channel, tick);
  };

  for (const event of track.events as MidiEvent[]) {
    endTick = Math.max(endTick, event.tick);
    switch (event.type) {
      case 'programChange':
        programs.set(event.channel, event.program);
        break;
      case 'controlChange': {
        const ch = event.channel;
        if (event.controller === 64) {
          const down = event.value >= 64;
          if (pedal[ch] && !down) flushSustained(ch, event.tick);
          pedal[ch] = down;
        } else if (event.controller === 123 || event.controller === 120 || event.controller === 121) {
          if (event.controller === 121) pedal[ch] = false;
          releaseChannel(ch, event.tick);
        }
        break;
      }
      case 'noteOn': {
        const key = keyOf(event.channel, event.note);
        const queue = active.get(key) ?? [];
        queue.push({ startTick: event.tick, velocity: event.velocity, program: programs.get(event.channel) ?? 0 });
        active.set(key, queue);
        break;
      }
      case 'noteOff': {
        const key = keyOf(event.channel, event.note);
        const queue = active.get(key);
        if (!queue?.length) {
          unmatchedOffs++;
          break;
        }
        const pending = queue.shift()!;
        if (queue.length === 0) active.delete(key);
        closeNote(event.channel, event.note, pending, event.tick);
        break;
      }
      case 'endOfTrack':
        endTick = Math.max(endTick, event.tick);
        break;
      default:
        break;
    }
  }

  // Anything still held at the end of the track is closed there.
  for (const [key, queue] of active.entries()) {
    const channel = Math.floor(key / 128);
    const note = key % 128;
    for (const pending of queue) {
      hanging++;
      notes.push({
        startTick: pending.startTick,
        endTick: Math.max(endTick, pending.startTick),
        note,
        velocity: pending.velocity,
        channel,
        program: pending.program,
        order: order++,
      });
    }
  }
  for (let channel = 0; channel < 16; channel++) flushSustained(channel, endTick);

  if (unmatchedOffs > 0) {
    warnings.push(`${trackLabel}: ignored ${unmatchedOffs} note-off event${unmatchedOffs === 1 ? '' : 's'} without a matching note-on.`);
  }
  if (hanging > 0) {
    warnings.push(`${trackLabel}: closed ${hanging} hanging note${hanging === 1 ? '' : 's'} at the end of the track.`);
  }

  notes.sort((a, b) => a.startTick - b.startTick || a.order - b.order);
  return notes;
}

interface NoteGroup {
  drums: boolean;
  channel: number;
  program: number;
  notes: RawNote[];
}

function groupNotes(notes: RawNote[], drumChannel: number): NoteGroup[] {
  const groups = new Map<string, NoteGroup>();
  for (const note of notes) {
    const drums = note.channel === drumChannel;
    const key = drums ? `d:${note.channel}` : `m:${note.channel}:${note.program}`;
    let group = groups.get(key);
    if (!group) {
      group = { drums, channel: note.channel, program: note.program, notes: [] };
      groups.set(key, group);
    }
    group.notes.push(note);
  }
  // Groups stay in order of first appearance: lead instruments keep their place.
  return [...groups.values()];
}

/**
 * Convert a parsed Standard MIDI File into an Instrum composition.
 * Shared by the MIDI importer and the Guitar Pro / MusicXML importer.
 */
export function importParsedMidi(
  parsed: ParsedMidi,
  info: ImportSourceInfo,
  opts: ImportOptions = {},
): ImportedScore {
  const tpq = parsed.ticksPerQuarter;
  const drumChannel = opts.drumChannel ?? 9;
  const drumKit = opts.drumKit ?? 'drum-kit';
  const fallbackInstrument = opts.fallbackInstrument ?? 'piano-grand';
  const warnings: string[] = [];

  const tempos: TempoPoint[] = [];
  const timeSigs: Array<{ tick: number; numerator: number; denominator: number }> = [];
  for (const track of parsed.tracks) {
    for (const event of track.events) {
      if (event.type === 'tempo') {
        tempos.push({ tick: event.tick, usPerQuarter: event.microsecondsPerQuarter });
      } else if (event.type === 'timeSignature') {
        timeSigs.push({ tick: event.tick, numerator: event.numerator, denominator: event.denominator });
      }
    }
  }
  timeSigs.sort((a, b) => a.tick - b.tick);
  const firstSig = timeSigs[0] ?? { tick: 0, numerator: 4, denominator: 4 };
  const distinctSigs = new Set(timeSigs.map((s) => `${s.numerator}/${s.denominator}`));
  if (distinctSigs.size > 1) {
    warnings.push('Time signature changes were ignored; notes keep their original tick positions.');
  }

  const tempoInfo = buildTempoInfo(tempos);
  const tempoPoints = tempoInfo.points;
  const constantTempo = tempoInfo.constant;
  const timing: 'beats' | 'seconds' = constantTempo ? 'beats' : 'seconds';
  if (!constantTempo) {
    warnings.push(
      `Tempo changes (${tempoPoints.length} tempo segments) were converted to absolute note times to preserve playback timing.`,
    );
  }

  const timingFor = (startTick: number, endTick: number): Pick<NoteEvent, 'at' | 'duration'> | Pick<NoteEvent, 'time' | 'durationSec'> => {
    if (constantTempo) {
      return { at: round(startTick / tpq), duration: Math.max(round((endTick - startTick) / tpq), 0.001) };
    }
    const start = tickToSeconds(startTick, tempoPoints, tpq);
    const end = tickToSeconds(endTick, tempoPoints, tpq);
    return { time: round(start), durationSec: Math.max(round(end - start), 0.001) };
  };

  const tracks: Track[] = [];
  const importedTracks: ImportedTrack[] = [];

  parsed.tracks.forEach((track, trackIndex) => {
    const rawNotes = extractNotes(track, track.name || `Track ${trackIndex + 1}`, drumChannel, warnings);
    if (rawNotes.length === 0) return;
    const groups = groupNotes(rawNotes, drumChannel);
    const sourceName = track.name?.trim() || `Track ${trackIndex + 1}`;

    for (const group of groups) {
      const events: NoteEvent[] = [];
      let instrument: string;
      let articulation: string | undefined;
      let label: string;

      if (group.drums) {
        instrument = drumKit;
        label = 'Drums';
        for (const note of group.notes) {
          events.push({
            note: 60, // percussion instruments ignore pitch; 60 is conventional
            ...timingFor(note.startTick, note.endTick),
            velocity: round(note.velocity / 127, 3),
            articulation: gmDrumArticulation(note.note, drumKit),
          });
        }
      } else {
        const mapping = gmInstrument(group.program);
        instrument = group.program >= 0 && group.program <= 127 ? mapping.instrument : fallbackInstrument;
        articulation = mapping.articulation;
        label = gmProgramName(group.program);
        for (const note of group.notes) {
          events.push({
            note: note.note,
            ...timingFor(note.startTick, note.endTick),
            velocity: round(note.velocity / 127, 3),
          });
        }
      }

      const name = groups.length === 1 ? sourceName : `${sourceName} · ${label} (ch ${group.channel + 1})`;
      const out: Track = { instrument, name, events };
      if (articulation) out.articulation = articulation;
      tracks.push(out);
      const entry: ImportedTrack = {
        name,
        instrument,
        notes: events.length,
        channel: group.channel,
        drums: group.drums,
      };
      if (articulation) entry.articulation = articulation;
      if (!group.drums) {
        entry.program = group.program;
        entry.programName = gmProgramName(group.program);
      }
      importedTracks.push(entry);
    }
  });

  if (tracks.length === 0) {
    throw new Error(`${info.format === 'midi' ? 'MIDI file' : 'Score'} contains no playable notes`);
  }

  const title = opts.title ?? info.title;
  const composition: Composition = {
    ...(title ? { title } : {}),
    bpm: tempoInfo.bpm,
    beatsPerBar: round((firstSig.numerator * 4) / firstSig.denominator, 4),
    tracks,
  };

  return {
    format: info.format,
    ...(title ? { title } : {}),
    ...(info.artist ? { artist: info.artist } : {}),
    bpm: tempoInfo.bpm,
    timeSignature: { numerator: firstSig.numerator, denominator: firstSig.denominator },
    timing,
    composition,
    tracks: importedTracks,
    warnings,
    source: {
      bytes: info.bytes,
      ...(info.format === 'midi' ? { midiFormat: parsed.format, ticksPerQuarter: tpq } : {}),
    },
  };
}

/** Import Standard MIDI File bytes (format 0 or 1) into an editable Instrum composition. */
export function importMidi(bytes: Uint8Array | ArrayBuffer, opts: ImportOptions = {}): ImportedScore {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let parsed: ParsedMidi;
  try {
    parsed = parseMidi(data);
  } catch (err) {
    throw new Error(`Could not read MIDI file: ${err instanceof Error ? err.message : String(err)}`);
  }
  return importParsedMidi(parsed, { format: 'midi', bytes: data.byteLength }, opts);
}
