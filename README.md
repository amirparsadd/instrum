# Instrum

**The DAW for your agents.** Give your AI a band: 74 sample-free instruments, an editable score format, MIDI / Guitar Pro import, and VST3 tooling — one open-source toolkit for humans and agents.

[Play in the studio](https://amirparsadd.github.io/instrum/#/studio) · [Try the wizard](https://amirparsadd.github.io/instrum/#/wizard) · [Get the AI skill](skills/instrum-music/SKILL.md)

## Make your first song

With [Node.js](https://nodejs.org/) 22.12 or newer, open a terminal in the folder where you want to save your music and run

```sh
npx instrum wizard
```

Choose a style and mood, decide how long the song should be, then pick your band. Press Enter to keep any suggestion.

You get two files. Play the **WAV** in your favorite player. Keep the **JSON** score so you or your agent can change individual notes and instruments later.

## Import MIDI, Guitar Pro or MusicXML

Already have a score or a `.mid` file? Turn it into an editable Instrum score, then render it like any other song:

```sh
npx instrum import song.mid                 # → song.json
npx instrum import riff.gp5 -o riff.json    # Guitar Pro 3–7 (.gp, .gp3, .gp4, .gp5, .gpx, .gp7)
npx instrum import band.musicxml            # MusicXML (.musicxml, .xml, .mxl)

npx instrum render riff.json -o riff.wav
```

The importer keeps track names, tempo, time signature, sustained notes (CC64) and program changes. General MIDI programs map onto the built-in instruments (128 programs, percussion on channel 10 → `drum-kit` or `drum-808`), and one source track with several instruments is split into separate tracks. When a file changes tempo, note times are converted to absolute seconds so playback matches the original. `--json` returns a machine-readable summary for agents.

## Use it with your AI assistant

Run this in your project for Codex or another assistant that reads `.agents/skills`.

```sh
npx instrum skills install
```

For Claude Code, use `npx instrum skills install --dir .claude/skills`. Restart your assistant and try asking

> Use Instrum to make a short, warm intro for my podcast. Save the music and the editable score.

## Explore the sounds

Play any of 74 instruments in the [browser studio](https://amirparsadd.github.io/instrum/#/studio). Try the same sound in a small room, a concert hall or a cave. Download the result as a WAV.

Instrum makes sounds on your device. You can use the studio and command line without an account, API key or sample library.

The local audition keyboard follows the instrument register. Adjust Touch or use pen pressure, hold several keys for up to four seconds, and toggle Room independently of the exported mix. Drum kits in Auto mode map successive keys to different pieces. Key release fades the preview. Render a score to hear the full modeled release and transitions.

## VST3 plugins, custom VSTis and the agent DAW

- **Every built-in instrument as a VST3 plugin (macOS, C++).** `pnpm native:vst3:build` produces 74 `Instrum-<id>.vst3` bundles — the original JS engine embedded in a native VST3 wrapper, one plugin per instrument, with host-automatable parameters and an articulation selector.
- **Use any VST3 in a song.** `instrum plugins scan` lists installed plugins, `instrum plugins inspect <name>` shows parameters and ids, and an `instrum render` score can put a `"vst3"` field on any track instead of `"instrument"`. Built-in tracks render with the TypeScript engine, VST3 tracks render offline through the native `instrum-host` helper, and the stems are mixed into one WAV (the chosen environment is applied to the whole mix).
- See [native/README.md](native/README.md) for build steps, architecture, verification and limitations.

```json
{ "title": "Piano + engine bass", "bpm": 100, "environment": "studio", "tracks": [
  { "instrument": "bass-electric", "events": [{ "note": "E1", "at": 0, "duration": 1 }] },
  { "vst3": { "plugin": "Instrum-piano-grand", "params": { "Brightness": 0.7 } },
    "events": [{ "note": 60, "at": 0, "duration": 1, "velocity": 0.8 }] }
] }
```

## Go further

- [Acoustic calibration and blind testing](tools/README.md) with local isolated notes

- [Command guide](packages/cli/README.md) for styles, custom bands, import and export options
- [Import guide](packages/imports/README.md) for MIDI, Guitar Pro, MusicXML and the General MIDI map
- [Instrument catalog](packages/instruments/README.md) for playing techniques and controls
- [TypeScript library](packages/core/README.md) for building your own tools
- [Contributing](CONTRIBUTING.md) for local setup, tests and releases

[MIT license](LICENSE)
