---
"@instrum/core": minor
"@instrum/instruments": minor
"instrum": minor
---

Add VST3 support to the CLI: `instrum plugins scan|inspect|host` wraps the native `instrum-host` helper, and a composition track can carry `vst3` (plugin + normalized params) to render through an installed VST3 plugin alongside built-in tracks in `instrum render`. Add `Rng.fork()` and make instrument voices gate-invariant for 68–70 of 74 plugins by moving length-proportional noise/air-column draws onto forked streams and using absolute time for string bow pressure.
