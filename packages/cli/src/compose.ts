import { inRegister, phraseTrack, createRng, getInstrument, type Composition, type Track } from '@instrum-music/core';

export const moods = ['warm', 'bright', 'dreamy', 'dark', 'energetic'] as const;
type Style = {
  bpm: number;
  mood: (typeof moods)[number];
  room: string;
  band: string[];
  verse: number[];
  chorus: number[];
  rhythm: number[];
  kicks: number[];
  swing: number;
};

// Scale degrees are zero-based. The form and voicings are chosen at generation time.
export const styles: Record<string, Style> = {
  lofi: {
    bpm: 78,
    mood: 'warm',
    room: 'lofi',
    band: ['rhodes', 'bass-electric', 'drum-kit', 'vibraphone'],
    verse: [1, 4, 0, 5],
    chorus: [3, 2, 1, 4],
    rhythm: [0, 1.5, 3.5],
    kicks: [0, 1.75, 2.5],
    swing: 0.14,
  },
  acoustic: {
    bpm: 94,
    mood: 'warm',
    room: 'room',
    band: ['guitar-nylon', 'bass-electric', 'piano-grand'],
    verse: [0, 4, 5, 3],
    chorus: [3, 0, 1, 4],
    rhythm: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
    kicks: [0, 2.5],
    swing: 0.025,
  },
  pop: {
    bpm: 110,
    mood: 'bright',
    room: 'studio',
    band: ['piano-grand', 'bass-electric', 'drum-kit', 'guitar-electric'],
    verse: [0, 5, 3, 4],
    chorus: [3, 4, 0, 5],
    rhythm: [0, 1.5, 2.5, 3],
    kicks: [0, 1.5, 2, 3.5],
    swing: 0,
  },
  rock: {
    bpm: 128,
    mood: 'energetic',
    room: 'studio',
    band: ['guitar-electric', 'bass-electric', 'drum-kit', 'guitar-acoustic'],
    verse: [0, 0, 3, 4],
    chorus: [5, 3, 0, 4],
    rhythm: [0, 0.5, 1, 1.5, 2.5, 3, 3.5],
    kicks: [0, 0.5, 2, 2.5],
    swing: 0,
  },
  jazz: {
    bpm: 122,
    mood: 'warm',
    room: 'chamber',
    band: ['piano-grand', 'contrabass', 'drum-kit', 'saxophone'],
    verse: [1, 4, 0, 5],
    chorus: [2, 5, 1, 4],
    rhythm: [0.5, 2, 3.5],
    kicks: [0, 2],
    swing: 0.16,
  },
  ambient: {
    bpm: 68,
    mood: 'dreamy',
    room: 'ethereal',
    band: ['pad-ambient', 'harp', 'glass-harmonica'],
    verse: [0, 2, 3, 0],
    chorus: [5, 3, 1, 0],
    rhythm: [0],
    kicks: [0],
    swing: 0,
  },
  cinematic: {
    bpm: 84,
    mood: 'dark',
    room: 'hall',
    band: ['piano-grand', 'contrabass', 'string-ensemble', 'french-horn'],
    verse: [0, 5, 2, 6],
    chorus: [3, 5, 6, 0],
    rhythm: [0, 1, 1.5, 2, 3],
    kicks: [0, 2],
    swing: 0,
  },
  electronic: {
    bpm: 124,
    mood: 'energetic',
    room: 'plate',
    band: ['synth-pluck', 'synth-bass', 'drum-808', 'synth-lead'],
    verse: [0, 5, 3, 4],
    chorus: [3, 5, 0, 4],
    rhythm: [0.5, 1.5, 2.5, 3.5],
    kicks: [0, 1, 2, 3],
    swing: 0,
  },
};
export interface Brief {
  style?: string;
  mood?: string;
  instruments?: string;
  bars?: number;
  seconds?: number;
  bpm?: number;
  seed?: string;
}
const aliases = new Map(
  Object.entries({
    piano: 'piano-grand',
    guitar: 'guitar-acoustic',
    nylon: 'guitar-nylon',
    electric: 'guitar-electric',
    bass: 'bass-electric',
    drums: 'drum-kit',
    strings: 'string-ensemble',
    sax: 'saxophone',
    synth: 'synth-lead',
    pad: 'synth-pad',
    '808': 'drum-808',
    horn: 'french-horn',
  })
);
const beats = new Set(['drum-kit', 'drum-808']);
const low = new Set(['bass-electric', 'contrabass', 'synth-bass', 'fm-bass', 'wobble-bass', 'tuba']);
const pads = new Set(['string-ensemble', 'choir', 'synth-pad', 'voice-pad', 'pad-ambient']);
function bounded(value: number, min: number, max: number, name: string) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(name + ' must be an integer from ' + min + ' to ' + max);
  return value;
}

export function arrange(brief: Brief) {
  const style = (brief.style ?? 'lofi').toLowerCase().replace(/^lo-fi$/, 'lofi');
  if (!Object.hasOwn(styles, style)) throw new Error('Choose a style from ' + Object.keys(styles).join(', '));
  const preset = styles[style];
  const mood = brief.mood?.toLowerCase() ?? preset.mood;
  if (!moods.some((m) => m === mood)) throw new Error('Choose a mood from ' + moods.join(', '));
  const band =
    brief.instruments === undefined
      ? preset.band
      : brief.instruments.split(',').map((name) => {
          const clean = name.trim().toLowerCase().replaceAll(' ', '-');
          if (!clean) throw new Error('Enter comma-separated instruments such as piano,bass,drums');
          return getInstrument(aliases.get(clean) ?? clean).id;
        });
  if (brief.bars !== undefined && brief.seconds !== undefined)
    throw new Error('Choose either --bars or --seconds.');
  const pace = { warm: 0.94, bright: 1.07, dreamy: 0.82, dark: 0.91, energetic: 1.17 };
  const bpm = bounded(
    brief.bpm ?? Math.round(preset.bpm * (mood === preset.mood ? 1 : pace[mood as keyof typeof pace])),
    45,
    200,
    'BPM'
  );
  if (
    brief.seconds !== undefined &&
    (Math.round((brief.seconds * bpm) / 240) < 4 || Math.round((brief.seconds * bpm) / 240) > 128)
  )
    throw new Error(
      'At ' +
        bpm +
        ' BPM choose roughly ' +
        Math.ceil(960 / bpm) +
        '–' +
        Math.floor(30720 / bpm) +
        ' seconds (4–128 bars).'
    );
  const bars = bounded(
    brief.seconds === undefined ? brief.bars ?? 16 : Math.round((brief.seconds * bpm) / 240),
    4,
    128,
    'Bars'
  );
  const seed = brief.seed ?? '1';
  const rng = createRng(seed);
  const minor = mood === 'dark' || (mood === 'dreamy' && style !== 'ambient');
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const tonic = rng.pick([0, 2, 4, 5, 7, 9]);
  const pitch = (degree: number) => 48 + tonic + 12 * Math.floor(degree / 7) + scale[((degree % 7) + 7) % 7];
  const motif = [0, rng.pick([1, 2, 4]), rng.pick([2, 4, 5]), rng.pick([1, 2, 4]), 0];
  const answer = [2, rng.pick([4, 3, 1]), 1, 0, 2];
  const longNote =
    mood === 'dreamy'
      ? 0.98
      : mood === 'warm'
      ? 0.9
      : mood === 'bright'
      ? 0.68
      : mood === 'energetic'
      ? 0.64
      : 0.81;
  const groove = style === 'jazz' || style === 'lofi';
  const airy = style === 'ambient' || mood === 'dreamy';
  // Keep the opening sparse and bring the hook back every 16 bars.
  const section = (i: number) => {
    if (i === bars - 1) return 'ending';
    if (bars >= 8 && i < Math.min(4, Math.floor(bars / 4))) return 'intro';
    if (bars >= 24) return i % 16 >= 8 || i >= bars - 5 ? 'chorus' : 'verse';
    return i >= Math.floor(bars * 0.5) && i < Math.ceil(bars * 0.8) ? 'chorus' : 'verse';
  };
  const form: string[] = [];
  const chords = Array.from({ length: bars }, (_, i) => {
    const part = section(i);
    if (form.at(-1) !== part) form.push(part);
    if (part === 'ending') return 0;
    const sequence = part === 'chorus' ? preset.chorus : preset.verse;
    return sequence[(i + (i % 8 >= 4 && bars >= 24 ? 2 : 0)) % 4];
  });
  const pitched = band.filter((id) => !beats.has(id) && !low.has(id));
  const lead = pitched.filter(id=>!pads.has(id)).at(-1) ?? pitched.at(-1);
  const leadIndex = lead ? band.lastIndexOf(lead) : -1;
  const tracks: Track[] = band.map((instrument, index) => {
    const kit = beats.has(instrument),
      bass = low.has(instrument),
      pad = pads.has(instrument);
    const role = kit ? 'Drums' : bass ? 'Bass' : index === leadIndex ? 'Melody' : pad ? 'Pad' : 'Harmony';
    const solo = pitched.length === 1 && role === 'Melody';
    const def = getInstrument(instrument);
    const poly = def.family === 'keys' || def.family === 'plucked' || pad;
    const track: Track = {
      instrument,
      name: role,
      events: [],
      gain: kit ? 0.78 : bass ? 0.61 : role === 'Melody' ? 0.59 : pad ? 0.64 : 0.56,
      pan: kit || bass || solo ? 0 : role === 'Melody' ? 0.14 : index % 2 ? 0.28 : -0.24,
    };
    let previous = 60;
    for (let i = 0; i < bars; i++) {
      const part = section(i),
        intro = part === 'intro',
        lift = part === 'chorus',
        end = part === 'ending';
      const root = chords[i];
      const arch = 0.95 + 0.08 * Math.sin((Math.PI * (i % 4)) / 3);
      const strength =
        arch *
        (intro ? 0.74 : lift ? 1.08 : end ? 0.82 : 0.94) *
        (mood === 'energetic' ? 1.07 : airy ? 0.86 : mood === 'bright' ? 1.03 : 1);
      const add = (note: number, offset: number, length: number, velocity: number, articulation?: string) => {
        const swing = Math.abs(offset % 1 - .5) < .1 ? preset.swing : 0;
        const at = Math.max(0, i * 4 + offset + swing + rng.range(-0.009, 0.009));
        track.events.push({
          note: inRegister(instrument, note),
          at: +at.toFixed(4),
          duration: +Math.max(0.05, Math.min(length, bars * 4 - at)).toFixed(4),
          velocity: +Math.min(0.99, velocity * strength * rng.range(0.95, 1.04)).toFixed(3),
          articulation,
        });
      };
      if (kit) {
        if (end) {
          add(36, 0, 0.4, 0.86, 'kick');
          add(46, 0, 0.5, 0.5, 'open-hat');
          continue;
        }
        for (const t of preset.kicks) if (!intro || t === 0) add(36, t, 0.28, t === 0 ? 0.85 : 0.66, 'kick');
        if (!intro) {
          for (const t of [1, 3]) add(38, t, 0.2, groove ? 0.46 : 0.76, groove ? 'rimshot' : 'snare');
          if (i % 4 === 3 || section(i + 1) !== part) add(38, 3.75, 0.15, 0.46, 'snare');
          if (lift && i % 2 === 1) add(36, 2.75, 0.23, 0.55, 'kick');
        }
        for (let t = 0; t < 4; t += intro ? 1 : 0.5)
          add(
            42,
            t,
            0.13,
            t % 1 ? 0.3 : 0.46,
            style === 'jazz' && instrument === 'drum-kit' ? 'ride' : lift && t === 3.5 ? 'open-hat' : 'closed-hat'
          );
      } else if (bass) {
        let base = pitch(root);
        while (base > 47) base -= 12;
        const hits =
          end || intro || airy
            ? [0]
            : style === 'jazz'
            ? [0, 1, 2, 3]
            : style === 'electronic'
            ? [0.5, 1.5, 2.5, 3.5]
            : [0, 2, 3.5];
        hits.forEach((t, j) =>
          add(
            base +
              (j === 0
                ? 0
                : style === 'jazz'
                ? [0, scale[(root + 2) % 7] - scale[root] + (root >= 5 ? 12 : 0), 7, 5][j]
                : j === 1
                ? 7
                : 0),
            t,
            end ? 3.5 : (hits[j + 1] ?? 4) - t - 0.08,
            j === 0 ? 0.78 : 0.6
          )
        );
      } else {
        const chord = (groove ? [0, 2, 4, 6] : style === 'rock' ? [0, 4] : [0, 2, 4])
          .map((d) => {
            const p = pitch(root + d);
            return p > 65 ? p - 12 : p;
          })
          .sort((a, b) => a - b);
        if (role !== 'Melody' || (solo && poly)) {
          const rhythm =
            end || pad || solo ? [0] : lift && style === 'pop' ? [0, 0.5, 1.5, 2, 3, 3.5] : preset.rhythm;
          rhythm.forEach((t, j) => {
            const arp = !poly || style === 'acoustic' || style === 'cinematic' || style === 'electronic';
            const notes = !poly
              ? [chord[j % chord.length]]
              : arp && !end && !solo
              ? [chord[[0, 1, 2, 1][j % 4] % chord.length]]
              : chord;
            const len = end ? 3.6 : pad ? 3.85 : solo ? 2.8 : arp ? 1.05 : Math.min(3.9, (rhythm[j + 1] ?? 4) - t - 0.07);
            notes.forEach((p, k) =>
              add(
                p - (solo ? 12 : 0),
                t + k * 0.018,
                len,
                solo ? 0.43 : t === 0 ? 0.69 : 0.56,
                instrument === 'guitar-electric' && style === 'rock' ? (lift ? 'drive' : 'muted') : undefined
              )
            );
          });
        }
        if (role !== 'Melody' || (intro && !solo && i === 0)) continue;
        const reply = (i + Math.floor(i / 16)) % 2 === 1;
        const phrase = end
          ? [0]
          : airy || pad
          ? reply
            ? [0.5, 2]
            : [0, 2.5]
          : i % 4 === 3
          ? [0, 1.5, 2]
          : lift
          ? [0, 0.5, 1.5, 2, 3]
          : reply
          ? [0.5, 1.5, 2, 3]
          : [0, 1, 1.5, 2.5];
        const high = instrument === 'cello' || instrument === 'bassoon' ? 65 : 79;
        phrase.forEach((t, j) => {
          const step = end
            ? 0
            : j === phrase.length - 1
            ? reply
              ? 0
              : 2
            : (reply ? answer : motif)[j] + (lift ? 2 : 0);
          const p = pitch(root + step);
          const target = previous * 0.55 + (high - (lift || mood === 'bright' ? 6 : 11)) * 0.45;
          const note = [p - 24, p - 12, p, p + 12, p + 24]
            .filter((n) => n >= high - 20 && n <= high)
            .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
          previous = note;
          add(
            note,
            t,
            end ? 3.4 : ((phrase[j + 1] ?? (i % 4 === 3 ? 3.3 : 4)) - t) * longNote,
            j === 0 ? 0.81 : 0.68
          );
        });
      }
    }
    return track;
  });
  for (const track of tracks) {
    track.events.sort((a, b) => a.at! - b.at!);
    if (track.name === 'Melody') phraseTrack(track, getInstrument(track.instrument!), bpm, longNote >= .8);
  }
  const title = mood + ' ' + style;
  const score: Composition = { title, bpm, tracks, environment: airy ? 'hall' : preset.room };
  return {
    score,
    plan: {
      style,
      mood,
      bpm,
      bars,
      seed,
      key: ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'][tonic] + (minor ? ' minor' : ' major'),
      musicSeconds: +((bars * 240) / bpm).toFixed(2),
      form,
      environment: score.environment,
      tracks: tracks.map((t) => ({ instrument: t.instrument ?? '', role: t.name, notes: t.events.length })),
    },
  };
}
