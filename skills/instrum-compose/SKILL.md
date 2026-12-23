---
name: instrum-compose
description: Songwriting, arranging and mixing recipes for Instrum — concrete grooves, chord voicings, instrument line-ups, structures and level balances for pop, rock, lo-fi, cinematic, electronic, jazz, ambient, chiptune, folk and world music. Use alongside instrum-music when composing complete pieces or improving an arrangement.
---

# Composing and arranging with Instrum

This skill is the craft companion to **instrum-music**. Read that first for the
JSON format, CLI commands and rules. Here are practical recipes that make
Instrum output sound like a produced piece of music.

Always confirm ids before writing: `instrum list --json` and
`instrum inspect <id> --json`. Line-ups below use real instrument ids from the
library, and articulation ids shown in examples are the usual ones — **check
each instrument's actual articulation ids with `inspect`** before rendering.

## 1. Build a piece in layers

Write each layer as its own track (same instrument can appear on several tracks
with different `params`, e.g. soft pad chords + bright lead):

| Layer | Role | Typical instruments | Register | Level (`gain` × velocity) |
| --- | --- | --- | --- | --- |
| Rhythm | pulse & groove | drum-kit, drum-808, djembe, cajon, tabla, shakers/hats | — | 0.7–1.0 |
| Bass | root motion & low end | bass-electric, synth-bass, fm-bass, tuba, contrabass, wobble-bass | E1–E3 | 0.7–0.9 × 0.7–0.95 vel |
| Harmony | chords / body | piano-grand, rhodes, synth-pad, guitar-acoustic, string-ensemble, pipe-organ | C3–C5 | 0.45–0.65 × 0.45–0.7 vel |
| Lead | melody / hook | violin, saxophone, synth-lead, flute, cello, erhu, trumpet | C4–C6 | 0.8–1.0 × 0.65–0.95 vel |
| Texture | glue / air | pad-ambient, choir, glass-harmonica, harp, synth-pad | wide | 0.3–0.5 |
| Ear candy | sparkle, fills | celesta, glockenspiel, music-box, kalimba, handpan, cymbal swell | high | 0.4–0.7, sparse |

**Rule of thumb:** 4–8 tracks is plenty. If every track is busy, nothing is.
Leave frequency space: only one instrument carries the low bass; pads use open
voicings (root + 5th + 9th, not dense low thirds).

## 2. Rhythm grids (in beats)

With a 16th-note grid, one beat contains `0, 0.25, 0.5, 0.75`. A 4/4 bar is
`0..4`. Typical patterns (articulation → beat positions):

- **Pop/rock drums** (bpm 96–128, env `studio`/`room`):
  kick `0, 2, 2.75` · snare `1, 3` · closed-hat every `0.25` (light 0.35–0.5
  velocity, accents on beats) · open-hat on `1.75` or `3.5` (short) ·
  crash on section downbeats · fill on the bar before a new section.
- **Boom-bap / lo-fi** (bpm 72–88, env `lofi` or `studio`):
  kick `0, 1.75, 2.5` · snare/rim `1, 3` (snare vel 0.75, ghost at `2.25` vel
  0.3) · hats swung: `0, 0.28, 0.5, 0.78, 1.02, 1.28, 1.5, 1.78, …` with
  velocities alternating 0.5/0.3; add a dusty `clap` layered with snare.
- **Trap / half-time** (bpm 132–150; snare on beat `2` of 4):
  kick `0, 2.5, 2.75, 4` · snare/clap `2, 6` · hats 8ths with fast 32nd-note
  rolls (`0.125` spacing, velocity ramps) · 808 bass long glides on `0` and `2.5`.
- **Four-on-the-floor / house** (bpm 118–128, env `plate`/`studio`):
  kick `0, 1, 2, 3` · clap `1, 3` · open-hat `0.5, 1.5, 2.5, 3.5` ·
  closed-hat offbeats · bass syncopated 16ths.
- **Bossa / latin** (bpm 96–110, env `room`):
  kick/thumb `0, 1.5, 2, 3.5` · cross-stick/clave `0.5, 1.25, 2.5, 3.25` ·
  shaker 16ths · guitar comping on `1, 2.5, 3`.
- **Djembe/afrobeat** (bpm 104–116, env `outdoor`/`room`):
  bass `0, 1.5, 2.5` · tone `0.5, 1, 2, 3, 3.5` · slap `0.75, 1.25, 2.75, 3.25`;
  layer djembe + cajon or drum-kit.

Percussion instruments ignore `note` for choosing the piece (use `"note": 60`
and set `articulation`). Check `instrum inspect drum-kit` for the full piece
list and create your own grooves — don't reuse the demo verbatim.

## 3. Harmony & voicings

- **Progressions:** pop I–V–vi–IV (C–G–Am–F), lo-fi ii7–V7–Imaj7–vi7
  (Dm7–G7–Cmaj7–Am7), cinematic i–VI–III–VII (Am–F–C–G), jazz ii–V–I with
  extensions, modal drones (Dm9 for 8 bars).
- **Keyboard voicings:** root (low, C2–C3) + 3–4 chord tones (C3–C5) + top
  colour note (9th, 13th). Use `duration` spanning the chord (e.g. 4 beats) and
  `articulation: "pedal"` on piano when available; sustain pads use long
  durations (4–8 beats) with slow attack articulations (`swell`, `sustain`).
- **Guitar strumming:** six-string chord = 4–6 events; stagger `at` by
  `0.025–0.04` beats going up or down. Accent the first note (velocity 0.8)
  and soften the rest (0.55–0.65). Mute (`muted`/`chuck`) on off-beats.
- **Arpeggios:** generate events every 0.5 beats cycling chord tones across two
  octaves, velocities shaped by contour (lower notes 0.5, top notes 0.65–0.75),
  accent beat 1. Works on harp, marimba, synth-pluck, piano, vibraphone.
- **Bass lines:** root on beat 1 and the "and" of 2, fifth or octave on 4;
  one note per chord change minimum. Leave rests — bass doesn't need 8th notes
  everywhere. Lock kicks with bass root notes for punch.
- **Melody:** state a 2-bar motif, answer it, vary it. Add grace notes
  (very short notes 0.1–0.2 beats before the beat, velocity 0.4), vibrato
  articulations on held notes, and a higher climactic note in the last third.
  End phrases with longer notes and slight ritardando via `at` offsets or
  softer velocities.

## 4. Structure templates

- **30-second jingle/ad:** intro 2 bars (hook instrument alone) → hook 4 bars
  (full band) → tag 2 bars ending on the tonic with a ring-out. Total 8 bars;
  at 110 bpm ≈ 17.5 s + tails.
- **60–90 second full piece:** intro 4 · A 8 · B 8 · A' 8 · bridge 4 · A'' 8 ·
  outro 4 at ~100 bpm (≈ 52 s + tails). 4/4 bars = 4 beats.
- **Loop (game/app background):** 8, 16 or 32 bars exactly; no long reverbs
  (`environment: "dry"` or short `room` with low `mix`) so the loop point is
  clean; keep variation subtle so it doesn't fatigue; make sure every layer
  starts and ends inside the loop length.
- **Ambient bed (podcast/meditation):** 60–120 s; pads + textured sustained
  instruments; slow harmonic rhythm (one chord per 8–16 beats); no drums or
  very soft sparse percussion; bpm 60–75; env `ethereal`/`cathedral` low mix.
- **Game victory sting:** 2–4 s fast arpeggio up, final chord + bell; env `hall`.

## 5. Genre recipes (instrument → role, environment, articulation hints)

### Lo-fi hip hop (bpm 74–86, env `lofi` or `studio`)
- `rhodes` (or `piano-grand` soft) — jazzy 7th/9th chords, 2–4 beat hits, `params.brightness ≈ 0.35`, occasional per-note `params.detune ≈ -8` for wobble.
- `bass-electric` — warm roots/fifths, long notes with `muted`/finger.
- `drum-kit` — swung boom-bap groove, ghost snares, soft hats; low velocities (0.55–0.85).
- `pad-ambient` or `string-ensemble` — quiet bed at gain 0.3.
- Ear candy: `vinyl`-like noise comes from the `lofi` environment (wow/flutter/hiss); add a `celesta`/`music-box` motif every 8 bars.

### Cinematic / orchestral (bpm 60–96, env `hall` or `cathedral` low mix)
- Low strings: `cello`/`contrabass`/`string-ensemble` sustained roots (`arco`/`sustain`).
- Mid: `string-ensemble` chords with `swell` articulations and `french-horn` sustained notes (2–4 beats) at gain 0.55.
- High: `violin` melody (`arco`, `legato`, `marcato` accents), `flute` runs.
- Rhythm: `timpani` hits on downbeats + `tremolo` roll-like swells; `taiko` for epic sections.
- Colour: `choir` (`aah`/`ooh`) at gain 0.35, `harp` arpeggios, `tubular-bells` on section changes.
- Structure: start one instrument, add layers every 4 bars, peak at bar 12–16, pull back for the outro.

### Indie folk / singer-songwriter (bpm 84–110, env `room`)
- `guitar-acoustic` fingerpicked arpeggios (8ths) or strummed chords (`pick`), `chuck` on off-beats.
- `ukulele` or second `guitar-acoustic` (pan opposite, higher voicing) for sparkle.
- `bass-electric` (finger, simple roots) entering at bar 5; `drum-kit` brushes/soft kick+snare+shaker at low velocity or `cajon`.
- `violin` (legato/arco) or `harmonica` (draw/bend) for a solo; `banjo` for a bluegrass lift.

### Rock / pop-rock (bpm 108–140, env `studio` or `room`)
- `guitar-electric` doubled: left rhythm power chords (`drive`, gain 0.55, pan -0.6) + right (`clean`/`drive`, pan +0.6) + lead (`drive`, center, high gain) using single-note lines.
- `bass-electric` (`pick`) following kick/roots; `drum-kit` acoustic groove with crashes at section starts.
- `piano-grand` or `rhodes` for chorus colour; `synth-pad` quiet underneath in the bridge.

### Synthwave / electro-pop (bpm 100–120, env `plate` + light `hall` feel via mix)
- `synth-pad` warm chords (4–8 beat sustains), `synth-bass` 8th/16th pulse line.
- `drum-808` kick/snare/clap/hats with gated-ish short envelopes, or `drum-kit` with electronic feel.
- `synth-pluck` 16th arpeggios, `synth-lead` lead melody with `glide` on phrase starts, `fm-bell` sparkle.
- `pad-ambient` swell into the chorus.

### Jazz / neo-soul (bpm 70–110, env `studio`/`room`)
- `piano-grand` or `rhodes` comping with rootless voicings (3rds/7ths/9ths) syncopated around beats 1–2.5.
- `bass-electric` walking (quarter notes: root, approach tone, chord tone, chromatic approach) with `finger`.
- `drum-kit` ride pattern `0, 0.67, 1, 1.67...` or swung 8ths (offbeat 8ths at `0.62` instead of `0.5`), hi-hat on 2 & 4, `ride-bell` accents.
- Horns: `trumpet` (harmon-mute for cool sections), `saxophone` (subtone/growl/bend), `trombone` swells, `french-horn` pads. Arrange call-and-response with the piano.

### Ambient / meditation (bpm 55–75, env `ethereal` or `cathedral` mix 0.3–0.5)
- `pad-ambient` (`evolve`, `shimmer`) long chords, `synth-pad` (`warm`, `airy`) layers.
- `glass-harmonica`, `singing-bowl`, `handpan`, `harp`, `choir` (`ooh`/`mm`) sparse events with long gaps.
- Melodic motif on `flute`/`shakuhachi` or `cello` with long durations and gentle velocities; no busy percussion; drums at most a soft `taiko` or `djembe` hit every 8 beats.

### Chiptune / game (bpm 132–168 for action, 90–110 for town themes, env `dry` then optional `room`)
- `chip-synth` arps (`arp`) + `pulse` lead + `triangle` bass; noise channel for drums via `articulation: "noise"` pitched by pattern; layer with `drum-808` only if you want punch.
- Write in a bright major/minor key, fast 16th arpeggios and a singable square lead; short loops (8–16 bars), hard-panned echo panned copy (offset 1.5 beats, gain 0.3, pan opposite, as a separate track).

### World / global
- **Indian:** `sitar` (`meend`, `taraf`) + `tabla` (na/tin/tun/ge/dha/te) drone-like low sitar notes; env `chamber`.
- **Japanese:** `koto` (bend/vibrato/tremolo) + `shakuhachi` (ro/meri/kari/yuri) + `taiko`; env `hall` or `outdoor`.
- **West African:** `djembe` + `balafon`-like `marimba` + `kalimba`; env `outdoor`.
- **Caribbean:** `steel-drum` melody + `marimba`/`piano` comp + `cajon`/`drum-kit`; env `room`.
- **Celtic:** `violin` fiddle (marcato/spiccato) + `flute`/`recorder` + `harp` + `accordion`; env `chamber`.

## 6. Mixing with Instrum's tools

- **One space.** Pick one environment for the whole piece; vary its `size`/`mix` rather than adding different reverbs per track. Dry instruments still get glue if the mix is balanced.
- **Stereo placement.** Pan related layers apart: double-tracked guitars ±0.55, pads slightly off-center, piano center, lead center or ±0.15, hats +0.2, ride −0.2, shaker +0.35. Keep kick, snare, bass dead center.
- **Level strategy.** Peak normalization happens automatically, so balance is relative. Start from the table in §1; if the lead feels buried, lower the chord track's `gain` (0.45) and velocity rather than pushing the lead to 1.5.
- **Dynamics via velocity.** A melody with velocities 0.55–0.9 feels phrased; all 0.8 feels robotic. Ghost notes at 0.25–0.4 add groove.
- **Low end:** only bass + kick + one low harmony instrument. High-pass-ish thinking: don't put six-note piano chords with roots in octave 2 under a bass line — move chord roots up an octave.
- **Busy-ness:** if 3+ tracks are playing 8th notes or faster at once, make one of them quarter notes or rests.

## 7. Common mistakes to avoid

- All notes the same velocity and duration → flat, mechanical result.
- Copying a built-in demo as the final answer; use `inspect` to learn articulations, then compose fresh material.
- Ignoring `articulation` on drums (no sound variation / wrong piece) or on strings/winds (everything sounds like the default).
- Writing sustained chord tones with `duration: 1` on a pad — they cut short; use 4–8 beats.
- A 3-second jingle that renders 12 seconds of reverb tail; keep `environment` modest or `mix` low for tight cues.
- Choosing unknown variable keys — always `inspect` first; typo errors abort the render with a helpful list.
