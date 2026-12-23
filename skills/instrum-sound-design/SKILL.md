---
name: instrum-sound-design
description: Dial in and customize Instrum instruments — choose articulations, set variables (brightness, resonance, breath, drive, decay...), use per-note variable overrides, and tune environments to design specific tones and textures. Use when a user asks for a particular sound, timbre, mood, or "make it sound like X", or when improving the sonic quality of an Instrum render.
---

# Sound design with Instrum

Every Instrum instrument is a tiny synthesizer with three expressive layers:

1. **Instrument** — the base voice (see `instrum list --json`).
2. **Variables (`params`)** — continuous/enum/boolean knobs that rewire the
   synthesis (brightness, decay, detune, drive, breath, resonance, ...).
3. **Articulations** — discrete playing techniques ("movements") that change
   *how* the instrument is played (pizzicato vs arco, muted vs open, growl vs
   subtone, kick vs snare, vowel shapes, filter modes...).
4. **Environment** — the shared space + colour after the mix (reverb, tape,
   chorus, echo, filtering).

**Discover, never guess:** `instrum inspect <id> --json` returns the exact
variables (with ranges/defaults/descriptions) and articulations. Use them in
`track.params`, `event.params`, and `event.articulation`.

## The workflow for a requested sound

1. Translate the adjective into synthesis terms:
   - "warm / soft / intimate" → lower `brightness`, higher attack/swell, lower
     velocities, softer articulation (`soft`, `legato`, `sultone`, `finger`),
     environment `room`/`chamber`/`lofi` with low mix.
   - "bright / cutting / aggressive" → higher `brightness`/`drive`/resonance,
     `marcato`/`bright`/`harmon-mute`/`growl`/`drive` articulations, higher
     velocities, `studio`/`plate` environment.
   - "huge / epic / distant" → long `size`, `hall`/`cathedral`/`arena` with mix
     0.4–0.6, long note durations, layered instruments in octaves.
   - "vintage / dusty" → `lofi`/`radio` environment, `detune` variable, lower
     fidelity articulations (muted, worn), moderate velocities.
   - "glassy / crystalline / dreamy" → `bell`/`harmonic`/`shimmer`/`flautando`/
     `glassy` articulations, `ethereal` environment, high notes with long
     durations, slight detune.
   - "funky / plucky / percussive" → short `duration` (0.25–0.5 beats), `muted`/
     `staccato`/`spiccato` articulations, medium-high velocities, tight `studio`
     environment.
2. Pick 1–3 candidate instruments whose description/tags fit. Inspect them.
3. **Explore cheaply:** `instrum render` is deterministic and fast. Try 2–3
   takes with different params/articulations; compare `--stats` (crest factor,
   RMS) and if you can, listen.
4. **Balance against the mix:** a chosen timbre must still leave room for the
   rest. Bright lead? Keep pads dark (brightness 0.3–0.45).
5. **Lock the design:** keep the final `params` in the track and write per-note
   `params` only for expressive exceptions (e.g. a brighter top note).

## Variables: what they usually do

Names vary per instrument — always read the actual descriptions — but common
patterns:

| Variable | Low value | High value | Use it for |
| --- | --- | --- | --- |
| `brightness`, `tone`, `cutoff` | dark, mellow, distant | bright, open, forward | matching mood; separating layers in frequency |
| `attack`, `bloom`, `swell` | immediate bite | gradual onset | pads vs plucks; brass swells; bowed crescendos |
| `decay`, `sustain`, `release` | short / staccato | long / resonant | groove tightness; ambient wash; gates |
| `damping`, `muted` | ringy, open | choked, thumpy | palm mutes, felt piano, ghosted drums |
| `detune`, `ensemble`, `width`, `spread` | narrow / centered | wide / shimmery / thick | doubling, chorusing, ensemble size |
| `resonance`, `buzz`, `growl` | smooth | nasal, edgy, rattly | character, aggression, world-instrument identity |
| `breath`, `air`, `noise`, `rosin` | clean, pure | breathy, noisy, textured | flutes, voices, bowed strings; realism |
| `drive`, `bite`, `grit` | clean | saturated, aggressive | rock/electronic edge; lo-fi colour |
| `vibratoDepth`, `vibratoRate` | straight tone | expressive wobble | solos, emotional strings/winds/voices |
| `body`, `resonator`, `wood` | thin / electric | warm, boxy, acoustic | acoustic realism, warmth, size |
| enum e.g. `wave`, `mode` | — | — | discrete flavour changes listed in `options` |
| boolean e.g. `sub`, `tremolo` | off | on | extra octave layer, modulation, etc. |

**Per-note overrides** are a superpower for expression without adding tracks:

```json
{ "instrument": "piano-grand", "events": [
  { "note": "C3", "at": 0, "duration": 4, "velocity": 0.5, "articulation": "pedal", "params": { "brightness": 0.35 } },
  { "note": "E4", "at": 1.5, "duration": 1.5, "velocity": 0.72, "params": { "brightness": 0.68, "hammer": 0.6 } }
] }
```

Use it for: brighter high notes, filtered "wah" notes, per-hit drum tuning
(`params: { tune: ... }`), vowel/detune changes, fade-like velocity shaping,
alternating pickups, etc.

## Articulations: movement palette

Articulations are not just presets — they change the playing mechanism and
often the envelope:

- **Sustained vs short:** `arco`/`legato`/`sustain` vs `spiccato`/`staccato`/
  `marcato`. Use long articulations on held notes and short ones on rhythmic
  pickups — even within one melody.
- **Percussive identities:** drums and mallets use articulations to choose the
  *piece* (`kick`, `snare`, `closed-hat`, `ding`, `tone`, ...). `note` is
  ignored for drums; verify with `inspect`.
- **Colour techniques:** `pedal`, `sordino`, `harmon-mute`, `subtone`,
  `flautando`, `ponticello`, `harmonic`, `bowed`/`bow`, `glassy`, `worn`,
  `growl`, `bend`, `slide`, `fall`, `glide`, `meend`, `meri`, `yuri`,
  `overblown`, `flutter`, `tremolo`.
- **Vowels as articulations** on `choir`/`voice-pad`/`vocoder` (`aah`, `ooh`,
  `ee`, `mm`, ...). Great for harmonic colour: combine `ooh` background choir
  with an `aah` lead.

**Motion/ornament tips:**
- Alternate two articulations (e.g. `natural` + `soft`, `kick` + `ghost`) for
  groove and phrasing.
- Use `bend`/`glide`/`slide` on phrase openings and ends, never every note.
- Combine `tremolo`/`roll` articulations on long notes at section peaks.
- Switch drum articulations to build fills (toms, rimshots, open-hats).

## Environment design

Environment params (check `instrum envs --json`): `mix` (wet level, dry stays
full), `size` (decay/scale, 0.4–2.5), `tone` (0 dark .. 1 bright).

| Desired space | Environment | Params starting point |
| --- | --- | --- |
| Tight, dry pop/EDM | `studio` or `dry` | `mix 0.12–0.2`, `size 0.8` |
| Cozy acoustic | `room` | `mix 0.25–0.32`, `size 0.9–1.1` |
| Small recital / strings | `chamber` | `mix 0.28–0.35`, `size 1.0` |
| Orchestral warmth | `hall` | `mix 0.3–0.42`, `size 1.0–1.3`, `tone 0.55` |
| Huge temple/choir | `cathedral` | `mix 0.35–0.5`, `size 1.2–1.6`, `tone 0.45` |
| Lush vocal/keys sheen | `plate` | `mix 0.25–0.35`, `size 1.0–1.2` |
| Stadium/epic drums | `arena` | `mix 0.3–0.4`, `size 1.1–1.4` |
| Mysterious, dark | `cave` | `mix 0.35–0.45`, `size 1.0–1.3`, `tone 0.3` |
| Open-air / folk | `outdoor` | `mix 0.18–0.26`, `size 1.0` |
| Dreampop/submerged | `underwater` | `mix 0.45–0.6`, `size 1.0` |
| Cassette nostalgia | `lofi` | `mix 0.25–0.35`, `size 0.9`, `tone 0.5` |
| Old radio / megaphone | `radio` | `mix 0.1–0.2`, `size 0.8` |
| Weightless ambient | `ethereal` | `mix 0.45–0.6`, `size 1.1–1.5`, `tone 0.55` |

- Time-based effects (echo/chorus) are part of some environments (`cave`,
  `arena`, `outdoor`, `underwater`, `lofi`, `ethereal`); choose accordingly.
- `mix` above ~0.5 on short dry rhythm tracks will smear them — keep rhythm
  sections 0.15–0.3 and let pads/leads sit in more space.
- Use one environment per composition for cohesion. Vary `size`/`tone` instead
  of stacking new reverbs. For A/B tests render the same song with two
  `--env` overrides.

## Ready-made recipes (verify ids/vars with `inspect` before use)

- **Felt piano, close and intimate:** `piano-grand`, env `{id:"room", params:{mix:0.22,tone:0.35}}`, track params `{brightness:0.28, tone:0.45, hammer:0.25, sustain:0.65}`, articulations `soft` / `pedal`, velocities 0.35–0.6.
- **Concert grand, cinematic:** `piano-grand`, `{brightness:0.62, tone:0.62, width:0.7}`, env `hall {mix:0.3}`, `pedal` on bass notes, `bright` on the melody climax.
- **Funk clav / wah rhythm:** `clavinet` (or `guitar-electric` clean with `drive`), short durations 0.2–0.35 beats, `wah` articulation, env `studio {mix:0.15}`.
- **Smoky jazz sax:** `saxophone`, `{brightness:0.45, breath:0.5}`, env `studio {mix:0.2, tone:0.4}`, alternate `subtone` (verse) and `natural`/`growl` (climax); add `fall` at phrase ends.
- **Epic string ostinato:** `string-ensemble` with `spiccato` on 16th notes, low-mid register, gain 0.6; layer `cello` marcato accents; env `hall {mix:0.36,size:1.25}`.
- **Lush pad bed:** `synth-pad` `{cutoff:1400, detune:0.6, attack:0.6, width:0.8}` + `pad-ambient` at gain 0.5; durations 8 beats; env `ethereal {mix:0.4}`.
- **Acid house bass:** `synth-bass` `{cutoff:0.35, resonance:0.85, filterEnv:0.8, decay:0.25, drive:0.5}`, `acid` articulation, 16th-note pattern with accents (velocity 0.95 on some, 0.55 on others); env `studio`.
- **Dusty lo-fi keys:** `rhodes` `{bell:0.3, drive:0.25, tone:0.4}`, chords with `soft`, env `lofi {mix:0.3}`, swing the offbeats.
- **Blade-runner bells:** `fm-bell` with `glass`/`bell`, long `duration`, high register, env `ethereal {mix:0.5,size:1.3}`, pan alternate notes ±0.35.
- **Massive taiko hit:** `taiko` `don` velocity 1.0 + `flam` 0.02 beats before, env `arena {mix:0.36,size:1.2}`, plus `cave`-like low pulse from `synth-bass` `sub`.
- **Ghostly choir:** `choir` `ooh` for bed + separate `choir` track `aah` for swells at gain 0.5, env `cathedral {mix:0.42,size:1.2}`.
- **Retro game music:** `chip-synth` `pulse` lead + `arp` chords + `triangle` bass on separate tracks, `drum-808` hats/snare or chip `noise`; env `dry` or `room {mix:0.12}`.

## Debugging a sound

- **Too quiet / buried:** raise the track `gain`/velocity, or better, lower competing tracks; check crest factor (`--stats`) — huge crest means a peaky part got normalized down.
- **Too harsh:** lower `brightness`/`drive`/`resonance`, lower velocities, add/raise a warm low-mid layer (e.g. `rhodes` soft or `cello` arco low), or use a darker environment (`tone` lower).
- **Too muddy:** remove low chord extensions (keep roots off octave 2 when a bass is present), lower pad gain, shorten decays, reduce `size`.
- **Doesn't sound like the instrument:** check you're using a fitting articulation (e.g. default might be `natural` but you need `finger`/`soft`/`pedal`), and check variables are being overridden unintentionally by track-level params.
- **Silent notes:** velocity 0, or a percussion articulation mismatch, or an extreme variable (e.g. cutoff at minimum) — inspect `--stats` and simplify params to defaults to isolate.

## Constraints

- Numeric variables are clamped to their range automatically; enum/boolean
  values must match exactly (options from `inspect`).
- Per-note `params` override track `params`, which override defaults. Unknown
  keys throw an error listing valid keys.
- Rendering must stay deterministic; don't introduce randomness outside the
  engine.
