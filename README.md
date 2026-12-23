# Instrum

**Every instrument. Every movement. Every variable that moves the air.**

Instrum is a sample-free music engine, CLI and agent skill kit: **72 synthesized
instruments** across 9 families with **413 playing techniques**, **451 sound
variables** and **14 spaces** — all computed from scratch in TypeScript. Describe
a song as JSON, render a WAV in milliseconds, or hand the keys to your AI agent.

> **Status: early preview — not published yet.** Version `0.1.0` lives only in
> this repository; nothing has been pushed to npm or GitHub Releases. Sounds are
> synthesized from physical/mathematical models, not recorded samples — treat
> the current audio quality as a first draft and expect tuning/voicing passes
> before any release.

```
Give your AI agent the power to generate music.
```

## What's inside

| Piece | Package | What it is |
| --- | --- | --- |
| Engine | [`@instrum/core`](packages/core) | Deterministic offline synthesizer engine, DSP toolkit, composition renderer, reverb/environments, WAV encoder |
| Instruments | [`@instrum/instruments`](packages/instruments) | 72 instruments: keys, strings, plucked, brass, woodwinds, percussion, electronic, voice, experimental |
| CLI | [`instrum`](packages/cli) | `npx instrum` — list, inspect, demo, render, play, init, skills, envs |
| Studio site | [`@instrum/web`](apps/web) | Instrument lab with live browser playback, variable/movement/environment controls, WAV export, script generator and the agent-skill hub |
| Skills | [`skills/`](skills) | Four `SKILL.md` guides bundled into the CLI: music, compose, sound design, instrument development |

### The numbers

- **72 instruments** · 7 keys · 6 strings · 11 plucked · 5 brass · 11 woodwinds · 14 percussion · 12 electronic · 3 voice · 3 experimental
- **413 articulations / movements** (4–14 per instrument)
- **451 variables** (5–7 per instrument) — brightness, drive, breath, decay, detune, buzz, hammer, wobble…
- **14 environments** — dry, studio, room, chamber, hall, cathedral, plate, arena, cave, outdoor, underwater, lofi, radio, ethereal
- **4 agent skills**, **0 samples**, **100% TypeScript**, **0 native dependencies**

## Quick start (CLI)

Requires Node.js 20+.

```bash
# Explore the library
npx -y instrum list
npx -y instrum inspect piano-grand
npx -y instrum envs

# Hear a built-in demo
npx -y instrum demo piano-grand -o piano.wav

# Scaffold and render your own song
npx -y instrum init my-song --instrument rhodes
npx -y instrum render my-song.json -o my-song.wav --stats

# Or generate a runnable TypeScript script instead of JSON
npx -y instrum init my-track --instrument violin --ts
```

While developing in this repo, `npx -y instrum` is available locally as
`pnpm instrum -- …` after `pnpm build`.

## Give it to your agent

```bash
npx -y instrum skills install                       # .agents/skills (Codex, opencode, others)
npx -y instrum skills install --dir .claude/skills  # Claude Code
npx -y instrum skills install --dir .opencode/skills
```

Restart your agent session and ask:

> *"Use the instrum-music skill to make a 20-second lo-fi beat with rhodes and
> drum-kit in a dusty tape space. Render it to lofi-beat.wav."*

The agent discovers instruments and variables with `instrum list --json` /
`instrum inspect <id> --json`, writes `song.json`, renders with
`instrum render song.json -o out.wav --stats`, reads the structured stats and
iterates. See the [Agent kit page](apps/web/src/pages/AgentsPage.tsx) and the
skills under [`skills/`](skills).

## Compose in JSON

```json
{
  "title": "First light",
  "bpm": 90,
  "environment": { "id": "hall", "params": { "mix": 0.32 } },
  "tracks": [
    {
      "instrument": "piano-grand",
      "params": { "brightness": 0.45 },
      "events": [
        { "note": "C3", "at": 0, "duration": 4, "velocity": 0.55, "articulation": "pedal" },
        { "note": "G3", "at": 0, "duration": 4, "velocity": 0.5, "articulation": "pedal" },
        { "note": "E4", "at": 1, "duration": 2, "velocity": 0.65, "params": { "brightness": 0.7 } }
      ]
    },
    {
      "instrument": "violin",
      "gain": 0.8,
      "pan": -0.15,
      "events": [
        { "note": "G4", "at": 2, "duration": 2, "velocity": 0.7, "articulation": "legato" }
      ]
    }
  ]
}
```

- `at` and `duration` are in **beats** at the song's `bpm` (or use `time` /
  `durationSec` in seconds).
- `note` is a note name (`C4`, `F#3`, `Bb2`) or MIDI number (`60` = C4).
- `velocity` is 0..1 and shapes loudness *and* timbre.
- `articulation` picks a movement; percussion instruments pick the drum piece
  with it (`kick`, `snare`, `closed-hat`, …).
- `params` can be set per track (all notes) and per note (overrides track).
- `environment` is one shared space for the mix (`mix`, `size`, `tone`).
- Full reference: [`skills/instrum-music/references/composition-format.md`](skills/instrum-music/references/composition-format.md).

The engine peak-normalizes to −1 dBFS by default, trims trailing near-silence
and renders deterministically (seeded).

## Use it from TypeScript

```ts
import { writeFileSync } from 'node:fs';
import { encodeWav, renderComposition, type Composition } from '@instrum/core';
import '@instrum/instruments'; // registers all 72 instruments

const song: Composition = {
  bpm: 90,
  environment: 'hall',
  tracks: [
    {
      instrument: 'rhodes',
      events: [
        { note: 'D3', at: 0, duration: 2, velocity: 0.65 },
        { note: 'A3', at: 0, duration: 2, velocity: 0.55 },
        { note: 'F4', at: 0, duration: 2, velocity: 0.6, articulation: 'bell' },
      ],
    },
  ],
};

const audio = renderComposition(song, { sampleRate: 48000 });
writeFileSync('song.wav', encodeWav(audio, { bitDepth: 24 }));
console.log(`Rendered ${audio.duration.toFixed(1)}s, peak ${audio.peak.toFixed(3)}`);
```

Node helpers live in `@instrum/core/node` (`writeWavFile`, `renderToWavFile`).
The same code runs in browsers — the studio site imports the engine directly.

## The studio website

`apps/web` is a Vite + React app that doubles as the project's marketing site:

- **Landing** (`#/`) — hero with a live browser-rendered demo deck, ticker of all
  instruments, family browser, expression layers, agent workflow loop, studio
  teaser, skill cards.
- **Studio** (`#/studio`, supports `?instrument=violin` and `?family=strings`) —
  72-instrument browser with search/family filters, movement picker, every
  variable as a slider/toggle/segmented control, environment mixer (mix, size,
  tone), built-in demos + test patterns, waveform with playback progress, live
  rendering in the browser, 16-bit WAV download, a two-octave audition keyboard,
  and a generated script panel (JSON, TypeScript, CLI heredoc, agent prompt) that
  always reflects the exact current sound.
- **Agent kit** (`#/agents`) — one-command install for Claude Code / opencode /
  Codex, readable + copyable `SKILL.md` files, prompt library, AGENTS.md snippet
  and an agent-loop example.
- **Docs** (`#/docs`) — CLI reference, song format, library API, environment
  table, skills and monorepo development notes.

```bash
pnpm --filter @instrum/web dev      # local dev server
pnpm --filter @instrum/web build    # static build in apps/web/dist
```

## Repository layout

```
packages/core/          @instrum/core — engine, DSP toolkit, environments, WAV, analysis
packages/instruments/   @instrum/instruments — 72 instruments + verification harness
packages/cli/           instrum — CLI (bundles skills/ on build)
apps/web/               @instrum/web — landing + studio + agent kit + docs
skills/                 instrum-music, instrum-compose, instrum-sound-design, instrum-instrument-dev
```

Key docs: [`AGENTS.md`](AGENTS.md) ·
[`packages/core/README.md`](packages/core/README.md) ·
[`packages/instruments/README.md`](packages/instruments/README.md) ·
[`packages/instruments/AUTHORING.md`](packages/instruments/AUTHORING.md) ·
[`packages/cli/README.md`](packages/cli/README.md)

## Development

```bash
pnpm install
pnpm build            # core → instruments → CLI → website
pnpm test             # core tests, instrument library tests, CLI tests
pnpm verify:instruments               # renders 1,525 checks across all 72 instruments (~55 s)

pnpm --filter @instrum/core build     # rebuild core after engine changes
pnpm --filter @instrum/instruments verify src/families/keys.ts --quick
pnpm dev              # website dev server
```

- **Core tests** cover pitch/params, DSP primitives, reverb, WAV encoding and
  every engine semantic (timing, polyphony, pan, env, determinism, errors).
- **Instrument tests** enforce the metadata quality bar and render every
  instrument (single note + first demo) for finiteness, level and determinism.
- **CLI tests** spawn the real CLI and exercise list/inspect/envs/demo/render
  (files, stdin, stdout WAV, stats, errors), init, skills and help.

Adding an instrument? Read [`packages/instruments/AUTHORING.md`](packages/instruments/AUTHORING.md)
and use the `instrum-instrument-dev` skill. Each instrument is one file under
`packages/instruments/src/<family>/` with variables, ≥4 movements, demos and a
`render(ctx)` function using the core DSP toolkit; register it in the family
barrel under `src/families/`.

## Releasing (not done yet)

Nothing is published. When the sound quality and API are ready:

- npm packages: `instrum`, `@instrum/core`, `@instrum/instruments` (all `0.1.0`).
- Versioning with changesets (`.changeset/`); `release.yml` publishes on tags.
- The website builds to a static `apps/web/dist` (relative paths, hash routing),
  ready for GitHub Pages via `.github/workflows/pages.yml`.

Do **not** create a release or publish to npm until the maintainers sign off on
the audio quality.

## License

[MIT](LICENSE) © 2026 Instrum contributors.
