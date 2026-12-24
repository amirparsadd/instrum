# Instrum

Give your AI a band. Choose a style, a mood and a few instruments. Instrum turns your choices into a song you can play, edit and share.

[Play in the studio](https://amirparsadd.github.io/instrum/#/studio) · [Try the wizard](https://amirparsadd.github.io/instrum/#/wizard) · [Get the AI skill](skills/instrum-music/SKILL.md)

## Make your first song

With [Node.js](https://nodejs.org/) 22.12 or newer, open a terminal in the folder where you want to save your music and run

```sh
npx instrum wizard
```

Choose a style and mood, decide how long the song should be, then pick your band. Press Enter to keep any suggestion.

You get two files. Play the **WAV** in your favorite player. Keep the **JSON** score so you or your agent can change individual notes and instruments later.

## Use it with your AI assistant

Run this in your project for Codex or another assistant that reads `.agents/skills`.

```sh
npx instrum skills install
```

For Claude Code, use `npx instrum skills install --dir .claude/skills`. Restart your assistant and try asking

> Use Instrum to make a short, warm intro for my podcast. Save the music and the editable score.

## Explore the sounds

Play any of 73 instruments in the [browser studio](https://amirparsadd.github.io/instrum/#/studio). Try the same sound in a small room, a concert hall or a cave. Download the result as a WAV.

Instrum makes sounds on your device. You can use the studio and command line without an account, API key or sample library.

The local audition keyboard follows the instrument register. Adjust Touch or use pen pressure, hold several keys for up to four seconds, and toggle Room independently of the exported mix. Drum kits in Auto mode map successive keys to different pieces. Key release fades the preview. Render a score to hear the full modeled release and transitions.

## Go further

- [Acoustic calibration and blind testing](tools/README.md) with local isolated notes

- [Command guide](packages/cli/README.md) for styles, custom bands and export options
- [Instrument catalog](packages/instruments/README.md) for playing techniques and controls
- [TypeScript library](packages/core/README.md) for building your own tools
- [Contributing](CONTRIBUTING.md) for local setup, tests and releases

[MIT license](LICENSE)
