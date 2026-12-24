# Acoustic calibration

The instrument library stays sample-free. This optional development tool reads local WAV recordings and fits numeric controls shared across several isolated attacks. Only the settings need to travel with a preset.

## Record a small test set

Use recordings you have permission to analyze. Record one note or drum hit per file with minimal room sound, consistent microphone placement, no clipping and a clean release. Capture low, middle and high notes at several strengths. Keep some takes separate for listening. The pitch analysis assumes A4 = 440 Hz. For percussion, prioritize attack, envelope and band energy over harmonic estimates.

Create a JSON manifest next to the files. Each row describes a separate recording. Use the actual MIDI pitch, playing strength from 0 to 1, and seconds until release. Include the optional articulation when appropriate.

```json
{
  "instrument": "cello",
  "fit": ["brightness", "rosin", "body"],
  "references": [
    {"file":"soft.wav", "note":55, "velocity":0.35, "durationSec":1.5, "articulation":"arco"},
    {"file":"firm.wav", "note":55, "velocity":0.85, "durationSec":1.5, "articulation":"arco"}
  ]
}
```

From the repository root, with Node, pnpm and uv installed, run

```sh
pnpm install --frozen-lockfile
pnpm build:libs
uv run tools/calibrate.py /path/to/manifest.json --blind /path/to/new-pairs > report.json
```

The Python dependencies are isolated by uv. Audio stays local. The tool searches three successively smaller steps per control, compares aligned envelopes, octave bands, partial levels over time, attack, spectral flatness and pitch spread, and prints the fitted parameters and diagnostics. Lower loss means a closer match on those features. Pitch spread includes drift and tracking error. Spectral peaks include harmonics and room coloration. The analysis considers up to three seconds of sustain plus half a second of release, with independent level normalization. It does not evaluate absolute loudness or musical phrasing.

## Listen blind

The optional output directory contains pairs of mono WAV files with randomized A/B order and a separate answer key. Matching uses active RMS with a peak ceiling. Keep the key hidden. Ask each listener which sounds closer to the reference, allow ties, and record what gave it away during attack, sustain and release. Repeat with held-out recordings and compare across registers before adopting settings. Apply the report's params to a track for further testing. The script never overwrites defaults.

For a separate performance check, compare connected notes with detached attacks using the same score and seed. Listen for repeated bow attacks, unnaturally ringing strings and breath resets. Acoustic and nylon guitars infer standard six-string positions when string is zero. Explicit string and fret controls take priority. Impossible fingerings fall back to the existing pitch model. Automatic range and phrase adjustments apply to CLI arrangements only.

## Reproduce the recording benchmark

With the libraries built, run from the repo root

```sh
uv run tools/benchmark.py tools/references.json ../reference-cache ../scores --download --verify
```

Omit `--download` for offline use with a populated cache. The manifest pins the URL and SHA-256 of up to the first 700,000 bytes per recording. These are analysis excerpts and may end before the file header's declared length. Keep them outside the package. Sources include [VSCO Community Edition](https://github.com/sgossner/VSCO-2-CE), [VCSL](https://github.com/sgossner/VCSL), [University of Iowa MIS](https://theremin.music.uiowa.edu/MIS.html), [FreePats](https://github.com/freepats), [Discord GM](https://github.com/sfzinstruments/Discord-SFZ-GM-Bank) and [Ganjo](https://github.com/sfzinstruments/ganjo). Check the individual source terms before reusing audio.

The manifest records estimated MIDI pitches, approximate dynamics, the original control values and a fixed split of 454 fitting and 295 validation excerpts from 745 files. Each run starts from that baseline. For each control in turn, the search tries a step of about 16% of its range in both directions. For cutoff controls in Hz the step is 35% of the starting value. It compares up to 800 ms after onset using only the available recording length, weighting relative log-band spectral error by 75% and relative amplitude-envelope error by 25%. Lower is better. Both fitting and validation mean error must drop by more than 1% to change defaults. See [results.json](results.json) for before/after pairs and rejected candidates. Verification checks the built parameter values and re-renders the validation notes without overrides.

Validation influenced selection. It is not an independent listening test. Different takes may share pitches and recording conditions. The snare recordings cover only one part of the kit, the ensemble uses violins, and the banjo and kalimba use related ganjo and mbira sounds. The benchmark does not assess long releases, phrasing, room sound or every articulation.


### Per-instrument default calibration (latest pass)

`tools/calibration-reports/` records a later per-instrument pass over all 74 instruments: pinned references plus additional real recordings, a three-to-five-control fit, held-out validation, and defaults applied only when validation confirmed the gain (67 instruments changed, 7 left untouched). See [calibration-reports/SUMMARY.md](calibration-reports/SUMMARY.md) for the table and caveats.

### Additional sources and limitations

The second pass covers 33 instruments and 360 excerpts. Each Freesound entry includes its creator and sound page in `source`. Multiple guzheng attacks from the same file stay on the same side of the split. Some sources are compressed previews, effects or excerpts of performances. The pitch of a changing sound such as a vocoder voice or theremin glide is approximate. Kick, tabla and taiko results cover a limited set of strokes.

- 20 use recordings and electronic samples from [Freesound](https://freesound.org/), [Dirt-Samples](https://github.com/tidalcycles/Dirt-Samples), [Tone.js audio](https://github.com/Tonejs/audio), [FreePats Synth Bass](https://github.com/freepats/synth-bass-1), [AliExpress Erhu](https://github.com/sfzinstruments/aliexpress-erhu), [Steel Drum](https://github.com/sfzinstruments/jlearman.SteelDrum) and [Taiko Drums](https://github.com/floe-audio/Taiko-Drums). The source label describes the audio used, without certifying the original recording process.
- Glass harmonica uses sustained rubbed wine glasses from VCSL as a related sound.
- 12 use [MIDI.js SoundFonts](https://github.com/gleitz/midi-js-soundfonts). FatBoy supplies fitting notes and FluidR3 GM supplies validation notes. These compare presets across banks. They cannot establish acoustic realism. The targets are brass section, chip synth, choir, clavinet, koto, ambient pad, pan flute, shakuhachi, shamisen, synth brass, synth pad and voice pad.
