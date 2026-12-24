---
"@instrum/core": minor
"instrum": minor
---

Add `renderNote()` to `@instrum/core`: render a single standalone note (with an optional `tail` override) without composing a score — deterministically, trimmed, and with the held portion identical across gates. Add the native C++ VST3 wrapper that turns each built-in instrument into its own `.vst3` plugin (JavaScriptCore worker-thread rendering, host parameters and articulation selector) and `instrum-host`, a headless VST3 scan/inspect/render helper. See `native/README.md`.
