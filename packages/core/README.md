# @instrum-music/core

The deterministic, sample-free music engine behind [Instrum](../../README.md):
a composition renderer, an environment/effects rack, a WAV encoder and the DSP
toolkit that every instrument is built from. Runs in Node 20+ and the browser;
zero runtime dependencies.

```bash
npm install @instrum-music/core @instrum-music/instruments
```

## Render a song

```ts
import { encodeWav, renderComposition, type Composition } from '@instrum-music/core';
import '@instrum-music/instruments'; // registers all instruments

const song: Composition = {
  title: 'First light',
  bpm: 90,
  environment: { id: 'hall', params: { mix: 0.32 } },
  tracks: [
    {
      instrument: 'piano-grand',
      params: { brightness: 0.45 },
      events: [
        { note: 'C3', at: 0, duration: 4, velocity: 0.55, articulation: 'pedal' },
        { note: 'G3', at: 0, duration: 4, velocity: 0.5, articulation: 'pedal' },
        { note: 'E4', at: 1, duration: 2, velocity: 0.65 },
      ],
    },
  ],
};

const audio = renderComposition(song, { sampleRate: 48000 });
// audio: { left, right, sampleRate, channels: 2, duration, peak }
const wav = encodeWav(audio, { bitDepth: 24 }); // Uint8Array
```

Node helpers (`@instrum-music/core/node`):

```ts
import { renderToWavFile, writeWavFile } from '@instrum-music/core/node';
renderToWavFile('song.wav', song, { sampleRate: 48000 }, { bitDepth: 16 });
```

You can also pass a single-instrument **Score**
(`{ instrument, bpm?, environment?, params?, events }`) anywhere a Composition
is accepted; `notes` is accepted as an alias for `events` by the CLI.

## Composition model

A track normally names a built-in `instrument`. Tracks with a `vst3` field
(`{ vst3: "Instrum-piano-grand" }` or `{ vst3: { plugin, class?, params? } }`)
are rendered by the CLI (`instrum render`), which loads them through the native
`instrum-host` helper and mixes the stems; `renderComposition` itself rejects
them with a message pointing to the CLI.

- **Beats, not seconds.** `at` and `duration` are in beats at the song's `bpm`
  (default 120). `time` / `durationSec` override with absolute seconds.
- **Notes.** `note` is a MIDI number or name (`C4` = 60, `A4` = 69, `F#3`, `Bb2`).
  Pitch is `a4 × 2^((note + bend + detune/100 − 69) / 12)`.
- **Velocity** is 0..1 (above 1 is treated as MIDI 0..127). Instruments shape
  loudness *and* timbre with it.
- **Articulations** pick a movement; instruments validate the id. Percussion
  instruments ignore `note` and choose the piece via `articulation`.
- **Variables** come from each instrument's `params`. Resolution order:
  instrument defaults → track `params` → event `params` (unknown keys throw;
  numeric values are clamped to their range).
- **Environment** is applied once to the stereo mix after all voices are summed.
- **Output:** stereo float arrays, peak-normalized to −1 dBFS (0.891) by default;
  trailing near-silence below −80 dB relative to peak is trimmed; an 8 ms fade
  guarantees no click. Deterministic for a given input + `seed`.

### `RenderOptions`

| Option | Default | Notes |
| --- | --- | --- |
| `sampleRate` | `48000` | 8000–192000 Hz |
| `environment` | song value | Override (string/object); `null` forces dry |
| `masterGain` | `1` | Linear gain after environment, before normalization |
| `normalize` | `true` | Peak-normalize final mix |
| `normalizeTarget` | `0.891` | Target peak (~−1 dBFS) |
| `tail` | `0.25` | Extra seconds after last voice + environment tail |
| `seed` | `1` | Number or string; seeds all RNG streams |
| `maxDuration` | `900` | Error if the render would exceed this many seconds |

Per-voice RNG seed = `seed:trackIndex:eventIndex:note:articulation`; environment
RNG seed = `seed:env:id`. Same input and seed always gives identical samples.

## Errors

The engine throws descriptive `Error`s (no silent failures):

- `Unknown instrument "piano-grnad". Did you mean "piano-grand"? Available: …`
- `Track 0 (piano-grand): Unknown variable "brightnesss". Available variables: …`
- `Track 0 (violin) event 2: unknown articulation "pizz". Available: …`
- `Instrument "x" produced non-finite samples on event 3 (note 60, articulation "…")`
- `Environment "hall": Unknown variable "bogus". Available variables: …`
- `Rendered duration 950.0s exceeds maxDuration 900s …`

## Render a single note

`renderNote(request)` renders one standalone note of a registered instrument to
its own stereo buffer — no composition, normalization, environment, shared
resonators or track effects. The VST3 wrapper, live previews and audio tools use
it to stream notes.

```ts
import { renderNote } from '@instrum-music/core';
import '@instrum-music/instruments'; // registers the instruments

const note = renderNote({
  instrument: 'piano-grand',
  note: 60,                 // MIDI number or name ("C4")
  gate: 0.5,                // held seconds (clamped to >= 0.01 like events)
  velocity: 0.8,            // 0..1 (values > 1 are MIDI 0..127)
  articulation: 'natural',  // optional; defaults to the instrument default
  params: { brightness: 0.6 },
  pan: 0, gain: 1, bend: 0, detune: 0, a4: 440,
  sampleRate: 48000,
  seed: 1,                  // deterministic
  tail: undefined,          // optional ring-out override in seconds
});
// note: { left, right, sampleRate, channels: 2, duration, peak }  (RenderedAudio)
```

- The buffer is trimmed of trailing near-silence (-80 dB relative to peak) and
  ends with an 8 ms safety fade.
- The held part is **sample-identical across gates**: rendering with `gate: 2`
  and slicing the first second equals a `gate: 1` render up to its fade-out, and
  the same request always returns the same samples. A host that does not know a
  note's release in advance can therefore render a held note, grow the gate, or
  re-render at note-off and keep playing from the same position.
- `tail: 0` returns exactly `gate` seconds of held sound with no release and no
  trimming. (Some instruments scale parts of their voice from the total buffer
  length, so the held part depends on `gate` for those — the VST3 notes in
  `native/README.md` describe the consequence.)

## WAV encoding

`encodeWav(audio, { bitDepth, dither })`:

- `16` (default) or `24` → PCM with deterministic TPDF dither (on by default);
- `32` → IEEE 32-bit float, no dither;
- stereo only; samples beyond ±1 are clipped for PCM.

```ts
encodeWav(audio)                                      // 16-bit PCM, dithered
encodeWav(audio, { bitDepth: 24, dither: false })     // 24-bit PCM, no dither
encodeWav(audio, { bitDepth: 32 })                    // 32-bit float
```

## Instruments & environments registries

```ts
import {
  defineInstrument, registerInstrument, getInstrument, hasInstrument,
  listInstruments, listInstrumentIds,
  defineEnvironment, getEnvironment, listEnvironments, listEnvironmentIds,
} from '@instrum-music/core';
```

- `defineInstrument(def)` validates the definition and registers it by `id`
  (duplicate ids with a different object throw; the same object is idempotent).
  `validateInstrument(def)` is available separately.
- Import `@instrum-music/instruments` (or your own instrument modules) to register
  instruments. The core package itself registers only the 14 built-in
  environments when imported.
- `getInstrument(id)` / `getEnvironment(id)` throw with suggestions/available
  ids when missing. `clearInstrumentRegistry` / `clearEnvironmentRegistry` are
  test helpers (re-import does not re-run; call `defineEnvironment` again or
  avoid clearing unless you know what you need).

### Instrument definition

```ts
defineInstrument({
  id: 'my-instrument',        // kebab-case, unique
  name: 'My Instrument',
  family: 'electronic',       // keys|strings|plucked|brass|woodwinds|percussion|electronic|voice|experimental
  description: 'What it is and why it is special.',
  tags: ['warm', 'analog'],
  params: [
    { key: 'cutoff', label: 'Cutoff', min: 0, max: 1, default: 0.5, step: 0.01, description: '...' },
    { key: 'mode', label: 'Mode', type: 'enum', options: ['a', 'b'], default: 'a' },
    { key: 'sub', label: 'Sub', type: 'boolean', default: false },
  ],
  articulations: [{ id: 'natural', label: 'Natural', description: '...' }],
  defaultArticulation: 'natural',
  tail: 2,                    // seconds of ring after the gate (buffer = gate + tail)
  gain: 1,                    // linear trim (default 1)
  demos: [{ name: 'Demo', bpm: 100, environment: 'hall', events: [{ note: 'C4', at: 0, duration: 1, velocity: 0.8 }] }],
  render(ctx) { /* write ctx.out or ctx.mix(buffer, { gain, pan }) */ },
});
```

`ctx` (`VoiceContext`) exposes: `sampleRate`, `note`, `frequency`, `a4`,
`velocity`, `gate`, `duration`, `samples`, `articulation`, `params`, `rng`,
`out` (`{ left, right }`), `work` (zeroed scratch), `p(key, fallback)`,
`s(key, fallback)`, `b(key, fallback)`, and
`mix(samples, { gain?, pan?, offset?, length? })`. Full field docs are in
`src/types.ts`; the authoring guide is
[`../instruments/AUTHORING.md`](../instruments/AUTHORING.md).

### Environment definition

```ts
defineEnvironment({
  id: 'my-space', name: 'My Space', description: '...',
  params: [{ key: 'mix', min: 0, max: 1, default: 0.3 }, /* size, tone, ... */],
  tail: 3,                    // extra seconds appended to the bus
  process(buffer, ctx) { /* mutate buffer.left / buffer.right in place */ },
});
```

`applyEnvironment(audio, envRef, { sampleRate, seed })` applies any environment to an existing stereo mix and appends its tail (used by the CLI to colour built-in + VST3 stems together). `undefined`/`null`/`"dry"` returns a copy unchanged.

## Environments (14 built in)

All non-dry spaces expose `mix` (wet amount, 0–1; dry stays full), `size`
(0.4–2.5; scales decay/time effects) and `tone` (0–1; dark → bright).

| id | character | tail |
| --- | --- | --- |
| `dry` | no processing | 0 s |
| `studio` | tight live room, controlled and bright | 2 s |
| `room` | small natural room | 3 s |
| `chamber` | wood-panelled recital room | 4 s |
| `hall` | concert hall, blooming ~2.8 s × size | 5.5 s |
| `cathedral` | huge stone space, ~6.5 s × size | 9.5 s |
| `plate` | bright dense studio plate | 4.5 s |
| `arena` | stadium slap + long dark tail | 6.5 s |
| `cave` | dark cavern with ping-pong echo | 7.5 s |
| `outdoor` | open air + slapback | 2.2 s |
| `underwater` | low-passed, chorus, deep blue reverb | 5 s |
| `lofi` | tape wow/flutter, saturation, hiss, small room | 2 s |
| `radio` | narrow band, distortion, tiny box | 1.2 s |
| `ethereal` | shimmering modulated cloud + echo | 10 s |

The reverb is a stereo Freeverb-topology network (8 damped feedback combs +
4 all-pass diffusers per channel) with RT60-derived feedback, pre-delay, input
filtering, optional tail modulation and width control — see `reverb()` below.

## DSP toolkit (all exported from `@instrum-music/core`)

**Math & pitch:** `clamp`, `clamp01`, `lerp`, `mapRange`, `smoothstep`, `TAU`,
`dbToGain`, `gainToDb`, `mtof`/`midiToFreq`, `freqToMidi`, `centsToRatio`,
`ratioToCents`, `expDecay`, `t60Decay`, `softClip(x, drive)`, `saturate(x, drive)`,
`panGains(pan)`, `hashSeed`, `createRng(seed)`. Note helpers: `noteToMidi`,
`midiToNoteName`. Params: `defaultParams(specs)`, `resolveParams(specs, ...layers)`.

**Oscillators** (phase 0..1, `inc = freq / sampleRate`):
`oscSine(phase)`, `oscSaw(phase, inc)` (polyBLEP), `oscPulse(phase, inc, width)`
(polyBLEP, zero DC), `oscSquare`, `oscTriangle`, `oscSawNaive`, `polyBlep`,
`advancePhase`, `wrapPhase`, `fmSample`.

**Noise:** `new Noise('white' | 'pink' | 'brown', rng)` with `.next()`;
`noiseBuffer(kind, count, rng)`.

**Envelopes:** `adsr(t, gate, { attack, decay, sustain, release })`,
`gateEnv(t, gate, attack, release)`, `percEnv(t, attack, tau)`, `sineLfo`,
`applyFade(buffer, sampleRate, fadeInSec, fadeOutSec)`.

**Filters:** `Biquad(sampleRate, type?, freq?, q?, gainDb?)` with `.set()`,
`.process()`, `.reset()` (types: lowpass, highpass, bandpass, notch, peak,
lowshelf, highshelf, allpass); `SVF(sampleRate, 'lp' | 'bp' | 'hp' | 'notch')`
with cheap per-sample `.process(x, cutoff?, q?)`; `OnePole(sampleRate, cutoff)`;
`DCBlocker`.

**Delay:** `DelayLine(maxSeconds, sampleRate)` — `.write(x)`, `.read(delaySamples)`,
`.readSeconds(s)`, `.tick(x, delaySamples)`; `CombFilter(sampleRate, delaySeconds,
feedback, damping)`.

**Physical modelling:** `ModalSynth(sampleRate, attackSeconds)` — `.add(freq, amp,
decayT60, phase?)`, `.render(seconds, { attack? })`; `karplusStrong({ sampleRate,
frequency, duration, decay, damping, brightness, pickPosition, excitationGain?,
excitation?, rng? })`.

**Reverb & buffer effects:** `reverb(left, right, { sampleRate, rt60?, damping?,
preDelay?, diffusion?, width?, lowCut?, highCut?, modulation?, wet? })` →
wet-only `{ left, right }`; `applyFilter`, `applySaturation`, `applyEcho`,
`applyChorus`, `applyTape`, `applyBitcrush`, `peakOf`, `normalizeStereo`,
`applyStereoFade`.

**Analysis:** `analyzeAudio(audio)` → `{ duration, sampleRate, peak, peakDb, rms,
rmsDb, crestDb, dcOffset, nonFinite, silent }`.

## Package layout

```
src/
  index.ts            public entry (@instrum-music/core)
  node.ts             Node helpers (@instrum-music/core/node)
  types.ts            data model + VoiceContext / InstrumentDefinition
  notes.ts            note names ↔ MIDI ↔ frequency
  params.ts           variable resolution / validation
  dsp/                math, rng, envelopes, noise, oscillators, filters, delay,
                      physical, reverb, effects
  instruments/registry.ts
  engine/             render.ts, environments.ts, environment-registry.ts, wav.ts, analyze.ts
test/core.test.ts     25 tests covering DSP, WAV and engine semantics
```

## Tests & build

```bash
pnpm --filter @instrum-music/core test        # vitest (25 tests)
pnpm --filter @instrum-music/core typecheck
pnpm --filter @instrum-music/core build       # tsup → dist/index.js + dist/node.js + d.ts
```
