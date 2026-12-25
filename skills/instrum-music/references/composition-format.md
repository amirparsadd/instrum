# Instrum composition format — reference

Complete field-by-field reference for the JSON accepted by
`instrum render song.json -o song.wav`. Also valid as the object passed to
`renderComposition()` from `@instrum-music/core`.

## Three equivalent shapes

1. **Score** (one instrument):
   ```json
   { "instrument": "rhodes", "bpm": 90, "params": {}, "events": [] }
   ```
2. **Composition** (multi-track):
   ```json
   { "bpm": 90, "environment": "studio", "tracks": [{ "instrument": "rhodes", "events": [] }] }
   ```
3. **Environment object**: `{ "id": "hall", "params": { "mix": 0.35, "size": 1.2, "tone": 0.55 } }`.

`events` may also be named `notes` (CLI converts it).

## Top-level fields

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `title` | string | — | Shown in summaries; optional |
| `bpm` | number > 0 | `120` | Converts beats → seconds: `seconds = beats × 60 / bpm` |
| `a4` | number > 0 | `440` | A4 tuning in Hz (e.g. `432` for baroque-ish) |
| `beatsPerBar` | number | `4` | Metadata only; the engine ignores it |
| `duration` | number (beats) | — | Optional minimum length; pads the piece if shorter |
| `environment` | string \| object | dry | Space applied to the final stereo mix |
| `tracks` | Track[] | — | Required in a multi-track composition, non-empty |
| `instrument` | string | — | Score shorthand: replaces `tracks` |
| `events` | NoteEvent[] | — | Score shorthand: note events for `instrument` |

## Track fields

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `instrument` | string | required | Id from `instrum list --json` |
| `events` | NoteEvent[] | required | Can be empty (renders silence) |
| `name` | string | — | Label only |
| `params` | object | — | Variable overrides for every note in this track. Keys must exist in the instrument's `params`; numeric values are clamped into range |
| `articulation` | string | instrument default | Default articulation for events in this track |
| `gain` | number | `1` | Linear track gain (multiplied with note gain and instrument trim) |
| `pan` | number `-1..1` | `0` | Stereo balance; attenuates the far channel (no boost) |

## NoteEvent fields

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `note` | string \| number | required | `"C4"` = 60, `"A4"` = 69, `"F#3"` = 54, `"Bb2"` = 46, `"C-1"` = 0. MIDI numbers accepted (range −24..180) |
| `at` | number (beats) | `0` | Start position. Must be ≥ 0 |
| `time` | number (seconds) | — | Overrides `at` when present |
| `duration` | number (beats) | `1` | Gate length. Sustained instruments release after this; percussion ignores it |
| `durationSec` | number (seconds) | — | Overrides `duration` when present |
| `velocity` | number | `0.8` | `0..1` (values above 1 are interpreted as MIDI 0..127, e.g. `100` → `0.787`). `0` is silent |
| `articulation` | string | track → default | Must be a declared articulation id |
| `params` | object | — | Per-note variable overrides (override track + defaults) |
| `pan` | number `-1..1` | track pan | Stereo position |
| `gain` | number | `1` | Linear note gain |
| `bend` | number (semitones) | `0` | Constant pitch offset applied to the whole note |
| `detune` | number (cents) | `0` | Fine pitch offset; `+100` = one semitone |

The engine clamps gate to at least 0.01 s. Voice buffer length = `gate + instrument.tail`
seconds. Per note the voice `ctx.frequency` is computed from
`a4 × 2^((note + bend + detune/100 − 69)/12)`.

## Environments

`instrum envs --json` gives the live list with params. Built-ins:

| Id | Character |
| --- | --- |
| `dry` | no processing |
| `studio` | tight, controlled room (very short) |
| `room` | natural small room |
| `chamber` | intimate wood-panelled recital room |
| `hall` | concert hall — wide, blooming, ~2.8 s × size |
| `cathedral` | huge stone space, very long tail |
| `plate` | bright, dense studio plate |
| `arena` | stadium: slap, long dark tail |
| `cave` | dark cavern with ping-pong echo |
| `outdoor` | open air with light slapback |
| `underwater` | low-passed, chorus-wobbling dream space |
| `lofi` | tape wow/flutter, saturation, hiss, small room |
| `radio` | vintage radio band + warm distortion |
| `ethereal` | bright ambient shimmer cloud with long tail + echo |

Standard variables on every non-dry environment: `mix` (0..1, wet amount —
**not** a dry/wet crossfade; dry always stays full), `size` (0.4..2.5, scales
decay and time-based effects), `tone` (0..1, darkness/brightness). Environment
overrides go in `environment.params`.

## Rendering options (CLI flags ↔ RenderOptions)

| CLI flag | Option | Default | Effect |
| --- | --- | --- | --- |
| `--sample-rate <hz>` | `sampleRate` | 48000 | 8000..192000 |
| `--bit-depth <16\|24\|32>` | — (WAV only) | 16 | 32 = 32-bit float WAV; 16/24 = PCM with TPDF dither |
| `--no-dither` | — | dither on | Disable dither |
| `--env <id>` | `environment` | song value | Overrides song environment; `dry` disables |
| `--bpm <n>` | — | song `bpm` | Tempo override |
| `--no-normalize` | `normalize: false` | true | Keep raw levels (peak may exceed 1.0 in float; WAV PCM clips) |
| `--master-gain <g>` | `masterGain` | 1 | Linear gain applied after environment, before normalization |
| `--tail <sec>` | `tail` | 0.25 | Extra silence after the last voice + environment tail |
| `--seed <s>` | `seed` | 1 | Changes noise/randomness deterministically |
| `--stats` | — | — | Prints JSON stats after rendering |

**Trailing silence trimming:** after all processing, silence quieter than
−80 dB relative to the peak is trimmed from the end, keeping 60 ms plus an 8 ms
safety fade. This makes the WAV duration shorter than the nominal
`last_event_end + tail + env_tail` — that's expected. Max render length is 900 s
(adjustable via `maxDuration` in `RenderOptions`).

## Output stats (`--stats`)

```json
{
  "title": "Rain on Glass",
  "instruments": ["piano-grand", "string-ensemble"],
  "tracks": 2,
  "events": 14,
  "output": "song.wav",
  "bytes": 1234567,
  "durationSec": 21.4,
  "sampleRate": 48000,
  "bitDepth": 16,
  "peakDb": -1.0,
  "rmsDb": -18.7,
  "crestDb": 17.7,
  "dcOffset": 0.00001,
  "nonFinite": 0,
  "silent": false,
  "renderMs": 842
}
```
