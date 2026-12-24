# Instrum — native VST3 tooling (planned)

This directory is reserved for the C++ side of Instrum, which turns the built-in
instruments into VST3 plugins and lets scores use third-party VST3s. **Nothing
here is implemented or built yet** (milestone 1 shipped the restructure and the
MIDI / Guitar Pro / MusicXML importer in `packages/imports`). This file records
the agreed design so the work can start without re-deciding it.

## Targets

| Directory | Artifact | Purpose |
| --- | --- | --- |
| `vst3/` | `Instrum-<Instrument>.vst3` (one per built-in instrument) | Play any Instrum instrument inside a DAW or other VST3 host |
| `host/` | `instrum-host` CLI | Scan installed VST3s, report parameters, render notes/automation offline to stems for `instrum render` |

Toolchain on this machine: C++20, CMake, Xcode CLT, Node 26 (no Rust).

## 1. VST3 wrapper (`vst3/`)

**Decision:** one `.vst3` per instrument, written in C++, wrapping the existing
JavaScript engine rather than re-implementing the DSP.

- **Plugin format:** VST3 (Audio Effect / Instrument, single stereo output, MIDI
  input, no UI beyond the host's generic parameter editor) built against the
  official Steinberg VST3 SDK, fetched by CMake (not vendored).
- **Audio engine:** the instrument is bundled to one minified JS file with
  `esbuild`/`tsup` (`@instrum/core` + the single instrument, evaluated with
  `process.env`-free defaults). Each VST3 embeds its bundle as a binary resource.
- **JS runtime:** [QuickJS](https://bellard.org/quickjs/) (MIT, ~400 KB, no JIT)
  compiled into the plugin. One `JSContext` + `JSRuntime` per plugin instance.
  `render(ctx)` is called from the real-time process callback. To keep the audio
  thread allocation-free, the bridge pre-resizes the `Float32Array` scratch
  buffers (`work`, `out.left`, `out.right`) per block and only calls a
  pre-compiled `process(blockStartSec, ...)` entry point. If QuickJS timing in
  the audio thread proves unacceptable, the fallback is a lock-free worker
  render-ahead queue; decide with `pluginval` + a CPU benchmark before shipping.
- **Voice model:** allocate notes at MIDI note-on, store
  `{ note, velocity, articulation, gate, startFrame }` in a small fixed table;
  render each active note into the block at its frame offset. Only the first
  voice of each track is modeled; overlapping same-pitch notes are ref-counted.
- **Parameters:** generated from the instrument's `params` spec
  (`packages/instruments`) into VST3 `Parameter` objects in the normalized 0–1
  domain (with `toPlain`/`toNormalized` scaling). Articulation is exposed as one
  stepped enum parameter plus a MIDI channel/program-style note articulation
  trigger is out of scope. A `Program Change` is not required.
- **State:** versioned JSON chunk (instrument id, params, articulation) saved
  through `IComponent::getState` / `setState`.
- **Build:** `cmake -S native/vst3 -B native/vst3/build -DCMAKE_BUILD_TYPE=Release`
  then `cmake --build`; macOS `universal` (`arm64;x86_64`) via
  `CMAKE_OSX_ARCHITECTURES`, Windows x64 and Linux x86_64 from CI. A
  `generate-instruments` CMake/bun step reads the instrument list and emits the
  per-instrument manifest + JS bundles.
- **Verification:** `pluginval` at strictness 5–10, host smoke render in
  AudioPluginHost, and a null-render comparison against the reference WAV from
  the JS engine within a small tolerance.

## 2. Headless host helper (`host/`)

**Decision:** a native CLI helper that `instrum` (or the browser-free agent
workflow) calls to use third-party VST3s; the browser studio cannot host VSTs.

- **Format:** VST3 only (industry standard; no VST2).
- **Commands (JSON on stdout, `--json` always available):**
  - `instrum-host scan [--path <dir>...] [--json]` — search the OS VST3 folders
    plus `INSTRUM_VST3_PATH`, validate each bundle, return `{ id, name, vendor,
    version, path, isInstrument, parameters[] }`. Cache per bundle mtime/hash.
  - `instrum-host inspect <id>` — parameters with ranges/defaults, audio I/O
    layout and `IAudioProcessor` latency/tail.
  - `instrum-host render <id> --notes <events.json | midi file> --sample-rate 48000
    --seconds <n> --out <stem.wav>` — offline render through `IPluginFactory` /
    `IComponent` / `IAudioProcessor`, feeding MIDI note events, setting
    parameters, collecting stereo float output, writing a 32-bit float WAV.
- **Integration:** a score track may declare
  `{ "vst3": { "id": "...", "state": "<base64>", "params": { ... } } }`. `instrum
  render` splits tracks into built-in tracks (TS engine) and VST3 tracks (helper
  subprocess), then mixes all rendered stems with the existing core mixer,
  environment and WAV encoder. `instrum plugins scan|list` wraps the helper.
- **Sandboxing:** the helper runs as a child process per render so a crashing
  plugin cannot take down the CLI; timeouts and clear error messages.
- **Build:** same CMake setup; VST3 SDK hosting classes (no JUCE — avoids pulling
  a second GPL/commercial framework into an MIT repo).

## Licensing to settle before shipping binaries

- The VST3 SDK is dual-licensed (GPLv3 or Steinberg proprietary). Linking it into
  `vst3/` and `host/` has to be compatible with distributing those native
  binaries under MIT; keep the SDK as an external CMake dependency and document
  the binary license separately, or obtain the Steinberg license. This does not
  affect the MIT TypeScript packages.
- QuickJS is MIT. alphaTab (used by `@instrum/imports`) is MPL-2.0 and stays a
  normal package dependency; `@instrum/imports` itself is MIT.
