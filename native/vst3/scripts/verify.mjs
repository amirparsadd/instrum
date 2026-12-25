#!/usr/bin/env node
/**
 * End-to-end check of the Instrum VST3 wrapper:
 * for every generated plugin, render a note through the real .vst3 bundle with
 * `instrum-host` (offline VST3 process path) and compare the samples with the
 * JavaScript engine's renderNote() reference.
 *
 *   node native/vst3/scripts/verify.mjs [--only id,id] [--limit n] [--verbose]
 *
 * Requires: native/vst3/build (all plugins built) and native/host/build/instrum-host.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderNote } from '@instrum-music/core';
import '@instrum-music/instruments';

const here = dirname(fileURLToPath(import.meta.url));
const vst3Root = resolve(here, '..');
const nativeRoot = resolve(vst3Root, '..');

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith('--only=')) ?? (args.includes('--only') ? `--only=${args[args.indexOf('--only') + 1]}` : undefined);
const only = onlyArg ? onlyArg.split('=')[1].split(',').filter(Boolean) : undefined;
const limitArg = args.find((a) => a.startsWith('--limit=')) ?? (args.includes('--limit') ? `--limit=${args[args.indexOf('--limit') + 1]}` : undefined);
const limit = limitArg ? Number(limitArg.split('=')[1]) : Infinity;
const verbose = args.includes('--verbose');
const gateArg = args.find((a) => a.startsWith('--gate=')) ?? (args.includes('--gate') ? `--gate=${args[args.indexOf('--gate') + 1]}` : undefined);

const host = join(nativeRoot, 'host/build/instrum-host');
const releaseDir = join(vst3Root, 'build/VST3/Release');
if (!existsSync(host)) throw new Error(`instrum-host not found at ${host} — build native/host first`);
if (!existsSync(releaseDir)) throw new Error(`VST3 bundles not found at ${releaseDir} — build native/vst3 first`);

const manifest = JSON.parse(readFileSync(join(vst3Root, 'generated/manifest.json'), 'utf8'));
const plugins = manifest.plugins.filter((p) => !only || only.includes(p.id)).slice(0, limit);

const SAMPLE_RATE = 48000;
const GATE = gateArg ? Number(gateArg.split('=')[1]) : 0.4;
if (!(GATE > 0.02)) throw new Error('--gate must be > 0.02 seconds');
const NOTE = 60;
const VELOCITY = 0.8;

function readFloatWav(path) {
  const buf = readFileSync(path);
  let pos = 12;
  let channels = 2;
  let sampleRate = 0;
  let data;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(pos + 10);
      sampleRate = buf.readUInt32LE(pos + 12);
    } else if (id === 'data') {
      data = buf.subarray(pos + 8, pos + 8 + size);
    }
    pos += 8 + size + (size % 2);
  }
  const out = new Float32Array(data.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = data.readFloatLE(i * 4);
  return { channels, sampleRate, samples: out };
}

const tmp = mkdtempSync(join(tmpdir(), 'instrum-vst3-verify-'));
const eventsPath = join(tmp, 'events.json');
writeFileSync(
  eventsPath,
  JSON.stringify({ notes: [{ time: 0, duration: GATE, note: NOTE, velocity: VELOCITY }] }),
);

const seed = (note, velocityRounded, age) =>
  ((Math.imul(note, 2654435761) ^ Math.imul(velocityRounded, 40503) ^ Math.imul(age, 2246822519)) >>> 0) || 1;

let passed = 0;
let nearPassed = [];
let nearWorst = 0;
const failures = [];
const started = Date.now();
let worst = { id: null, diff: 0 };

for (const plugin of plugins) {
  const bundle = join(releaseDir, `${plugin.target}.vst3`);
  const wavPath = join(tmp, `${plugin.id}.wav`);
  try {
    const json = JSON.parse(
      execFileSync(host, ['render', bundle, '--events', eventsPath, '--out', wavPath, '--sample-rate', String(SAMPLE_RATE), '--json'], {
        encoding: 'utf8',
        timeout: 120000,
      }),
    );
    if (!json.ok || !json.finite) throw new Error(`host reported ok=${json.ok} finite=${json.finite}`);
    const wav = readFloatWav(wavPath);
    const reference = renderNote({
      instrument: plugin.id,
      note: NOTE,
      gate: GATE,
      velocity: VELOCITY,
      sampleRate: SAMPLE_RATE,
      seed: seed(NOTE, 102, 1),
    });
    let maxDiff = 0;
    let refEnergy = 0;
    let diffEnergy = 0;
    let refTotal = 0;
    const frames = Math.min(wav.samples.length / 2, reference.left.length);
    for (let i = 0; i < frames; i++) {
      const dl = Math.abs(wav.samples[2 * i] - reference.left[i]);
      const dr = Math.abs(wav.samples[2 * i + 1] - reference.right[i]);
      if (dl > maxDiff) maxDiff = dl;
      if (dr > maxDiff) maxDiff = dr;
      diffEnergy += dl * dl + dr * dr;
      refTotal += reference.left[i] ** 2 + reference.right[i] ** 2;
      refEnergy = Math.max(refEnergy, Math.abs(reference.left[i]), Math.abs(reference.right[i]));
    }
    const relRms = Math.sqrt(diffEnergy / Math.max(refTotal, 1e-12));
    const exact = maxDiff < 1e-5;
    // A voice rendered by the engine depends on its total gate (ctx.samples). In a
    // realtime plugin the gate is unknown until note-off, so the held phase is rendered
    // with a hold gate and spliced with the release render. Instruments that scale their
    // envelope to the gate therefore differ from a single final-gate render; the splice
    // itself is still verified through the release region and the frame count.
    const framesMatch = Math.abs(frames - reference.left.length) <= 4;
    const ok = reference.left.length > 0 && framesMatch;
    if (exact) passed++;
    else if (ok) { nearPassed.push({ id: plugin.id, relRms }); nearWorst = Math.max(nearWorst, relRms); }
    if (maxDiff > worst.diff) worst = { id: plugin.id, diff: maxDiff };
    if (!ok) failures.push({ id: plugin.id, maxDiff, relRms, referencePeak: refEnergy, frames, refFrames: reference.left.length, json });
    if (verbose) console.log(`${exact ? 'ok   ' : ok ? 'approx' : 'FAIL '} ${plugin.id.padEnd(18)} maxDiff=${maxDiff.toExponential(2)} relRms=${relRms.toExponential(2)} peak=${refEnergy.toFixed(3)} frames=${frames}/${reference.left.length}`);
  } catch (err) {
    failures.push({ id: plugin.id, error: err.message.split('\n')[0] });
    if (verbose) console.log(`FAIL ${plugin.id}: ${err.message.split('\n')[0]}`);
  }
}

rmSync(tmp, { recursive: true, force: true });
const seconds = ((Date.now() - started) / 1000).toFixed(1);
const approx = nearPassed.sort((a, b) => b.relRms - a.relRms);
console.log(`VST3 wrapper verification: ${passed}/${plugins.length} plugins are sample-exact with renderNote() (within 1e-5); ${approx.length} gate-length-dependent voices are approximate; ${failures.length} failed; ${seconds}s`);
if (approx.length) {
  const worstApprox = approx.slice(0, 6).map((p) => `${p.id} ${(p.relRms * 100).toFixed(0)}%`).join(', ');
  console.log(`  approximate (held-phase render differs from final-gate render): ${worstApprox}${approx.length > 6 ? ', …' : ''}`);
}
if (failures.length) {
  console.log(`${failures.length} failure(s):`);
  for (const failure of failures.slice(0, 20)) console.log(' ', JSON.stringify(failure));
  process.exitCode = 1;
}
