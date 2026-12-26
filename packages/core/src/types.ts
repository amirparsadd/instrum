import type { Curve, Effect } from './engine/controls';
/**
 * Core data model for Instrum.
 *
 * Everything in Instrum is plain data: instruments are definitions, songs are
 * compositions, and rendering is a pure function from composition to audio.
 */

export type ParamValue = number | string | boolean;

export type ParamOverrides = Record<string, ParamValue>;
export type ResolvedParams = Record<string, ParamValue>;

export interface NumberParamSpec {
  key: string;
  label?: string;
  description?: string;
  type?: 'number';
  min: number;
  max: number;
  default: number;
  /** Suggested UI step. Purely cosmetic — the engine accepts any value in range. */
  step?: number;
  unit?: string;
}

export interface EnumParamSpec {
  key: string;
  label?: string;
  description?: string;
  type: 'enum';
  options: readonly string[];
  default: string;
}

export interface BooleanParamSpec {
  key: string;
  label?: string;
  description?: string;
  type: 'boolean';
  default: boolean;
}

export type ParamSpec = NumberParamSpec | EnumParamSpec | BooleanParamSpec;

export type InstrumentFamily =
  | 'keys'
  | 'strings'
  | 'plucked'
  | 'brass'
  | 'woodwinds'
  | 'percussion'
  | 'electronic'
  | 'voice'
  | 'experimental';

export const INSTRUMENT_FAMILIES: readonly InstrumentFamily[] = [
  'keys',
  'strings',
  'plucked',
  'brass',
  'woodwinds',
  'percussion',
  'electronic',
  'voice',
  'experimental',
];

export interface ArticulationSpec {
  /** Stable identifier used in note events, e.g. "pizzicato" or "kick". */
  id: string;
  label?: string;
  description?: string;
}

/**
 * A note event inside a track.
 *
 * Timing is expressed in beats (`at`, `duration`) and converted to seconds with
 * the composition's `bpm`. Absolute-time fields (`time`, `durationSec`) take
 * precedence when present.
 */
export interface NoteEvent {
  automation?: { gain?: Curve; pitch?: Curve; tone?: Curve; params?: Record<string, Curve> };
  harmonics?: { level: number; decay: number; envelope?: Curve }[];
  frets?: { time: number; semitones: number; technique: 'slide' | 'hammer' | 'pull'; duration?: number }[];
  /** MIDI note number (0-127, other values are allowed) or a name such as "C4", "F#3", "Bb2". */
  note: number | string;
  /** Start position in beats (default 0). */
  at?: number;
  /** Start position in seconds. Overrides `at` when set. */
  time?: number;
  /** Gate length in beats (default 1). Percussive instruments may ignore it. */
  duration?: number;
  /** Gate length in seconds. Overrides `duration` when set. */
  durationSec?: number;
  /** 0..1 (values above 1 are treated as MIDI 0..127). Default 0.8. */
  velocity?: number;
  /** Overrides the track/instrument default articulation for this note. */
  articulation?: string;
  /** Per-note instrument variable overrides (highest priority). */
  params?: ParamOverrides;
  /** Stereo position -1..1. Overrides track pan. */
  pan?: number;
  /** Linear gain multiplier for this note (default 1). */
  gain?: number;
  /** Pitch offset in semitones for the whole note (default 0). */
  bend?: number;
  /** Fine pitch offset in cents (default 0). */
  detune?: number;
}

/** Reference to a VST3 plugin rendered by the native `instrum-host` helper (used by the CLI). */
export interface Vst3TrackTarget {
  /** Bundle path, plugin display-name substring or bundle name, e.g. "Instrum-piano-grand" or "u-he Diva". */
  plugin: string;
  /** Optional class-name filter when the bundle exposes several audio classes. */
  class?: string;
  /** Parameter values keyed by parameter id ("0") or parameter title ("Brightness"); normalized 0..1. */
  params?: Record<string, number>;
  /**
   * Optional path to a raw VST3 component state file (the bytes a plugin's
   * getState/setState exchange, e.g. saved by a host). Sample-based plugins use
   * it to restore their loaded instrument. Relative paths resolve against the
   * current working directory.
   */
  state?: string;
}

export interface Track {
  effects?: Effect[];
  /** Built-in instrument id, e.g. "piano-grand". Required unless `vst3` is set. */
  instrument?: string;
  /**
   * Render this track with a VST3 plugin instead of a built-in instrument.
   * Only the CLI (`instrum render`) can render VST3 tracks: it calls the native
   * `instrum-host` helper and mixes the stem with the built-in tracks.
   */
  vst3?: string | Vst3TrackTarget;
  name?: string;
  events: NoteEvent[];
  /** Instrument variables applied to every note in the track (notes can override). */
  params?: ParamOverrides;
  /** Default articulation for every note in the track. */
  articulation?: string;
  /** Linear gain multiplier for the track (default 1). */
  gain?: number;
  /** Stereo position -1..1 for the track (note pan overrides). */
  pan?: number;
}

export interface EnvironmentRefObject {
  id: string;
  /** Environment variable overrides, e.g. { mix: 0.5, size: 1.4 }. */
  params?: ParamOverrides;
}

export type EnvironmentRef = string | EnvironmentRefObject;

export interface Composition {
  title?: string;
  /** Tempo in beats per minute (default 120). */
  bpm?: number;
  /** Reference pitch for A4 in Hz (default 440). */
  a4?: number;
  /** Metadata only; the engine does not need it. Default 4. */
  beatsPerBar?: number;
  /** Minimum length of the composition in beats (optional). */
  duration?: number;
  /** Post-processing space applied to the whole mix. */
  environment?: EnvironmentRef;
  tracks: Track[];
}

/** Convenience single-instrument shape accepted anywhere a composition is accepted. */
export interface Score {
  effects?: Effect[];
  instrument: string;
  bpm?: number;
  a4?: number;
  title?: string;
  params?: ParamOverrides;
  articulation?: string;
  gain?: number;
  pan?: number;
  environment?: EnvironmentRef;
  events: NoteEvent[];
}

export type CompositionInput = Composition | Score;

export interface Demo {
  name: string;
  /** Beats per minute for the demo (default 100). */
  bpm?: number;
  environment?: EnvironmentRef;
  events: NoteEvent[];
}

/** Options for `ctx.mix()` — mixes a mono layer into the voice output. */
export interface MixOptions {
  gain?: number;
  /**
   * Optional pan for this layer (-1..1). Omitted or 0 adds the layer equally to
   * left and right. Uses constant-power law scaled so center = 1 per channel.
   */
  pan?: number;
  /** Destination offset in samples (default 0). */
  offset?: number;
  /** Number of samples to mix (default: samples.length). */
  length?: number;
}

/** Performance state captured at the end of one gate. */
export interface GestureState {
  pressure?: number;
  phase?: number;
  vibrato?: number;
}

export interface VoiceContext {
  readonly expression?: Pick<NoteEvent, 'automation' | 'harmonics' | 'frets'>;
  /** Snapshot at the gate, shared only with the following event in this lane. */
  readonly gesture?: GestureState;
  readonly pedalDown?: boolean;
  /** Previous attack on this string, key, or melodic line. Negative gap means overlap, in seconds. */
  readonly previousNote?: {
    gesture?: GestureState;
    note: number;
    gap: number;
    velocity: number;
    articulation: string;
    params: ResolvedParams;
  };
  readonly sampleRate: number;
  /** MIDI note number (may be fractional). */
  readonly note: number;
  /** Fundamental frequency in Hz, already including bend, detune and `a4` tuning. */
  readonly frequency: number;
  /** Reference pitch A4 in Hz. */
  readonly a4: number;
  /** Velocity 0..1. */
  readonly velocity: number;
  /** Gate length in seconds (how long the key is held). */
  readonly gate: number;
  /** Total buffer length in seconds (`samples / sampleRate`, equal to gate + tail). */
  readonly duration: number;
  readonly samples: number;
  readonly articulation: string;
  readonly params: ResolvedParams;
  readonly rng: Rng;
  /** Stereo output buffer, pre-zeroed. Write here for stereo instruments. */
  readonly out: StereoBuffer;
  /** Pre-zeroed mono scratch buffer of length `samples`. */
  readonly work: Float32Array;
  /** Read a numeric variable (returns `fallback` if missing or the wrong type). */
  p(key: string, fallback?: number): number;
  /** Read a string variable. */
  s(key: string, fallback?: string): string;
  /** Read a boolean variable. */
  b(key: string, fallback?: boolean): boolean;
  /**
   * Mix a mono layer into the output. By default the layer is added equally to
   * L and R; the engine applies track/note pan afterwards.
   */
  mix(samples: ArrayLike<number>, opts?: MixOptions): void;
}

export interface InstrumentDefinition {
  expressiveString?: boolean;
  /** Globally unique kebab-case id, e.g. "piano-grand". */
  id: string;
  name: string;
  family: InstrumentFamily;
  description: string;
  tags?: string[];
  /** Variables that shape the sound. Declare every key the renderer reads. */
  params?: ParamSpec[];
  /** Playing techniques / movements. At least two are expected. */
  articulations: ArticulationSpec[];
  /** Default articulation id. Falls back to the first articulation. */
  defaultArticulation?: string;
  /**
   * Maximum ring-out after the gate ends, in seconds (default 1.5).
   * The voice buffer has length `gate + tail`.
   */
  tail?: number;
  /** Linear output trim applied by the engine (default 1). */
  gain?: number;
  /** Ready-made note patterns used by the website, tests and docs. */
  demos?: Demo[];
  /** Render one note into `ctx.out` (or via `ctx.mix`). Must be deterministic for a given ctx. */
  render(ctx: VoiceContext): void;
  /** Output electronics shared by the voices of a track, or one standalone voice.
   * The bus already includes outputGain and each event's gain and balance. */
  processOutput?(audio: StereoBuffer, sampleRate: number, events: readonly (ResonanceEvent & { pan: number })[],
    outputGain: number, rng: Rng): void;
  /** Shared physical resonators, applied once to this track before room processing. */
  resonate?(audio: StereoBuffer, sampleRate: number, a4: number, events: readonly ResonanceEvent[]): void;
}

export interface EnvironmentContext {
  readonly sampleRate: number;
  readonly params: ResolvedParams;
  readonly rng: Rng;
  p(key: string, fallback?: number): number;
  s(key: string, fallback?: string): string;
  b(key: string, fallback?: boolean): boolean;
}

export interface EnvironmentDefinition {
  id: string;
  name: string;
  description: string;
  params?: ParamSpec[];
  /** Extra seconds appended to the mix so the space can ring out. */
  tail: number;
  /** Process the stereo mix in place. */
  process(buffer: StereoBuffer, ctx: EnvironmentContext): void;
}

export interface ResonanceEvent {
  readonly note: number;
  readonly startSec: number;
  readonly gate: number;
  readonly articulation: string;
  readonly params: ResolvedParams;
  readonly velocity: number;
  readonly gain: number;
}

export interface StereoBuffer {
  left: Float32Array;
  right: Float32Array;
}

export interface RenderOptions {
  /** Sample rate in Hz (default 48000, allowed 8000..192000). */
  sampleRate?: number;
  /** Override the composition environment. `null` forces dry. */
  environment?: EnvironmentRef | null;
  /** Linear master gain before normalization (default 1). */
  masterGain?: number;
  /** Peak-normalize the final mix (default true). */
  normalize?: boolean;
  /** Peak target when normalizing (default 0.891, about -1 dBFS). */
  normalizeTarget?: number;
  /** Extra seconds appended after the last voice + environment tail (default 0.25). */
  tail?: number;
  /** Deterministic seed for all noise / random choices (default 1). */
  seed?: number | string;
  /** Safety limit in seconds (default 900). */
  maxDuration?: number;
}

export interface RenderedAudio extends StereoBuffer {
  sampleRate: number;
  channels: 2;
  duration: number;
  /** Peak absolute sample value of the final audio. */
  peak: number;
}

export interface WavEncodeOptions {
  /** 16 (PCM), 24 (PCM) or 32 (IEEE float). Default 16. */
  bitDepth?: 16 | 24 | 32;
  /** Apply TPDF dither for 16/24-bit output (default true). */
  dither?: boolean;
}

/** Deterministic random number generator with convenience helpers. */
export interface Rng {
  (): number;
  range(min: number, max: number): number;
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  sign(): number;
  gaussian(): number;
  /**
   * Derive an independent stream from this one (consumes two draws). Use it for
   * helpers whose number of draws depends on the buffer length, so they cannot
   * shift the main stream and break gate invariance.
   */
  fork(): Rng;
}
