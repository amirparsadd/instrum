# Instrum — agent notes

> **Current status: early audio-quality preview — DO NOT RELEASE.** The library
> (72 instruments) is complete and technically verified, but sound quality is a
> first draft. Nothing is published to npm or GitHub Releases and no repo has
> been pushed. Do not run `release.yml`, `changeset publish`, `npm publish`, or
> `git push --tags` without explicit maintainer sign-off.

Instrum is a programmable, sample-free music engine: **every instrument, every
movement, every environment**, written in TypeScript and usable by humans and AI
agents. Tagline: *Give your AI agent the power to generate music.*

## Repository layout

```
packages/core          @instrum/core        — DSP toolkit, composition renderer, WAV encoder, environments
packages/instruments   @instrum/instruments — 70+ synthesized instruments (side-effect registers them on import)
packages/cli           instrum              — `npx instrum` CLI (render, list, inspect, play, skills, ...)
apps/web                                   — marketing site + instrument studio + script generator (Vite + React)
skills/                                    — agentic skills (SKILL.md files) bundled into the CLI
```

Key docs:

- `packages/core/README.md` — engine & DSP reference
- `packages/instruments/AUTHORING.md` — how to write an instrument (contract, API cheat sheet, verification)
- `skills/instrum-music/SKILL.md` — how agents compose with Instrum
- `README.md` — project overview & quick start

## Conventions

- Pure TypeScript ESM, strict mode, Node >= 20, pnpm workspaces, tsup builds, vitest tests.
- Core is runtime-agnostic (browser + Node). Node-only helpers live in `@instrum/core/node`.
- Determinism: never use `Math.random()` in engine/instrument code — use the seeded RNG.
- Instruments live one-per-file under `packages/instruments/src/<folder>/` and are
  collected in a family barrel under `src/families/`; `src/index.ts` composes all barrels.
- After changing core, rebuild it (`pnpm --filter @instrum/core build`) before running
  instrument verification or CLI work.
- Verify instruments with `pnpm --filter @instrum/instruments verify [barrel] [--quick]`.
- Build everything with `pnpm build`; test with `pnpm test`.
