import type { ParamOverrides, ParamSpec, ParamValue, ResolvedParams } from './types';

/** Returns the default value for a single param spec. */
export function paramDefault(spec: ParamSpec): ParamValue {
  return spec.default;
}

/** Build the default variable bag for an instrument/environment. */
export function defaultParams(specs: readonly ParamSpec[] = []): ResolvedParams {
  const params: ResolvedParams = {};
  for (const spec of specs) params[spec.key] = spec.default;
  return params;
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? `"${value}"` : String(value);
}

/**
 * Resolve instrument/environment variables from defaults + override layers
 * (later layers win). Unknown keys and wrong types throw descriptive errors;
 * numeric values are clamped into their declared range.
 */
export function resolveParams(
  specs: readonly ParamSpec[] | undefined,
  ...layers: Array<ParamOverrides | undefined>
): ResolvedParams {
  const list = specs ?? [];
  const byKey = new Map<string, ParamSpec>();
  const params: ResolvedParams = {};
  for (const spec of list) {
    byKey.set(spec.key, spec);
    params[spec.key] = spec.default;
  }

  for (const layer of layers) {
    if (!layer) continue;
    for (const key of Object.keys(layer)) {
      const value = layer[key];
      if (value === undefined) continue;
      const spec = byKey.get(key);
      if (!spec) {
        const available = list.length ? list.map((s) => s.key).join(', ') : '(none)';
        throw new Error(`Unknown variable "${key}". Available variables: ${available}`);
      }
      if (spec.type === 'enum') {
        if (typeof value !== 'string' || !spec.options.includes(value)) {
          throw new Error(
            `Variable "${key}" must be one of: ${spec.options.join(', ')} (got ${formatValue(value)})`,
          );
        }
        params[key] = value;
      } else if (spec.type === 'boolean') {
        if (typeof value !== 'boolean') {
          throw new Error(`Variable "${key}" must be true or false (got ${formatValue(value)})`);
        }
        params[key] = value;
      } else {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(`Variable "${key}" must be a finite number (got ${formatValue(value)})`);
        }
        params[key] = Math.min(spec.max, Math.max(spec.min, value));
      }
    }
  }
  return params;
}
