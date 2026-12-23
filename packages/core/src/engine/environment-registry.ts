import type { EnvironmentDefinition } from '../types';

const registry = new Map<string, EnvironmentDefinition>();
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function validateEnvironment(def: EnvironmentDefinition): void {
  const where = `environment "${def?.id ?? '<missing id>'}"`;
  if (!def || typeof def !== 'object') throw new Error('Environment definition must be an object');
  if (typeof def.id !== 'string' || !ID_PATTERN.test(def.id)) {
    throw new Error(`${where}: id must be kebab-case`);
  }
  if (typeof def.name !== 'string' || !def.name.trim()) throw new Error(`${where}: name is required`);
  if (typeof def.description !== 'string' || !def.description.trim()) {
    throw new Error(`${where}: description is required`);
  }
  if (typeof def.process !== 'function') throw new Error(`${where}: process(buffer, ctx) is required`);
  if (typeof def.tail !== 'number' || !Number.isFinite(def.tail) || def.tail < 0 || def.tail > 60) {
    throw new Error(`${where}: tail must be a finite number between 0 and 60`);
  }
}

/** Register an environment. Returns the definition unchanged. */
export function defineEnvironment<T extends EnvironmentDefinition>(def: T): T {
  validateEnvironment(def);
  const existing = registry.get(def.id);
  if (existing) {
    if (existing === def) return def;
    throw new Error(`Duplicate environment id "${def.id}"`);
  }
  registry.set(def.id, def);
  return def;
}

export const registerEnvironment = defineEnvironment;

export function getEnvironment(id: string): EnvironmentDefinition {
  const def = registry.get(id);
  if (!def) {
    const known = [...registry.keys()].sort();
    throw new Error(`Unknown environment "${id}". Available environments: ${known.join(', ')}`);
  }
  return def;
}

export function hasEnvironment(id: string): boolean {
  return registry.has(id);
}

export function listEnvironments(): EnvironmentDefinition[] {
  return [...registry.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function listEnvironmentIds(): string[] {
  return [...registry.keys()].sort();
}

/** Test helper: clear every registered environment. */
export function clearEnvironmentRegistry(): void {
  registry.clear();
}
