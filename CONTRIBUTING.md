# Contributing to Instrum

Thanks for helping! Instrum — the DAW for your agents — is a pnpm TypeScript
monorepo (`packages/core`, `packages/instruments`, `packages/imports`,
`packages/cli`, `apps/web`, `skills/`, plus the planned C++ `native/` targets).

## Setup

```bash
npm install --global pnpm@12.10.1  # use Node.js 24 for development
pnpm install
pnpm build                 # core → instruments → imports → CLI → website
pnpm test                  # core + instrument + imports + CLI tests
pnpm verify:instruments    # checks the complete instrument library
```

`pnpm install` must be allowed to run esbuild's postinstall; pnpm 12 records
this in `pnpm-workspace.yaml` (`allowBuilds: esbuild: true`).

## Where things live

| Area | Path | Notes |
| --- | --- | --- |
| Engine / DSP | `packages/core/src/` | DSP primitives in `src/dsp/`, renderer in `src/engine/render.ts`, spaces in `src/engine/environments.ts` |
| Instruments | `packages/instruments/src/<family>/` | One file per instrument; register in `src/families/<family>.ts` |
| Authoring guide | `packages/instruments/AUTHORING.md` | **Read before adding or editing an instrument** |
| Imports | `packages/imports/src/` | MIDI parser, Guitar Pro / MusicXML (via alphaTab), General MIDI map in `src/gm.ts` |
| Native VST3 & host | `native/` | C++ VST3 wrapper (74 plugins) + `instrum-host`; macOS; built separately via `pnpm native:vst3:build` / `pnpm native:host:build`, verified by `pnpm native:verify`. See `native/README.md` |
| CLI | `packages/cli/src/cli.ts` | Commander program; tests spawn the real CLI |
| Website | `apps/web/src/` | Vite + React; imports core/instruments from source via aliases |
| Skills | `skills/<name>/SKILL.md` | Bundled into the CLI at build (`copy-skills.mjs`) and imported raw by the website |

## Common tasks

### Change the engine or DSP

1. Edit `packages/core/src/...`
2. Add or update tests in `packages/core/test/core.test.ts`.
3. `pnpm --filter @instrum-music/core test && pnpm --filter @instrum-music/core typecheck && pnpm --filter @instrum-music/core build`
4. `pnpm verify:instruments` (instrument behaviour depends on core — rerun after core changes).
5. Website typecheck/build (`pnpm --filter @instrum-music/web build`).

### Add or fix an instrument

Follow `packages/instruments/AUTHORING.md` (or the `instrum-instrument-dev` skill):

1. Create/edit `packages/instruments/src/<family>/<id>.ts` with
   `defineInstrument({ ... })`: metadata, 5+ variables, 4+ clearly distinct
   articulations, 1–2 demos, and `render(ctx)`.
2. Add it to the family barrel's `InstrumentDefinition[]`.
3. `pnpm --filter @instrum-music/instruments verify src/families/<family>.ts` until
   all PASS (ideally zero warnings). Use `--quick` while iterating.
4. `pnpm --filter @instrum-music/instruments typecheck && pnpm --filter @instrum-music/instruments test`.

Quality bar enforced by tests/verify: unique kebab-case ids, descriptions ≥ 60
chars, ≥ 3 lowercase tags, every variable labelled + described with valid
bounds/options, ≥ 4 articulations with labels + descriptions, default
articulation valid, ≥ 1 demo with 8–40 events and 40–200 bpm, finite/non-silent
output for every articulation/demo/variable extreme, deterministic renders,
silent at velocity 0, no excessive raw peaks, reasonable render time.

### Change the importer

`packages/imports/src/` → `pnpm --filter @instrum-music/imports test && pnpm --filter @instrum-music/imports typecheck && pnpm --filter @instrum-music/imports build`.
The General MIDI map is validated against the real instrument registry in
`test/gm.test.ts`, so adding/removing instruments or articulations may require
a map update. Rebuild the CLI after changing imports (`pnpm --filter instrum build`).

### Change the CLI

`packages/cli/src/cli.ts` → `pnpm --filter instrum build` → `pnpm --filter instrum test`.
Tests invoke `src/index.ts` through `tsx`, so build only matters for the bundled
`dist/` and for `instrum skills` (the test `beforeAll` runs `copy-skills.mjs`).

### Change the website

`pnpm --filter @instrum-music/web dev` (or `pnpm dev`) → http://localhost:5173.
Before opening a PR: `pnpm --filter @instrum-music/web build` (runs `tsc --noEmit`).
The Studio must keep generated scripts in sync with the previewed composition
(`src/lib/patterns.ts` `buildSong` is the single source of truth).

### Change skills

Edit `skills/<name>/SKILL.md` (optionally `references/`). Rebuild the CLI to
re-bundle them (`pnpm --filter instrum build`); the website imports them
directly. Keep commands in the skills runnable through `npx -y instrum …` and
never hard-code invented instrument ids, articulation ids or variable keys —
skills should tell agents to discover them with `inspect`.

## Style & conventions

- Pure ESM TypeScript, strict mode. No runtime dependencies in `@instrum-music/core`;
  keep the engine browser-safe (Node-only code goes in `src/node.ts`).
- Determinism: engine and instruments must never use `Math.random()`, `Date`,
  or shared mutable module state. Use `ctx.rng` / seeded `createRng`.
- Formatting: existing files use 2-space indent, single quotes, semicolons,
  trailing commas in multiline literals; match the surrounding code.
- Errors: throw `Error` with actionable messages that list valid options.
- Don't commit generated output (`dist/`, `packages/cli/skills/`, `apps/web/dist/`),
  WAV renders, or temp analysis scripts.
- Website: no backend, no API keys, no sample assets; keep it working offline
  and on static hosting under a sub-path (`base: './'`).

## Pull requests

- Keep diffs focused; include tests for engine/CLI changes and verify output
  for instrument changes.
- Describe what you changed, how you verified it (`pnpm build`, `pnpm test`,
  `pnpm verify:instruments`), and include before/after details for audio changes.
- Note: automated verification checks levels, spectra, durations and
  determinism, not taste — human listening passes are very welcome.

## License

By contributing you agree that your contributions are licensed under the MIT
License (see `LICENSE`).

## Website and package releases

Choose **GitHub Actions** as the Pages source in repository settings. The Pages
workflow builds the site on relevant pushes to main or on a manual run.

For a local packaging check, run `pnpm build` and then
`bash .github/scripts/check-packages.sh "$(mktemp -d)"`. This installs the CLI archive
with both libraries bundled in a temporary project and checks the CLI and skill files.

1. Confirm that the repository URLs in the package manifests match the GitHub
   repository. Set up the `npm` environment with required reviewers and an
   `NPM_TOKEN` secret with publish access to `instrum`.
2. Keep the three package versions in sync. Run **Release to npm and GitHub**
   on a branch with **Publish** unchecked to test and download the archive.
3. For publication, select the matching existing tag (for example `v1.2.3`)
   in the workflow and check **Publish**. The workflow tests the archive,
   publishes the CLI and attaches the same archive
   to a GitHub release.
