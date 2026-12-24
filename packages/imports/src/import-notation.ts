import { importParsedMidi, type ImportOptions, type ImportedScore } from './import-midi';
import { parseMidi, type MidiTrackData, type ParsedMidi } from './midi/parse';

/**
 * Guitar Pro (GP3–GP7 / .gp) and MusicXML import, powered by alphaTab.
 *
 * alphaTab reads the notation and generates a Standard MIDI File per track
 * (expanding repeats, alternate endings, tempo automation and dynamics). Those
 * tracks are then handed to the same MIDI importer as plain `.mid` files, so
 * every source shares one instrument map and one timing model.
 */

type AlphaTab = typeof import('@coderline/alphatab');

let alphaTabPromise: Promise<AlphaTab> | undefined;

function loadAlphaTab(): Promise<AlphaTab> {
  alphaTabPromise ??= import('@coderline/alphatab').catch((err: unknown) => {
    alphaTabPromise = undefined;
    throw new Error(
      `Guitar Pro / MusicXML import needs the "@coderline/alphatab" package: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
  return alphaTabPromise;
}

export interface NotationImportOptions extends ImportOptions {
  /** Score title from the source file. */
  sourceTitle?: string;
  /** Score artist/composer from the source file. */
  artist?: string;
}

function failMessage(format: 'guitar-pro' | 'musicxml', err: unknown): string {
  const label = format === 'guitar-pro' ? 'Guitar Pro file' : 'MusicXML file';
  return `Could not read ${label}: ${err instanceof Error ? err.message : String(err)}`;
}

/** alphaTab / MusicXML texts often contain no-break spaces and stray whitespace. */
function cleanText(value: string | undefined): string | undefined {
  const cleaned = value?.replace(/[\u00a0\u2000-\u200b\u202f\u3000]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned : undefined;
}

async function importNotation(
  bytes: Uint8Array | ArrayBuffer,
  format: 'guitar-pro' | 'musicxml',
  info: NotationImportOptions = {},
): Promise<ImportedScore> {
  const alphaTab = await loadAlphaTab();
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const settings = new alphaTab.Settings();
  try {
    settings.core.logLevel = alphaTab.LogLevel.None;
  } catch {
    // Older alphaTab versions do not expose logLevel; the temporary logger below still keeps output clean.
  }

  // alphaTab's importer reports failures through the global logger; silence it for this call.
  const originalLog = alphaTab.Logger.log;
  alphaTab.Logger.log = {
    debug: () => {},
    info: () => {},
    warning: () => {},
    error: () => {},
  };
  let score: ReturnType<AlphaTab['importer']['ScoreLoader']['loadScoreFromBytes']>;
  try {
    score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(data, settings);
  } catch (err) {
    throw new Error(failMessage(format, err));
  } finally {
    alphaTab.Logger.log = originalLog;
  }

  const tracks = [...score.tracks];
  if (tracks.length === 0) throw new Error(failMessage(format, new Error('the score has no tracks')));

  const parsedTracks: MidiTrackData[] = [];
  let ticksPerQuarter: number | undefined;
  try {
    for (const track of tracks) {
      // Generate one Standard MIDI File per score track so the original track
      // name and instrument travel with the notes (format 0, single track).
      score.tracks = [track];
      const midiFile = new alphaTab.midi.MidiFile();
      const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile, true);
      const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
      generator.generate();
      const parsed = parseMidi(midiFile.toBinary());
      ticksPerQuarter ??= parsed.ticksPerQuarter;
      const trackName = cleanText(track.name) ?? `Track ${parsedTracks.length + 1}`;
      for (const parsedTrack of parsed.tracks) {
        parsedTracks.push({ ...parsedTrack, name: parsedTrack.name?.trim() || trackName });
      }
    }
  } catch (err) {
    throw new Error(failMessage(format, err));
  } finally {
    score.tracks = tracks;
  }

  const parsed: ParsedMidi = {
    format: 1,
    ticksPerQuarter: ticksPerQuarter ?? 960,
    tracks: parsedTracks,
  };

  const sourceTitle = info.sourceTitle !== undefined ? cleanText(info.sourceTitle) : cleanText(score.title);
  const artist = info.artist !== undefined ? cleanText(info.artist) : cleanText(score.artist);
  const opts: ImportOptions = { ...info };
  if (opts.title === undefined && sourceTitle !== undefined) opts.title = sourceTitle;

  return importParsedMidi(
    parsed,
    { format, title: sourceTitle, artist, bytes: data.byteLength },
    opts,
  );
}

/** Import Guitar Pro bytes (.gp, .gp3, .gp4, .gp5, .gpx, .gp7) into an Instrum composition. */
export async function importGuitarPro(
  bytes: Uint8Array | ArrayBuffer,
  opts: NotationImportOptions = {},
): Promise<ImportedScore> {
  return importNotation(bytes, 'guitar-pro', opts);
}

/** Import MusicXML bytes (.musicxml, .xml, .mxl) into an Instrum composition. */
export async function importMusicXml(
  bytes: Uint8Array | ArrayBuffer,
  opts: NotationImportOptions = {},
): Promise<ImportedScore> {
  return importNotation(bytes, 'musicxml', opts);
}
