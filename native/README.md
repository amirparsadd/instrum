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
pnpm --filter @instrum-music/core build && pnpm --filter @instrum-music/instruments build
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
  Contents/Resources/piano-grand.js       # @instrum-music/core + piano-grand + performance model + bridge
  Contents/Resources/moduleinfo.json
  Contents/Info.plist
```

- `scripts/generate.mjs` (Node + esbuild) bundles
  `bridge/entry.ts` + `@instrum-music/core` + one instrument (sources) into a ~35 KB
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
  - **Gate invariance:** the held part of a voice is sample-identical whatever the
    gate is for all 74 instruments, so the hold/extend/release splice reproduces a
    single `renderNote(gate = heldTime)` exactly. This came from fixes in the
    instruments: shared helpers and noise generators draw from forked RNG streams
    (`rng.fork()`) instead of shifting the main stream by length-proportional
    amounts, and the length-normalised shaping (string bow pressure, the pad and
    choir swells, the glass-harmonica arc, the electric-string pick noise, the
    air-column walk) now uses absolute time or a forked stream. Only
    release-time gestures (falls, drops, swells, birls, rolls, tremolos and the
    guitars' 90 ms pre-release glide) stay length-aware by design.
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
- **Realtime exactness:** `pnpm native:verify` reports **74/74 sample-exact
  plugins** at `--gate=0.25`, `0.9`, `1.6` and `3.0`, and 72/74 at `--gate=0.4`
  (the two guitars differ by ~1 % there because a 0.4 s note ends inside the
  hold render's own 90 ms pre-release glide; gates between the hold-gate steps
  and inside that glide window behave the same). Release-time articulations
  (e.g. a saxophone `fall`, a didgeridoo `drop`, a brass `swell`, a bagpipe
  `birl`) are length-aware by design — like a pitch-bend gesture that happens
  just before note-off — and are approximate in realtime; the offline
  `renderNote` is exact for all of them.
- Not yet done: CLAP/AU/AUv3 targets, Windows/Linux builds (the VST3 SDK part is
  portable; the JavaScriptCore choice is not), a custom editor (hosts show the
  generic slider view), MIDI CC mapping, sample-accurate parameter changes
  inside a block (changes apply to notes that start after them in the next
  block, not to notes already sounding).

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

### Wired into the CLI

`instrum plugins` and `instrum render` use `instrum-host` (found through
`$INSTRUM_HOST`, the repo build at `native/host/build/instrum-host`, or `PATH`):

```sh
npx instrum plugins scan [--json] [--path dir]        # installed VST3s
npx instrum plugins inspect Instrum-piano-grand       # parameters + ids
npx instrum plugins host                              # path of the helper

npx instrum render song.json -o song.wav
```

A composition track renders through a VST3 plugin when it has a `vst3` field
instead of `instrument`:

```json
{
  "title": "My song", "bpm": 100, "environment": "studio",
  "tracks": [
    { "instrument": "bass-electric", "events": [ ... ] },
    { "name": "Piano", "vst3": "Instrum-piano-grand", "gain": 0.9, "pan": -0.15,
      "events": [ { "note": 60, "at": 0, "duration": 1, "velocity": 0.8 } ] },
    { "vst3": { "plugin": "Instrum-drum-kit", "params": { "4096": 0.077 } },
      "events": [ { "note": 60, "at": 0, "duration": 0.25, "velocity": 0.95 } ] }
  ]
}
```

- `vst3` is either a string (`plugin`) or `{ plugin, class?, params? }`.
  `plugin` is a bundle path, a bundle name like `Instrum-piano-grand`, or any
  substring of an installed plugin/class name (resolved by `instrum-host`).
- `params` maps a parameter id (`"4096"`) or title (`"Brightness"`) to a
  normalized 0..1 value. For Instrum plugins id `4096` is the articulation
  selector and its value is `articulationIndex / (articulationCount - 1)`.
- Track `gain` and `pan` follow the engine's balance law. Events accept note
  numbers or names, `velocity` 0..1 (or 0..127) and beat (`at`/`duration`) or
  second (`time`/`durationSec`) timing.
- `instrum render` renders built-in tracks with the TypeScript engine (with the
  composition's environment), renders each VST3 track offline through
  `instrum-host`, mixes the stems, trims trailing silence, peak-normalizes and
  encodes the WAV. `--sample-rate`, `--bit-depth`, `--no-normalize`,
  `--master-gain`, `--tail`, `--no-dither` and `-o -` work as usual.
- The composition's environment (`--env` / `environment`) is applied to the
  complete mix — built-in tracks and VST3 stems together — via
  `applyEnvironment()` from `@instrum-music/core`, appending the space's tail.
  Mixing VST3 tracks requires the native helper (macOS today); the pure library
  `renderComposition` rejects tracks with `vst3` and points to the CLI.
- Typed in `@instrum-music/core` as `Track.vst3?: string | Vst3TrackTarget`.

## Verification

`native/vst3/scripts/verify.mjs` (`pnpm native:verify`) renders a note through
every built `.vst3` using `instrum-host render` and compares the WAV against
`renderNote()` from `@instrum-music/core`. `--gate <seconds>` (default 0.4) and
`--only id,id` are supported:

```
--gate=0.25   74/74 plugins are sample-exact with renderNote() (within 1e-5)
--gate=0.4    72/74 (guitar-acoustic 1 %, guitar-nylon 1 % — pre-release glide)
--gate=0.9    74/74
--gate=1.6    74/74
--gate=3.0    74/74
```

Before the gate-invariance fixes the same check reported 44–46/74 exact with
errors up to 93 % (brass-section), 35 % (french-horn) and 31 % (saxophone).
Piano, synths, drums, mallets, plucked instruments and most keys are
bit-identical (max diff ≤ 1 float32 ulp from velocity conversion).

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
