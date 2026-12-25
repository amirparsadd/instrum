# @instrum-music/instruments

## 0.3.0

### Minor Changes

- cb4a026: Recalibrate the default variable values of 67 instruments against real recordings (pinned references plus additional samples, held-out validation). 7 instruments keep their previous defaults because the fit was marginal or did not generalise. Reports and caveats are in `tools/calibration-reports/`.
- 4e1366d: Add note automation, stereo track effects, a continuous electric string with fret gestures and harmonic envelopes, and monophonic WAV reference analysis.
- dc27bfa: Add VST3 support to the CLI: `instrum plugins scan|inspect|host` wraps the native `instrum-host` helper, and a composition track can carry `vst3` (plugin + normalized params) to render through an installed VST3 plugin alongside built-in tracks in `instrum render`. Add `Rng.fork()` and make instrument voices gate-invariant for 68–70 of 74 plugins by moving length-proportional noise/air-column draws onto forked streams and using absolute time for string bow pressure.
- 3d135fd: Finish VST3 integration: add `applyEnvironment()` to `@instrum-music/core` and apply the composition environment to the complete mix (built-in tracks + VST3 stems). Make instrument voices gate-invariant for all 74 instruments (forked RNG streams and absolute-time swells for voice-pad, choir, glass-harmonica, electric-string, strings and the air-column helpers), so the VST3 wrapper is sample-exact against `renderNote()` for 74/74 plugins at 0.25/0.9/1.6/3.0 s notes and 72/74 at 0.4 s.

### Patch Changes

- Updated dependencies [4e1366d]
- Updated dependencies [809d577]
- Updated dependencies [dc27bfa]
- Updated dependencies [3d135fd]
  - @instrum-music/core@0.3.0

## 0.2.0

### Minor Changes

- Improve connected phrasing, automatic guitar positions, and acoustic response across bowed strings, piano, guitars, drums, winds and choir. Existing scores may sound different with the same seed.

  Tune defaults for 59 instruments against recorded attacks, related sounds and synthesizer presets. The runtime remains sample-free.

### Patch Changes

- Updated dependencies
  - @instrum-music/core@0.2.0
