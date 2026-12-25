---
name: instrum-instrument-dev
description: Add a new synthesized instrument to the Instrum repository — write render(ctx) with the core DSP toolkit, declare variables and articulations, wire the family barrel, and pass the verification harness. Use when contributing an instrument, fixing an instrument's sound or render errors, or extending the Instrum engine.
---

# Developing instruments for the Instrum repository

This skill is for working **inside the Instrum monorepo** (not for installed-only
music generation). The full, authoritative guide lives at
`packages/instruments/AUTHORING.md` — read it before writing code. Reference
implementations: `packages/instruments/src/keys/piano-grand.ts`,
`.../plucked/guitar-acoustic.ts`, `.../strings/violin.ts`.

## Repo map (relevant parts)

```
packages/core/src/
  types.ts                InstrumentDefinition, VoiceContext, Composition, ...
  dsp/                    math, rng, oscillators, noise, filters, delay,
                          physical (ModalSynth, karplusStrong), envelopes, reverb, effects
  engine/                 renderComposition, environments, wav, analyze
  instruments/registry    defineInstrument / registerInstrument / getInstrument
packages/instruments/src/
  keys/ strings/ plucked/ brass/ woodwinds/ percussion/ electronic/ voice/ experimental/
  families/*.ts           barrels: export arrays of InstrumentDefinition
  index.ts                composes all barrels into `instruments`
packages/instruments/scripts/verify.ts   quality harness
```

## Add an instrument — checklist

1. **Pick an unused kebab-case id** and the family
   (`keys | strings | plucked | brass | woodwinds | percussion | electronic | voice | experimental`).
   File: `packages/instruments/src/<folder>/<id>.ts`.
2. **Write the definition** with `defineInstrument({ ... })` (side-effect
   registration + runtime validation):
   - `description` (60+ chars), `tags`, `family`, `tail` (seconds of ring after
     gate; voice buffer = gate + tail), `gain` (~0.85–1.0).
   - `params`: 4–7 variables (`number` with min/max/default/step/unit,
     `enum` with options, `boolean`). Declare every key `render` reads. Labels
     and descriptions show in the website UI. Read with `ctx.p/s/b(key, fallback)`.
   - `articulations`: ≥3 clearly distinct playing techniques (ids kebab-case);
     set `defaultArticulation` to one of them.
   - `demos`: 1–2 note patterns (8–20 events, beats-based `at`/`duration`,
     velocities 0..1, show off articulations/variables, fitting `environment`).
   - `render(ctx)`: pure deterministic synthesis into `ctx.out` or via
     `ctx.mix(buffer, { gain, pan })`.
3. **Export and register it in the family barrel** `src/families/<family>.ts`
   (append to the existing `InstrumentDefinition[]`; `src/index.ts` already
   imports every barrel — only edit it if you add a brand-new barrel).
4. **Add/refresh a test**: `pnpm --filter @instrum-music/instruments test` renders all
   registered instruments (see `test/instruments.test.ts`); no separate test
   file is needed for ordinary instruments.
5. **Verify:**
   ```bash
   pnpm --filter @instrum-music/core build            # only if you changed core
   pnpm --filter @instrum-music/instruments typecheck
   pnpm --filter @instrum-music/instruments verify src/families/<family>.ts
   ```
   `verify` renders every articulation, a chord, every demo, and sweeps every
   variable at min/max/options. It fails on unknown params/articulations, NaN
   samples, silent articulation/demos, slow renders and invalid metadata.
   Iterate until every instrument PASSes; aim for zero warnings.
6. **Update docs if relevant** (e.g. instrument counts in README) and mention
   the new id/articulations in your summary.

## `render(ctx)` rules

- Buffer length: `ctx.samples = ceil((gate + tail) × sampleRate)`; write only
  inside it. `ctx.work` is a zeroed mono scratch buffer of the same length.
- Use `ctx.sampleRate` everywhere — never assume 44.1k or 48k.
- Determinism: use `ctx.rng`, never `Math.random()` or `Date.now()`. No module
  state mutated between notes.
- Velocity must shape loudness **and** timbre; return immediately when
  `ctx.velocity <= 0` (or near). Guard against division by zero; clamp filter
  cutoffs to `[10, sampleRate × 0.45]`.
- Fade tails or design decays to reach zero before buffer end; fade the last
  few milliseconds so nothing clicks.
- Performance matters (browser renders on the main thread): aim < 150 ms per
  note, < 1.5 s per demo. Use `ModalSynth` / `karplusStrong` / short oscillator
  loops / `SVF`; avoid per-sample `Math.exp`/`Math.pow` in nested loops,
  precompute envelopes and early-exit decayed modes.
- Peak target per single note roughly 0.3–0.8 in `ctx.out`; the engine
  normalizes and mixes. Don't rely on master normalization to fix internal
  balance between layers.

## DSP quick reference (all exported from `@instrum-music/core`)

- **Oscillators:** `oscSine(phase)`, `oscSaw(phase, inc)`, `oscSquare(phase, inc)`,
  `oscPulse(phase, inc, width)`, `oscTriangle(phase)`, `advancePhase(phase, inc)`.
  (phase ∈ [0,1), `inc = freq / sampleRate`, polyBLEP band-limited.)
- **Noise:** `new Noise('white' | 'pink' | 'brown', ctx.rng).next()`.
- **Envelopes:** `adsr(t, gate, {attack,decay,sustain,release})`,
  `gateEnv(t, gate, attack, release)`, `percEnv(t, attack, tau)`,
  `expDecay(t, tau)`, `t60Decay(t, t60)`, `applyFade(buf, sr, in, out)`,
  `smoothstep(e0, e1, x)`.
- **Filters:** `new Biquad(sr, type, freq, q, gainDb)` (`.set`, `.process`),
  `new SVF(sr, 'lp'|'bp'|'hp'|'notch')` with per-sample `.process(x, cutoff, q)`,
  `new OnePole(sr, cutoff)`, `new DCBlocker()`.
- **Delay:** `new DelayLine(maxSeconds, sr)` (`.write`, `.read(samples)`,
  `.readSeconds`, `.tick`), `CombFilter`.
- **Physical:** `new ModalSynth(sr, attackSec)` → `.add(freq, amp, decayT60,
  phase)` → `.render(seconds)`; `karplusStrong({ sampleRate, frequency,
  duration, decay, damping, brightness, pickPosition, excitation, rng })`.
- **Reverb/effects (buffer-level):** `reverb(left, right, { sampleRate, rt60,
  damping, preDelay, ... })`, `applyFilter`, `applyEcho`, `applyChorus`,
  `applySaturation`, `applyTape`, `applyBitcrush`, `normalizeStereo`,
  `applyStereoFade`, `applyFade`, `peakOf`.
- **Math:** `clamp`, `clamp01`, `lerp`, `mapRange`, `smoothstep`, `TAU`,
  `dbToGain`, `centsToRatio`, `softClip`, `saturate`, `panGains`.

## Adding environments or changing core

- Environments live in `packages/core/src/engine/environments.ts`; register
  with `defineEnvironment({ id, name, description, params, tail, process(buffer, ctx) })`.
  `process` mutates the full stereo mix (including its tail) in place; `tail`
  appends seconds to the bus. Add to `BUILTIN_ENVIRONMENTS`.
- After any core change: `pnpm --filter @instrum-music/core build` and
  `pnpm --filter @instrum-music/core test` (core tests cover primitive behaviour and
  engine semantics — extend them when you change engine behaviour).
- Engine rendering semantics: `renderComposition(input, options)` is documented
  in `packages/core/src/engine/render.ts`; deterministic per-voice seed is
  derived from seed + track/event index + note + articulation.

## Pitch & timing conventions

- C4 = MIDI 60 = 261.6256 Hz at a4 = 440; `ctx.frequency` already includes
  `a4`, per-note `bend` (semitones) and `detune` (cents).
- Note names: `'C4'`, `'F#3'`, `'Bb2'`, `'C-1'`. Note events accept MIDI numbers too.
- `at`/`duration` are in beats; `time`/`durationSec` in seconds override them.
- Drum/percussion instruments ignore `ctx.note` and choose the piece from
  `ctx.articulation`.
- `ctx.tail` does not exist; the tail comes from the definition's `tail`.

## Quality bar for PRs

- New instrument passes full `verify` with zero failures and (ideally) zero
  warnings; typecheck is clean; `pnpm --filter @instrum-music/instruments test` passes.
- No edits to reference instruments or unrelated files; keep the diff focused.
- Public names/articulations are musical, consistent and documented; demos are
  tasteful and demonstrate the instrument's range.
