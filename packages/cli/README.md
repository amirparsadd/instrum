# instrum (CLI)

The command-line studio for [Instrum](../../README.md): explore 72 synthesized
instruments, render deterministic WAVs from JSON, audition through your speakers
and install agent skills — one command, Node 20+, zero config.

```bash
npx -y instrum --help
```

> **Status: early preview.** Not published to npm yet. From the repo, build
> first (`pnpm --filter instrum build`) and run `node packages/cli/dist/index.js`
> or `pnpm instrum -- …` at the root.

## Commands

| Command | Description |
| --- | --- |
| `instrum list [--family f] [--search q] [--json]` | List instruments grouped by family (or structured JSON for agents) |
| `instrum inspect <id> [--json]` | Variables (ranges, defaults, descriptions), movements and demos for one instrument |
| `instrum envs [--json]` | Spaces and their variables |
| `instrum render <song.json \| -> [flags]` | Render a composition or score to WAV; `-` reads stdin; `-o -` writes WAV to stdout |
| `instrum demo <id> [--index n \| --name text]` | Render a built-in demo of an instrument |
| `instrum play <song.json>` | Render and play via the system player (afplay / paplay / aplay / ffplay / PowerShell) |
| `instrum init [name] [--instrument id] [--ts] [--force]` | Scaffold a starter song from an instrument's demo (JSON, or runnable TypeScript with `--ts`) |
| `instrum skills [list \| show <name> \| install --dir <dir> [--force]]` | Browse, print, or install the bundled agent skills |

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
during `pnpm --filter instrum build` (or `scripts/copy-skills.mjs`) so they ship
inside the npm package.

```bash
instrum skills                                   # list bundled skills
instrum skills show instrum-music                # print full SKILL.md
instrum skills install                           # → .agents/skills/<name>/...
instrum skills install --dir .claude/skills      # Claude Code
instrum skills install --dir .opencode/skills    # opencode
instrum skills install --dir .agents/skills --force   # overwrite
```

Bundled skills: `instrum-music`, `instrum-compose`, `instrum-sound-design`,
`instrum-instrument-dev` (each folder includes its `references/` when present).

## Development

```bash
pnpm --filter instrum build      # copies skills + bundles src/index.ts → dist/index.js (with shebang)
pnpm --filter instrum typecheck
pnpm --filter instrum test       # 12 integration tests spawning the real CLI
node packages/cli/dist/index.js list
```

Layout: `src/index.ts` (entry), `src/cli.ts` (Commander program, commands,
rendering, skills installer), `test/cli.test.ts`, `scripts/copy-skills.mjs`.
Runtime dependencies: `@instrum/core`, `@instrum/instruments`, `commander`.
