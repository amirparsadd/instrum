# Instrum native tooling

Two small C++ targets connect Instrum to the VST3 world:

| Directory | Artifact | What it does |
| --- | --- | --- |
| [`vst3/`](vst3/) | `Instrum-<id>.vst3` × 74 | One VST3 instrument plugin per built-in Instrum instrument |
| [`host/`](host/) | `instrum-host` | Headless VST3 host helper: scan, inspect and render any VST3 bundle offline |

Both are macOS targets today (the VST3 wrapper embeds Apple's system
JavaScriptCore; `instrum-host` makes the same assumption). The TypeScript
packages and `pnpm build` / `pnpm test` do not build anything here.

## Quick start

```sh
pnpm install
pnpm --filter @instrum/core build && pnpm --filter @instrum/instruments build
pnpm native:vst3:build     # generate 74 JS bundles + metadata, fetch VST3 SDK, build 74 .vst3
pnpm native:host:build     # build instrum-host
pnpm native:verify         # render every plugin through instrum-host and diff against renderNote()
```

`native:vst3:build` writes bundles to `native/vst3/build/VST3/Release/Instrum-<id>.vst3`
and (through the SDK's default post-build step) symlinks them into
`~/Library/Audio/Plug-Ins/VST3`, so a DAW on this machine picks them up
immediately. Generated bundles and metadata live in `native/vst3/generated/`
(gitignored). To build a subset:
`-DINSTRUM_VST3_ONLY=piano-grand,rhodes` on the `cmake -S native/vst3 …` step.

First configure takes ~40 s (clones only `base`, `cmake`, `pluginterfaces`,
`public.sdk` of the VST3 SDK at a pinned commit; no VSTGUI/docs). Afterwards an
incremental plugin rebuild is a relink (~1 s per plugin, parallel).

## 1. VST3 wrapper (`native/vst3/`)

**One `.vst3` per instrument, in C++. The DSP is not ported: the plugin embeds
the original TypeScript engine as a minified JS bundle and runs it on
JavaScriptCore.**

```
Instrum-piano-grand.vst3/
  Contents/MacOS/Instrum-piano-grand      # generic C++ runtime + this plugin's entry
  Contents/Resources/piano-grand.js       # @instrum/core + piano-grand + performance model + bridge
  Contents/Resources/moduleinfo.json
  Contents/Info.plist
```

- `scripts/generate.mjs` (Node + esbuild) bundles
  `bridge/entry.ts` + `@instrum/core` + one instrument (sources) into a ~35 KB
  script exposing `globalThis.__instrum.renderNote(requestJson)`. It mirrors
  `packages/instruments/src/index.ts`, including the `withPerformance` wrapper,
  so the plugin matches the published instrument exactly. It also emits
  `generated/meta/<cident>/plugin_meta.h` (parameter ranges/defaults/units,
  articulation list, FUIDs, display name) and `generated/plugins.cmake`.
- `src/entry.cpp` is the per-instrument VST3 factory (`BEGIN_FACTORY_DEF` +
  `DEF_CLASS2`, category `Instrument|Synth`); it includes the generated header.
- `src/plugin.cpp` is the generic `InstrumPlugin` (a `SingleComponentEffect`:
  processor + edit controller in one bundle, no custom UI, host generic editor).
  - **Parameters:** every instrument variable is a continuous `RangeParameter`
    in its real unit range, plus one `StringListParameter` (`id = 4096`) for the
    articulation. Only values that differ from the default are sent to the
    engine — defaults stay implicit because some instruments treat the presence
    of a parameter (e.g. guitar `fret`) specially. State is a versioned JSON-free
    binary chunk (magic `INSP`, normalized values + articulation).
  - **Audio:** stereo output, MIDI-in event bus, 32- and 64-bit float host
    buffers, sample-accurate note events. 16 voices. Offline/prefetch processing
    renders synchronously so bounces are deterministic and sample-exact.
  - **Realtime:** JS never runs on the audio thread. `RenderWorker` renders a
    note on a background thread; the audio thread mixes pre-rendered buffers and
    picks up results between blocks. The first buffer starts late by the render
    time, not glitched.
  - **Holding notes:** the engine renders a note for a known gate, so the plugin
    starts a note with a 0.5 s hold render and doubles the gate (1, 2, 4, 8, 16 s)
    while it is held, crossfading between renders. At note-off it re-renders
    with the exact held time and continues at the same position (later
    realtime renders are crossfaded over ~10 ms).
- `src/js_context.cpp` wraps a JavaScriptCore global context (system framework,
  no third-party runtime). `src/render_worker.*` is the worker thread with an
  async queue for realtime and a blocking call for offline rendering.

### Requirements & notes

- **JavaScriptCore JIT:** realtime-quality rendering needs the host process to
  carry `com.apple.security.cs.allow-jit` (+ `allow-unsigned-executable-memory`).
  Without it JavaScriptCore silently runs in interpreter mode (~20× slower) and
  notes take seconds to appear. `instrum-host` is signed with these
  entitlements; DAW plug-in host processes normally allow JIT too, but if a host
  does not, the plugin still works — just with long note latency.
- **Sustained / gate-normalised instruments are approximate in realtime VST3
  playback.** 72 of the 74 instruments size parts of their voice from
  `ctx.samples` / `ctx.duration` (envelopes, swells, vibrato normalised to the
  note length). Because the real gate is unknown until note-off, held-phase
  audio differs from a single render at the final gate; `pnpm native:verify`
  reports 44 sample-exact instruments, 30 "gate-length-dependent" approximations
  (worst: brass-section, french-horn, saxophone). Offline rendering through
  `instrum render` / `renderNote` is exact for all of them. A streaming voice
  API in `@instrum/core` would remove this limitation.
- Not yet done: CLAP/AU/AUv3 targets, Windows/Linux builds (the VST3 SDK part is
  portable; the JavaScriptCore choice is not), a custom editor (hosts show the
  generic slider view), MIDI CC mapping, sample-accurate parameter automation
  within a block (parameter changes apply to notes started afterwards).

## 2. Headless host helper (`native/host/`)

`instrum-host` loads any VST3 bundle through the official SDK hosting classes
(`Module`, `PlugProvider`) and drives it offline:

```sh
instrum-host scan [--path <dir>]... [--json]
instrum-host inspect <bundle.vst3 | name> [--class <substr>] [--json]
instrum-host render  <bundle.vst3 | name> --events <events.json> --out <out.wav> \
                      [--sample-rate 48000] [--block 256] [--seconds n] \
                      [--param <id>=<0..1>]... [--json]
```

- `<bundle.vst3 | name>`: a path, or a case-insensitive substring of a bundle /
  class name looked up in `$INSTRUM_VST3_PATH`, `~/Library/Audio/Plug-Ins/VST3`
  and `/Library/Audio/Plug-Ins/VST3` (plus `--path` directories).
- **scan** lists modules and classes (vendor, version, CID, category) without
  instantiating plugins. **inspect** instantiates the plugin and prints its
  parameters (id, title, units, default, current normalized value, step count,
  flags), audio output channel count and event inputs.
- **render** creates the plugin, applies `--param` values and `param` events,
  calls `setupProcessing` (offline, 32-bit float), `setActive`, then feeds
  blocks of MIDI events to `process()` and writes a 32-bit float stereo WAV.
  It prints a JSON summary (frames, seconds, tail, peak, RMS, finite).
- Events file — either convenient note form:
  ```json
  { "notes": [ { "time": 0.0, "duration": 0.5, "note": 60, "velocity": 100, "channel": 0 } ] }
  ```
  (`time`/`duration` in seconds; `velocity` 0–127 or a 0–1 float), or raw events:
  ```json
  { "events": [
      { "frame": 0, "type": "noteOn", "note": 60, "velocity": 100, "channel": 0 },
      { "frame": 24000, "type": "noteOff", "note": 60, "channel": 0 },
      { "frame": 12000, "type": "param", "id": 1, "value": 0.7 }
  ] }
  ```
- Default render length is `last event + plugin tail (≤ 30 s) + 0.25 s`; use
  `--seconds` to override.
- Building: `pnpm native:host:build` (CMake fetches the same pinned VST3 SDK
  into `native/host/build/_deps`).

### Not wired into `instrum` yet

The TS CLI does not call `instrum-host` yet. The planned integration:
`instrum plugins scan|list` wraps `scan`/`inspect`, and a score track may carry
`{ "vst3": { "id": "...", "params": { ... } } }`; `instrum render` then renders
built-in tracks with the TS engine and VST3 tracks through `instrum-host render`
and mixes the stems with the existing core mixer/environment/WAV encoder.

## Verification

`native/vst3/scripts/verify.mjs` (`pnpm native:verify`) renders one 0.4 s note
through every built `.vst3` using `instrum-host render` and compares the WAV
against `renderNote()` from `@instrum/core`:

```
VST3 wrapper verification: 44/74 plugins are sample-exact with renderNote() …
```

Piano, synths, drums, mallets, plucked instruments and most keys are
bit-identical (max diff ≤ 1 float32 ulp from velocity conversion). The 30
approximate ones are listed with their relative RMS difference; the release
region of those is verified to match exactly.

The Steinberg `validator` also runs automatically after each plugin links
(47/47 checks pass for every bundle, including 64-bit processing, state
round-trips and parameter automation), and can be run manually:
`native/vst3/build/bin/Release/validator path/to/Instrum-<id>.vst3`.

## Licensing

- `native/` code is MIT like the rest of the repository.
- The VST3 SDK is fetched by CMake and linked into the native binaries, not
  vendored. It is dual-licensed (GPLv3 or Steinberg proprietary); distributing
  compiled `.vst3`/`instrum-host` binaries requires complying with the Steinberg
  license. This does not affect the MIT TypeScript packages.
- JavaScriptCore is a macOS system framework.
