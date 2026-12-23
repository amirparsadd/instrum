# @instrum/instruments

**72 synthesized instruments** for [Instrum](../core) — every one computed from
math (modal synthesis, Karplus–Strong, additive/formant voices, FM, subtractive
oscillators, noise and body models), with **413 movements**, **451 variables**
and built-in demo grooves. No samples, no external assets, no native modules.

Importing the package registers every instrument in the core registry:

```ts
import { renderComposition, encodeWav } from '@instrum/core';
import '@instrum/instruments';

const audio = renderComposition({
  instrument: 'rhodes',
  bpm: 88,
  environment: 'studio',
  events: [
    { note: 'D3', at: 0, duration: 2, velocity: 0.65 },
    { note: 'A3', at: 0, duration: 2, velocity: 0.55 },
    { note: 'F4', at: 0, duration: 2, velocity: 0.6, articulation: 'bell' },
  ],
});
```

Or explore from the CLI: `npx -y instrum list`, `instrum inspect rhodes --json`,
`instrum demo rhodes -o rhodes.wav`.

## The library

Counts: **keys 7 · strings 6 · plucked 11 · brass 5 · woodwinds 11 · percussion 14 · electronic 12 · voice 3 · experimental 3** (total 72).
Each entry lists the id, display name, movements, variables and description; run
`instrum inspect <id> --json` for ranges, defaults and demo note data.

> **Audio quality status:** these are pure synthesis models in an early preview.
> The library is complete and passes the verification harness (every
> articulation, demo and variable extreme renders finite, audible output), but
> voicing/timbre still needs listening passes and tuning before release.

<!-- INSTRUMENT_LIST -->

### keys
- `accordion` — Accordion · 6 movements · 7 variables · A lively French accordion with free-reed formants, bellows air and a singing musette. Three detuned reed banks shimmer on the musette stop, while bassoon and piccolo registers shift the whole instrument an octave down or up.
- `celesta` — Celesta · 5 movements · 6 variables · A delicate celesta of struck steel bars over tuned wooden resonators: soft felt hammers, sweet singing decay and a fragile detuned shimmer layer. Music-box twinkle with warm orchestral depth.
- `clavinet` — Clavinet · 6 movements · 7 variables · A funky electric clavichord: a short, snappy plucked string through twin pickups, soft preamp drive and a throaty auto-wah envelope filter. Percussive, rubbery and made for syncopated riffs.
- `harpsichord` — Harpsichord · 5 movements · 6 variables · A bright, crisp baroque harpsichord: quill-plucked metal strings over a wooden soundboard, with a sharp pluck transient, clear chime at the attack and a crisp jack release. Switch choirs between 8′, 4′, lute-stop, buff-stop and full plenum.
- `piano-grand` — Concert Grand Piano · 5 movements · 6 variables · A full-bodied concert grand built from inharmonic modal strings, paired detuned unisons, velocity-reactive hammer noise and realistic damper behaviour. Nine-foot concert sound, zero samples.
- `pipe-organ` — Pipe Organ · 5 movements · 6 variables · A grand cathedral pipe organ with five registrations: principals, stopped flutes, fiery reeds, high mixture breaks and hollow gedackts. Pipes speak with wind chiff and air noise, a 16-foot bass rank and a gentle tremulant.
- `rhodes` — Rhodes Electric Piano · 6 movements · 7 variables · A warm suitcase electric piano: FM body for the round fundamental, inharmonic tine partials for the glassy bell, and a velocity-reactive bark driven through a soft preamp. Classic stereo auto-pan tremolo included.

### strings
- `cello` — Solo Cello · 8 movements · 6 variables · A rich, singing solo cello with a deep wooden body, strong low resonances around 100–260 Hz, expressive delayed vibrato, rosin bow noise and a resonant growl when bowed hard. Eight techniques span arco, legato, marcato, spiccato, pizzicato, tremolo, flautando and sordino.
- `contrabass` — Double Bass · 6 movements · 6 variables · The deep, dark, woody upright bass: a round jazz pizzicato with a finger thump, a cracked barstool slap, and a growling bowed arco with slow vibrato, spiccato, pulsing tremolo and a veiled sordino mute — all built from physical-style models and additive harmonics.
- `erhu` — Erhu · 6 movements · 6 variables · The Chinese two-string spike fiddle: a singing, nasal, vocal-like bowed voice from a small snakeskin resonator, with characteristic portamento slides into notes, wide expressive vibrato, a short staccato bow stroke and a soft airy harmonic — mournful or dancing on a dime.
- `string-ensemble` — String Ensemble · 7 movements · 6 variables · A lush orchestral string section: six detuned players share a blended violin–viola–cello body and sing with independent vibratos across a wide stereo stage. From slow cinematic swells and silky legato to biting marcato, bouncing spiccato, tremolo, section pizzicato and a sweeping crescendo.
- `viola` — Solo Viola · 8 movements · 6 variables · The warm, slightly nasal alto voice of the string family: a wooden body with rich low modes, expressive delayed vibrato, bow-hair rosin and eight techniques from singing legato and biting marcato to bouncing spiccato, plucked pizzicato, trembling tremolo, airy flautando and muted sordino.
- `violin` — Solo Violin · 9 movements · 5 variables · An expressive solo violin with a modelled wooden body, delayed vibrato, rosin noise and nine bowing techniques — from silky legato and trembling arco to bouncing spiccato, pizzicato and sul ponticello.

### plucked
- `banjo` — Banjo · 5 movements · 5 variables · A snappy five-string banjo with a tight, fast-decaying string, a nasal resonator-pot EQ and an inharmonic metallic head ring that zings on every pluck. Clawhammer warmth, Scruggs-style bright rolls, dead mutes, chiming harmonics and snapping pull-offs — bluegrass in your browser.
- `bass-electric` — Electric Bass · 6 movements · 6 variables · A punchy electric bass with a warm neck pickup, a growly bridge pickup, asymmetric tube-style drive and a deep low-shelf "sub" boost. Fingerstyle, plectrum, thumb slap, octave pops, palm mutes and bell-like harmonics — all with a tight low end and zero samples.
- `guitar-acoustic` — Steel-String Acoustic Guitar · 6 movements · 6 variables · A warm, lively steel-string acoustic with a spruce top body EQ, pick click, palm mutes, natural harmonics and percussive slaps. Fingerpick, strum or chuck — it responds to every touch.
- `guitar-electric` — Electric Guitar · 6 movements · 7 variables · A six-string electric guitar with modellable neck and bridge pickups, a touch-sensitive tanh overdrive and a speaker-cabinet EQ. Go from glassy clean blues and single-coil twang to saturated rock drive, palm mutes, pinch-harmonic squeals and violin-like volume swells.
- `guzheng` — Guzheng · 6 movements · 6 variables · A brilliant, resonant Chinese zither of steel strings over a paulownia soundboard. Singing and glassy, with sweeping bends, delayed left-hand vibrato, fanyin bell harmonics, strong finger-pick strikes and damped notes.
- `harp` — Orchestral Harp · 6 movements · 6 variables · A lush concert harp with long-ringing strings, a big wooden soundboard and a slightly detuned sympathetic string that shimmers across the stereo field. Natural plucks, dolce softness, bright playing near the soundboard, flageolet harmonics, étouffée mutes and pedal-ringing resonance — made for glissandos and arpeggios.
- `koto` — Koto · 6 movements · 6 variables · A 13-string Japanese zither of silk strings over a paulownia soundboard, plucked with an ivory tsume. Clear, woody and articulate, with oshide pitch bends, yuri vibrato, renzuru tremolo rolls, damped notes and glassy octave harmonics.
- `oud` — Oud · 5 movements · 6 variables · A warm, woody Arabic fretless lute with paired double courses that beat gently against each other. Struck with a horn risha, it sings with taqsim slides, quick tremolo rolls and damped rhythmic notes.
- `shamisen` — Shamisen · 6 movements · 6 variables · A sharp, percussive three-string Japanese lute with a skin-covered box body and a percussive bachi strike. Its short, snappy decay is coloured by sawari buzz at the nut, with snaps, damped notes and pressing yuri vibrato.
- `sitar` — Sitar · 5 movements · 7 variables · A North-Indian concert sitar with a buzzing jawari bridge, long ringing overtones, detuned sympathetic taraf strings and expressive meend pitch glides. Raw, nasal, shimmering and unmistakable — with five techniques covering natural plucks, meend, taraf, choked mutes and fast bright bol strokes.
- `ukulele` — Ukulele · 5 movements · 5 variables · A small, cheerful four-string ukulele with a compact wooden body, a bright nylon pluck and a quick, bouncy decay. Strum-style arpeggios, fingertip warmth, crisp plectrum attacks, palm mutes, chiming harmonics and percussive chucks — sunshine in a box, no samples needed.

### brass
- `brass-section` — Brass Section · 6 movements · 6 variables · A tight four-piece horn section — two trumpets, French horn and trombone — with ensemble detune, stereo seating and staggered attacks. Built for punchy funk stabs, swelling pads, bright fanfares and smoky muted beds.
- `french-horn` — French Horn · 6 movements · 6 variables · A warm, noble French horn: round and mellow with a fundamental-heavy tone, a smooth distant bloom and lyrical slurred legato — plus a raised-bell brilliance and the pinched, metallic hand-stopped colour.
- `trombone` — Trombone · 7 movements · 6 variables · A rich tenor-bass trombone with a broad, warm overtone bloom, a fat low register, lip-slur legato, rough growl, a plunger wah and the signature two-semitone slide smear into the note.
- `trumpet` — Trumpet · 7 movements · 6 variables · A bright, heroic Bb trumpet with sizzling overtone bloom on hard attacks, lip slurs, a buzzing growl and the thin, nasal colour of a harmon mute — from soft jazz ballads to screaming fanfares.
- `tuba` — Tuba · 6 movements · 6 variables · A deep, fat and round tuba with a fundamental-heavy low register, soft felt-like lip attacks and a broad warm overtone bloom — built for oom-pah bass lines, growling riffs and long pedal tones.

### woodwinds
- `bagpipes` — Great Highland Bagpipes · 4 movements · 6 variables · Great Highland bagpipes: a nasal double-reed chanter over three steady drones (two detuned tenors and a bass) that ring for the whole note, with high-G grace notes, rapid low-octave birl taps and a drones-only mode.
- `bassoon` — Bassoon · 5 movements · 7 variables · A low, reedy and slightly comic bassoon with a woody "hoot" around 480 Hz, a nasal 1 kHz formant and a fat, short staccato. Sing a plaintive tenor line or bounce a staccato bass march — with growl and marcato for extra bite.
- `clarinet` — Clarinet · 6 movements · 6 variables · A hollow, woody clarinet with an odd-harmonic core: dark, rich chalumeau in the low register and a pure, singing clarion up high. Smooth legato, a biting marcato, 31 Hz growl and klezmer-style pitch bends give it plenty of character.
- `didgeridoo` — Didgeridoo · 5 movements · 6 variables · An Australian didgeridoo drone: lip-buzz saw and pulse sources driven through a swept vocal-tract formant for the wah-wobble, with overblown toot bursts, vocal-fry growls and falling pitch drops.
- `flute` — Concert Flute · 6 movements · 6 variables · A silvery, breathy concert flute with an airy low register, band-passed breath noise and a soft chiff at the onset. Flutter-tongue, overblow and whispery breathy playing turn one pure tube into many colours.
- `harmonica` — Harmonica · 5 movements · 6 variables · A blues diatonic harmonica: nasal free-reed buzz that turns brassy when pushed, with draw notes darker than blows, whole-tone bends that fall through the pitch, cupped-hand wah vibrato and percussive chug puffs.
- `oboe` — Oboe · 5 movements · 6 variables · A reedy, nasal and penetrating double-reed oboe with twin formant peaks around 1.1 and 2.7 kHz, a narrow plaintive vibrato and a crisp reed-noise onset. Sing a baroque cantabile, snap out staccato notes or bloom into wide expressive vibrato.
- `pan-flute` — Pan Flute · 5 movements · 6 variables · An Andean zampoña of stopped bamboo tubes: hollow odd-harmonic tone wrapped in generous breath noise, a slow airy attack and a wide, pulsing breath vibrato — from soft misty swells to chuffy staccato.
- `recorder` — Recorder · 5 movements · 7 variables · A clean, woody baroque recorder: pure soft tone with breathing air noise and a crisp tongued chiff, from slurred legato and ornamental staccato to gentle delayed vibrato and flutter-tonguing.
- `saxophone` — Alto Saxophone · 6 movements · 7 variables · A smoky, vocal alto sax with warm formants, rich even-and-odd harmonics and breathy air riding the envelope. Play a late-night ballad with subtone, growl, bends and falls, or bark a funky riff full of slap-tongue stabs.
- `shakuhachi` — Shakuhachi · 5 movements · 6 variables · A meditation shakuhachi of jinashi bamboo: a warm, breath-surrounded tone with strong blowing air, meri bends that sink and darken, kari that brightens, wide late yuri vibrato and muraiki clouds of breath.

### percussion
- `cajon` — Cajon · 5 movements · 6 variables · A wooden box drum played from the seat: deep heel bass thumps, woody palm tones, wire-buzzing slaps, soft finger ghosts and damped palm mutes — a full acoustic drum kit in a box for flamenco, rumba and pop.
- `djembe` — Djembe · 5 movements · 6 variables · A hand-carved West African goblet drum: resonant bass booms, singing open tones, cracking slaps, two-hand flams and damped muted strokes — all built from swept head modes, skin resonances and hand noise.
- `drum-808` — TR-808 Drum Machine · 9 movements · 7 variables · The legendary analog drum machine recreated in math: a sub-heavy booming kick, twin-oscillator snare, resonant handclap with a long tail, six square-wave metallic hats, clanging cowbell and sine toms, all pushed through a drive stage.
- `drum-kit` — Acoustic Drum Kit · 14 movements · 7 variables · A full five-piece acoustic kit: punchy kick, wired snare with ghost notes and rimshots, three toms, hats, ride, bell, crash and a layered handclap — each piece a separately synthesized acoustic model with built-in room and glue.
- `glockenspiel` — Glockenspiel · 5 movements · 6 variables · Bright orchestral glockenspiel: carbon-steel bars tuned to 1 : 2.76 : 5.40 : 8.93 struck with plastic or brass mallets, with a shimmering detuned chorus layer for twinkling upper-register sparkle. Five techniques — natural, soft, hard, damped and a chorus-heavy shimmer.
- `handpan` — Handpan · 5 movements · 6 variables · Meditative handpan of hammered steel tongues: a warm ringing ding with octave, fifth and upper partials, each paired with a slightly detuned tongue for slow gentle beating, and a soft hand-slap attack. Five techniques — ding, tone field, metallic edge, muted and a pressed pitch bend.
- `kalimba` — Kalimba · 5 movements · 7 variables · Handheld thumb piano with steel tines over a small wooden box: a round fundamental, stretched inharmonic tine overtones, thumbnail pickup click, warm box resonances and an optional bottle-cap buzz. Five techniques — natural, soft pad, bright nail, muted and buzzing tines.
- `marimba` — Marimba · 5 movements · 6 variables · Warm rosewood concert marimba with tuned bar partials (1 : 3.98 : 9.9), resonant tube bloom at the bar pitch, two detuned stereo bar layers and soft-to-hard mallet attacks. Five hand techniques from yarn-soft warmth to damped and edge-slap strokes.
- `steel-drum` — Steel Drum · 5 movements · 6 variables · Caribbean steelpan with hammered basins tuned to the octave and twelfth: a bright rubber-mallet attack, warm body, medium ring and a shimmering chorus from two slightly detuned pan layers. Five techniques — natural, soft, hard, muted and an edge rim stroke.
- `tabla` — Tabla · 6 movements · 6 variables · The North Indian hand-drum pair: a tuned, ringing dayan that follows the played note for na, tin and te, and a deep bayan whose tun stroke bends upward with the heel of the hand, plus dha where both drums speak together.
- `taiko` — Taiko · 5 movements · 6 variables · A thunderous Japanese taiko ensemble: the huge pitch-swept don boom with bachi stick crack, a restrained don-soft, dry rim click ka, ringing fuchi rim strikes and two-stick flams that fill the hall with low-end power.
- `timpani` — Timpani · 5 movements · 6 variables · Orchestral kettle drums built from circular-membrane mode ratios, a deep air boom, felt mallet thud and an attack pitch bloom that settles onto the tuned note. Five techniques include a soft felt stroke, hard wooden mallets, a swelling 17 Hz roll and hand-muted thuds.
- `tubular-bells` — Tubular Bells · 4 movements · 6 variables · Full-size orchestral chimes: long inharmonic metal tubes whose partials split into slowly beating doublets, with a ringing decay of many seconds, a bright hammer strike and a wide stereo reflection field. Four techniques: natural, soft felt, hard hammer and hand damped.
- `vibraphone` — Vibraphone · 6 movements · 7 variables · Silvery aluminium vibraphone bars tuned to 1 : 4 : 10 with a long shimmering sustain, detuned stereo bar layers and the motor-driven rotating-disc tremolo at adjustable rate and depth. Six techniques span motor on/off, soft and hard mallets, a glassy bowed swell and hand damping.

### electronic
- `chip-synth` — 8-Bit Chip Synth · 6 movements · 5 variables · A console-flavoured 8-bit chip synth: band-limited pulse waves at three duties, a 4-bit stepped triangle bass, pitched 15-bit LFSR noise percussion, fast in-note arpeggios and delayed vibrato — all through switchable sample-rate and bit-depth crush.
- `fm-bass` — FM Bass · 5 movements · 6 variables · Punchy digital FM bass: a two-operator carrier and modulator with a snapping index decay, optional feedback growl, tone-shaping low-pass and a phase-locked sine sub for weight.
- `fm-bell` — FM Bell · 5 movements · 7 variables · Classic 2-op and 4-op FM bells: inharmonic carrier-modulator pairs ring out with a bright index that cools into pure metal, over a glassy high shimmer layer and detuned stereo beating.
- `fm-keys` — FM Tine Keys · 6 movements · 7 variables · DX7-style digital electric piano: a glassy 14:1 tine ping snaps over a warm self-modulated sine body, with a pure bell partial, hammer click and detuned stereo chorus voices.
- `pad-ambient` — Ambient Drone Pad · 5 movements · 7 variables · Cinematic evolving ambient pad: slow-beating detuned saws drift through a LFO-swept low-pass, glassy octave and twelfth partials breathe in slow tremolo, and a filtered noise wash plus sub octave fill the air.
- `synth-bass` — Analog Bass Synth · 6 movements · 7 variables · A fat mono-style analog bass with saw/square oscillators, a sine sub and a snappy resonant low-pass that can be pushed into overdrive. From squelchy 303 acid and hollow square to deep pure sub, gliding portamento, funky plucks and gritty drive.
- `synth-brass` — Synth Brass Stack · 5 movements · 7 variables · Classic polyphonic analog brass: three detuned saws and a nasal pulse stack feed a resonant low-pass with a slow filter-envelope bloom, wide stereo chorus offsets and a warm drive stage.
- `synth-lead` — Analog Lead Synth · 6 movements · 7 variables · A hot-rodded analog voltage lead: two detuned saw or pulse oscillators, a sine sub and a resonant state-variable low-pass with its own envelope. Singing portamento, hollow 25% pulse, squelchy acid resonance, brassy filter swells and a pure sine voice.
- `synth-pad` — Warm Analog Pad · 6 movements · 7 variables · A lush polyphonic analog pad: five to seven detuned saw voices drift across a wide stereo field over a sine sub and a slowly breathing resonant low-pass. Warm, bright, airy, choir-vowel, dark drone and slow crescendo swell colours.
- `synth-pluck` — Synth Pluck · 5 movements · 7 variables · A crisp, percussive analog polysynth pluck: saw and pulse oscillators snap through a resonant low-pass with a lightning-fast filter decay and short amplitude envelope. From classic and bell-bright plucks to muted stabs, acid squelches and detuned wide stereo stacks.
- `theremin` — Theremin · 5 movements · 6 variables · An eerie, singing heterodyne theremin: a warm sine core enriched with harmonics and shaped by vocal body formants, with slow pitch scoops and portamento, wide delayed vibrato and breathy air. From natural singing voice and long glides to wide vibrato, chopped staccato and a buzzy reed tone.
- `wobble-bass` — Wobble Bass · 6 movements · 7 variables · Dubstep and riddim wobble bass: detuned saws and a nasal pulse stack drive a resonant state-variable low-pass swung by a tempo-locked LFO, with a sine sub underneath and a heavy tanh drive stage.

### voice
- `choir` — Choir · 5 movements · 7 variables · A lush, wide SATB choir of detuned formant voices with staggered attacks, delayed vibrato and airy breath. Five sung vowels — aah, ooh, eeh, mm and oh — turn each chord into a wordless choral swell.
- `vocoder` — Vocoder · 5 movements · 6 variables · A classic robot-choir vocoder: bright detuned saw carriers are sculpted by a talking three-band formant bank that morphs between vowels at a syllable rate, with sibilant noise bursts and a driven output stage. Five voices: robot, talk, bright, bass-robot and choir.
- `voice-pad` — Solo Voice Pad · 5 movements · 6 variables · An intimate, close-miked wordless solo voice — fragile, airy and warm, with a portamento-like scoop into each note, a soft swelling envelope and delicate delayed vibrato. Five articulations: ah, oo, ee, hum and whisper.

### experimental
- `glass-harmonica` — Glass Harmonica · 5 movements · 6 variables · Franklin’s glass armonica reborn: crystalline, ethereal singing-glass tones built from paired partials that beat slowly across the stereo field, with a soft friction swell, shimmering upper partials and gentle mallet and muted touches.
- `music-box` — Music Box · 5 movements · 6 variables · A tiny antique music box: delicate plucked steel comb tines with a bright, pure fundamental, quick metallic ping, a crisp pin tick and optional clockwork wobble. Five touches: natural, soft, bright, worn and muted.
- `singing-bowl` — Singing Bowl · 5 movements · 7 variables · A hand-hammered singing bowl with long, slowly beating inharmonic partials, drifting across the stereo field. Five touches — mallet strike, soft distant strike, bright rim, rubbed singing swell and damped — for deep, meditative tone.

## Verification

Every instrument is checked by a harness that renders every articulation, a
four-note chord, every demo and every variable extreme / enum option / boolean:

```bash
pnpm --filter @instrum/instruments verify                              # all 72 (1525 renders, ~55 s)
pnpm --filter @instrum/instruments verify src/families/keys.ts         # one family
pnpm --filter @instrum/instruments verify src/families/keys.ts --quick # skip variable sweep
pnpm --filter @instrum/instruments test                                # vitest: metadata + render smoke tests
```

Current status: **72 / 72 PASS, 0 failures, 0 warnings** — 1,525 renders in ~55 s
at 48 kHz (slowest instruments: `violin`, `shakuhachi`, `pan-flute`, `fm-bell`,
`pad-ambient`, `choir`).

## Layout

```
src/
  keys/ strings/ plucked/ brass/ woodwinds/ percussion/ electronic/ voice/ experimental/
  families/   one barrel per family (exported arrays of definitions)
  index.ts    combines all barrels into `instruments` and registers them on import
scripts/verify.ts   quality harness
test/instruments.test.ts   metadata quality bar + render smoke tests
AUTHORING.md   full guide to writing an instrument
```

## Authoring

Read [`AUTHORING.md`](AUTHORING.md) or use the `instrum-instrument-dev` skill.
Short version:

1. Create `src/<family>/<id>.ts` exporting `defineInstrument({...})` with
   metadata, 5+ variables, 4+ movements, 1–2 demos, and `render(ctx)`.
2. Add it to the family barrel's `InstrumentDefinition[]`.
3. Run `typecheck`, `verify <barrel>` (full, not quick) and `test`.
