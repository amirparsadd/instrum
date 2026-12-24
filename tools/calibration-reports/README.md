# Instrument calibration reports

Per-instrument calibration of the default variable values in `packages/instruments`
against real recordings. See [SUMMARY.md](SUMMARY.md) for the table of all 74
instruments (67 changed, 7 left untouched), and `<instrument>.json` for that
instrument's fitted values, losses and caveats.

## How it was produced

Each instrument was handled independently (74 subagents, DeepSeek V4.1 Flash at
high reasoning, 5 in parallel):

1. **Reference recordings** — the pinned excerpts from `tools/references.json`
   (sha256-verified) plus additional real recordings found online (VSCO-2-CE,
   VCSL, University of Iowa MIS, FreePats, Freesound CC0/CC-BY previews, museum /
   university sample libraries, CC0 SoundFonts for synthesizers). Every
   instrument's sources are listed in its agent's `sources.json` in the run
   workspace; the reports here only keep the outcome and metrics.
2. **Fit** — `uv run tools/calibrate.py manifest.json --blind <dir>` on the fit
   split (3 numeric controls, sometimes 4–5, chosen from the instrument's exposed
   parameters). Loss = spectral + envelope + partial + pitch-spread feature
   distance used by the existing calibration tool.
3. **Held-out validation** — the fitted candidate was scored on recordings not
   used for fitting. Defaults were applied only when the improvement was clear
   and confirmed on held-out rows; otherwise the agent reported "no change".
4. **Guard rails** — only `default:` numbers in the instrument's own `params`
   array were edited (no synthesis code, shared helpers or other files). Each
   edit was checked with the source-level `check.mts` (deterministic, finite,
   gate-invariant held phase, values within `min..max`).

## Results

- **67 instruments** received calibrated default values; **7** kept their
  defaults because the fit was marginal or failed held-out validation
  (`djembe`, `fm-bass`, `french-horn`, `guitar-acoustic`, `guzheng`, `tuba`,
  `violin`).
- Typical held-out loss reduction for changed instruments: roughly 5–35 %.
- After applying the changes: `pnpm build` / `pnpm typecheck` / `pnpm test`
  pass, `pnpm verify:instruments` passes all 74 instruments (1586 renders), and
  the VST3 wrapper verifies 72–74/74 sample-exact against `renderNote()`.

## Caveats

- Calibration compares **spectral/envelope features**, not listening tests. The
  `blind/` A/B pairs for each instrument are in the run workspace, not in the
  repository.
- Some fitted values sit on a `min`/`max` boundary, which usually means the
  model's reachable range still falls short of the real instrument (e.g. the
  noise floor for breath, or decay length for bells/pianos).
- Several synthesizers and ethnic instruments had no freely usable acoustic
  single-note recordings; their fits used SoundFont / software-synth or
  related-instrument samples and are weaker evidence.
- Some pinned labels in `tools/references.json` were audibly wrong by an octave
  or more; agents re-labelled rows from measured pitch inside their own
  manifests (the pinned file was not modified).
- A few structures remain outside parameter reach (e.g. inharmonic bell
  partials, noise floor in winds, hard-coded attack shapes). Those are noted in
  each result's `notes`.
