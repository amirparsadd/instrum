---
"@instrum/core": minor
"@instrum/instruments": minor
"instrum": minor
---

Finish VST3 integration: add `applyEnvironment()` to `@instrum/core` and apply the composition environment to the complete mix (built-in tracks + VST3 stems). Make instrument voices gate-invariant for all 74 instruments (forked RNG streams and absolute-time swells for voice-pad, choir, glass-harmonica, electric-string, strings and the air-column helpers), so the VST3 wrapper is sample-exact against `renderNote()` for 74/74 plugins at 0.25/0.9/1.6/3.0 s notes and 72/74 at 0.4 s.
