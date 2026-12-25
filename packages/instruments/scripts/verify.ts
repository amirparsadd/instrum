#!/usr/bin/env tsx
/**
 * Instrument quality harness.
 *
 * Usage (from packages/instruments):
 *   pnpm verify                         # verify every instrument via src/index.ts
 *   pnpm verify src/families/keys.ts    # verify one family barrel while developing
 *   pnpm verify src/families/keys.ts --quick   # skip the per-variable sweep
 *
 * For every instrument found in the exports it renders:
 *   - one note per articulation
 *   - every demo
 *   - a four-note chord
 *   - (full mode) every numeric variable at min and max, every enum option, both booleans
 * and checks for thrown errors, non-finite samples, silent output and excessive render time.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  analyzeAudio,
  renderComposition,
  type InstrumentDefinition,
  type NoteEvent,
  type ParamOverrides,
} from '@instrum-music/core';

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const files = args.filter((a) => !a.startsWith('--'));
if (files.length === 0) files.push('src/index.ts');

interface Failure {
  instrument: string;
  test: string;
  message: string;
}
interface Warning {
  instrument: string;
  message: string;
}

const failures: Failure[] = [];
const warnings: Warning[] = [];
const lines: string[] = [];
let totalTests = 0;
let totalRenders = 0;
let totalMs = 0;

function isInstrument(value: unknown): value is InstrumentDefinition {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as InstrumentDefinition).id === 'string' &&
    typeof (value as InstrumentDefinition).render === 'function' &&
    Array.isArray((value as InstrumentDefinition).articulations)
  );
}

function collect(value: unknown, out: InstrumentDefinition[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out);
  } else if (isInstrument(value)) {
    out.push(value);
  }
}

async function loadInstruments(): Promise<InstrumentDefinition[]> {
  const out: InstrumentDefinition[] = [];
  for (const file of files) {
    const url = pathToFileURL(resolve(process.cwd(), file)).href;
    const mod = (await import(url)) as Record<string, unknown>;
    for (const value of Object.values(mod)) collect(value, out);
  }
  const seen = new Set<string>();
  return out.filter((inst) => {
    if (seen.has(inst.id)) return false;
    seen.add(inst.id);
    return true;
  });
}

interface RunResult {
  ok: boolean;
  ms: number;
  peak: number;
  duration: number;
  error?: string;
}

function tryRender(score: Parameters<typeof renderComposition>[0]): RunResult {
  const t0 = performance.now();
  totalRenders++;
  try {
    // Round-trip through JSON so instruments cannot rely on shared references.
    const audio = renderComposition(JSON.parse(JSON.stringify(score)), { sampleRate: 48000 });
    const ms = performance.now() - t0;
    const stats = analyzeAudio(audio);
    if (stats.nonFinite > 0) return { ok: false, ms, peak: stats.peak, duration: stats.duration, error: `${stats.nonFinite} non-finite samples` };
    return { ok: true, ms, peak: stats.peak, duration: stats.duration };
  } catch (err) {
    return { ok: false, ms: performance.now() - t0, peak: 0, duration: 0, error: (err as Error).message };
  }
}

function checkInstrument(inst: InstrumentDefinition): void {
  const t0 = performance.now();
  let renders = 0;
  let instMs = 0;
  let instFailures = 0;
  let instWarnings = 0;
  const fail = (test: string, message: string): void => {
    instFailures++;
    failures.push({ instrument: inst.id, test, message });
  };
  const warn = (message: string): void => {
    instWarnings++;
    warnings.push({ instrument: inst.id, message });
  };
  const record = (test: string, result: RunResult, expectSound = true): void => {
    renders++;
    instMs += result.ms;
    totalTests++;
    if (!result.ok) {
      fail(test, result.error ?? 'unknown render failure');
      return;
    }
    if (expectSound && result.peak < 0.01) {
      fail(test, `output is silent or near-silent (peak ${result.peak.toExponential(2)})`);
    }
    if (result.ms > 15000) {
      fail(test, `render took ${Math.round(result.ms)} ms (limit 15000 ms)`);
    } else if (result.ms > 4000) {
      warn(`${test} render is slow (${Math.round(result.ms)} ms)`);
    }
  };

  if (!inst.description || inst.description.length < 40) {
    warn('description is shorter than 40 characters — make it descriptive');
  }
  if (inst.articulations.length < 2) {
    warn('fewer than 2 articulations — every instrument should have movements');
  }
  if (!inst.demos || inst.demos.length === 0) {
    warn('no demos — add at least one demo pattern');
  } else if (inst.demos.length > 0 && inst.demos[0]!.events.length < 3) {
    warn('first demo has fewer than 3 events');
  }
  if (inst.defaultArticulation && !inst.articulations.some((a) => a.id === inst.defaultArticulation)) {
    fail('definition', `defaultArticulation "${inst.defaultArticulation}" not found in articulations`);
  }

  // 1. Every articulation plays a defined note.
  for (const art of inst.articulations) {
    const result = tryRender({
      instrument: inst.id,
      bpm: 100,
      events: [{ note: 60, at: 0, duration: 0.75, velocity: 0.85, articulation: art.id }],
    });
    record(`articulation "${art.id}"`, result);
  }

  // 2. Chord (polyphony).
  {
    const result = tryRender({
      instrument: inst.id,
      bpm: 100,
      events: [
        { note: 60, at: 0, duration: 1, velocity: 0.8 },
        { note: 64, at: 0, duration: 1, velocity: 0.8 },
        { note: 67, at: 0, duration: 1, velocity: 0.8 },
        { note: 72, at: 0, duration: 1, velocity: 0.8 },
      ],
    });
    record('chord', result);
  }

  // 3. Every demo.
  for (const [i, demo] of (inst.demos ?? []).entries()) {
    const result = tryRender({
      instrument: inst.id,
      bpm: demo.bpm ?? 100,
      environment: demo.environment,
      events: demo.events as NoteEvent[],
    });
    record(`demo "${demo.name}"`, result);
    if (result.ok && result.duration > 120) {
      warn(`demo "${demo.name}" is very long (${result.duration.toFixed(1)}s)`);
    }
    if (result.ok && result.ms > 6000) {
      warn(`demo "${demo.name}" (${i}) is slow (${Math.round(result.ms)} ms)`);
    }
  }

  // 4. Sweep every variable (full mode only).
  if (!quick) {
    for (const spec of inst.params ?? []) {
      const values: Array<{ label: string; params: ParamOverrides }> = [];
      if (spec.type === 'enum') {
        for (const option of spec.options) values.push({ label: `"${option}"`, params: { [spec.key]: option as ParamOverrides[string] } as ParamOverrides });
      } else if (spec.type === 'boolean') {
        values.push({ label: 'true', params: { [spec.key]: true } });
        values.push({ label: 'false', params: { [spec.key]: false } });
      } else {
        values.push({ label: 'min', params: { [spec.key]: spec.min } });
        values.push({ label: 'max', params: { [spec.key]: spec.max } });
      }
      for (const v of values) {
        const result = tryRender({
          instrument: inst.id,
          bpm: 100,
          events: [{ note: 60, at: 0, duration: 0.75, velocity: 0.85, params: v.params }],
        });
        // Variables may legitimately silence an instrument; only check it renders cleanly.
        record(`variable ${spec.key}=${v.label}`, result, false);
      }
    }
  }

  totalMs += performance.now() - t0;
  const status = instFailures === 0 ? 'PASS' : 'FAIL';
  lines.push(
    `${status} ${inst.id.padEnd(22)} ${inst.family.padEnd(12)} ${String(inst.articulations.length).padStart(2)} art · ${String(inst.demos?.length ?? 0)} demo · ${String(renders).padStart(2)} renders · ${Math.round(instMs)} ms${instWarnings ? ` · ${instWarnings} warn` : ''}`,
  );
}

const instruments = await loadInstruments();
if (instruments.length === 0) {
  console.error(`No instruments found in: ${files.join(', ')}`);
  process.exit(1);
}

// Ensure every instrument passes static validation by re-defining a copy? Importing
// the module already called defineInstrument() which validates on registration.
const tStart = performance.now();
for (const inst of instruments) checkInstrument(inst);

console.log(`\nInstrum instrument check — ${instruments.length} instrument(s) · ${totalTests} renders · ${Math.round(performance.now() - tStart)} ms total${quick ? ' · quick mode' : ''}\n`);
for (const line of lines) console.log(line);

if (warnings.length) {
  console.log(`\nWarnings (${warnings.length}):`);
  for (const w of warnings.slice(0, 40)) console.log(`  ! ${w.instrument}: ${w.message}`);
  if (warnings.length > 40) console.log(`  … and ${warnings.length - 40} more`);
}
if (failures.length) {
  console.error(`\nFailures (${failures.length}):`);
  for (const f of failures) console.error(`  ✗ ${f.instrument} — ${f.test}: ${f.message}`);
  process.exit(1);
}
console.log(`\nAll ${instruments.length} instrument(s) passed. ${totalRenders} renders in ${Math.round(totalMs)} ms of engine time.\n`);
