import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importGuitarPro, importMidi, importMusicXml, importScore } from '../src/index';

const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

describe('Guitar Pro import', () => {
  it('imports a single-track GP5 score with the right instrument and rhythm', async () => {
    const bytes = fixture('Chords.gp5');
    const result = await importGuitarPro(bytes);

    expect(result.format).toBe('guitar-pro');
    expect(result.bpm).toBe(120);
    expect(result.timing).toBe('beats');
    expect(result.timeSignature).toEqual({ numerator: 4, denominator: 4 });
    // 8 bars (repeats expanded): 12 chords of 5 notes and 3 chords of 6 notes = 78 notes.
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0]).toMatchObject({
      instrument: 'guitar-acoustic',
      articulation: 'pick',
      notes: 78,
      drums: false,
      program: 25,
    });
    const track = result.composition.tracks[0]!;
    expect(track.events).toHaveLength(78);
    expect(track.events[0]).toMatchObject({ note: 64, at: 0, duration: 2 });
    expect(track.events.at(-1)).toMatchObject({ at: 28, duration: 4 });
    expect(Math.max(...track.events.map((e) => (e.at ?? 0) + (e.duration ?? 0)))).toBe(32);
    expect(result.composition.bpm).toBe(120);
  });

  it('imports a multi-track GP5 score with bass and drums', async () => {
    const bytes = fixture('001_Funky_Guy.gp5');
    const result = await importScore(bytes, '001_Funky_Guy.gp5');

    expect(result.format).toBe('guitar-pro');
    expect(result.bpm).toBe(125);
    expect(result.source.bytes).toBe(bytes.byteLength);
    expect(result.tracks.map((t) => [t.name, t.instrument, t.articulation, t.drums, t.notes])).toEqual([
      ['Electric Bass', 'bass-electric', 'finger', false, 11],
      ['Drumkit', 'drum-kit', undefined, true, 24],
    ]);

    const [bass, drums] = result.composition.tracks;
    expect(bass!.events[0]).toMatchObject({ note: 31, at: 0, duration: 1 });
    expect(bass!.events.every((e) => typeof e.at === 'number' && typeof e.duration === 'number')).toBe(true);
    expect(drums!.events.every((e) => e.note === 60)).toBe(true);
    expect(drums!.events[0]).toMatchObject({ at: 0, articulation: 'kick' });
    expect(drums!.events[0]).not.toHaveProperty('at', undefined);
    expect(new Set(drums!.events.map((e) => e.articulation))).toEqual(new Set(['kick', 'snare', 'closed-hat']));
  });

  it('maps MusicXML scores, title and artist', async () => {
    const bytes = fixture('minimal.musicxml');
    const result = await importMusicXml(bytes);
    expect(result.format).toBe('musicxml');
    expect(result.title).toBe('Two Note Etude');
    expect(result.artist).toBe('Instrum Tests');
    expect(result.bpm).toBe(90);
    expect(result.timing).toBe('beats');
    expect(result.composition.title).toBe('Two Note Etude');
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0]).toMatchObject({ name: 'Piano', instrument: 'piano-grand', notes: 3 });
    expect(result.composition.tracks[0]!.events).toEqual([
      { note: 60, at: 0, duration: 2, velocity: 0.748 },
      { note: 64, at: 2, duration: 2, velocity: 0.748 },
      { note: 67, at: 4, duration: 2, velocity: 0.748 },
    ]);
  });

  it('lets an explicit title override the score title', async () => {
    const result = await importScore(fixture('minimal.musicxml'), 'whatever.musicxml', { title: 'My Cover' });
    expect(result.title).toBe('My Cover');
    expect(result.composition.title).toBe('My Cover');
  });

  it('routes .musicxml files through importScore', async () => {
    const result = await importScore(fixture('minimal.musicxml'), 'etude.musicxml');
    expect(result.format).toBe('musicxml');
    expect(result.title).toBe('Two Note Etude');
  });

  it('rejects files that are not valid Guitar Pro scores', async () => {
    await expect(importGuitarPro(new TextEncoder().encode('definitely not a gp file'))).rejects.toThrow(
      /Could not read Guitar Pro file/,
    );
  });

  it('uses the filename as the MIDI title when no title is given', async () => {
    const midi = new Uint8Array(
      await (await import('./helpers/midi')).encodeMidi({
        tracks: [{ events: (await import('./helpers/midi')).note(0, 0, 60, 100, 480) }],
      }),
    );
    const result = await importScore(midi, 'dir/My Sketch.mid');
    expect(result.title).toBe('My Sketch');
    expect(result.composition.title).toBe('My Sketch');
    const fromDirect = importMidi(midi);
    expect(fromDirect.title).toBeUndefined();
  });
});
