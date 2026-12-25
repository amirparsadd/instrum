/**
 * Instrum VST3 bridge — the JavaScript side of the native plugin wrapper.
 *
 * Bundled once per instrument by native/vst3/scripts/generate.mjs (esbuild):
 *   __INSTRUM_INSTRUMENT__     → the instrument's source module (side-effect registers it)
 *   __INSTRUM_INSTRUMENT_ID__  → "piano-grand" and so on
 *
 * The C++ plugin embeds this bundle in <Plugin>.vst3/Contents/Resources/<id>.js,
 * evaluates it with QuickJS and calls globalThis.__instrum.renderNote(json).
 */
import '__INSTRUM_INSTRUMENT__';
import { getInstrument, renderNote } from '@instrum-music/core';
import { withPerformance } from '__INSTRUM_PERFORMANCE__';

declare const __INSTRUM_INSTRUMENT_ID__: string;

// Mirror packages/instruments/src/index.ts: the published package wraps every
// instrument's render() with the shared performance model (dynamics, gesture
// continuity). Without this the VST3 would sound like the raw instrument.
const instrument = getInstrument(__INSTRUM_INSTRUMENT_ID__);
instrument.render = withPerformance(instrument);

interface RenderRequest {
  note: number;
  velocity: number;
  gate: number;
  articulation: string;
  params: Record<string, number | string | boolean>;
  sampleRate: number;
  seed: number;
}

function describe(): string {
  const def = getInstrument(__INSTRUM_INSTRUMENT_ID__);
  return JSON.stringify({
    id: def.id,
    name: def.name,
    family: def.family,
    tail: def.tail ?? 1.5,
    defaultArticulation: def.defaultArticulation ?? def.articulations[0]?.id ?? 'natural',
    params: def.params ?? [],
    articulations: def.articulations.map((a) => ({ id: a.id, label: a.label ?? a.id })),
  });
}

function render(requestJson: string): Float32Array {
  const req = JSON.parse(requestJson) as RenderRequest;
  const audio = renderNote({
    instrument: __INSTRUM_INSTRUMENT_ID__,
    note: req.note,
    gate: req.gate,
    velocity: req.velocity,
    articulation: req.articulation,
    params: req.params,
    sampleRate: req.sampleRate,
    seed: req.seed,
  });
  const n = audio.left.length;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    out[2 * i] = audio.left[i]!;
    out[2 * i + 1] = audio.right[i]!;
  }
  return out;
}

(globalThis as { __instrum?: unknown }).__instrum = { describe, renderNote: render };
