/**
 * General MIDI (GM 1) mapping tables.
 *
 * Two independent maps live here:
 *  - 128 melodic GM programs → built-in Instrum instruments (with a default articulation).
 *  - GM percussion note numbers (channel 10) → drum-kit articulations.
 *
 * The importer never throws on an unknown program or drum note; it falls back to a
 * sensible instrument so any MIDI / Guitar Pro file still renders.
 */

export interface GmInstrumentMapping {
  /** Built-in Instrum instrument id. */
  instrument: string;
  /** Track-level articulation, when the instrument benefits from a specific technique. */
  articulation?: string;
}

/** Standard General MIDI program names (0-based; GM program numbers 1–128). */
export const GM_PROGRAM_NAMES: readonly string[] = [
  'Acoustic Grand Piano',
  'Bright Acoustic Piano',
  'Electric Grand Piano',
  'Honky-tonk Piano',
  'Electric Piano 1',
  'Electric Piano 2',
  'Harpsichord',
  'Clavinet',
  'Celesta',
  'Glockenspiel',
  'Music Box',
  'Vibraphone',
  'Marimba',
  'Xylophone',
  'Tubular Bells',
  'Dulcimer',
  'Drawbar Organ',
  'Percussive Organ',
  'Rock Organ',
  'Church Organ',
  'Reed Organ',
  'Accordion',
  'Harmonica',
  'Tango Accordion',
  'Acoustic Guitar (nylon)',
  'Acoustic Guitar (steel)',
  'Electric Guitar (jazz)',
  'Electric Guitar (clean)',
  'Electric Guitar (muted)',
  'Overdriven Guitar',
  'Distortion Guitar',
  'Guitar Harmonics',
  'Acoustic Bass',
  'Electric Bass (finger)',
  'Electric Bass (pick)',
  'Fretless Bass',
  'Slap Bass 1',
  'Slap Bass 2',
  'Synth Bass 1',
  'Synth Bass 2',
  'Violin',
  'Viola',
  'Cello',
  'Contrabass',
  'Tremolo Strings',
  'Pizzicato Strings',
  'Orchestral Harp',
  'Timpani',
  'String Ensemble 1',
  'String Ensemble 2',
  'Synth Strings 1',
  'Synth Strings 2',
  'Choir Aahs',
  'Voice Oohs',
  'Synth Voice',
  'Orchestra Hit',
  'Trumpet',
  'Trombone',
  'Tuba',
  'Muted Trumpet',
  'French Horn',
  'Brass Section',
  'Synth Brass 1',
  'Synth Brass 2',
  'Soprano Sax',
  'Alto Sax',
  'Tenor Sax',
  'Baritone Sax',
  'Oboe',
  'English Horn',
  'Bassoon',
  'Clarinet',
  'Piccolo',
  'Flute',
  'Recorder',
  'Pan Flute',
  'Blown Bottle',
  'Shakuhachi',
  'Whistle',
  'Ocarina',
  'Lead 1 (square)',
  'Lead 2 (sawtooth)',
  'Lead 3 (calliope)',
  'Lead 4 (chiff)',
  'Lead 5 (charang)',
  'Lead 6 (voice)',
  'Lead 7 (fifths)',
  'Lead 8 (bass + lead)',
  'Pad 1 (new age)',
  'Pad 2 (warm)',
  'Pad 3 (polysynth)',
  'Pad 4 (choir)',
  'Pad 5 (bowed)',
  'Pad 6 (metallic)',
  'Pad 7 (halo)',
  'Pad 8 (sweep)',
  'FX 1 (rain)',
  'FX 2 (soundtrack)',
  'FX 3 (crystal)',
  'FX 4 (atmosphere)',
  'FX 5 (brightness)',
  'FX 6 (goblins)',
  'FX 7 (echoes)',
  'FX 8 (sci-fi)',
  'Sitar',
  'Banjo',
  'Shamisen',
  'Koto',
  'Kalimba',
  'Bagpipe',
  'Fiddle',
  'Shanai',
  'Tinkle Bell',
  'Agogo',
  'Steel Drums',
  'Woodblock',
  'Taiko Drum',
  'Melodic Tom',
  'Synth Drum',
  'Reverse Cymbal',
  'Guitar Fret Noise',
  'Breath Noise',
  'Seashore',
  'Bird Tweet',
  'Telephone Ring',
  'Helicopter',
  'Applause',
  'Gunshot',
];

/** Fallback when a program number is outside 0–127. */
export const DEFAULT_GM_MAPPING: GmInstrumentMapping = { instrument: 'piano-grand' };

/**
 * One mapping per GM program (index = program number, 0-based).
 * The order matches GM_PROGRAM_NAMES.
 */
export const GM_INSTRUMENTS: readonly GmInstrumentMapping[] = [
  // 0–7 Piano
  { instrument: 'piano-grand' },
  { instrument: 'piano-grand', articulation: 'bright' },
  { instrument: 'piano-grand' },
  { instrument: 'piano-grand' },
  { instrument: 'rhodes' },
  { instrument: 'fm-keys' },
  { instrument: 'harpsichord' },
  { instrument: 'clavinet' },
  // 8–15 Chromatic Percussion
  { instrument: 'celesta' },
  { instrument: 'glockenspiel' },
  { instrument: 'music-box' },
  { instrument: 'vibraphone' },
  { instrument: 'marimba' },
  { instrument: 'marimba', articulation: 'bright' },
  { instrument: 'tubular-bells' },
  { instrument: 'harp' },
  // 16–23 Organ
  { instrument: 'pipe-organ' },
  { instrument: 'pipe-organ' },
  { instrument: 'pipe-organ' },
  { instrument: 'pipe-organ' },
  { instrument: 'accordion' },
  { instrument: 'accordion' },
  { instrument: 'harmonica' },
  { instrument: 'accordion' },
  // 24–31 Guitar
  { instrument: 'guitar-nylon', articulation: 'finger' },
  { instrument: 'guitar-acoustic', articulation: 'pick' },
  { instrument: 'guitar-electric', articulation: 'clean' },
  { instrument: 'guitar-electric', articulation: 'clean' },
  { instrument: 'guitar-electric', articulation: 'muted' },
  { instrument: 'guitar-electric', articulation: 'drive' },
  { instrument: 'guitar-electric', articulation: 'drive' },
  { instrument: 'guitar-electric', articulation: 'harmonic' },
  // 32–39 Bass
  { instrument: 'contrabass' },
  { instrument: 'bass-electric', articulation: 'finger' },
  { instrument: 'bass-electric', articulation: 'pick' },
  { instrument: 'bass-electric', articulation: 'finger' },
  { instrument: 'bass-electric', articulation: 'slap' },
  { instrument: 'bass-electric', articulation: 'pop' },
  { instrument: 'synth-bass', articulation: 'square' },
  { instrument: 'fm-bass' },
  // 40–47 Strings
  { instrument: 'violin' },
  { instrument: 'viola' },
  { instrument: 'cello' },
  { instrument: 'contrabass', articulation: 'arco' },
  { instrument: 'string-ensemble', articulation: 'tremolo' },
  { instrument: 'string-ensemble', articulation: 'pizzicato' },
  { instrument: 'harp' },
  { instrument: 'timpani' },
  // 48–55 Ensemble
  { instrument: 'string-ensemble' },
  { instrument: 'string-ensemble' },
  { instrument: 'synth-pad' },
  { instrument: 'synth-pad' },
  { instrument: 'choir', articulation: 'aah' },
  { instrument: 'choir', articulation: 'ooh' },
  { instrument: 'vocoder' },
  { instrument: 'brass-section', articulation: 'stab' },
  // 56–63 Brass
  { instrument: 'trumpet' },
  { instrument: 'trombone' },
  { instrument: 'tuba' },
  { instrument: 'trumpet', articulation: 'harmon-mute' },
  { instrument: 'french-horn' },
  { instrument: 'brass-section' },
  { instrument: 'synth-brass' },
  { instrument: 'synth-brass' },
  // 64–71 Reed
  { instrument: 'saxophone' },
  { instrument: 'saxophone' },
  { instrument: 'saxophone' },
  { instrument: 'saxophone' },
  { instrument: 'oboe' },
  { instrument: 'oboe' },
  { instrument: 'bassoon' },
  { instrument: 'clarinet' },
  // 72–79 Pipe
  { instrument: 'flute', articulation: 'staccato' },
  { instrument: 'flute' },
  { instrument: 'recorder' },
  { instrument: 'pan-flute' },
  { instrument: 'pan-flute', articulation: 'soft' },
  { instrument: 'shakuhachi' },
  { instrument: 'recorder', articulation: 'staccato' },
  { instrument: 'pan-flute', articulation: 'soft' },
  // 80–87 Synth Lead
  { instrument: 'synth-lead', articulation: 'pulse' },
  { instrument: 'synth-lead' },
  { instrument: 'synth-lead', articulation: 'glide' },
  { instrument: 'synth-lead' },
  { instrument: 'synth-lead', articulation: 'brass' },
  { instrument: 'synth-lead', articulation: 'sine' },
  { instrument: 'synth-lead' },
  { instrument: 'synth-lead' },
  // 88–95 Synth Pad
  { instrument: 'synth-pad' },
  { instrument: 'synth-pad', articulation: 'warm' },
  { instrument: 'synth-pad' },
  { instrument: 'synth-pad', articulation: 'choir' },
  { instrument: 'pad-ambient' },
  { instrument: 'pad-ambient', articulation: 'deep' },
  { instrument: 'synth-pad', articulation: 'airy' },
  { instrument: 'pad-ambient', articulation: 'swell' },
  // 96–103 Synth Effects
  { instrument: 'pad-ambient' },
  { instrument: 'pad-ambient' },
  { instrument: 'fm-bell' },
  { instrument: 'pad-ambient' },
  { instrument: 'pad-ambient', articulation: 'shimmer' },
  { instrument: 'theremin' },
  { instrument: 'pad-ambient' },
  { instrument: 'theremin' },
  // 104–111 Ethnic
  { instrument: 'sitar' },
  { instrument: 'banjo' },
  { instrument: 'shamisen' },
  { instrument: 'koto' },
  { instrument: 'kalimba' },
  { instrument: 'bagpipes' },
  { instrument: 'violin' },
  { instrument: 'oboe' },
  // 112–119 Percussive
  { instrument: 'glockenspiel', articulation: 'soft' },
  { instrument: 'steel-drum' },
  { instrument: 'steel-drum' },
  { instrument: 'cajon', articulation: 'tone' },
  { instrument: 'taiko' },
  { instrument: 'taiko' },
  { instrument: 'drum-808', articulation: 'snare' },
  { instrument: 'drum-kit', articulation: 'crash' },
  // 120–127 Sound Effects
  { instrument: 'guitar-electric', articulation: 'muted' },
  { instrument: 'flute', articulation: 'breathy' },
  { instrument: 'pad-ambient', articulation: 'air' },
  { instrument: 'pan-flute', articulation: 'soft' },
  { instrument: 'fm-bell' },
  { instrument: 'pad-ambient', articulation: 'evolve' },
  { instrument: 'drum-kit', articulation: 'clap' },
  { instrument: 'taiko', articulation: 'ka' },
];

/** Resolve a GM program (0–127) to an Instrum instrument mapping. */
export function gmInstrument(program: number): GmInstrumentMapping {
  if (!Number.isFinite(program)) return DEFAULT_GM_MAPPING;
  const index = Math.trunc(program);
  return GM_INSTRUMENTS[index] ?? DEFAULT_GM_MAPPING;
}

/** GM program name, e.g. 25 → "Acoustic Guitar (steel)". */
export function gmProgramName(program: number): string {
  return GM_PROGRAM_NAMES[Math.trunc(program)] ?? `Program ${Math.trunc(program) + 1}`;
}

/** GM percussion note → articulation on the `drum-kit` instrument (default drum kit). */
export const GM_DRUM_KIT: Readonly<Record<number, string>> = {
  35: 'kick', // Acoustic Bass Drum
  36: 'kick', // Bass Drum 1
  37: 'rimshot', // Side Stick
  38: 'snare', // Acoustic Snare
  39: 'clap', // Hand Clap
  40: 'snare', // Electric Snare
  41: 'low-tom', // Low Floor Tom
  42: 'closed-hat', // Closed Hi-Hat
  43: 'low-tom', // High Floor Tom
  44: 'pedal-hat', // Pedal Hi-Hat
  45: 'mid-tom', // Low Tom
  46: 'open-hat', // Open Hi-Hat
  47: 'mid-tom', // Low-Mid Tom
  48: 'high-tom', // Hi-Mid Tom
  49: 'crash', // Crash Cymbal 1
  50: 'high-tom', // High Tom
  51: 'ride', // Ride Cymbal 1
  52: 'crash', // Chinese Cymbal
  53: 'ride-bell', // Ride Bell
  54: 'closed-hat', // Tambourine
  55: 'crash', // Splash Cymbal
  56: 'clap', // Cowbell (no cowbell on the acoustic kit)
  57: 'crash', // Crash Cymbal 2
  58: 'rimshot', // Vibraslap
  59: 'ride', // Ride Cymbal 2
  60: 'high-tom', // Hi Bongo
  61: 'low-tom', // Low Bongo
  62: 'ghost', // Mute Hi Conga
  63: 'mid-tom', // Open Hi Conga
  64: 'low-tom', // Low Conga
  65: 'high-tom', // High Timbale
  66: 'low-tom', // Low Timbale
  67: 'ride-bell', // High Agogo
  68: 'ride-bell', // Low Agogo
  69: 'closed-hat', // Cabasa
  70: 'closed-hat', // Maracas
  75: 'rimshot', // Claves
  76: 'rimshot', // Hi Wood Block
  77: 'rimshot', // Low Wood Block
  78: 'ghost', // Mute Cuica
  79: 'ghost', // Open Cuica
  80: 'ride-bell', // Mute Triangle
  81: 'ride-bell', // Open Triangle
};

/** GM percussion note → articulation on the `drum-808` instrument. */
export const GM_DRUM_808: Readonly<Record<number, string>> = {
  35: 'kick',
  36: 'kick',
  37: 'rimshot',
  38: 'snare',
  39: 'clap',
  40: 'snare',
  41: 'low-tom',
  43: 'low-tom',
  42: 'closed-hat',
  44: 'closed-hat',
  54: 'closed-hat',
  69: 'closed-hat',
  70: 'closed-hat',
  46: 'open-hat',
  49: 'open-hat',
  55: 'open-hat',
  57: 'open-hat',
  52: 'open-hat',
  51: 'closed-hat',
  59: 'closed-hat',
  53: 'cowbell',
  56: 'cowbell',
  45: 'high-tom',
  47: 'high-tom',
  48: 'high-tom',
  50: 'high-tom',
  60: 'high-tom',
  61: 'low-tom',
  62: 'rimshot',
  63: 'high-tom',
  64: 'low-tom',
  65: 'high-tom',
  66: 'low-tom',
  67: 'cowbell',
  68: 'cowbell',
  75: 'rimshot',
  76: 'rimshot',
  77: 'rimshot',
  80: 'cowbell',
  81: 'cowbell',
};

const DRUM_KIT_BY_KIT: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  'drum-kit': GM_DRUM_KIT,
  'drum-808': GM_DRUM_808,
};

/** Very small fallback table for third-party drum kits (only the essentials). */
const GENERIC_DRUMS: Readonly<Record<number, string>> = {
  35: 'kick',
  36: 'kick',
  38: 'snare',
  40: 'snare',
  42: 'closed-hat',
  44: 'closed-hat',
  46: 'open-hat',
};

/**
 * Map a GM percussion note to an articulation for the chosen drum kit.
 * Kits without their own table get the generic map, falling back to the kit's
 * first articulation (or `fallback`).
 */
export function gmDrumArticulation(note: number, kit = 'drum-kit', fallback = 'snare'): string {
  const table = DRUM_KIT_BY_KIT[kit] ?? GENERIC_DRUMS;
  return table[Math.trunc(note)] ?? fallback;
}

/** All drum kits that have a dedicated GM percussion mapping. */
export const GM_DRUM_KITS: readonly string[] = Object.keys(DRUM_KIT_BY_KIT);
