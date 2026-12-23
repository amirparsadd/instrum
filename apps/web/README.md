# @instrum/web

The Instrum website and studio — a Vite + React + TypeScript single-page app
that imports the engine (`@instrum/core` + `@instrum/instruments`) directly via
source aliases, so the whole instrument library runs in the browser.

```bash
pnpm --filter @instrum/web dev        # local dev server (Vite)
pnpm --filter @instrum/web build      # typecheck + production build → apps/web/dist
pnpm --filter @instrum/web preview    # serve the production build
pnpm --filter @instrum/web typecheck
```

No backend, no API keys, no audio assets. Rendering, playback (Web Audio),
WAV export and script generation all happen client-side.

## Pages (hash routing)

| Hash | Page | What it does |
| --- | --- | --- |
| `#/` | Landing | Hero with a live demo deck (renders real audio in the browser), instrument ticker, family browser, expression showcase, agent loop, studio teaser, skill cards |
| `#/studio` | Studio | Instrument browser + sound lab + script generator. Supports `?instrument=<id>` and `?family=<family>` |
| `#/agents` | Agent kit | Skill install commands per agent, readable/copyable `SKILL.md` files, prompt library, AGENTS.md snippet, agent-loop example |
| `#/docs` | Docs | Quick start, CLI reference, song format, library API, environments table, skills, monorepo development |

### Studio features

- **Instrument browser:** search + family filters over all 72 instruments;
  selected instrument auto-scrolls into view in the sidebar.
- **Patterns:** each instrument's built-in demos plus two generic test patterns
  (arpeggio, chords).
- **Movements:** `Auto` (follow the demo) or force any articulation on all notes.
- **Variables:** every declared variable rendered as a slider, segmented enum or
  toggle with value readout, reset button and description; non-default values are
  highlighted and only non-default overrides are emitted in scripts.
- **Space:** environment select + `mix`, `size`, `tone` sliders (dry disables
  them); choosing a demo adopts its suggested environment.
- **Transport:** Play/Stop renders synchronously in the browser (48 kHz, peak
  normalized), shows an actual waveform with a progress overlay, playhead, render
  time, duration, peak, RMS, crest and event count; the audio is cached per exact
  composition and invalidated when anything changes. Download WAV renders (if
  needed) and saves a 16-bit WAV.
- **Audition keyboard:** 25 keys C4–C6; each click renders a dry single note with
  the current variables/articulation and plays it (overlapping notes allowed).
- **Take it with you:** generated JSON, standalone TypeScript, self-contained CLI
  heredoc and an agent prompt — all built from the same composition object that
  is rendered, so what you hear is exactly what you copy. Copy + download actions
  for each format, plus a one-line "ask your agent" prompt.

## Source layout

```
src/
  main.tsx               fonts + styles + React root
  App.tsx                hash router + header/footer shell
  hooks/useHashRoute.ts  hash parsing (`#/path?query`), navigate()
  lib/
    instrum.ts           imports @instrum/instruments, re-exports @instrum/core
    families.ts          family labels, blurbs, accent colours, order
    audio.ts             Web Audio playback handle, progress, helpers
    patterns.ts          Studio state → Composition builder, patterns, env refs
    scripts.ts           JSON / TypeScript / CLI / agent-prompt generators, downloads
    skillData.ts         raw imports of ../../../../skills/*/SKILL.md + frontmatter parsing
    clipboard.ts         clipboard with legacy fallback
    links.ts             GitHub/npm URLs
  components/            Icon (+ CopyButton, Logo), CodeBlock/CommandBox, ParamControl,
                         Waveform canvas, Keyboard, Layout (Header/Footer)
  pages/                 LandingPage, StudioPage, AgentsPage, DocsPage
  styles/                base.css, landing.css, studio.css, pages.css
```

## Styling

Dark ink-green canvas (`#0b0d0c`), bone text, acid-lime accent (`#d4ff4f`) and
coral highlights; `Instrument Serif` for display, `Space Grotesk Variable` for
UI, `JetBrains Mono Variable` for labels/code (all self-hosted via `@fontsource`).
No CSS framework. Film-grain overlay, grid/gradient hero backgrounds, marquee
ticker, responsive layout down to 390 px.

## Build notes

- Vite `base: './'` so `dist/` can be served from any sub-path (e.g. GitHub
  Pages). Hash routing means no server rewrites are needed.
- `resolve.alias` maps `@instrum/core` and `@instrum/instruments` to workspace
  source (`../../packages/*/src/index.ts`); web `tsconfig.json` mirrors this with
  `paths`. Building the site does not require pre-built packages.
- Skills markdown is imported from the repo root with `?raw` (`../../../../skills/...`).
- Output bundle is ~1 MB JS (≈280 kB gzip) including the full 72-instrument
  library and the skill texts.
