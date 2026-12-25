# Instrum — agent notes

Instrum is **the DAW for your agents**: a programmable, sample-free music
engine where every instrument, movement and environment is written in
TypeScript and usable by humans and AI agents. Score files can come from
Instrum itself, MIDI, Guitar Pro or MusicXML. Tagline: *The DAW for your agents.*

## Repository layout

```
packages/core          @instrum-music/core        — DSP toolkit, composition renderer, WAV encoder, environments
packages/instruments   @instrum-music/instruments — 74 synthesized instruments (side-effect registers them on import)
packages/imports       @instrum-music/imports     — MIDI / Guitar Pro (GP3–GP7) / MusicXML import, GM instrument map
packages/cli           instrum              — `npx instrum` CLI (make, import, render, list, inspect, play, skills, ...)
apps/web                                    — marketing site + instrument studio + script generator (Vite + React)
skills/                                     — agentic skills (SKILL.md files) bundled into the CLI
native/                                     — C++ VST3 wrapper (74 plugins) + instrum-host helper (macOS; see native/README.md)
```

Key docs:

- `packages/core/README.md` — engine & DSP reference
- `packages/imports/README.md` — MIDI / Guitar Pro / MusicXML import and the General MIDI map
- `packages/instruments/AUTHORING.md` — how to write an instrument (contract, API cheat sheet, verification)
- `skills/instrum-music/SKILL.md` — how agents compose with Instrum
- `native/README.md` — VST3 wrapper and host architecture (planned)
- `README.md` — project overview & quick start

## Conventions

- Pure TypeScript ESM, strict mode, Node >= 20, pnpm workspaces, tsup builds, vitest tests.
- Core is runtime-agnostic (browser + Node). Node-only helpers live in `@instrum-music/core/node`.
- Determinism: never use `Math.random()` in engine/instrument code — use the seeded RNG.
- Instruments live one-per-file under `packages/instruments/src/<folder>/` and are
  collected in a family barrel under `src/families/`; `src/index.ts` composes all barrels.
- `@instrum-music/imports` converts any score to a plain `Composition` from `@instrum-music/core`.
  MIDI parsing is dependency-free; Guitar Pro / MusicXML use `@coderline/alphatab`
  (lazy, dynamic import) and feed the generated Standard MIDI Files through the same
  MIDI importer. The GM map (`src/gm.ts`) is validated against the real instrument
  registry in `test/gm.test.ts` — update the map when instruments change.
- The CLI bundles `core`, `instruments`, `imports` and alphaTab; alphaTab is split
  into a lazy chunk (`dist/alphaTab-*.js`), so keep `splitting: true` in
  `packages/cli/tsup.config.ts`.
- After changing core, rebuild it (`pnpm --filter @instrum-music/core build`) before running
  instrument verification or CLI work.
- Verify instruments with `pnpm --filter @instrum-music/instruments verify [barrel] [--quick]`.
- Build everything with `pnpm build`; test with `pnpm test`.

## Native (VST3) tooling — `native/`

`native/` is not built by `pnpm build` / `pnpm test`; see `native/README.md`.

- `native/vst3/` — C++ VST3 wrapper, one `.vst3` per built-in instrument. The
  original TS engine is bundled per instrument by `native/vst3/scripts/generate.mjs`
  (esbuild; mirrors `packages/instruments/src/index.ts` incl. `withPerformance`)
  and runs on macOS JavaScriptCore on a worker thread. `src/plugin.cpp` is the
  generic plugin (params → engine params JSON, articulation list param id 4096,
  voice buffers, offline synchronous path, realtime async path).
  Build: `pnpm native:vst3:build`; verify: `pnpm native:verify`.
- `native/host/` — `instrum-host` (C++): `scan`, `inspect`, `render` (VST3 →
  float WAV, offline). Build: `pnpm native:host:build`.
- `packages/cli/src/vst3.ts` bridges the CLI to `instrum-host`: `instrum plugins
  scan|inspect|host`, and `instrum render` mixes built-in tracks with tracks
  that carry `vst3` (`Track.vst3` in `@instrum-music/core`). `renderComposition`
  rejects VST3 tracks with a pointer to the CLI; the composition's environment is
  applied to the full mix through `applyEnvironment()` in `@instrum-music/core`.
  `packages/cli/test/vst3.test.ts`
  skips the native tests when the host/plugins are not built.
- Instrument gate invariance: per-sample noise loops and length-proportional
  helpers must draw from `rng.fork()`, never the main stream, and shaping must
  not use `t / ctx.gate`. `pnpm native:verify` measures this (74/74 exact at gates 0.25/0.9/1.6/3.0; 72/74 at 0.4 because of the guitars' pre-release glide).
- `native/cmake/InstrumVst3Sdk.cmake` — shared FetchContent-style helper for
  the pinned VST3 SDK (macOS builds need network on first configure).
- When changing `renderNote`, `withPerformance`, instrument RNG usage or params, rerun
  `node native/vst3/scripts/generate.mjs`, rebuild the plugins and run
  `pnpm native:verify` (74/74 sample-exact expected at gate 0.25/0.9/1.6/3.0; 72/74 at 0.4).
- When changing a `packages/imports` fixture/CLI test, mind that
  `packages/cli/test/import.test.ts` imports `packages/imports/test/helpers/midi`.
