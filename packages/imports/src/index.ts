import { importMidi, type ImportOptions, type ImportedScore, type ScoreFormat } from './import-midi';
import { importGuitarPro, importMusicXml } from './import-notation';
import { parseMidi, MidiParseError } from './midi/parse';

export { GM_INSTRUMENTS, GM_DRUM_808, GM_DRUM_KIT, GM_DRUM_KITS, GM_PROGRAM_NAMES, DEFAULT_GM_MAPPING, gmDrumArticulation, gmInstrument, gmProgramName } from './gm';
export type { GmInstrumentMapping } from './gm';
export { parseMidi, MidiParseError } from './midi/parse';
export type { MidiEvent, MidiTrackData, ParsedMidi } from './midi/parse';
export { importMidi, importParsedMidi } from './import-midi';
export type { ImportOptions, ImportSourceInfo, ImportedScore, ImportedTrack, ScoreFormat } from './import-midi';
export { importGuitarPro, importMusicXml } from './import-notation';
export type { NotationImportOptions } from './import-notation';

const GUITAR_PRO_EXTENSIONS = new Set(['.gp', '.gp3', '.gp4', '.gp5', '.gpx', '.gp7']);
const MIDI_EXTENSIONS = new Set(['.mid', '.midi', '.smf', '.kar']);
const MUSICXML_EXTENSIONS = new Set(['.musicxml', '.mxl', '.xml']);

function extensionOf(fileName: string | undefined): string {
  if (!fileName) return '';
  const base = fileName.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

function startsWithAscii(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

function looksLikeMusicXml(bytes: Uint8Array): boolean {
  // Only inspect the first few KB; MusicXML declares its root element near the top.
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 4096));
  return /<(score-partwise|score-timewise)[\s>]/.test(head);
}

function looksLikeGuitarPro(bytes: Uint8Array): boolean {
  if (startsWithAscii(bytes, 'PK')) return false; // .gpx is a zip; rely on the extension
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 128));
  return /GUITAR\s*PRO/i.test(head);
}

/**
 * Identify a score file from its extension and/or leading bytes.
 * Returns undefined when the format is not recognised.
 */
export function detectScoreFormat(bytes: Uint8Array | ArrayBuffer, fileName?: string): ScoreFormat | undefined {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const ext = extensionOf(fileName);

  if (startsWithAscii(data, 'MThd')) return 'midi';
  if (MIDI_EXTENSIONS.has(ext)) return 'midi';
  if (GUITAR_PRO_EXTENSIONS.has(ext)) return 'guitar-pro';
  if (looksLikeGuitarPro(data)) return 'guitar-pro';
  if (ext === '.musicxml' || ext === '.mxl') return 'musicxml';
  if (ext === '.xml' && looksLikeMusicXml(data)) return 'musicxml';
  if (ext === '' && looksLikeMusicXml(data)) return 'musicxml';
  return undefined;
}

function fileStem(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Import a MIDI, Guitar Pro or MusicXML file into an editable Instrum composition.
 * The format is detected from the filename and file bytes.
 */
export async function importScore(
  bytes: Uint8Array | ArrayBuffer,
  fileName?: string,
  opts: ImportOptions = {},
): Promise<ImportedScore> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const format = detectScoreFormat(data, fileName);
  if (!format) {
    const listed = fileName ? `"${fileName}"` : 'the input';
    throw new Error(
      `Unsupported score format for ${listed}. Supported: MIDI (.mid, .midi), Guitar Pro (.gp, .gp3, .gp4, .gp5, .gpx, .gp7) and MusicXML (.musicxml, .xml, .mxl).`,
    );
  }
  if (format === 'midi') {
    const fallbackTitle = fileName ? fileStem(fileName) : undefined;
    return importMidi(data, { ...opts, title: opts.title ?? fallbackTitle });
  }
  if (format === 'guitar-pro') return importGuitarPro(data, opts);
  return importMusicXml(data, opts);
}
