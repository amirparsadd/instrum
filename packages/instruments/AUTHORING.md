# Building instruments for Instrum

An Instrum instrument is a pure TypeScript module that renders one note at a
time into a stereo buffer using the DSP toolkit in `@instrum-music/core`. No samples,
no external assets, no native code — every sound is computed from math with a
deterministic RNG.

The engine handles scheduling, polyphony, mixing, panning, normalization,
trails, environments (reverb etc.) and WAV encoding. **You only write
`render(ctx)` + metadata.**

Reference implementations (read these first):

- `src/keys/piano-grand.ts` — modal/additive keys with unison detune and hammers
- `src/plucked/guitar-acoustic.ts` — Karplus–Strong plucks with a body EQ and pick noise
- `src/strings/violin.ts` — additive bowed string with vibrato, body modes and bow noise

---

## 1. File & export rules

- One instrument per file: `src/<folder>/<id>.ts` (e.g. `src/keys/rhodes.ts` for id `rhodes`).
- Export the definition as a named `const` **and** include it in your assigned
  family barrel (`src/families/<your-file>.ts`):

```ts
// src/keys/rhodes.ts
import { defineInstrument } from '@instrum-music/core';

export const rhodes = defineInstrument({
  id: 'rhodes',
  name: 'Rhodes Electric Piano',
  family: 'keys',
  // ...
});

// src/families/keys.ts
import type { InstrumentDefinition } from '@instrum-music/core';
import { rhodes } from '../keys/rhodes';
import { harpsichord } from '../keys/harpsichord';

export const keysInstruments: InstrumentDefinition[] = [rhodes, harpsichord];
```

- Imports are extensionless (`'../keys/rhodes'`).
- `defineInstrument(...)` validates the definition and registers it globally.
- **Only edit your assigned instrument files and your assigned barrel.** Never
  edit `packages/core`, `src/index.ts`, `scripts/verify.ts`, `package.json`, or
  another agent's files. Do not add npm dependencies. Do not run `pnpm install`.

## 2. Definition fields

```ts
defineInstrument({
  id: 'rhodes',                 // kebab-case, globally unique, matches file name
  name: 'Rhodes Electric Piano',// display name
  family: 'keys',               // keys | strings | plucked | brass | woodwinds | percussion | electronic | voice | experimental
  description: '...',           // 1–2 evocative sentences, 60+ chars
  tags: ['electric', 'jazz'],   // 3–6 lowercase tags for search/filtering on the website
  params: [...],                // sound variables (sliders / selects / toggles) — see below
  articulations: [...],         // playing techniques / movements (at least 3, more is better)
  defaultArticulation: 'natural',
  tail: 3,                      // seconds of ring-out after the gate; voice buffer = gate + tail
  gain: 0.9,                    // linear trim applied by the engine (usually 0.85–1.0)
  demos: [...],                 // 1–2 musical demo patterns (see below)
  render(ctx) { /* ... */ },
});
```

### Variables (`params`)

Declare **every** variable `render` reads. Three spec shapes:

```ts
{ key: 'brightness', label: 'Brightness', min: 0, max: 1, default: 0.5, step: 0.01, description: '...' }
{ key: 'wave', label: 'Waveform', type: 'enum', options: ['sine', 'saw', 'square'], default: 'saw', description: '...' }
{ key: 'sub', label: 'Sub Oscillator', type: 'boolean', default: false, description: '...' }
```

- 4–7 variables per instrument. Every one must audibly change the sound.
- Numeric values are clamped to `[min, max]`; defaults must be inside the range.
- In `render`, read them with `ctx.p('key', fallback)`, `ctx.s('key', fallback)`,
  `ctx.b('key', fallback)`. All declared defaults are always present.
- `description` and `label` are shown in the website UI — make them meaningful.
- Users can override any variable **per note** (`note.params`), per track, and via
  the UI, so variables must be read fresh inside `render` (never cached at module level).

### Articulations ("movements")

```ts
articulations: [
  { id: 'natural', label: 'Natural', description: 'What makes this technique special' },
  { id: 'muted', label: 'Muted', description: '...' },
]
```

- Kebab-case ids, unique per instrument. `defaultArticulation` must be one of them.
- Provide **at least 3–4** musically useful techniques per instrument (drums:
  many pieces; winds/brass: e.g. natural, legato, staccato, growl/flutter, bend,
  vibrato, overblown; synths: e.g. saw, pulse, glide, pluck, filter-sweep).
- Each articulation should be **clearly audible** as a different movement.
- Never read `ctx.articulation` without falling back for unknown ids.

### Demos

```ts
demos: [
  { name: 'Late night chords', bpm: 86, environment: 'tremolo', events: [
    { note: 'C3', at: 0, duration: 2, velocity: 0.7 },
    { note: 'G3', at: 0, duration: 2, velocity: 0.6, pan: -0.2 },
    { note: 'E4', at: 1.5, duration: 1.5, velocity: 0.75, articulation: 'soft' },
  ] },
]
```

- 1–2 demos, 8–20 events each, 4–8 bars (roughly 8–24 seconds of audio).
- `at` and `duration` are in **beats** at the demo's `bpm` (60–130).
- Use note names (`'C4'`, `'F#3'`, `'Bb2'`) or MIDI numbers. `velocity` is 0..1.
- Show off articulations, variables (`params: { ... }`), pan and a range of notes.
- Pick a fitting `environment`: `dry`, `studio`, `room`, `chamber`, `hall`,
  `cathedral`, `plate`, `arena`, `cave`, `outdoor`, `underwater`, `lofi`,
  `radio`, `ethereal`.
- Drums/percussion: choose the note meaning deliberately (e.g. 60) and use
  articulation ids for pieces. Demos should be actual grooves with velocities.

## 3. `render(ctx)` contract

`ctx` (see `packages/core/src/types.ts`) gives you:

| Field | Meaning |
| --- | --- |
| `ctx.sampleRate` | Hz (48 000 in tests and website) |
| `ctx.note` | MIDI note number (may be fractional) |
| `ctx.frequency` | Hz, already includes bend/detune/A4 tuning |
| `ctx.velocity` | 0..1 (shape both loudness and timbre yourself) |
| `ctx.gate` | seconds the key is held |
| `ctx.previousNote` | optional previous contact with note, velocity, articulation, resolved params and gap in seconds |
| `ctx.duration` / `ctx.samples` | length of the voice buffer = `gate + tail` (seconds / samples) |
| `ctx.articulation` | selected articulation id |
| `ctx.rng` | deterministic seeded RNG (callable + `.range`, `.int`, `.pick`, `.sign`, `.gaussian()`) |
| `ctx.out.left` / `ctx.out.right` | pre-zeroed stereo output buffers (`Float32Array(ctx.samples)`) |
| `ctx.work` | pre-zeroed mono scratch buffer, same length as `ctx.samples` |
| `ctx.p/s/b(key, fallback)` | read variables |
| `ctx.mix(samples, { gain?, pan?, offset?, length? })` | add a mono layer to the output (centered by default; optional constant-power pan) |

Two ways to write output:

1. **Mono layer(s):** fill a `Float32Array` and call
   `ctx.mix(buffer, { gain: 0.8, pan: -0.2 })`. You can mix several layers
   (e.g. body + noise + sub), each with its own gain/pan.
2. **True stereo:** write directly into `ctx.out.left[i]` and `ctx.out.right[i]`.

The engine adds track/note pan, gain, the environment, and normalizes the final
mix. It also calls `render` once per note, sequentially — no globals, no shared
mutable state between notes, no `Math.random()` (use `ctx.rng`!).

**Return value is ignored.** Must never throw for valid params/notes, must never
produce `NaN`/`Infinity`, and should be silent when `velocity <= 0`.
Guard divisions: `Math.max(1e-4, …)`, clamp filter cutoffs to `[10, sampleRate * 0.45]`.

### Buffer & timing rules

- The buffer has `ctx.samples = ceil((gate + tail) * sr)` samples. Anything you
  write beyond that is lost. If your sound needs to ring longer (piano, gong,
  long reverb instrument), set a larger `tail` (typical: plucks 3–5 s, keys 4–7 s,
  sustained 1.5–2.5 s, drums 0.5–3 s).
- Percussive instruments can ignore `ctx.gate` and let the sound decay over `tail`.
- Always fade the last few milliseconds (or design decays to reach zero before
  the end) so truncation never clicks. `applyFade(buf, sr, fadeInSec, fadeOutSec)`
  from core works on mono buffers.
- Velocity 0 → return immediately.

### Loudness & levels

- Aim for a single note peak around **0.3–0.8** in `ctx.out` and let the engine
  normalize. Avoid summing 50 unnormalized partials into 10× peaks.
- Make loudness velocity-dependent: e.g. `gain = 0.15 + 0.85 * velocity^1.2`.
- Brightness/timbre should also respond to velocity (harder = brighter on
  acoustic instruments), not just amplitude.
- Keep `gain` near 1; adjust only for balance between instruments.

### Performance

- Renders run in the browser on the main thread (the website renders demos on
  click). Aim for **< 150 ms per note** and **< 1.5 s per demo** (hard fail at 15 s).
- Cheapest: modal/additive with `ModalSynth`, Karplus–Strong, small oscillator
  loops, biquads.
- Expensive: per-sample `Math.exp`/`Math.pow` inside nested loops, thousands of
  harmonics, rendering long buffers for very short sounds. Precompute envelope
  tables, use multiplicative recurrences, break early when envelopes decay.
- For additive loops, keep harmonic counts ≤ 32 and stop when amplitudes are
  negligible. For long tails, consider rendering only `min(ctx.samples, needed)`.
- Run `pnpm --filter @instrum-music/instruments verify src/families/<yours>.ts` and
  watch the per-instrument render time; fix warnings about slow demos.

## 4. Core API cheat sheet (`import { ... } from '@instrum-music/core'`)

### Math / helpers
`clamp(x,min,max)`, `clamp01(x)`, `lerp(a,b,t)`, `mapRange(x,inMin,inMax,outMin,outMax)`,
`smoothstep(e0,e1,x)`, `TAU`, `dbToGain(db)`, `gainToDb(g)`, `centsToRatio(cents)`,
`softClip(x, drive=1)` (`tanh(x*drive)`), `saturate(x, drive=2)` (normalized to ±1),
`panGains(pan) → [gl, gr]`.

### Oscillators (phase in [0,1); `inc = freq / sampleRate`)
- `oscSine(phase)`
- `oscSaw(phase, inc)` — polyBLEP band-limited saw, ±1
- `oscSquare(phase, inc)` / `oscPulse(phase, inc, width=0.5)` — band-limited, zero DC
  (narrow pulses exceed +1)
- `oscTriangle(phase)` — naive triangle ±1
- `advancePhase(phase, inc)`
- For FM: `Math.sin(TAU * carrierPhase + modIndex * Math.sin(TAU * modPhase))`
  (keep `modIndex` moderate; use feedback sparingly).

### Noise
```ts
const noise = new Noise('white' | 'pink' | 'brown', ctx.rng);
noise.next(); // ~[-1, 1], zero mean
```
`noiseBuffer(kind, count, rng)` returns a Float32Array.

### Envelopes
- `adsr(t, gate, { attack?, decay?, sustain?, release? })` — seconds; linear attack,
  exponential decay/release. See `src/dsp/envelopes.ts`.
- `gateEnv(t, gate, attack=0.005, release=0.08)` — linear attack, exponential release
  (~−40 dB after `release` seconds past gate).
- `percEnv(t, attack=0.002, tau=0.2)` — attack ramp then `exp(-(t-attack)/tau)`.
- `applyFade(buf, sr, fadeInSec, fadeOutSec)`.
- Writing custom envelopes inline is normal.

### Filters
```ts
const lp = new Biquad(sr, 'lowpass', 1200, 0.8);        // RBJ, fixed coefficients
lp.set('peak', 2500, 1.2, 6);                           // reconfigure: type, freq, q, gainDb
const y = lp.process(x);
lp.reset();

const svf = new SVF(sr, 'lp');                          // cheap modulated cutoff: 'lp'|'bp'|'hp'|'notch'
const z = svf.process(x, cutoffHz, q);                  // cutoff can change every sample

const op = new OnePole(sr, 2000);                       // -6 dB/oct low-pass
op.setCutoff(500); op.process(x); op.processHighpass(x);

const dc = new DCBlocker(); dc.process(x);
```
`BiquadType = 'lowpass'|'highpass'|'bandpass'|'notch'|'peak'|'lowshelf'|'highshelf'|'allpass'`.

### Delay
```ts
const line = new DelayLine(maxSeconds, sr);
line.write(x);
line.read(delaySamples);        // sample from d writes ago, fractional interpolation, d >= 1
line.readSeconds(0.01);
line.tick(x, delaySamples);     // returns delayed sample, then writes x
```
`CombFilter(sr, delaySeconds, feedback, damping)`.

### Physical modelling
```ts
// Modal bank: sum of exponentially decaying sinusoids. render() takes seconds.
const modal = new ModalSynth(sr, /*attackSec*/ 0.002);
modal.add(freqHz, amp, decayT60Sec, phaseRad);
const buf = modal.render(seconds, { attack? }); // Float32Array, auto-stops decayed modes

// Karplus–Strong plucked string: returns mono Float32Array of `duration` seconds.
const pluck = karplusStrong({
  sampleRate: sr, frequency: freq, duration: ctx.duration,
  decay: 3.0,        // T60 seconds
  damping: 0.45,     // 0 bright .. 1 damped
  brightness: 0.7,   // excitation brightness
  pickPosition: 0.25,// 0..0.5 along the string
  excitation,        // optional custom excitation burst
  rng: ctx.rng,
});
```
Low notes ring long, high notes short: scale decay by pitch, e.g.
`clamp(Math.pow(220 / freq, 0.3), 0.4, 1.8)`.

### Stereo effects on buffers (in place)
`applyFilter(left, right, sr, type, freq, q?, gainDb?)`, `applySaturation(left, right, drive)`,
`applyEcho(left, right, sr, { time, feedback, mix, pingPong })`,
`applyChorus(left, right, sr, { rate, depthMs, delayMs, mix })`,
`applyTape(left, right, sr, { wow, flutter, drive, tone, hiss, rng })`,
`applyBitcrush(left, right, { bits, hold })`, `reverb(left, right, { sampleRate, rt60, ... })`
(returns wet-only stereo), `peakOf`, `normalizeStereo`, `applyStereoFade`.

## 5. Sound-design playbook (pick what fits)

- **Plucked / struck strings & bars**: `ModalSynth` (inharmonic partials, shorter
  decay for higher modes) or `karplusStrong`. Add a short band-passed noise
  attack click, body resonances (peaking `Biquad`s at 100–400 Hz for wooden
  bodies), and pitch-dependent decay.
- **Bowed strings / sustained winds / brass**: additive harmonic loops (1/n^slope
  shaped by formant/body resonances) or band-limited saws, with breath/bow noise,
  onset noise, delayed vibrato (use `smoothstep` to ramp depth), envelope with
  attack swell, optional formant filters (`Biquad` bandpass in parallel).
  Pitch slides/bends: modulate the phase increment per sample with an envelope.
- **Keys**: layered modal partials + inharmonicity (piano), FM pairs
  (DX/Rhodes: carrier + modulator ratio, index decaying over time), reeds/plates
  for organ/accordion, noise for hammers/tines.
- **Drums**: pitch-swept sine (`exp` decay) for kicks/toms, noise + bandpass + body
  modes for snares/claps, inharmonic square-ish partials for hats/cymbals
  (6–12 partials at 3–10 kHz + high-passed noise), modal banks for mallets/bells.
- **Electronic**: polyBLEP oscillators + sub oscillator + `SVF` filter envelope,
  LFO modulation, detuned supersaws (5–7 saws detuned ±cents, random phases,
  stereo spread), FM, noise/downsample for chip styles. Always band-limit
  high-pitched oscillators and manage sub-bass DC.
- **Voice**: formant synthesis — a glottal pulse/saw source shaped by 3–4
  band-pass resonances (vowel formants: "ah" ≈ 800/1150/2900 Hz, "oo" ≈
  350/700/2700, "ee" ≈ 300/2300/3000), plus breath noise; slow vibrato + drift.
- **Experimental**: whatever serves the concept — prepared piano, glass, drones,
  tape loops, granular-ish grains. Keep it musical and artifact-free.

## 6. Verification workflow

From the repo root:

```bash
pnpm --filter @instrum-music/instruments typecheck
pnpm --filter @instrum-music/instruments verify src/families/<your-barrel>.ts
# fast iteration (skips variable sweep):
pnpm --filter @instrum-music/instruments verify src/families/<your-barrel>.ts --quick
```

`verify` renders every articulation, a chord, every demo, and (full mode) every
variable at min/max or each option. It fails on unknown variables/articulations,
NaN samples, silent articulation/demo output, slow renders (> 15 s) and bad
metadata; warnings are reported for slow (> 4 s), thin metadata, missing demos.

**Definition of done**

- `typecheck` passes with no errors.
- `verify` prints `PASS` for every assigned instrument with failures = 0.
- Ideally zero warnings; no demo render > 4 000 ms and no single test > 4 000 ms
  (if a demo is slow, optimize the synth or make the demo shorter).
- Every assigned id exists with the exact requested name/id; no other files touched.
- Report back: ids added, articulations count, variables, render times, any caveats.

## Playing connected notes

Use `ctx.previousNote?.gap` to distinguish a rest from an overlap. A negative
gap means the previous gate is still open. Keys and percussion track each
pitch separately. Plucked instruments use a positive `params.string` when
available and otherwise group by pitch. A new attack on the same numbered
string damps the old voice over 9 ms. Use separate tracks for independent
melodic lines in a wind or bowed part.

For shared vibrations, implement `resonate(audio, sampleRate, a4, events)`.
The renderer calls it once on the isolated stereo track after gain and pan,
before the room. Keep resonator state local to the call so independent renders
are reproducible. See `src/resonance.ts` for pedal and string contact examples.

After building, run `node scripts/audition.mjs /tmp/instrum` in this package
to write a dry WAV and CSV. Each four-second excerpt plays soft, hard,
repeated and sustained notes. The CSV measures the raw signal before the
listening copy is peak matched. Use the same score and seed to compare
versions, and match loudness before judging attack or sustain by ear.
