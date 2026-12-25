import { describe, expect, it } from 'vitest';
import { detectScoreFormat, importMidi, parseMidi } from '../src/index';
import {
  encodeMidi,
  note,
  pitchBend,
  programChange,
  tempo,
  timeSignature,
  trackName,
  controlChange,
} from './helpers/midi';

describe('parseMidi', () => {
  it('reads header, meta events and channel events from format 1 files', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            trackName(0, 'Conductor'),
            tempo(0, 120),
            tempo(960, 90),
            timeSignature(0, 3, 4),
          ],
        },
        {
          events: [
            trackName(0, 'Piano'),
            programChange(0, 0, 4),
            controlChange(0, 0, 64, 127),
            pitchBend(0, 0, -2048),
            ...note(0, 0, 60, 100, 480),
            ...note(480, 0, 64, 80, 480),
          ],
        },
      ],
    });
    const parsed = parseMidi(bytes);
    expect(parsed.format).toBe(1);
    expect(parsed.ticksPerQuarter).toBe(480);
    expect(parsed.tracks).toHaveLength(2);
    expect(parsed.tracks[0]!.name).toBe('Conductor');
    expect(parsed.tracks[1]!.name).toBe('Piano');

    const events = parsed.tracks[1]!.events;
    expect(events.find((e) => e.type === 'programChange')).toMatchObject({ channel: 0, program: 4 });
    expect(events.find((e) => e.type === 'controlChange')).toMatchObject({ controller: 64, value: 127 });
    expect(events.find((e) => e.type === 'pitchBend')).toMatchObject({ value: -2048 });
    expect(events.filter((e) => e.type === 'noteOn')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'noteOff')).toHaveLength(2);
    expect(events.at(-1)!.type).toBe('endOfTrack');

    const tempos = parsed.tracks[0]!.events.filter((e) => e.type === 'tempo');
    expect(tempos.map((e) => (e.type === 'tempo' ? Math.round(60_000_000 / e.microsecondsPerQuarter) : 0))).toEqual([120, 90]);
    expect(parsed.tracks[0]!.events.find((e) => e.type === 'timeSignature')).toMatchObject({
      numerator: 3,
      denominator: 4,
    });
  });

  it('handles running status and treats note-on velocity 0 as note-off', () => {
    const data = new Uint8Array([
      ...[...'MThd'].map((c) => c.charCodeAt(0)),
      0, 0, 0, 6,
      0, 0, // format 0
      0, 1, // one track
      0, 96, // 96 PPQ
      ...[...'MTrk'].map((c) => c.charCodeAt(0)),
      0, 0, 0, 17,
      0x00, 0x90, 60, 100, // note on C4 (with explicit status)
      0x60, 64, 90, // running status note on E4 at tick 96
      0x00, 60, 0, // running status, velocity 0 → note off C4
      0x00, 64, 0, // E4 off
      0x00, 0xff, 0x2f, 0x00,
    ]);
    const parsed = parseMidi(data);
    const notes = parsed.tracks[0]!.events.filter((e) => e.type === 'noteOn' || e.type === 'noteOff');
    expect(notes.map((e) => `${e.type}@${e.tick}:${'note' in e ? e.note : ''}`)).toEqual([
      'noteOn@0:60',
      'noteOn@96:64',
      'noteOff@96:60',
      'noteOff@96:64',
    ]);
  });

  it('skips SysEx events, unknown chunks and polyphonic pressure', () => {
    const trackData = [
      0x00, 0xf0, 0x03, 0x01, 0x02, 0xf7, // SysEx, length 3
      0x00, 0xa0, 60, 50, // poly pressure
      0x00, 0xd0, 70, // channel pressure
      0x00, 0x90, 60, 100,
      0x60, 0x80, 60, 0,
      0x00, 0xff, 0x2f, 0x00,
    ];
    const chunk = (type: string, body: number[]) => [
      ...[...type].map((c) => c.charCodeAt(0)),
      (body.length >>> 24) & 0xff,
      (body.length >>> 16) & 0xff,
      (body.length >>> 8) & 0xff,
      body.length & 0xff,
      ...body,
    ];
    const data = new Uint8Array([
      ...[...'MThd'].map((c) => c.charCodeAt(0)),
      0, 0, 0, 6,
      0, 0,
      0, 1,
      0, 96,
      ...chunk('XFIH', [1, 2, 3, 4]), // unknown chunk to be skipped
      ...chunk('MTrk', trackData),
    ]);
    const parsed = parseMidi(data);
    expect(parsed.tracks).toHaveLength(1);
    const notes = parsed.tracks[0]!.events.filter((e) => e.type === 'noteOn' || e.type === 'noteOff');
    expect(notes).toHaveLength(2);
  });

  it('rejects non-MIDI data, format 2, SMPTE timing and truncated files', () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3]))).toThrow(/too short|Not a Standard MIDI File/);
    expect(() => parseMidi(new TextEncoder().encode('not midi at all'))).toThrow(/MThd/);
    const format2 = encodeMidi({ format: 1, tracks: [{ events: [] }] });
    format2[9] = 2; // format field → 2
    expect(() => parseMidi(format2)).toThrow(/format 2/);
    const smpte = encodeMidi({ tracks: [{ events: [] }] });
    smpte[12] = 0xe7; // division high bit set → SMPTE
    expect(() => parseMidi(smpte)).toThrow(/SMPTE/);
    const truncated = encodeMidi({ tracks: [{ events: note(0, 0, 60, 100, 480) }] }).subarray(0, 30);
    expect(() => parseMidi(truncated)).toThrow(/Unexpected end of MIDI data/);
  });
});

describe('importMidi', () => {
  it('imports a format 1 file with tempo, time signature and GM instruments', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        { events: [trackName(0, 'Conductor'), tempo(0, 100), timeSignature(0, 3, 4)] },
        {
          events: [
            trackName(0, 'Keys'),
            programChange(0, 0, 0), // Acoustic Grand Piano
            ...note(0, 0, 60, 64, 480),
            ...note(480, 0, 64, 100, 240),
          ],
        },
        {
          events: [
            trackName(0, 'Bass'),
            programChange(0, 1, 33), // Electric Bass (finger)
            ...note(0, 1, 40, 110, 960),
          ],
        },
      ],
    });
    const result = importMidi(bytes, { title: 'Test Song' });

    expect(result.format).toBe('midi');
    expect(result.title).toBe('Test Song');
    expect(result.bpm).toBe(100);
    expect(result.timing).toBe('beats');
    expect(result.timeSignature).toEqual({ numerator: 3, denominator: 4 });
    expect(result.warnings).toEqual([]);
    expect(result.source).toMatchObject({ midiFormat: 1, ticksPerQuarter: 480, bytes: bytes.length });

    const comp = result.composition;
    expect(comp.title).toBe('Test Song');
    expect(comp.bpm).toBe(100);
    expect(comp.beatsPerBar).toBe(3);
    expect(comp.tracks).toHaveLength(2);

    const keys = comp.tracks[0]!;
    expect(keys.name).toBe('Keys');
    expect(keys.instrument).toBe('piano-grand');
    expect(keys.events).toEqual([
      { note: 60, at: 0, duration: 1, velocity: 0.504 },
      { note: 64, at: 1, duration: 0.5, velocity: 0.787 },
    ]);
    const bass = comp.tracks[1]!;
    expect(bass.instrument).toBe('bass-electric');
    expect(bass.articulation).toBe('finger');
    expect(bass.events[0]).toMatchObject({ note: 40, at: 0, duration: 2, velocity: 0.866 });

    expect(result.tracks).toEqual([
      { name: 'Keys', instrument: 'piano-grand', notes: 2, channel: 0, program: 0, programName: 'Acoustic Grand Piano', drums: false },
      { name: 'Bass', instrument: 'bass-electric', articulation: 'finger', notes: 1, channel: 1, program: 33, programName: 'Electric Bass (finger)', drums: false },
    ]);
  });

  it('maps GM percussion on channel 10 to drum-kit articulations', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            trackName(0, 'Drums'),
            ...note(0, 9, 36, 100, 60), // kick
            ...note(0, 9, 42, 80, 60), // closed hat
            ...note(480, 9, 38, 120, 60), // snare
            ...note(480, 9, 46, 90, 60), // open hat
            ...note(960, 9, 49, 100, 60), // crash
            ...note(960, 9, 53, 100, 60), // ride bell
          ],
        },
      ],
    });
    const result = importMidi(bytes);
    expect(result.tracks).toHaveLength(1);
    const track = result.composition.tracks[0]!;
    expect(track.instrument).toBe('drum-kit');
    expect(track.events.map((e) => e.articulation)).toEqual(['kick', 'closed-hat', 'snare', 'open-hat', 'crash', 'ride-bell']);
    expect(track.events.every((e) => e.note === 60)).toBe(true);
    expect(result.tracks[0]).toMatchObject({ drums: true, channel: 9, instrument: 'drum-kit' });
    expect(result.tracks[0]!.program).toBeUndefined();

    const kit808 = importMidi(bytes, { drumKit: 'drum-808' });
    expect(kit808.composition.tracks[0]!.instrument).toBe('drum-808');
    expect(kit808.composition.tracks[0]!.events.map((e) => e.articulation)).toEqual([
      'kick',
      'closed-hat',
      'snare',
      'open-hat',
      'open-hat',
      'cowbell',
    ]);
  });

  it('splits one source track by channel and program change into separate tracks', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            trackName(0, 'Guitars'),
            programChange(0, 0, 25), // steel acoustic
            ...note(0, 0, 52, 90, 240),
            programChange(480, 0, 30), // distortion guitar
            ...note(480, 0, 55, 100, 240),
            ...note(480, 1, 43, 80, 240), // channel 1 keeps the default program 0
          ],
        },
      ],
    });
    const result = importMidi(bytes);
    expect(result.composition.tracks).toHaveLength(3);
    expect(result.composition.tracks.map((t) => t.name)).toEqual([
      'Guitars · Acoustic Guitar (steel) (ch 1)',
      'Guitars · Distortion Guitar (ch 1)',
      'Guitars · Acoustic Grand Piano (ch 2)',
    ]);
    expect(result.composition.tracks.map((t) => `${t.instrument}/${t.articulation ?? ''}`)).toEqual([
      'guitar-acoustic/pick',
      'guitar-electric/drive',
      'piano-grand/',
    ]);
    expect(result.composition.tracks[1]!.events[0]).toMatchObject({ note: 55, at: 1, duration: 0.5 });
  });

  it('holds notes with the sustain pedal (CC64) until the pedal is released', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            controlChange(0, 0, 64, 127), // pedal down
            ...note(0, 0, 60, 90, 240), // released at 240 but held by pedal
            ...note(240, 0, 64, 90, 240), // released at 480 while pedal still down
            controlChange(960, 0, 64, 0), // pedal up → both notes end here
            ...note(1440, 0, 67, 90, 240), // released at 1680, no pedal
          ],
        },
      ],
    });
    const events = importMidi(bytes).composition.tracks[0]!.events;
    expect(events.map((e) => [e.note, e.at, e.duration])).toEqual([
      [60, 0, 2],
      [64, 0.5, 1.5],
      [67, 3, 0.5],
    ]);
  });

  it('converts tempo changes to absolute seconds so playback timing is preserved', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            trackName(0, 'Lead'),
            tempo(0, 120), // 480 ticks = 0.5 s
            tempo(960, 60), // 480 ticks = 1 s
            ...note(0, 0, 60, 100, 480), // 0.0–0.5 s
            ...note(480, 0, 62, 100, 480), // 0.5–1.0 s
            ...note(960, 0, 64, 100, 480), // 1.0–2.0 s
            ...note(1440, 0, 65, 100, 480), // 2.0–3.0 s
          ],
        },
      ],
    });
    const result = importMidi(bytes);
    expect(result.timing).toBe('seconds');
    expect(result.bpm).toBe(120);
    expect(result.warnings.join('\n')).toMatch(/Tempo changes/);
    const events = result.composition.tracks[0]!.events;
    expect(events.map((e) => [e.time, e.durationSec])).toEqual([
      [0, 0.5],
      [0.5, 0.5],
      [1, 1],
      [2, 1],
    ]);
    expect(events.every((e) => e.at === undefined && e.duration === undefined)).toBe(true);
  });

  it('pairs overlapping notes of the same pitch in order and warns about odd events', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            { tick: 0, data: [0x90, 60, 100] },
            { tick: 240, data: [0x90, 60, 80] },
            { tick: 480, data: [0x80, 60, 0] },
            { tick: 960, data: [0x80, 60, 0] },
            { tick: 960, data: [0x80, 70, 0] }, // stray note-off
            { tick: 960, data: [0x90, 72, 100] }, // never released
          ],
        },
      ],
    });
    const result = importMidi(bytes);
    const events = result.composition.tracks[0]!.events;
    expect(events.map((e) => [e.note, e.at, e.duration])).toEqual([
      [60, 0, 1],
      [60, 0.5, 1.5],
      [72, 2, 0.001],
    ]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toMatch(/1 note-off event without a matching note-on/);
    expect(result.warnings[1]).toMatch(/1 hanging note/);
  });

  it('uses channel 9 for percussion even when a program is set', () => {
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            programChange(0, 9, 25), // ignored: drums
            ...note(0, 9, 36, 100, 60),
            programChange(0, 2, 127), // Gunshot → taiko/ka
            ...note(0, 2, 50, 100, 60),
          ],
        },
      ],
    });
    const result = importMidi(bytes, { fallbackInstrument: 'piano-grand' });
    expect(result.composition.tracks).toHaveLength(2);
    expect(result.composition.tracks[0]!.instrument).toBe('drum-kit');
    expect(result.composition.tracks[1]).toMatchObject({ instrument: 'taiko', articulation: 'ka' });
  });

  it('throws a descriptive error for non-MIDI data and files without notes', () => {
    expect(() => importMidi(new TextEncoder().encode('hello world, not midi'))).toThrow(/Could not read MIDI file/);
    const empty = encodeMidi({ tracks: [{ events: [tempo(0, 120), trackName(0, 'Conductor')] }] });
    expect(() => importMidi(empty)).toThrow(/no playable notes/);
  });

  it('produces a composition the Instrum engine can render', async () => {
    const { renderComposition } = await import('@instrum-music/core');
    await import('@instrum-music/instruments');
    const bytes = encodeMidi({
      tpq: 480,
      tracks: [
        {
          events: [
            trackName(0, 'Keys'),
            programChange(0, 0, 0),
            ...note(0, 0, 60, 90, 480),
            ...note(480, 0, 64, 90, 480),
            ...note(960, 0, 67, 90, 960),
          ],
        },
        {
          events: [trackName(0, 'Drums'), ...note(0, 9, 36, 100, 60), ...note(480, 9, 38, 100, 60)],
        },
      ],
    });
    const { composition } = importMidi(bytes, { title: 'Renderable' });
    const audio = renderComposition(composition, { sampleRate: 8000, tail: 0.05, maxDuration: 30 });
    expect(audio.duration).toBeGreaterThan(2);
    expect(audio.left.length).toBe(Math.round(audio.duration * audio.sampleRate));
    expect(audio.left.every(Number.isFinite)).toBe(true);
    expect(audio.right.every(Number.isFinite)).toBe(true);
    expect(audio.peak).toBeGreaterThan(0.1);
  });
});

describe('detectScoreFormat', () => {
  const midi = encodeMidi({ tracks: [{ events: note(0, 0, 60, 100, 480) }] });
  it('recognises MIDI by magic bytes and extension', () => {
    expect(detectScoreFormat(midi)).toBe('midi');
    expect(detectScoreFormat(new TextEncoder().encode('not really midi'), 'song.mid')).toBe('midi');
  });
  it('recognises Guitar Pro and MusicXML extensions', () => {
    const empty = new Uint8Array(4);
    for (const ext of ['.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7']) {
      expect(detectScoreFormat(empty, `song${ext}`)).toBe('guitar-pro');
    }
    expect(detectScoreFormat(empty, 'song.musicxml')).toBe('musicxml');
    expect(detectScoreFormat(empty, 'song.mxl')).toBe('musicxml');
    expect(detectScoreFormat(new TextEncoder().encode('<score-partwise version="4.0"></score-partwise>'), 'song.xml')).toBe('musicxml');
    expect(detectScoreFormat(empty, 'song.xml')).toBeUndefined();
  });
  it('returns undefined for unsupported files', () => {
    expect(detectScoreFormat(new TextEncoder().encode('hello'), 'song.txt')).toBeUndefined();
    expect(detectScoreFormat(new TextEncoder().encode('hello'))).toBeUndefined();
  });
});
