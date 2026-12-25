---
name: instrum-music
description: Compose and import music with Instrum — the DAW for your agents, a sample-free engine with 74 synthesized instruments, articulations, environments, MIDI / Guitar Pro / MusicXML import, and agent skills. Use when asked to compose, render, import (MIDI, GP3–GP7, MusicXML), produce, or generate music or audio (WAV) for songs, jingles, game or app soundtracks, podcasts, videos, ringtones, demos, or background loops — or whenever a task needs original audio or an editable score made without samples.
---

# Instrum: generate music with code

Use Node.js 22.12 or newer. Run the CLI with npx from the project folder.

```bash
npx instrum styles --json
npx instrum make lofi --mood warm --seconds 30 -o bed.wav --json
```

Choose the closest style and let its defaults handle the band and mix.
Only add `-i piano,bass,drums` to replace the band. Use `--seed` for variations.
Use `--plan --json` for a file-free preview. `--seconds` rounds to whole bars
before audio tails. Read the actual duration and file paths from the result.
For precise arrangement requests use `--score-only`, edit the JSON, then render.
The interactive wizard is for people. Agents should use `make` without prompts.

## Importing existing scores (MIDI, Guitar Pro, MusicXML)

When the user already has a `.mid`, Guitar Pro (`.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp7`) or MusicXML file, import it instead of transcribing by hand:

```bash
npx instrum import song.mid -o song.json --json       # MIDI
npx instrum import riff.gp5 -o riff.json --json       # Guitar Pro 3–7
npx instrum import band.musicxml -o band.json --json  # MusicXML
npx instrum render song.json -o song.wav
```

The output is a normal composition JSON you can edit and render. The `--json` result lists each imported track with its assigned `instrument` (General MIDI programs map to built-in instruments; channel 10 becomes `drum-kit`, or pass `--drums drum-808`), tempo, time signature and `warnings` (stray note-offs, hanging notes, baked tempo changes). If the source changes tempo, note events use `time` / `durationSec` in seconds instead of `at` / `duration` — keep those fields untouched and render. Existing output files are protected unless you pass `--force`.

## Manual composition workflow

1. **Understand the brief.** Decide: mood/genre, tempo, length (seconds or bars),
   instrumentation, whether it should loop, and whether it's a jingle, bed,
   full song, game loop, etc. For vague requests, make confident, tasteful
   choices and deliver a complete piece — don't interrogate the user.
2. **Discover the palette.**
   ```bash
   npx instrum list --json
   npx instrum inspect <instrument-id> --json     # variables, articulations, demos
   npx instrum envs --json                       # spaces & effects
   ```
   Pick 3–7 instruments that fit. Read their `params` (variable keys, ranges,
   defaults) and `articulations` before writing any events.
3. **Plan the arrangement** on paper first:
   - tempo (BPM), length in beats (`beats = seconds × bpm / 60`), form
     (e.g. intro 4 · A 8 · B 8 · A' 8 · outro 4),
   - layers: rhythm, bass, harmony, lead melody, counter-melody, ear candy,
   - register spread, stereo placement, one shared environment.
4. **Write `song.json`** (format below). Use real musical ideas: motifs,
   call-and-response, chord progressions, grooves with dynamics — not random
   notes. Vary velocities, use articulations deliberately, add rests.
5. **Render and inspect.**
   ```bash
   npx instrum render song.json -o song.wav --stats
   ```
   `--stats` prints duration, peak, RMS, render time as JSON. Check it: right
   length? rendered quickly? no errors? Listen if you can (play the file);
   otherwise reason about the arrangement from the event data.
6. **Iterate.** Fix muddiness (too much in 100–400 Hz), thin melody, busy
   sections, or flat dynamics. Re-render until the structure and balance feel
   right. Keep the best version.
7. **Deliver** the WAV path, the song JSON, a one-paragraph description of what
   you made, and how to re-render it.

Optional extras:
- `instrum demo <instrument-id> -o demo.wav` — render an instrument's built-in
  demo to hear what it can do.
- `instrum init my-song --instrument rhodes` — scaffold a starter JSON;
  add `--ts` for a runnable TypeScript script.
- `instrum play song.json` — render and play through the system audio player.

---

## Composition JSON format

```json
{
  "title": "Rain on Glass",
  "bpm": 84,
  "a4": 440,
  "environment": "hall",
  "tracks": [
    {
      "instrument": "piano-grand",
      "name": "Felt piano",
      "gain": 1,
      "pan": 0,
      "params": { "brightness": 0.42, "sustain": 0.62 },
      "events": [
        { "note": "C3", "at": 0, "duration": 4, "velocity": 0.56, "articulation": "pedal" },
        { "note": "G3", "at": 0, "duration": 4, "velocity": 0.45, "articulation": "pedal" },
        { "note": "E4", "at": 1, "duration": 2, "velocity": 0.62, "params": { "brightness": 0.6 } }
      ]
    },
    {
      "instrument": "string-ensemble",
      "gain": 0.6,
      "pan": -0.15,
      "params": { "brightness": 0.45 },
      "events": [
        { "note": "C3", "at": 16, "duration": 8, "velocity": 0.5, "articulation": "swell" }
      ]
    }
  ]
}
```

### Top level

| field | meaning |
| --- | --- |
| `title` | optional display name |
| `bpm` | tempo; **`at` and `duration` are measured in beats** (default 120) |
| `a4` | tuning reference in Hz (default 440) |
| `beatsPerBar` | metadata for readability, default 4 (optional) |
| `duration` | optional minimum length in beats |
| `environment` | `"hall"` or `{ "id": "hall", "params": { "mix": 0.4 } }` (see `instrum envs`) |
| `tracks` | array of tracks (at least one) |

A single-instrument shorthand also works:
`{ "instrument": "rhodes", "bpm": 90, "environment": "tremolo", "events": [...] }`.
Both `events` and `notes` are accepted as the event array name.

### Track

| field | meaning |
| --- | --- |
| `instrument` | **required** instrument id from `instrum list` |
| `events` | **required** array of note events |
| `name` | optional label |
| `params` | variable overrides applied to every note in the track (keys from `instrum inspect`) |
| `articulation` | default articulation for notes in this track |
| `gain` | linear gain multiplier (default `1`, e.g. `0.5` quieter, `1.3` louder) |
| `pan` | stereo position `-1` (left) … `0` (center) … `1` (right) |

### Note event

| field | meaning |
| --- | --- |
| `note` | **required** note name (`"C4"`, `"F#3"`, `"Bb2"`) or MIDI number (`60` = C4, `69` = A4) |
| `at` | start position **in beats** (default `0`) |
| `duration` | gate length **in beats** (default `1`). Sustained instruments play for this long then release; drums ignore it |
| `velocity` | `0..1` (default `0.8`); shapes loudness and (for good instruments) timbre. Vary it! `0.3` soft → `1.0` hard |
| `articulation` | playing technique id from `instrum inspect` (falls back to track/default) |
| `params` | per-note variable overrides, e.g. `{ "brightness": 0.8 }` — highest priority |
| `pan` | per-note stereo position `-1..1` (overrides track pan) |
| `gain` | per-note linear gain multiplier |
| `bend` | pitch offset in semitones for the whole note (e.g. `-2` = two semitones down) |
| `detune` | fine pitch offset in cents (`+50` = quarter-tone up) |
| `time` / `durationSec` | absolute seconds alternatives that override `at` / `duration` (rarely needed) |

**Timing:** everything is in beats. At 120 BPM one beat = 0.5 s; a 4/4 bar = 4
beats. Swing/humanise by nudging `at` (e.g. off-beat 8th at `0.58` instead of
`0.5`). Slight timing and velocity variation between repeated notes is what
makes programmed music feel alive.

**Chords / strums:** there is no chord primitive — add one event per note.
Strum by offsetting each note by `0.02–0.05` beats. Drums/percussion choose
the piece with `articulation` (check `instrum inspect drum-kit`); their `note`
is ignored, so `"note": 60` is conventional.

**Environments** (common ids): `dry`, `studio`, `room`, `chamber`, `hall`,
`cathedral`, `plate`, `arena`, `cave`, `outdoor`, `underwater`, `lofi`,
`radio`, `ethereal`. Each has `mix` (0..1 default), `size` (0.4..2.5, default
1) and `tone` (0..1). Override per song: `"environment": { "id": "hall", "params": { "mix": 0.3, "size": 1.3 } }`.
Use **one** environment for cohesion; typical mixes are 0.15–0.4 for rhythmic
material, 0.3–0.55 for ambient/orchestral. Verify environment ids with
`instrum envs`.

**Levels:** final mix is peak-normalized to about −1 dBFS by default
(`--no-normalize` disables). Use track `gain` and `velocity` for balance:
lead 0.75–0.9, harmony 0.45–0.65, bass 0.7–0.9, drums 0.7–1.0, pads 0.35–0.55.
Too many simultaneous loud mid-range notes turns to mush — leave space.

---

## Arranging that sounds good

- **Form:** intro → A → B → A' → outro; introduce and remove layers every 4–8
  bars. A 30-second piece is usually ~16–24 seconds of ideas plus a ring-out.
- **Groove:** kick on 1 (and 3), snare/clap on 2 and 4, hats in between; add
  ghost notes and open hats for life. In 4/4 at 16th-note grid: positions
  `0, 0.25, 0.5, 0.75, ...`.
- **Harmony:** use 4–8 bar progressions with 7th/9th/add9 colours; voice-lead
  smoothly; keep bass roots in a low but audible register (E1–E3 on bass
  instruments, C2–C4 on piano).
- **Melody:** 2–4 bar motifs with repetition and variation; stepwise motion
  plus a few leaps; land on chord tones; give the melody velocity phrasing
  (accents on strong beats, softer passing notes) and articulation changes
  (legato/staccato/vibrato/grace notes).
- **Register separation:** keep your busiest parts in different octaves. One
  bass voice, one low-mid body, one mid harmony, one upper lead, plus air.
- **Texture:** sustained pads/strings for glue, plucked/piano for rhythm,
  light percussion or shakers for motion, one or two ear-candy events per
  section (bells, harp gliss, cymbal swell).
- **Dynamics:** arrangement builds by adding/removing layers and raising
  velocities; don't just turn gain up.
- **Loops:** for seamless loops, keep all events inside an exact bar count
  (e.g. 8 bars = 32 beats) and set `environment: "dry"` or a short room; avoid
  tails that spill far past the loop point, or render 2 loops and trim the
  first, keeping in mind taste.

For genre recipes read `references/composition-format.md` and the detailed
examples in the **instrum-compose** skill (install with
`instrum skills install`).

## Verifying output

- `instrum render song.json -o song.wav --stats` → succeeds, prints a JSON
  summary (`durationSec`, `peakDb`, `rmsDb`, `renderMs`, `events`, `instruments`).
- Sanity-check duration: expected seconds ≈ `(last event end in beats) × 60 / bpm`
  plus the instrument tail and reverb tail (Instrum trims trailing near-silence).
- If a render fails, the error names the track/event and lists valid options
  (e.g. `Unknown variable "brightnes". Available variables: …`). Fix and retry.
- Renders are fast (a few seconds for a multi-minute piece). If something is
  surprisingly slow (tens of seconds), you probably stacked many dense
  polyphonic tracks with long tails; simplify or reduce tracks.

## Library usage (TypeScript / Node / browser)

```ts
import { renderComposition, encodeWav, type Composition } from '@instrum-music/core';
import '@instrum-music/instruments'; // registers every instrument
import { writeFileSync } from 'node:fs';

const song: Composition = { bpm: 90, environment: 'hall', tracks: [ /* ... */ ] };
const audio = renderComposition(song, { sampleRate: 48000 });
writeFileSync('song.wav', encodeWav(audio, { bitDepth: 16 }));
```

`renderComposition` returns `{ left, right, sampleRate, duration, peak }` —
usable with Web Audio, or write it with `@instrum-music/core/node` (`writeWavFile`,
`renderToWavFile`).

## Do / don't

- **Do** run `instrum inspect <id> --json` for every instrument you use.
- **Do** use articulations and per-note `params` — they are what makes Instrum
  instruments sound real.
- **Do** keep drum pieces in `articulation` ids, not pitches.
- **Do** shape the piece's dynamics and arrangement; avoid random-note output.
- **Don't** invent instrument ids, articulation ids, variable keys or environment
  ids. The renderer throws instead of guessing — look them up.
- **Don't** put two instruments playing the same busy line in the same register
  and call it a day. Compose parts that complement each other.
- **Don't** modify the installed skill files unless the user asks.

## Expressive rendering and reference analysis

Run `instrum analyze reference.wav` for JSON estimates of onset, pitch in Hz,
RMS and low/high band RMS every 20 ms. Use a single clear melodic line.
Pitch is null for uncertain frames. This does not separate instruments.
Supported WAV input is mono/stereo PCM16/24/32 or float32, 8–192 kHz.

Example score for a picked note, slide and pull-off through an octave pedal:

```json
{
  "instrument": "electric-string",
  "effects": [
    {"type":"pitch","semitones":-12},
    {"type":"drive","amount":2,"mix":0.35},
    {"type":"eq","hz":220,"db":-2,"q":1},
    {"type":"cabinet","hz":2800},
    {"type":"compressor","thresholdDb":-15,"ratio":3}
  ],
  "events": [{
    "note":"E3","durationSec":1,
    "automation":{
      "pitch":[[0,0.2],[0.06,0]],
      "gain":[[0,1],[0.92,1],[1,0]],
      "tone":[[0,1],[0.3,0.6]],
      "params":{"brightness":[[0,0.8],[0.2,0.45]]}
    },
    "frets":[
      {"time":0.25,"technique":"slide","semitones":3,"duration":0.09},
      {"time":0.7,"technique":"pull","semitones":0}
    ],
    "harmonics":[{"level":1,"decay":0.5},{"level":0.4,"decay":2,"envelope":[[0,1],[0.5,0]]}]
  }]
}
```

All instruments accept note automation for pitch (±24 semitones), gain
(0–16 multiplier) and tone (0–1 logarithmic low-pass cutoff). Curves are
[seconds from note start, value] pairs in increasing time order with linear
interpolation and held endpoints. Effects run in order after track resonance
and before the shared room. Each accepts mix from 0 to 1. Pitch shifting uses
overlapping grains and may soften attacks. Use bend for constant retuning.

Only electric-string supports automation.params (brightness, damping, drive,
pick and release), frets and harmonics. Frets are nonoverlapping slide, hammer
or pull gestures within a single note. Targets are semitones relative to the
starting pitch. Times and spans are seconds. The oscillator keeps its phase.
Harmonics run from fundamental upwards (1–64). Each has a linear level,
exponential decay rate per second scaled by damping and an optional amplitude
curve. The pickup and effects may add overtones.
