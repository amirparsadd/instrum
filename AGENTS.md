# Instrum — agent notes

Instrum is **the DAW for your agents**: a programmable, sample-free music
engine where every instrument, movement and environment is written in
TypeScript and usable by humans and AI agents. Score files can come from
Instrum itself, MIDI, Guitar Pro or MusicXML. Tagline: *The DAW for your agents.*

## Repository layout

```
packages/core          @instrum/core        — DSP toolkit, composition renderer, WAV encoder, environments
packages/instruments   @instrum/instruments — 74 synthesized instruments (side-effect registers them on import)
packages/imports       @instrum/imports     — MIDI / Guitar Pro (GP3–GP7) / MusicXML import, GM instrument map
packages/cli           instrum              — `npx instrum` CLI (make, import, render, list, inspect, play, skills, ...)
apps/web                                    — marketing site + instrument studio + script generator (Vite + React)
skills/                                     — agentic skills (SKILL.md files) bundled into the CLI
native/                                     — C++ VST3 wrapper (one plugin per instrument) + headless VST3 host (planned; see native/README.md)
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
- Core is runtime-agnostic (browser + Node). Node-only helpers live in `@instrum/core/node`.
- Determinism: never use `Math.random()` in engine/instrument code — use the seeded RNG.
- Instruments live one-per-file under `packages/instruments/src/<folder>/` and are
  collected in a family barrel under `src/families/`; `src/index.ts` composes all barrels.
- `@instrum/imports` converts any score to a plain `Composition` from `@instrum/core`.
  MIDI parsing is dependency-free; Guitar Pro / MusicXML use `@coderline/alphatab`
  (lazy, dynamic import) and feed the generated Standard MIDI Files through the same
  MIDI importer. The GM map (`src/gm.ts`) is validated against the real instrument
  registry in `test/gm.test.ts` — update the map when instruments change.
- The CLI bundles `core`, `instruments`, `imports` and alphaTab; alphaTab is split
  into a lazy chunk (`dist/alphaTab-*.js`), so keep `splitting: true` in
  `packages/cli/tsup.config.ts`.
- After changing core, rebuild it (`pnpm --filter @instrum/core build`) before running
  instrument verification or CLI work.
- Verify instruments with `pnpm --filter @instrum/instruments verify [barrel] [--quick]`.
- Build everything with `pnpm build`; test with `pnpm test`.

## Native (VST3) work — planned

`native/` is reserved for two C++ targets described in `native/README.md`:
`vst3/` (one `.vst3` per built-in instrument, embedding the bundled JS engine in
QuickJS) and `host/` (headless scanner/renderer for third-party VST3s, driven by
the CLI). Nothing in `native/` is built by `pnpm build` yet.
