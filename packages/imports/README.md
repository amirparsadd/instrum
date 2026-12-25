# @instrum-music/imports

Import **MIDI**, **Guitar Pro** (GP3–GP7) and **MusicXML** into editable Instrum
scores. Everything becomes a plain `Composition` from `@instrum-music/core`, so an
imported file renders with `renderComposition`, the `instrum render` CLI, or the
browser studio without any extra step.

```ts
import { importScore, importMidi, importGuitarPro, importMusicXml } from '@instrum-music/imports';

const result = await importScore(bytes, 'song.gp5');
result.composition; // Composition — pass to renderComposition()
result.tracks;      // [{ name, instrument, articulation?, notes, channel, program?, drums }]
result.warnings;    // human-readable notes about oddities in the source
```

## Formats

| Format | Extensions | How it works |
| --- | --- | --- |
| MIDI (SMF format 0/1, PPQ) | `.mid`, `.midi`, `.smf`, `.kar` | Dependency-free parser in `src/midi/parse.ts` |
| Guitar Pro | `.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp7` | [alphaTab](https://www.alphatab.net/) reads the notation, generates one Standard MIDI File per track (repeats, tempo automation and dynamics expanded), then the MIDI importer takes over |
| MusicXML | `.musicxml`, `.xml`, `.mxl` | Same alphaTab → SMF → MIDI importer path |

`@coderline/alphatab` is loaded with a dynamic `import()` only when a Guitar Pro
or MusicXML file is imported, so MIDI-only use never pays for it.

## What the importer does

- **Track names** come from MIDI track-name meta events / score track names.
- **Instruments** come from the General MIDI program active at each note-on:
  all 128 programs are mapped to built-in Instrum instruments, with a track-level
  articulation when it helps (e.g. program 25 → `guitar-acoustic` / `pick`,
  program 30 → `guitar-electric` / `drive`, program 33 → `bass-electric` /
  `finger`). See `src/gm.ts` for the full table — it is covered by a test that
  checks every entry against the real instrument registry.
- **Percussion** on channel 10 (0-based channel 9, configurable via
  `drumChannel`) maps GM drum notes to `drum-kit` articulations by default, or
  to `drum-808` with `{ drumKit: 'drum-808' }`. Drum notes are written as
  `note: 60` with the piece in `articulation` (Instrum drum kits ignore pitch).
- **Program changes mid-track** split the source track into separate Instrum
  tracks — one per (channel, program) group, in order of first appearance.
  Names become `Source · Program Name (ch N)` when there is more than one group.
- **Sustain pedal (CC64)** holds note-offs until the pedal is released; CC120 /
  CC121 / CC123 release held notes. Overlapping notes of the same pitch are
  paired first-in, first-out. Hanging notes are closed at the end of the track
  and reported in `warnings`.
- **Tempo:** a constant tempo produces beat-based events (`at`, `duration`) and
  `composition.bpm` is exact. If the tempo changes anywhere in the file, note
  times are converted to **absolute seconds** (`time`, `durationSec`) by
  integrating the tempo map, so playback timing matches the original even
  though a `Composition` has a single `bpm`. `result.timing` tells you which
  mode was used (`'beats' | 'seconds'`).
- **Time signature:** the first signature sets `composition.beatsPerBar`
  (`numerator × 4 / denominator`, since one beat is a quarter note). Later
  signature changes are reported as a warning; notes still keep their exact
  tick positions, so playback stays correct.
- **Velocity** is scaled from MIDI 1–127 to `velocity / 127` (rounded to 3
  decimals). Notes with zero gate length are clamped to a tiny positive
  duration.

## Options

```ts
interface ImportOptions {
  title?: string;             // override the composition title
  drumKit?: string;           // 'drum-kit' (default) or 'drum-808'
  drumChannel?: number;       // 0-based; default 9 (MIDI channel 10)
  fallbackInstrument?: string; // used for programs outside 0–127; default 'piano-grand'
}
```

`importScore(bytes, fileName?, opts?)` detects the format from magic bytes and
extension and fills the MIDI title from the filename stem when none is given.
`importGuitarPro` / `importMusicXml` accept `{ sourceTitle?, artist? }` source
metadata from the caller. For MusicXML the score title/artist are used
automatically (non-breaking spaces are normalised).

## Report

`ImportedScore` contains:

```ts
{
  format: 'midi' | 'guitar-pro' | 'musicxml',
  title?, artist?,
  bpm, timeSignature: { numerator, denominator },
  timing: 'beats' | 'seconds',
  composition: Composition,
  tracks: ImportedTrack[],
  warnings: string[],
  source: { bytes, midiFormat?, ticksPerQuarter? },
}
```

## CLI

```sh
npx instrum import song.mid                  # → song.json
npx instrum import solo.gp5 -o solo.json
npx instrum import song.musicxml --json      # machine-readable summary
npx instrum import song.mid -o -             # score JSON to stdout (summary on stderr)
npx instrum render song.json -o song.wav     # render the imported score
```

Flags: `-o, --out`, `--title`, `--drums`, `--json`, `--force`, `-q, --quiet`.
Existing output files are protected unless `--force` is passed.

## Known limitations

- MIDI format 2 (independent patterns) and SMPTE-timed files are rejected with
  a clear error; convert them to format 0/1 with PPQ first.
- Pitch bend, modulation, pan/volume CCs and aftertouch are parsed (or safely
  skipped) but not turned into Instrum automation; only note velocity, timing,
  sustain pedal and program changes drive the import.
- Drum channel 10 is the only automatic percussion channel (`drumChannel` can
  change it, but there is no per-instrument drum detection).
- General MIDI percussion pieces that don't exist on a kit fall back to the
  kit's snare/hat/tom equivalent (for example cowbell → `clap` on `drum-kit`,
  crashes → `open-hat` on `drum-808`).

## Development

```sh
pnpm --filter @instrum-music/imports test
pnpm --filter @instrum-music/imports typecheck
pnpm --filter @instrum-music/imports build
```

Test fixtures live in `test/fixtures/` (see the README there for provenance).
