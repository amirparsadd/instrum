#!/usr/bin/env node
/**
 * Generates everything the C++ VST3 wrapper needs, one entry per built-in instrument:
 *
 *   generated/bundles/<id>.js     minified JS engine + instrument (copied into the .vst3 Resources)
 *   generated/meta/<cident>/plugin_meta.h   C++ metadata (params, articulations, UIDs, names)
 *   generated/plugins.cmake       instrument id list for CMake
 *   generated/manifest.json       machine-readable list for tests and tooling
 *
 * Usage (from the repo root, after `pnpm --filter @instrum-music/core build`):
 *   node native/vst3/scripts/generate.mjs [--only piano-grand,rhodes]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { listInstruments } from '@instrum-music/core';
import '@instrum-music/instruments';

const here = dirname(fileURLToPath(import.meta.url));
const nativeRoot = resolve(here, '..');
const repoRoot = resolve(nativeRoot, '../..');
const generatedDir = join(nativeRoot, 'generated');
const coreEntry = join(repoRoot, 'packages/core/src/index.ts');
const performanceModule = join(repoRoot, 'packages/instruments/src/performance.ts');
const bridgeEntry = join(nativeRoot, 'bridge/entry.ts');
const instrumentsSrc = join(repoRoot, 'packages/instruments/src');

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only=')) ?? (args.includes('--only') ? `--only=${args[args.indexOf('--only') + 1]}` : undefined);
const only = onlyArg ? onlyArg.split('=')[1].split(',').filter(Boolean) : undefined;

const cliPkg = JSON.parse(readFileSync(join(repoRoot, 'packages/cli/package.json'), 'utf8'));
const version = cliPkg.version;

/** Map instrument id → source file by scanning defineInstrument calls. */
function findInstrumentSources() {
  const map = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === 'families') continue;
        walk(full);
      } else if (entry.endsWith('.ts') && entry !== 'index.ts') {
        const text = readFileSync(full, 'utf8');
        for (const m of text.matchAll(/defineInstrument\s*(?:<[^>]*>)?\s*\(\s*\{[\s\S]{0,4000}?\bid:\s*['"]([a-z0-9-]+)['"]/g)) {
          const id = m[1];
          if (map.has(id) && map.get(id) !== full) {
            throw new Error(`Instrument id "${id}" is defined in both ${relative(repoRoot, map.get(id))} and ${relative(repoRoot, full)}`);
          }
          map.set(id, full);
        }
      }
    }
  };
  walk(instrumentsSrc);
  return map;
}

const cident = (id) => id.replace(/[^a-zA-Z0-9]/g, '_');

function cstr(value) {
  const escaped = String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

function uidFor(id) {
  const digest = createHash('md5').update(`instrum:vst3:processor:${id}`).digest();
  return [0, 4, 8, 12].map((offset) => '0x' + digest.readUInt32BE(offset).toString(16).toUpperCase().padStart(8, '0') + 'u');
}

function headerFor(def, id) {
  const params = (def.params ?? []).map((p) => {
    // NumberParamSpec.type is optional ("number" when present); enum/boolean always set `type`.
    const isNumber = p.type !== 'enum' && p.type !== 'boolean';
    const kind = p.type === 'enum' ? 'kParamEnum' : p.type === 'boolean' ? 'kParamBoolean' : 'kParamNumber';
    const min = isNumber ? p.min : 0;
    const max = isNumber ? p.max : 1;
    const defValue = isNumber ? p.default : p.type === 'boolean' ? (p.default ? 1 : 0) : 0;
    const step = isNumber ? (p.step ?? 0) : 0;
    return { ...p, kind, min, max, defValue, step };
  });

  const optionBlocks = [];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p.type === 'enum') {
      optionBlocks.push(`static const char* const kParamOptions_${i}[] = { ${p.options.map(cstr).join(', ')} };`);
    }
  }
  const paramLines = params.map((p, i) => {
    if (p.type === 'enum') {
      const defaultIndex = Math.max(0, p.options.indexOf(p.default));
      return `    { ${cstr(p.key)}, ${cstr(p.label ?? p.key)}, "", kParamEnum, 0.0, 0.0, ${defaultIndex}.0, 0.0, ${p.options.length}, kParamOptions_${i}, ${cstr(p.description ?? '')} },`;
    }
    if (p.type === 'boolean') {
      return `    { ${cstr(p.key)}, ${cstr(p.label ?? p.key)}, "", kParamBoolean, 0.0, 1.0, ${p.default ? 1 : 0}.0, 1.0, 0, nullptr, ${cstr(p.description ?? '')} },`;
    }
    return `    { ${cstr(p.key)}, ${cstr(p.label ?? p.key)}, ${cstr(p.unit ?? '')}, kParamNumber, ${p.min}, ${p.max}, ${p.default}, ${p.step}, 0, nullptr, ${cstr(p.description ?? '')} },`;
  });

  const articulations = def.articulations.map((a) => a.id);
  const labels = def.articulations.map((a) => a.label ?? a.id);
  const defaultIdx = Math.max(0, articulations.indexOf(def.defaultArticulation ?? articulations[0]));

  return `// Generated by native/vst3/scripts/generate.mjs for instrument "${id}" — do not edit.
#pragma once
#include "plugin_meta_types.h"

namespace instrum_gen {

${optionBlocks.join('\n')}
${params.length ? `static const InstrumParamMeta kParams[] = {\n${paramLines.join('\n')}\n};` : 'static const InstrumParamMeta* const kParams = nullptr;'}

static const char* const kArticulations[] = { ${articulations.map(cstr).join(', ')} };
static const char* const kArticulationLabels[] = { ${labels.map(cstr).join(', ')} };

static const InstrumPluginMeta kPlugin = {
  ${cstr(def.id)},
  ${cstr(def.name)},
  ${cstr(`${def.id}.js`)},
  ${cstr(version)},
  { ${uidFor(id).join(', ')} },
  ${params.length ? 'kParams' : 'nullptr'}, ${params.length},
  kArticulations, kArticulationLabels, ${def.articulations.length}, ${defaultIdx},
  ${Number(def.tail ?? 1.5)},
};

} // namespace instrum_gen
`;
}

async function bundleInstrument(def, sourcePath) {
  const result = await build({
    entryPoints: [bridgeEntry],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'neutral',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'error',
    define: {
      __INSTRUM_INSTRUMENT_ID__: JSON.stringify(def.id),
    },
    plugins: [
      {
        name: 'instrum-bridge',
        setup(b) {
          b.onResolve({ filter: /^__INSTRUM_INSTRUMENT__$/ }, () => ({ path: sourcePath }));
          b.onResolve({ filter: /^@instrum\/core$/ }, () => ({ path: coreEntry }));
          b.onResolve({ filter: /^__INSTRUM_PERFORMANCE__$/ }, () => ({ path: performanceModule }));
        },
      },
    ],
  });
  return result.outputFiles[0].text;
}

const all = listInstruments();
if (all.length === 0) throw new Error('No instruments registered — build @instrum-music/instruments first (pnpm --filter @instrum-music/instruments build)');
const sources = findInstrumentSources();
const missing = all.filter((d) => !sources.has(d.id));
if (missing.length) throw new Error(`No source file found for instruments: ${missing.map((d) => d.id).join(', ')}`);

const selected = only ? all.filter((d) => only.includes(d.id)) : all;
if (only) {
  const unknown = only.filter((id) => !all.some((d) => d.id === id));
  if (unknown.length) throw new Error(`Unknown instrument id(s): ${unknown.join(', ')}`);
}

mkdirSync(generatedDir, { recursive: true });
if (!only) rmSync(generatedDir, { recursive: true, force: true });
for (const dir of ['bundles', 'meta']) mkdirSync(join(generatedDir, dir), { recursive: true });

const manifestPath = join(generatedDir, 'manifest.json');
const previous = only && existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')).plugins ?? [] : [];
const manifest = new Map(previous.map((p) => [p.id, p]));

let totalBytes = 0;
for (const def of selected) {
  const sourcePath = sources.get(def.id);
  const js = await bundleInstrument(def, sourcePath);
  totalBytes += js.length;
  writeFileSync(join(generatedDir, 'bundles', `${def.id}.js`), js);

  const metaDir = join(generatedDir, 'meta', cident(def.id));
  mkdirSync(metaDir, { recursive: true });
  writeFileSync(join(metaDir, 'plugin_meta.h'), headerFor(def, def.id));

  manifest.set(def.id, {
    id: def.id,
    name: def.name,
    family: def.family,
    cident: cident(def.id),
    target: `Instrum-${def.id}`,
    bundleFile: `${def.id}.js`,
    bundleBytes: js.length,
    uid: uidFor(def.id).map((u) => u.slice(0, -1)),
    params: (def.params ?? []).length,
    articulations: def.articulations.length,
  });
}

const plugins = [...manifest.values()].sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(manifestPath, JSON.stringify({ version, count: plugins.length, plugins }, null, 2) + '\n');
writeFileSync(
  join(generatedDir, 'plugins.cmake'),
  `# Generated by native/vst3/scripts/generate.mjs — do not edit.\nset(INSTRUM_VST3_IDS\n${plugins.map((p) => `  ${p.id}`).join('\n')}\n)\n`,
);

console.log(
  `generated ${selected.length} instrument bundle${selected.length === 1 ? '' : 's'} (${(totalBytes / 1024).toFixed(0)} KB total, avg ${(totalBytes / selected.length / 1024).toFixed(0)} KB) → ${relative(repoRoot, generatedDir)}/`,
);
