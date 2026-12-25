import type { InstrumentDefinition, ParamSpec } from '../types';
import { INSTRUMENT_FAMILIES } from '../types';

const registry = new Map<string, InstrumentDefinition>();
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(
        dp[j]! + 1,
        dp[j - 1]! + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function suggest(id: string, ids: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDist = Infinity;
  for (const candidate of ids) {
    const d = levenshtein(id, candidate);
    if (d < bestDist) {
      bestDist = d;
      best = candidate;
    }
  }
  return best && bestDist <= Math.max(2, Math.floor(id.length / 2)) ? best : undefined;
}

/** Validate an instrument definition, throwing a descriptive error on problems. */
export function validateInstrument(def: InstrumentDefinition): void {
  const where = `instrument "${def?.id ?? '<missing id>'}"`;
  if (!def || typeof def !== 'object') throw new Error('Instrument definition must be an object');
  if (typeof def.id !== 'string' || !ID_PATTERN.test(def.id)) {
    throw new Error(
      `${where}: id must be kebab-case (lowercase letters, digits and single hyphens), e.g. "piano-grand"`,
    );
  }
  if (typeof def.name !== 'string' || !def.name.trim()) throw new Error(`${where}: name is required`);
  if (typeof def.description !== 'string' || !def.description.trim()) {
    throw new Error(`${where}: description is required`);
  }
  if (!INSTRUMENT_FAMILIES.includes(def.family)) {
    throw new Error(`${where}: family must be one of ${INSTRUMENT_FAMILIES.join(', ')}`);
  }
  if (typeof def.render !== 'function') throw new Error(`${where}: render(ctx) function is required`);
  if (def.tail !== undefined && (!Number.isFinite(def.tail) || def.tail < 0 || def.tail > 60)) {
    throw new Error(`${where}: tail must be a finite number between 0 and 60 seconds`);
  }
  if (def.gain !== undefined && (!Number.isFinite(def.gain) || def.gain <= 0 || def.gain > 100)) {
    throw new Error(`${where}: gain must be a finite number > 0 and <= 100`);
  }
  if (!Array.isArray(def.articulations) || def.articulations.length === 0) {
    throw new Error(`${where}: at least one articulation is required`);
  }
  const artIds = new Set<string>();
  for (const art of def.articulations) {
    if (!art || typeof art.id !== 'string' || !ID_PATTERN.test(art.id)) {
      throw new Error(`${where}: articulation ids must be kebab-case (got "${art?.id}")`);
    }
    if (artIds.has(art.id)) throw new Error(`${where}: duplicate articulation "${art.id}"`);
    artIds.add(art.id);
  }
  if (def.defaultArticulation !== undefined && !artIds.has(def.defaultArticulation)) {
    throw new Error(
      `${where}: defaultArticulation "${def.defaultArticulation}" is not in articulations (${[...artIds].join(', ')})`,
    );
  }
  const paramKeys = new Set<string>();
  for (const spec of def.params ?? []) {
    if (!spec || typeof spec.key !== 'string' || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(spec.key)) {
      throw new Error(`${where}: invalid variable key "${spec?.key}"`);
    }
    if (paramKeys.has(spec.key)) throw new Error(`${where}: duplicate variable "${spec.key}"`);
    paramKeys.add(spec.key);
    const sp = spec as ParamSpec;
    if (sp.type === 'enum') {
      if (!Array.isArray(sp.options) || sp.options.length === 0) {
        throw new Error(`${where}: enum variable "${sp.key}" needs options`);
      }
      if (!sp.options.includes(sp.default)) {
        throw new Error(`${where}: default of "${sp.key}" must be one of ${sp.options.join(', ')}`);
      }
    } else if (sp.type === 'boolean') {
      const b = sp as { key: string; default: unknown };
      if (typeof b.default !== 'boolean') {
        throw new Error(`${where}: default of boolean variable "${b.key}" must be true/false`);
      }
    } else {
      const n = sp as { key: string; min: number; max: number; default: number };
      if (![n.min, n.max, n.default].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error(`${where}: numeric variable "${n.key}" needs finite min/max/default`);
      }
      if (n.min >= n.max) throw new Error(`${where}: variable "${n.key}" needs min < max`);
      if (n.default < n.min || n.default > n.max) {
        throw new Error(`${where}: default of "${n.key}" must lie within [min, max]`);
      }
    }
  }
  if (def.demos !== undefined) {
    if (!Array.isArray(def.demos)) throw new Error(`${where}: demos must be an array`);
    for (const demo of def.demos) {
      if (!demo || typeof demo.name !== 'string' || !Array.isArray(demo.events)) {
        throw new Error(`${where}: each demo needs a name and an events array`);
      }
    }
  }
}

/**
 * Register an instrument so the renderer can find it by id. Returns the
 * definition unchanged. Re-registering the same object is a no-op; registering
 * a different definition with an existing id throws.
 */
export function defineInstrument<T extends InstrumentDefinition>(def: T): T {
  validateInstrument(def);
  const existing = registry.get(def.id);
  if (existing) {
    if (existing === def) return def;
    throw new Error(`Duplicate instrument id "${def.id}" (already registered as "${existing.name}")`);
  }
  registry.set(def.id, def);
  return def;
}

export const registerInstrument = defineInstrument;

/** Look up a registered instrument or throw an error with a suggestion. */
export function getInstrument(id: string): InstrumentDefinition {
  const def = registry.get(id);
  if (!def) {
    const hint = suggest(id, registry.keys());
    const known = [...registry.keys()].sort();
    throw new Error(
      `Unknown instrument "${id}".${hint ? ` Did you mean "${hint}"?` : ''} ` +
        (known.length ? `Available: ${known.join(', ')}` : 'No instruments are registered — import "@instrum-music/instruments" first.'),
    );
  }
  return def;
}

export function hasInstrument(id: string): boolean {
  return registry.has(id);
}

/** All registered instruments, sorted by id. */
export function listInstruments(): InstrumentDefinition[] {
  return [...registry.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function listInstrumentIds(): string[] {
  return [...registry.keys()].sort();
}

/** Test helper: remove every registered instrument. */
export function clearInstrumentRegistry(): void {
  registry.clear();
}
