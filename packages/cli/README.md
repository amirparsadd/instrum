# instrum (CLI)

The command-line studio for [Instrum](https://github.com/amirparsadd/instrum) — the DAW for your
agents. Explore 74 synthesized instruments, render deterministic WAVs from JSON,
import MIDI / Guitar Pro / MusicXML, audition through your speakers and install
agent skills — one command, Node 22.12+, zero config.

```bash
npx instrum --help
```

## Make music

Run `npx instrum wizard`. Choose a style, mood,
bar count, band and filename. Press Enter to accept a suggestion. The wizard
proposes a fresh filename when a previous song already exists.

For scripts and agents, use `make` (alias `generate`). It never prompts.

```bash
npx instrum styles --json
npx instrum make
npx instrum make cinematic --mood dark --seconds 30 --plan --json
npx instrum make jazz -i piano,bass,drums,sax --seed blue -o blue.wav --json
npx instrum make acoustic --bars 8 --score-only -o draft
npx instrum render draft.json -o revised.wav
```

The default is 16 bars of warm lo-fi. Each style supplies a band, tempo,
progressions, rhythm and space. Mood shapes the pacing, tonality and phrasing.
Use `--seed` for another variation. Identical settings reproduce the score.
The generator uses local musical rules and the existing sample-free synth.

- `--bars` accepts 4–128 bars in 4/4. Alternatively, `--seconds` rounds to the
  nearest bar at the selected tempo. Releases and reverb can extend the audio.
- `--bpm` sets 45–200 BPM. `--instruments` replaces the suggested band.
  Use IDs from `list` or names like piano, guitar, nylon, bass, strings,
  synth, pad, drums, 808 and sax. The last pitched instrument other than a
  pad or bass takes the melody when available.
- `--plan --json` returns the key, tempo, form, track roles, event counts,
  and estimated music length without writing files.
- `--json` prints one result object with absolute output paths. The default
  files are `<style>.wav` and `<style>.json`. Use `--out` for a new basename or
  WAV path. Existing files are protected unless you pass `--force`.

## Import MIDI, Guitar Pro or MusicXML

Turn an existing score into an editable Instrum JSON score, then render or edit it.

```bash
npx instrum import song.mid                 # → song.json
npx instrum import riff.gp5 -o riff.json    # Guitar Pro 3–7 (.gp, .gp3, .gp4, .gp5, .gpx, .gp7)
npx instrum import band.musicxml            # MusicXML (.musicxml, .xml, .mxl)
npx instrum import song.mid --title "Cover" --drums drum-808 --json
npx instrum render riff.json -o riff.wav
```

The importer keeps track names, tempo, time signature, sustain pedal, program
changes and General MIDI instruments (128 programs; channel 10 becomes
`drum-kit`, or `drum-808` with `--drums drum-808`). A source track that changes
instrument is split into one Instrum track per instrument. When the source
changes tempo, note times are stored as absolute seconds so playback keeps the
original timing. `--json` prints a single result object (source, format, title,
tempo, time signature, timing mode, tracks, events, output, warnings) for agents.

- `-o, --out <file>` writes the score JSON; default is the input basename with
  `.json` in the current folder. Use `-o -` to write the score to stdout
  (the summary goes to stderr; cannot be combined with `--json`).
- `--title <title>` overrides the title; `--force` overwrites an existing file;
  `-q, --quiet` hides the summary.
- Warnings (ignored stray note-offs, hanging notes, baked tempo changes) go to
  stderr and are also included in the `--json` result.

See [`@instrum-music/imports`](../imports/README.md) for the mapping tables and API.

## VST3 plugins and custom instruments

`instrum` can drive the native `instrum-host` helper (built with
`pnpm native:host:build`, found via `$INSTRUM_HOST`, `native/host/build/instrum-host`
or `PATH`) to use installed VST3 plugins in a song.

```bash
npx instrum plugins scan                  # installed VST3s (add --json or --path <dir>)
npx instrum plugins inspect Instrum-piano-grand --json
npx instrum plugins host                  # resolved path of instrum-host
```

Give a track a `vst3` field instead of `instrument` and render as usual:

```json
{ "vst3": "Instrum-piano-grand", "gain": 0.9, "pan": -0.15, "events": [ ... ] }
{ "vst3": { "plugin": "Instrum-drum-kit", "params": { "4096": 0.077 } }, "events": [ ... ] }
```

- `plugin` is a bundle path, a bundle name (`Instrum-piano-grand`), or a
  substring of an installed plugin / class name; `class` filters the class
  inside a bundle; `params` maps a parameter id (`"4096"`) or title
  (`"Brightness"`) to a normalized 0..1 value. For Instrum plugins id `4096`
  selects the articulation (`index / (articulationCount - 1)`).
- Built-in tracks are rendered by the TypeScript engine (with the composition's
  environment); VST3 tracks are rendered offline by `instrum-host` and mixed in
  with their `gain`/`pan`. `--sample-rate`, `--bit-depth`, `--no-normalize`,
  `--master-gain`, `--tail`, `--no-dither`, `--stats` and `-o -` work as usual.
- `--env` / the composition environment is applied to the complete mix (built-in
  tracks and VST3 stems together, appending the space's tail). VST3 tracks need
  the native helper (macOS today); plain `renderComposition` in `@instrum-music/core`
  rejects tracks with `vst3` and points to the CLI.

## Commands

| Command | Description |
| --- | --- |
| `npx instrum plugins scan [--json]` | List installed VST3 plugins (through `instrum-host`) |
| `npx instrum plugins inspect <plugin> [--json]` | Show a VST3 plugin's parameters and ids |
| `npx instrum import <file> [flags]` | Import MIDI / Guitar Pro / MusicXML into an editable score JSON |
| `npx instrum list [--family f] [--search q] [--json]` | List instruments grouped by family (or structured JSON for agents) |
| `npx instrum inspect <id> [--json]` | Variables (ranges, defaults, descriptions), movements and demos for one instrument |
| `npx instrum envs [--json]` | Spaces and their variables |
| `npx instrum render <song.json \| -> [flags]` | Render a composition or score to WAV; `-` reads stdin; `-o -` writes WAV to stdout |
| `npx instrum demo <id> [--index n \| --name text]` | Render a built-in demo of an instrument |
| `npx instrum play <song.json>` | Render and play via the system player (afplay / paplay / aplay / ffplay / PowerShell) |
| `npx instrum init [name] [--instrument id] [--ts] [--force]` | Scaffold a starter song from an instrument's demo (JSON, or runnable TypeScript with `--ts`) |
| `npx instrum skills [list \| show <name> \| install --dir <dir> [--force]]` | Browse, print, or install the bundled agent skills |

### Render flags (`render`, `demo`, `play`)

```
-o, --out <file>        output WAV path ("-" = stdout bytes)
--env <id>              override environment (dry disables it)
--bpm <n>               override tempo
--sample-rate <hz>      output sample rate (default 48000)
--bit-depth <16|24|32>  16/24-bit PCM or 32-bit float WAV (default 16)
--no-normalize          disable peak normalization
--master-gain <g>       linear master gain before normalization
--tail <seconds>        extra silence after last voice + environment tail
--seed <seed>           deterministic seed (number or text)
--no-dither             disable TPDF dither (16/24-bit)
--stats                 print JSON stats after rendering
-q, --quiet             suppress the human-readable summary
```

- `demo` also takes `--index <n>` (default 0) and `--name <text>` (substring).
- `play` accepts `--keep` to keep the temporary WAV.
- Input accepts `events` or `notes` as the event array name, and a top-level
  single-instrument score or full `tracks` composition.

Example:

```bash
npx -y instrum render song.json -o song.wav --env cathedral --bit-depth 24 --stats --quiet
```

With `--quiet --stats`, stdout is pure JSON:

```json
{
  "title": "First light",
  "instruments": ["piano-grand", "violin"],
  "tracks": 2,
  "events": 8,
  "output": "song.wav",
  "bytes": 13237164,
  "durationSec": 23.8,
  "bitDepth": 24,
  "renderMs": 934,
  "peakDb": -1.0,
  "rmsDb": -18.4,
  "peak": 0.891,
  "rms": 0.12,
  "crestDb": 17.4,
  "dcOffset": 0.00002,
  "nonFinite": 0,
  "silent": false,
  "sampleRate": 48000
}
```

Errors print a single `Error: …` line to stderr and exit with code 1. Unknown
ids/variables include the valid options, e.g.:

```
Error: Track 0 (piano-grand): Unknown variable "brightnesss". Available variables: brightness, sustain, tone, detune, hammer, width
```

## Agent skills

Skills live in the repo's `skills/` directory and are copied to `packages/cli/skills`
during `pnpm build:libs` (or `scripts/copy-skills.mjs`) so they ship
inside the npm package.

```bash
npx instrum skills                                   # list bundled skills
npx instrum skills show instrum-music                # print full SKILL.md
npx instrum skills install                           # → .agents/skills/<name>/...
npx instrum skills install --dir .claude/skills      # Claude Code
npx instrum skills install --dir .opencode/skills    # opencode
npx instrum skills install --dir .agents/skills --force   # overwrite
```

Bundled skills: `instrum-music`, `instrum-compose`, `instrum-sound-design`,
`instrum-instrument-dev` (each folder includes its `references/` when present).

## Development

```bash
pnpm build:libs      # copies skills + bundles src/index.ts → dist/index.js (with shebang)
pnpm --filter instrum typecheck
pnpm --filter instrum test       # integration tests spawning the real CLI
node packages/cli/dist/index.js list
```

Layout: `src/index.ts` (entry), `src/cli.ts` (Commander program, commands,
rendering, skills installer), `test/cli.test.ts`, `scripts/copy-skills.mjs`.
Runtime dependencies: `@instrum-music/core`, `@instrum-music/instruments`, `commander`.

### Expressive strings and analysis

Use `instrum analyze reference.wav` for frame-by-frame monophonic pitch, onset
and level estimates. For automation, ordered track effects and continuous fret
gestures see the [score example](./skills/instrum-music/SKILL.md#expressive-rendering-and-reference-analysis).
