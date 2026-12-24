import {
  defaultParams,
  type Composition,
  type EnvironmentRef,
  type InstrumentDefinition,
  type NoteEvent,
  type ParamOverrides,
  type ParamValue,
} from './instrum';

export interface StudioPattern {
  id: string;
  name: string;
  kind: 'demo' | 'test';
  bpm: number;
  events: NoteEvent[];
  environment?: EnvironmentRef;
}

export interface StudioState {
  def: InstrumentDefinition;
  /** Full variable bag (defaults + overrides). */
  params: ParamOverrides;
  /** 'auto' = follow the pattern's own articulations; otherwise force this articulation. */
  articulation: string;
  envId: string;
  envParams: ParamOverrides;
  pattern: StudioPattern;
}

export interface BuiltSong {
  composition: Composition;
  /** Non-default overrides only (what the scripts show). */
  paramOverrides: ParamOverrides;
  envRef: EnvironmentRef;
}

const TEST_PATTERNS: StudioPattern[] = [
  {
    id: 'test-arpeggio',
    name: 'Arpeggio test',
    kind: 'test',
    bpm: 100,
    events: [
      { note: 'C4', at: 0, duration: 0.5, velocity: 0.72 },
      { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.66 },
      { note: 'G4', at: 1, duration: 0.5, velocity: 0.7 },
      { note: 'C5', at: 1.5, duration: 0.5, velocity: 0.78 },
      { note: 'E5', at: 2, duration: 0.5, velocity: 0.72 },
      { note: 'C5', at: 2.5, duration: 0.5, velocity: 0.66 },
      { note: 'G4', at: 3, duration: 0.5, velocity: 0.64 },
      { note: 'E4', at: 3.5, duration: 0.5, velocity: 0.62 },
      { note: 'C4', at: 4, duration: 1.25, velocity: 0.76 },
    ],
  },
  {
    id: 'test-chord',
    name: 'Chord test',
    kind: 'test',
    bpm: 92,
    events: [
      { note: 'C3', at: 0, duration: 2, velocity: 0.62 },
      { note: 'G3', at: 0, duration: 2, velocity: 0.56 },
      { note: 'C4', at: 0, duration: 2, velocity: 0.6 },
      { note: 'E4', at: 0, duration: 2, velocity: 0.64 },
      { note: 'G4', at: 0, duration: 2, velocity: 0.62 },
      { note: 'A3', at: 2, duration: 2, velocity: 0.56 },
      { note: 'E4', at: 2, duration: 2, velocity: 0.6 },
      { note: 'A4', at: 2, duration: 2, velocity: 0.64 },
      { note: 'C5', at: 2, duration: 2, velocity: 0.68 },
      { note: 'C3', at: 4, duration: 2.5, velocity: 0.64 },
      { note: 'G3', at: 4, duration: 2.5, velocity: 0.56 },
      { note: 'D4', at: 4, duration: 2.5, velocity: 0.6 },
      { note: 'G4', at: 4, duration: 2.5, velocity: 0.64 },
      { note: 'B4', at: 4, duration: 2.5, velocity: 0.66 },
    ],
  },
];

export function getPatterns(def: InstrumentDefinition): StudioPattern[] {
  const demos: StudioPattern[] = (def.demos ?? []).map((demo, index) => ({
    id: `demo-${index}`,
    name: demo.name,
    kind: 'demo',
    bpm: demo.bpm ?? 100,
    events: demo.events,
    environment: demo.environment,
  }));
  return [...demos, ...TEST_PATTERNS];
}

export function defaultPattern(def: InstrumentDefinition): StudioPattern {
  const patterns = getPatterns(def);
  return patterns[0]!;
}

export function defaultInstrumentParams(def: InstrumentDefinition): ParamOverrides {
  return defaultParams(def.params ?? []);
}

/** Compare a current value with the declared default. */
export function isDefaultValue(value: ParamValue | undefined, fallback: ParamValue): boolean {
  if (value === undefined) return true;
  if (typeof value === 'number' && typeof fallback === 'number') return Math.abs(value - fallback) < 1e-9;
  return value === fallback;
}

/** Only the variables whose values differ from their declared defaults. */
export function nonDefaultOverrides(def: InstrumentDefinition, params: ParamOverrides): ParamOverrides {
  const out: ParamOverrides = {};
  for (const spec of def.params ?? []) {
    const value = params[spec.key];
    if (value !== undefined && !isDefaultValue(value, spec.default)) out[spec.key] = value;
  }
  return out;
}

/** Parse an EnvironmentRef from a demo into { id, overrides }. */
export function parseEnvRef(
  ref: EnvironmentRef | undefined,
  fallbackId = 'room',
): { id: string; overrides: ParamOverrides } {
  if (ref === undefined || ref === null) return { id: fallbackId, overrides: {} };
  if (typeof ref === 'string') return { id: ref, overrides: {} };
  return { id: ref.id, overrides: { ...(ref.params ?? {}) } };
}

/** Build the environment reference for a song, keeping only non-default variables. */
export function buildEnvRef(
  envId: string,
  envParams: ParamOverrides,
  envDef: { params?: InstrumentDefinition['params'] } | null,
): EnvironmentRef {
  if (envId === 'dry' || envId === 'none' || !envDef) return 'dry';
  const defaults = defaultParams(envDef.params ?? []);
  const overrides: ParamOverrides = {};
  for (const key of Object.keys(defaults)) {
    const value = envParams[key];
    if (value !== undefined && !isDefaultValue(value, defaults[key]!)) overrides[key] = value;
  }
  return Object.keys(overrides).length > 0 ? { id: envId, params: overrides } : envId;
}

/**
 * The single source of truth for the Studio: turns the current UI state into a
 * render-ready Composition. Preview audio and every generated script use this
 * exact object.
 */
export function buildSong(
  state: StudioState,
  envDef: { params?: InstrumentDefinition['params'] } | null,
): BuiltSong {
  const paramOverrides = nonDefaultOverrides(state.def, state.params);
  const envRef = buildEnvRef(state.envId, state.envParams, envDef);
  const events: NoteEvent[] = state.pattern.events.map((event) => {
    const copy: NoteEvent = { ...event };
    if (state.articulation !== 'auto') copy.articulation = state.articulation;
    if (copy.params) copy.params = { ...copy.params };
    return copy;
  });
  const composition: Composition = {
    title: `${state.def.name} — ${state.pattern.name}`,
    bpm: state.pattern.bpm,
    environment: envRef,
    tracks: [
      {
        instrument: state.def.id,
        name: state.def.name,
        ...(Object.keys(paramOverrides).length > 0 ? { params: paramOverrides } : {}),
        events,
      },
    ],
  };
  return { composition, paramOverrides, envRef };
}

/** Build an audition buffer with headroom for a held key. */
export function buildKeyboardNote(
  def: InstrumentDefinition,
  params: ParamOverrides,
  articulation: string,
  note: number,
  velocity = 0.74,
  room = true,
): Composition {
  const overrides = nonDefaultOverrides(def, params);
  const kit = def.id === 'drum-kit' || def.id === 'drum-808';
  const event: NoteEvent = { note, at: 0, durationSec: kit ? 0.3 : 4, velocity };
  if (articulation !== 'auto') event.articulation = articulation;
  else if (kit) {
    const count = def.articulations.length;
    event.articulation = def.articulations[(((note - 60) % count) + count) % count].id;
  }
  return {
    title: `${def.name} — note ${note}`,
    bpm: 100,
    environment: room ? { id: 'studio', params: { mix: .14 } } : 'dry',
    tracks: [
      {
        instrument: def.id,
        ...(Object.keys(overrides).length > 0 ? { params: overrides } : {}),
        events: [event],
      },
    ],
  };
}

/** Helper for script generators: find the environment definition safely. */
export function safeEnvDef(getEnvironment: (id: string) => { params?: InstrumentDefinition['params'] }, id: string) {
  try {
    return getEnvironment(id);
  } catch {
    return null;
  }
}
