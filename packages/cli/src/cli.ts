import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import {
  INSTRUMENT_FAMILIES,
  analyzeAudio,
  analyzeReference,
  decodeReference,
  encodeWav,
  gainToDb,
  getEnvironment,
  getInstrument,
  listEnvironments,
  listInstruments,
  normalizeComposition,
  renderComposition,
  type Composition,
  type CompositionInput,
  type EnvironmentRef,
  type InstrumentDefinition,
  type RenderOptions,
  type RenderedAudio,
  type Score,
  type WavEncodeOptions,
} from '@instrum-music/core';
import '@instrum-music/instruments';
import { GM_DRUM_KITS, importScore } from '@instrum-music/imports';
import { arrange, moods, type Brief } from './compose';
import { findHostBinary, hasVst3Tracks, hostInspect, hostScan, renderCompositionWithVst3 } from './vst3';
import { wizard, catalog } from './wizard';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};
const skillsRoot = fileURLToPath(new URL('../skills', import.meta.url));

// ---------------------------------------------------------------------------
// Terminal styling
// ---------------------------------------------------------------------------

const colorEnabled = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code: string, text: string): string =>
  colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : text;
const bold = (s: string) => paint('1', s);
const dim = (s: string) => paint('2', s);
const cyan = (s: string) => paint('36', s);
const green = (s: string) => paint('32', s);
const yellow = (s: string) => paint('33', s);
const red = (s: string) => paint('31', s);

// ---------------------------------------------------------------------------
// Option parsing helpers
// ---------------------------------------------------------------------------

function numberArg(label: string) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new InvalidArgumentError(`${label} must be a number (got "${value}")`);
    return n;
  };
}

function intArg(label: string, allowed?: number[]) {
  return (value: string): number => {
    const n = Number(value);
    if (!Number.isInteger(n)) throw new InvalidArgumentError(`${label} must be an integer (got "${value}")`);
    if (allowed && !allowed.includes(n)) {
      throw new InvalidArgumentError(`${label} must be one of: ${allowed.join(', ')}`);
    }
    return n;
  };
}

// ---------------------------------------------------------------------------
// Song loading
// ---------------------------------------------------------------------------

interface LoadedSong {
  input: CompositionInput;
  sourceName: string;
}

function parseSongObject(raw: unknown, sourceName: string): CompositionInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${sourceName}: expected a JSON object containing a composition`);
  }
  const obj = raw as Record<string, unknown>;

  if (Array.isArray(obj.tracks)) {
    const tracks = (obj.tracks as unknown[]).map((track, i) => {
      if (!track || typeof track !== 'object') {
        throw new Error(`${sourceName}: track ${i} must be an object`);
      }
      const t = track as Record<string, unknown>;
      const events = Array.isArray(t.events) ? t.events : Array.isArray(t.notes) ? t.notes : undefined;
      if (!events) throw new Error(`${sourceName}: track ${i} needs an "events" (or "notes") array`);
      return { ...t, events };
    });
    return { ...obj, tracks } as unknown as Composition;
  }

  if (typeof obj.instrument === 'string') {
    const events = Array.isArray(obj.events) ? obj.events : Array.isArray(obj.notes) ? obj.notes : undefined;
    if (!events) {
      throw new Error(`${sourceName}: single-instrument song needs an "events" (or "notes") array`);
    }
    return { ...obj, events } as unknown as Score;
  }

  throw new Error(
    `${sourceName}: unrecognized song format. Use { "tracks": [{ "instrument": "...", "events": [...] }] } or { "instrument": "...", "events": [...] }.`,
  );
}

function loadSong(inputPath: string): LoadedSong {
  let text: string;
  let sourceName: string;
  if (inputPath === '-') {
    text = readFileSync(0, 'utf8');
    sourceName = 'stdin';
  } else {
    const full = resolve(process.cwd(), inputPath);
    if (!existsSync(full)) throw new Error(`Input file not found: ${inputPath}`);
    text = readFileSync(full, 'utf8');
    sourceName = inputPath;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${sourceName}: invalid JSON — ${(err as Error).message}`);
  }
  return { input: parseSongObject(raw, sourceName), sourceName };
}

function withOverrides(input: CompositionInput, opts: { bpm?: number; env?: string }): CompositionInput {
  const copy = structuredClone(input) as Composition | Score;
  if (opts.bpm !== undefined) copy.bpm = opts.bpm;
  if (opts.env !== undefined) copy.environment = opts.env === 'none' ? 'dry' : opts.env;
  return copy;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

interface RenderCliOptions {
  out?: string;
  env?: string;
  bpm?: number;
  sampleRate?: number;
  bitDepth?: number;
  normalize?: boolean;
  masterGain?: number;
  tail?: number;
  seed?: string;
  stats?: boolean;
  quiet?: boolean;
  noDither?: boolean;
}

function renderOptionsFrom(opts: RenderCliOptions): RenderOptions {
  const out: RenderOptions = {};
  if (opts.sampleRate !== undefined) out.sampleRate = opts.sampleRate;
  if (opts.env !== undefined) out.environment = (opts.env === 'none' ? 'dry' : opts.env) as EnvironmentRef;
  if (opts.normalize === false) out.normalize = false;
  if (opts.masterGain !== undefined) out.masterGain = opts.masterGain;
  if (opts.tail !== undefined) out.tail = opts.tail;
  if (opts.seed !== undefined) {
    const numeric = Number(opts.seed);
    out.seed = opts.seed !== '' && Number.isFinite(numeric) ? numeric : opts.seed;
  }
  return out;
}

interface SongSummary {
  title: string;
  instruments: string[];
  tracks: number;
  events: number;
}

function summarize(input: CompositionInput): SongSummary {
  const comp = normalizeComposition(input);
  const instruments: string[] = [];
  let events = 0;
  for (const t of comp.tracks) {
    const name =
      t.vst3 !== undefined ? `vst3:${typeof t.vst3 === 'string' ? t.vst3 : t.vst3.plugin}` : t.instrument;
    if (name && !instruments.includes(name)) instruments.push(name);
    events += t.events.length;
  }
  return {
    title: comp.title ?? 'Untitled',
    instruments,
    tracks: comp.tracks.length,
    events,
  };
}

function defaultOutPath(inputPath: string): string {
  if (inputPath === '-') return 'instrum.wav';
  const ext = extname(inputPath);
  return ext ? inputPath.slice(0, -ext.length) + '.wav' : `${inputPath}.wav`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface RenderOutcome {
  audio: RenderedAudio;
  outPath: string;
  bytes: number;
  summary: SongSummary;
  renderMs: number;
}

function renderToTarget(input: CompositionInput, outPath: string, opts: RenderCliOptions): RenderOutcome {
  const started = performance.now();
  const audio = renderComposition(input, renderOptionsFrom(opts));
  const renderMs = performance.now() - started;
  const bitDepth = (opts.bitDepth ?? 16) as 16 | 24 | 32;
  const wavOptions: WavEncodeOptions = { bitDepth, dither: opts.noDither ? false : true };
  const wav = encodeWav(audio, wavOptions);
  let bytes = wav.byteLength;
  if (outPath === '-') {
    process.stdout.write(wav);
  } else {
    const target = resolve(process.cwd(), outPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, wav);
    bytes = statSync(target).size;
  }
  return { audio, outPath, bytes, summary: summarize(input), renderMs };
}

function printStats(outcome: RenderOutcome, opts: RenderCliOptions): void {
  const analysis = analyzeAudio(outcome.audio);
  const stats = {
    ...outcome.summary,
    output: outcome.outPath,
    bytes: outcome.bytes,
    durationSec: analysis.duration,
    bitDepth: opts.bitDepth ?? 16,
    renderMs: Math.round(outcome.renderMs),
    peakDb: gainToDb(outcome.audio.peak),
    rmsDb: analysis.rmsDb,
    peak: analysis.peak,
    rms: analysis.rms,
    crestDb: analysis.crestDb,
    dcOffset: analysis.dcOffset,
    nonFinite: analysis.nonFinite,
    silent: analysis.silent,
    sampleRate: analysis.sampleRate,
  };
  (outcome.outPath === '-' ? console.error : console.log)(JSON.stringify(stats, null, 2));
}

function printRenderSummary(outcome: RenderOutcome, opts: RenderCliOptions, bitDepth = 16): void {
  if (opts.quiet) return;
  const { audio, outPath, bytes, summary, renderMs } = outcome;
  const log = outPath === '-' ? console.error : console.log;
  const peakDb = gainToDb(audio.peak);
  const target = outPath === '-' ? 'stdout (WAV)' : outPath;
  log(
    `${green('✓')} Rendered ${bold(`"${summary.title}"`)} ${dim(
      `[${summary.instruments.join(', ')} · ${summary.tracks} track${summary.tracks === 1 ? '' : 's'} · ${summary.events} events]`,
    )}`,
  );
  log(
    `  ${cyan(target)}  ${dim('·')}  ${audio.duration.toFixed(2)}s  ${dim('·')}  ${audio.sampleRate / 1000} kHz / ${bitDepth}-bit stereo  ${dim(
      '·',
    )}  peak ${peakDb.toFixed(1)} dBFS  ${dim('·')}  ${formatBytes(bytes)}  ${dim('·')}  ${Math.round(renderMs)} ms`,
  );
}

// ---------------------------------------------------------------------------
// list
// ---------------------------------------------------------------------------

function cmdList(opts: { family?: string; search?: string; json?: boolean }): void {
  let instruments = listInstruments();
  if (opts.family) {
    instruments = instruments.filter((i) => i.family === opts.family!.toLowerCase());
  }
  if (opts.search) {
    const q = opts.search.toLowerCase();
    instruments = instruments.filter((i) =>
      `${i.id} ${i.name} ${i.family} ${i.description} ${(i.tags ?? []).join(' ')}`.toLowerCase().includes(q),
    );
  }
  if (opts.json) {
    console.log(
      JSON.stringify(
        instruments.map((i) => ({
          id: i.id,
          name: i.name,
          family: i.family,
          description: i.description,
          tags: i.tags ?? [],
          articulations: i.articulations.map((a) => ({ id: a.id, label: a.label ?? a.id })),
          params: i.params ?? [],
          demos: (i.demos ?? []).map((d) => ({ name: d.name, bpm: d.bpm ?? 100, events: d.events.length })),
          tail: i.tail ?? 1.5,
        })),
        null,
        2,
      ),
    );
    return;
  }
  if (instruments.length === 0) {
    console.log('No instruments match.');
    return;
  }
  if (!opts.family) {
    // Group by family (in the canonical family order), then alphabetical by id.
    instruments = [...instruments].sort((a, b) => {
      const fa = INSTRUMENT_FAMILIES.indexOf(a.family);
      const fb = INSTRUMENT_FAMILIES.indexOf(b.family);
      return fa - fb || a.id.localeCompare(b.id);
    });
  }
  const width = Math.max(4, ...instruments.map((i) => i.id.length));
  const nameWidth = Math.min(28, Math.max(4, ...instruments.map((i) => i.name.length)));
  const familyWidth = Math.max(6, ...instruments.map((i) => i.family.length));
  console.log(
    `${dim('ID'.padEnd(width))}  ${dim('NAME'.padEnd(nameWidth))}  ${dim('FAMILY'.padEnd(familyWidth))}  ${dim('ARTS')}  ${dim('VARS')}  ${dim('DEMOS')}`,
  );
  let lastFamily = '';
  for (const inst of instruments) {
    if (inst.family !== lastFamily && !opts.family) {
      // Group headers make the long list scannable.
      console.log(dim(`\n─ ${inst.family} ${'─'.repeat(Math.max(1, 44 - inst.family.length))}`));
      lastFamily = inst.family;
    }
    console.log(
      `${cyan(inst.id.padEnd(width))}  ${inst.name.slice(0, nameWidth).padEnd(nameWidth)}  ${inst.family.padEnd(familyWidth)}  ${String(
        inst.articulations.length,
      ).padStart(4)}  ${String((inst.params ?? []).length).padStart(4)}  ${String((inst.demos ?? []).length).padStart(5)}`,
    );
  }
  console.log(
    dim(`\n${instruments.length} instrument${instruments.length === 1 ? '' : 's'} · use `) +
      cyan('instrum inspect <id>') +
      dim(' for details, or ') +
      cyan('instrum demo <id>') +
      dim(' to hear a demo'),
  );
}

// ---------------------------------------------------------------------------
// inspect
// ---------------------------------------------------------------------------

function formatDefault(spec: NonNullable<InstrumentDefinition['params']>[number]): string {
  return String(spec.default);
}

function cmdInspect(id: string, opts: { json?: boolean }): void {
  const def = getInstrument(id);
  if (opts.json) {
    console.log(JSON.stringify(def, null, 2));
    return;
  }
  console.log(`${bold(cyan(def.id))} — ${bold(def.name)}`);
  console.log(`${dim('family')} ${def.family}   ${dim('tail')} ${def.tail ?? 1.5}s   ${dim('gain')} ${def.gain ?? 1}`);
  if (def.tags?.length) console.log(`${dim('tags')} ${def.tags.join(', ')}`);
  console.log(`\n${def.description}\n`);

  const params = def.params ?? [];
  console.log(bold(`Variables (${params.length})`));
  if (params.length === 0) console.log(dim('  (none)'));
  const keyWidth = Math.max(4, ...params.map((p) => p.key.length));
  for (const spec of params) {
    let range: string;
    let options = '';
    if (spec.type === 'enum') {
      range = 'enum';
      options = `  options: ${spec.options.join(', ')}`;
    } else if (spec.type === 'boolean') {
      range = 'bool';
    } else {
      range = `${spec.min}..${spec.max}${spec.unit ? ' ' + spec.unit : ''}`;
    }
    console.log(
      `  ${cyan(spec.key.padEnd(keyWidth))}  ${range.padEnd(14)} default ${yellow(formatDefault(spec))}${options}${
        spec.description ? `\n  ${' '.repeat(keyWidth)}  ${dim(spec.description)}` : ''
      }`,
    );
  }

  console.log(`\n${bold(`Articulations (${def.articulations.length})`)}`);
  const artWidth = Math.max(4, ...def.articulations.map((a) => a.id.length));
  for (const art of def.articulations) {
    const label = art.label && art.label !== art.id ? ` — ${art.label}` : '';
    const defMark = art.id === (def.defaultArticulation ?? def.articulations[0]?.id) ? dim(' (default)') : '';
    console.log(`  ${green(art.id.padEnd(artWidth))}${bold(label)}${defMark}`);
    if (art.description) console.log(`  ${' '.repeat(artWidth)}  ${dim(art.description)}`);
  }

  const demos = def.demos ?? [];
  console.log(`\n${bold(`Demos (${demos.length})`)}`);
  for (const [i, demo] of demos.entries()) {
    const envId = typeof demo.environment === 'string' ? demo.environment : demo.environment?.id;
    console.log(
      `  ${i}  ${demo.name}  ${dim(`· ${demo.bpm ?? 100} bpm · ${envId ?? 'dry'} · ${demo.events.length} events`)}`,
    );
  }
  console.log(dim(`\nRender a demo: `) + cyan(`instrum demo ${def.id}`) + dim('   ·   Machine-readable: ') + cyan(`instrum inspect ${def.id} --json`));
}

// ---------------------------------------------------------------------------
// envs
// ---------------------------------------------------------------------------

function cmdEnvs(opts: { json?: boolean }): void {
  const envs = listEnvironments();
  if (opts.json) {
    console.log(JSON.stringify(envs, null, 2));
    return;
  }
  const width = Math.max(4, ...envs.map((e) => e.id.length));
  console.log(`${dim('ID'.padEnd(width))}  ${dim('NAME')}  ${dim('TAIL')}  ${dim('DESCRIPTION')}`);
  for (const env of envs) {
    console.log(`${cyan(env.id.padEnd(width))}  ${env.name.padEnd(width + 4)}  ${String(env.tail).padStart(4)}s  ${dim(env.description)}`);
    const params = env.params ?? [];
    if (params.length) {
      console.log(
        dim(
          `${' '.repeat(width + 2)}vars: ${params
            .map((p) => (p.type === 'enum' || p.type === 'boolean' ? `${p.key}=${p.default}` : `${p.key} (${p.min}..${p.max}, default ${p.default})`))
            .join(', ')}`,
        ),
      );
    }
  }
  console.log(dim(`\nUse in a song with "environment": "hall" or override with `) + cyan('--env hall') + dim('.'));
}

// ---------------------------------------------------------------------------
// render
// ---------------------------------------------------------------------------

function cmdRender(inputPath: string, opts: RenderCliOptions): void {
  const { input } = loadSong(inputPath);
  const overridden = withOverrides(input, opts);
  // Fail early with friendly environment errors before rendering.
  if (opts.env) {
    if (opts.env !== 'none' && opts.env !== 'dry') getEnvironment(opts.env);
  }
  const outPath = opts.out ?? defaultOutPath(inputPath);
  // Compositions with VST3 tracks are rendered by the native host helper; everything else
  // stays on the pure TypeScript engine path.
  const outcome = hasVst3Tracks(overridden)
    ? renderCompositionWithVst3(overridden, outPath, opts)
    : renderToTarget(overridden, outPath, opts);
  printRenderSummary(outcome, opts, opts.bitDepth ?? 16);
  if (opts.stats) printStats(outcome, opts);
}

// ---------------------------------------------------------------------------
// demo
// ---------------------------------------------------------------------------

function cmdDemo(id: string, opts: RenderCliOptions & { index?: number; name?: string }): void {
  const def = getInstrument(id);
  const demos = def.demos ?? [];
  if (demos.length === 0) {
    throw new Error(`Instrument "${id}" has no built-in demos. Render it from a song file instead.`);
  }
  let index = opts.index ?? 0;
  if (opts.name) {
    const found = demos.findIndex((d) => d.name.toLowerCase().includes(opts.name!.toLowerCase()));
    if (found < 0) {
      throw new Error(
        `Demo "${opts.name}" not found for ${id}. Available: ${demos.map((d, i) => `${i}: ${d.name}`).join(', ')}`,
      );
    }
    index = found;
  }
  const demo = demos[index];
  if (!demo) {
    throw new Error(`Demo index ${index} out of range for ${id} (0..${demos.length - 1}).`);
  }
  const score: Score = {
    title: `${def.name} — ${demo.name}`,
    instrument: id,
    bpm: demo.bpm ?? 100,
    environment: demo.environment,
    events: demo.events,
  };
  const input = withOverrides(score, opts);
  const slug = demo.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `demo-${index}`;
  const outPath = opts.out ?? `${id}-${slug}.wav`;
  const outcome = renderToTarget(input, outPath, opts);
  printRenderSummary(outcome, opts, opts.bitDepth ?? 16);
  if (opts.stats) printStats(outcome, opts);
}

// ---------------------------------------------------------------------------
// play
// ---------------------------------------------------------------------------

function findPlayer(): { command: string; args: string[] } | null {
  const candidates: Array<{ command: string; args: string[] }> =
    process.platform === 'darwin'
      ? [{ command: 'afplay', args: [] }]
      : process.platform === 'win32'
        ? [
            {
              command: 'powershell',
              args: ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '{}').PlaySync()`],
            },
          ]
        : [
            { command: 'paplay', args: [] },
            { command: 'aplay', args: ['-q'] },
            { command: 'ffplay', args: ['-nodisp', '-autoexit', '-loglevel', 'quiet'] },
          ];
  for (const candidate of candidates) {
    const check = spawnSync(process.platform === 'win32' ? 'where' : 'which', [candidate.command], {
      stdio: 'ignore',
    });
    if (check.status === 0) return candidate;
  }
  return null;
}

function cmdPlay(inputPath: string, opts: RenderCliOptions & { keep?: boolean }): void {
  const { input } = loadSong(inputPath);
  const overridden = withOverrides(input, opts);
  const dir = mkdtempSync(join(tmpdir(), 'instrum-play-'));
  const file = join(dir, 'preview.wav');
  const outcome = renderToTarget(overridden, file, { ...opts, bitDepth: 16 });
  const peakDb = gainToDb(outcome.audio.peak);
  console.error(
    `${green('♪')} ${bold(outcome.summary.title)} ${dim(
      `— ${outcome.audio.duration.toFixed(1)}s, ${outcome.summary.events} events, ${outcome.summary.instruments.join(', ')}`,
    )} · peak ${peakDb.toFixed(1)} dBFS`,
  );
  const player = findPlayer();
  if (!player) {
    console.error(yellow(`No audio player found on this system. WAV saved at ${file}`));
    process.exitCode = 1;
    return;
  }
  const args = player.args.map((a) => a.replace('{}', file));
  if (process.platform !== 'win32' || player.command !== 'powershell') args.push(file);
  const res = spawnSync(player.command, args, { stdio: 'inherit' });
  if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  else console.error(dim(`Saved preview at ${file}`));
  if (res.error) throw new Error(`Failed to play audio: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`Audio player exited with code ${res.status}`);
}

// ---------------------------------------------------------------------------
// init
// ---------------------------------------------------------------------------

function cmdInit(name: string | undefined, opts: { instrument?: string; out?: string; ts?: boolean; force?: boolean }): void {
  const instrumentId = opts.instrument ?? 'piano-grand';
  const def = getInstrument(instrumentId);
  const songName = name?.trim() || 'song';
  const outFile = opts.out ?? `${songName}.${opts.ts ? 'ts' : 'json'}`;
  const target = resolve(process.cwd(), outFile);
  if (existsSync(target) && !opts.force) {
    throw new Error(`${outFile} already exists. Use --force to overwrite it.`);
  }
  const demo = def.demos?.[0];
  const title = songName === 'song' ? `${def.name} sketch` : songName.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const composition: Composition = {
    title,
    bpm: demo?.bpm ?? 100,
    environment: demo?.environment ?? 'room',
    tracks: [
      {
        instrument: def.id,
        events: demo?.events ?? [
          { note: 'C4', at: 0, duration: 1, velocity: 0.7 },
          { note: 'E4', at: 1, duration: 1, velocity: 0.7 },
          { note: 'G4', at: 2, duration: 1, velocity: 0.75 },
          { note: 'C5', at: 3, duration: 2, velocity: 0.8 },
        ],
      },
    ],
  };
  let content: string;
  if (opts.ts) {
    const wavName = outFile.replace(/\.ts$/, '') + '.wav';
    content = `import { writeFileSync } from 'node:fs';
import { encodeWav, renderComposition, type Composition } from '@instrum-music/core';
import '@instrum-music/instruments';

// Edit the composition below, then run:  npx tsx ${outFile}
const song: Composition = ${JSON.stringify(composition, null, 2)};

const audio = renderComposition(song);
const wav = encodeWav(audio, { bitDepth: 16 });
writeFileSync(${JSON.stringify(wavName)}, wav);
console.log(\`Rendered "\${song.title}" — \${audio.duration.toFixed(2)}s → ${wavName}\`);
`;
  } else {
    content = JSON.stringify(composition, null, 2) + '\n';
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  console.log(`${green('✓')} Created ${cyan(outFile)} ${dim(`(${def.id} starter sketch)`)}`);
  if (opts.ts) {
    console.log(`  Next: ${cyan(`npx tsx ${outFile}`)} ${dim('(requires @instrum-music/core and @instrum-music/instruments installed)')}`);
  } else {
    console.log(`  Next: ${cyan(`npx instrum render ${outFile} -o ${outFile.replace(/\.json$/, '')}.wav`)}`);
    console.log(`  Or:   ${cyan(`npx instrum play ${outFile}`)}`);
  }
}

// ---------------------------------------------------------------------------
// skills
// ---------------------------------------------------------------------------

interface SkillEntry {
  name: string;
  description: string;
  dir: string;
}

function readSkillFrontmatter(text: string): { name?: string; description?: string } {
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!match) return {};
  const result: { name?: string; description?: string } = {};
  for (const line of match[1]!.split('\n')) {
    const m = /^(\w+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!;
    let value = m[2]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key === 'name' || key === 'description') result[key] = value;
  }
  return result;
}

function bundledSkills(): SkillEntry[] {
  if (!existsSync(skillsRoot)) {
    throw new Error(
      `Bundled skills not found at ${skillsRoot}. Run "node packages/cli/scripts/copy-skills.mjs" from the repo root.`,
    );
  }
  return readdirSync(skillsRoot)
    .filter((entry) => statSync(join(skillsRoot, entry)).isDirectory())
    .map((entry) => {
      const dir = join(skillsRoot, entry);
      const skillFile = join(dir, 'SKILL.md');
      const meta = existsSync(skillFile) ? readSkillFrontmatter(readFileSync(skillFile, 'utf8')) : {};
      return { name: meta.name ?? entry, description: meta.description ?? '', dir };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function cmdSkillsList(): void {
  const skills = bundledSkills();
  console.log(bold(`Instrum agent skills (${skills.length})`));
  for (const skill of skills) {
    console.log(`\n  ${green(skill.name)}`);
    console.log(`  ${dim(skill.description)}`);
  }
  console.log(`\nInstall into your agent's skills folder:\n  ${cyan('npx instrum skills install --dir .agents/skills')}`);
  console.log(dim(`  Claude Code: --dir .claude/skills   ·   opencode: --dir .opencode/skills   ·   show one: npx instrum skills show <name>`));
}

function cmdSkillsShow(name: string): void {
  const skills = bundledSkills();
  const skill = skills.find((s) => s.name === name || basename(s.dir) === name);
  if (!skill) {
    throw new Error(`Unknown skill "${name}". Available: ${skills.map((s) => s.name).join(', ')}`);
  }
  console.log(readFileSync(join(skill.dir, 'SKILL.md'), 'utf8'));
}

function cmdSkillsInstall(opts: { dir?: string; force?: boolean }): void {
  const destRoot = resolve(process.cwd(), opts.dir ?? '.agents/skills');
  const skills = bundledSkills();
  const installed: string[] = [];
  const skipped: string[] = [];
  for (const skill of skills) {
    const dest = join(destRoot, basename(skill.dir));
    if (existsSync(dest) && !opts.force) {
      skipped.push(skill.name);
      continue;
    }
    mkdirSync(destRoot, { recursive: true });
    cpSync(skill.dir, dest, { recursive: true });
    installed.push(skill.name);
  }
  for (const name of installed) console.log(`${green('✓')} installed ${bold(name)} → ${cyan(join(opts.dir ?? '.agents/skills', name))}`);
  for (const name of skipped) console.log(`${yellow('•')} skipped ${name} ${dim('(already exists — use --force to overwrite)')}`);
  console.log(
    `\nRestart your agent session (or reload skills) and ask it to ${bold('"make a song with instrum"')}. ` +
      dim(`Installed to ${destRoot}`),
  );
}

// ---------------------------------------------------------------------------
// import
// ---------------------------------------------------------------------------

interface ImportCliOptions {
  out?: string;
  json?: boolean;
  title?: string;
  drums?: string;
  force?: boolean;
  quiet?: boolean;
}

const FORMAT_LABELS: Record<string, string> = {
  midi: 'MIDI',
  'guitar-pro': 'Guitar Pro',
  musicxml: 'MusicXML',
};

async function cmdImport(inputPath: string, opts: ImportCliOptions): Promise<void> {
  const source = resolve(process.cwd(), inputPath);
  if (inputPath === '-') throw new Error('import reads a file; stdin is not supported.');
  if (!existsSync(source) || !statSync(source).isFile()) throw new Error(`Input file not found: ${inputPath}`);
  if (opts.drums !== undefined && !GM_DRUM_KITS.includes(opts.drums)) {
    throw new Error(`--drums "${opts.drums}" has no mapped drum kit. Choose one of: ${GM_DRUM_KITS.join(', ')}.`);
  }

  const result = await importScore(readFileSync(source), inputPath, {
    ...(opts.title !== undefined ? { title: opts.title } : {}),
    ...(opts.drums !== undefined ? { drumKit: opts.drums } : {}),
  });

  const out = opts.out ?? basename(inputPath).replace(/\.[^.]+$/, '') + '.json';
  if (out === '-' && opts.json) {
    throw new Error('Choose either "-o -" (score JSON on stdout) or "--json" (result summary), not both.');
  }
  const outAbs = out === '-' ? '-' : resolve(process.cwd(), out);
  if (outAbs !== '-' && existsSync(outAbs) && !opts.force) {
    throw new Error(`${out} already exists. Use --force to overwrite it or choose another --out.`);
  }
  const scoreJson = JSON.stringify(result.composition, null, 2) + '\n';
  if (outAbs === '-') process.stdout.write(scoreJson);
  else {
    mkdirSync(dirname(outAbs), { recursive: true });
    writeFileSync(outAbs, scoreJson);
  }

  const events = result.tracks.reduce((total, track) => total + track.notes, 0);
  const summary = {
    source,
    format: result.format,
    title: result.title ?? null,
    artist: result.artist ?? null,
    bpm: result.bpm,
    timeSignature: result.timeSignature,
    beatsPerBar: result.composition.beatsPerBar ?? 4,
    timing: result.timing,
    tracks: result.tracks,
    events,
    output: outAbs === '-' ? '-' : out,
    warnings: result.warnings,
  };
  for (const warning of result.warnings) console.error(yellow('•') + ' ' + warning);
  if (opts.json) {
    console.log(JSON.stringify(summary));
    return;
  }
  if (opts.quiet) return;

  const log = outAbs === '-' ? console.error : console.log;
  const formatLabel = FORMAT_LABELS[result.format] ?? result.format;
  log(
    `${green('✓')} Imported ${bold(`"${result.title ?? basename(inputPath)}"`)} ${dim(
      `[${formatLabel} · ${result.bpm} BPM · ${result.timeSignature.numerator}/${result.timeSignature.denominator} · ${result.tracks.length} track${result.tracks.length === 1 ? '' : 's'} · ${events} notes]`,
    )}`,
  );
  for (const track of result.tracks) {
    const instrument = track.instrument.padEnd(18);
    const technique = (track.articulation ? `/ ${track.articulation}` : '').padEnd(14);
    log(
      `  ${cyan(instrument)} ${dim(technique)}  ${track.name ?? ''} ${dim(
        `· ${track.notes} note${track.notes === 1 ? '' : 's'}`,
      )}`.trimEnd(),
    );
  }
  if (outAbs === '-') log(dim('\nScore JSON written to stdout.'));
  else {
    log(`\n  Wrote ${cyan(out)}`);
    log(`  Next: ${cyan(`npx instrum render ${out} -o ${out.replace(/\.json$/i, '')}.wav`)}`);
  }
}

// ---------------------------------------------------------------------------
// Program
// ---------------------------------------------------------------------------

interface MakeOptions extends Brief {
  out?: string;
  plan?: boolean;
  json?: boolean;
  scoreOnly?: boolean;
  force?: boolean;
}

function makeSong(opts: MakeOptions) {
  const { score, plan } = arrange(opts);
  const target = opts.out ?? plan.style + '.wav';
  if (!target.trim() || target === '-' || (/\.[^/]+$/.test(basename(target)) && !/\.wav$/i.test(target)))
    throw new Error('Choose a WAV path or a filename without an extension.');
  const stem = resolve(target.replace(/\.wav$/i, ''));
  const wav = /\.wav$/i.test(target) ? resolve(target) : stem + '.wav',
    json = stem + '.json';
  const display = () =>
    console.log(
      bold(plan.mood + ' ' + plan.style) +
        '  ·  ' +
        plan.key +
        '  ·  ' +
        plan.bpm +
        ' BPM  ·  ' +
        plan.bars +
        ' bars  ·  ~' +
        Math.round(plan.musicSeconds) +
        's\n' +
        plan.form.join(' → ') +
        '\n' +
        plan.tracks.map((t) => t.role + ' / ' + t.instrument).join('   ')
    );
  if (opts.plan) {
    if (opts.json) console.log(JSON.stringify(plan));
    else display();
    return;
  }
  const paths = opts.scoreOnly ? [json] : [json, wav];
  for (const path of paths) {
    if (existsSync(path) && (!opts.force || !statSync(path).isFile()))
      throw new Error('Cannot write ' + path + '. Choose another --out or use --force to replace files.');
  }
  if (!opts.json) display();
  mkdirSync(dirname(json), { recursive: true });
  // Write an editable score even if the subsequent audio render is interrupted.
  writeFileSync(json, JSON.stringify(score, null, 2) + '\n', { flag: opts.force ? 'w' : 'wx' });
  const result = opts.scoreOnly ? undefined : renderToTarget(score, wav, {});
  if (opts.json)
    console.log(
      JSON.stringify({ ...plan, score: json, audio: result?.outPath, durationSec: result?.audio.duration })
    );
  else console.log(green('Saved') + ' ' + paths.join('\n      '));
}

function addSongCommands(program: Command) {
  program.command('analyze <wav>')
    .description('Estimate monophonic pitch, attacks and band levels every 20 ms (JSON)')
    .action((file: string) => {
      const { samples, sampleRate } = decodeReference(readFileSync(file));
      console.log(JSON.stringify(analyzeReference(samples, sampleRate)));
    });
  program
    .command('wizard')
    .description('Create a song step by step with suggested settings')
    .action(async () => {
      const { brief, out } = await wizard();
      makeSong({ ...brief, out });
    });
  program
    .command('make [style]')
    .alias('generate')
    .description('Generate a complete WAV and editable score without prompts (default lofi)')
    .option('--style <name>', 'style from instrum styles')
    .option('--mood <name>', moods.join(', '))
    .option('-i, --instruments <list>', 'replace the band, e.g. piano,bass,drums')
    .option('--bars <count>', '4–128 bars (default 16)', intArg('bars'))
    .option(
      '--seconds <length>',
      'approximate music length, rounded to full bars before releases',
      numberArg('seconds')
    )
    .option('--bpm <tempo>', '45–200 BPM (default from style and mood)', intArg('bpm'))
    .option('--seed <value>', 'change the musical variation (default 1)')
    .option('-o, --out <path>', 'WAV path or basename (default <style>.wav)')
    .option('--plan', 'preview the arrangement without writing files')
    .option('--score-only', 'save just the editable JSON')
    .option('--json', 'print a machine-readable result')
    .option('--force', 'replace existing output files')
    .addHelpText(
      'after',
      '\nExamples\n  instrum make jazz --mood dreamy -o night.wav\n  instrum make pop -i piano,bass,drums --bars 8 --plan --json'
    )
    .action((style: string | undefined, opts: MakeOptions) => {
      if (style && opts.style) throw new Error('Specify the style once.');
      makeSong({ ...opts, style: style ?? opts.style });
    });
  program
    .command('styles')
    .description('List song styles, moods and suggested bands')
    .option('--json', 'machine-readable choices')
    .action(({ json }) => {
      const choices = catalog();
      if (json) console.log(JSON.stringify(choices));
      else {
        for (const s of choices.styles)
          console.log(
            s.style.padEnd(12) + String(s.bpm).padStart(3) + ' BPM  ' + s.mood.padEnd(11) + s.instruments.join(', ')
          );
        console.log('\nMoods   ' + moods.join(', '));
      }
    });
  program
    .command('import <file>')
    .description('Import a MIDI, Guitar Pro (GP3–GP7) or MusicXML file into an editable Instrum score JSON')
    .option('-o, --out <file>', 'output score JSON path (use "-" for stdout)')
    .option('--title <title>', 'override the composition title')
    .option('--drums <instrument>', 'drum kit for channel 10: drum-kit (default) or drum-808')
    .option('--json', 'print one machine-readable result object')
    .option('--force', 'overwrite the output file if it exists')
    .option('-q, --quiet', 'suppress the human-readable summary')
    .addHelpText(
      'after',
      '\nExamples\n  instrum import song.mid\n  instrum import solo.gp5 -o solo.json\n  instrum import band.musicxml --json --force\n\nThen render the imported score as usual:\n  instrum render song.json -o song.wav',
    )
    .action(cmdImport);
}

// ---------------------------------------------------------------------------
// plugins (VST3 via instrum-host)
// ---------------------------------------------------------------------------

function collectPaths(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

function addPluginCommands(program: Command): void {
  const plugins = program
    .command('plugins')
    .description('Scan and inspect VST3 plugins through the native instrum-host helper');

  plugins
    .command('scan', { isDefault: true })
    .description('List installed VST3 plugins (standard VST3 folders + any --path)')
    .option('--path <dir>', 'additional VST3 folder to scan (repeatable)', collectPaths, [])
    .option('--json', 'output machine-readable JSON')
    .action((opts: { path: string[]; json?: boolean }) => {
      const result = hostScan(opts.path);
      if (opts.json) {
        console.log(JSON.stringify(result));
        return;
      }
      for (const plugin of result.plugins) {
        console.log(bold(plugin.name) + (plugin.vendor.name ? dim(`  ${plugin.vendor.name}`) : ''));
        console.log(`  ${dim(plugin.path)}`);
        for (const cls of plugin.classes) {
          console.log(
            `    ${cls.isInstrument ? green('[instrument]') : dim('[audio]     ')} ${cls.name}${cls.subCategories ? dim(`  ${cls.subCategories}`) : ''}${cls.version ? dim(`  v${cls.version}`) : ''}`,
          );
        }
      }
      for (const problem of result.errors) console.log(yellow('! ') + `${problem.path}: ${problem.error}`);
      console.log(`\n${result.plugins.length} VST3 bundle${result.plugins.length === 1 ? '' : 's'} found`);
      if (result.plugins.length === 0) {
        console.log(dim('Searched: $INSTRUM_VST3_PATH, ~/Library/Audio/Plug-Ins/VST3, /Library/Audio/Plug-Ins/VST3 (+ --path). Build the Instrum plugins with "pnpm native:vst3:build".'));
      }
    });

  plugins
    .command('inspect <plugin>')
    .description('Instantiate a VST3 plugin (bundle path or name substring) and list its parameters')
    .option('--class <name>', 'class-name filter when a bundle exposes several audio classes')
    .option('--path <dir>', 'additional VST3 folder to search (repeatable)', collectPaths, [])
    .option('--json', 'output machine-readable JSON')
    .action((plugin: string, opts: { class?: string; path: string[]; json?: boolean }) => {
      const info = hostInspect(plugin, { class: opts.class, paths: opts.path });
      if (opts.json) {
        console.log(JSON.stringify(info));
        return;
      }
      console.log(`${bold(info.name)}${info.vendor ? dim(`  ${info.vendor}`) : ''}`);
      console.log(`  ${dim(info.path)}`);
      console.log(`  ${info.subCategories || '(no sub-categories)'}  ·  v${info.version}  ·  cid ${info.cid}`);
      console.log(`  audio out ${info.audioOutputChannels} ch  ·  event inputs ${info.eventInputs}  ·  ${info.parameters.length} parameter(s)`);
      for (const p of info.parameters) {
        console.log(
          `  ${cyan(`[${String(p.id).padStart(4)}]`)} ${p.title.padEnd(22)} ${dim(p.units.padEnd(6))} default ${p.defaultNormalized.toFixed(3)}  now ${p.normalized.toFixed(3)}`,
        );
      }
      console.log(dim(`\nUse parameters in a score track as: "vst3": { "plugin": ${JSON.stringify(plugin)}, "params": { "3": 0.5 } }`));
    });

  plugins
    .command('host')
    .description('Print the resolved instrum-host helper path')
    .action(() => console.log(findHostBinary()));
}

export function createProgram(): Command {
  const program = new Command();
  program
    .name('instrum')
    .description(
      'Instrum — the DAW for your agents.\nCompose with sample-free instruments, import MIDI / Guitar Pro / MusicXML, render WAVs and install agent skills.\nStart with instrum wizard, instrum make or instrum import.',
    )
    .version(pkg.version, '-V, --version', 'print the Instrum CLI version')
    .helpOption('-h, --help', 'display help');

  addSongCommands(program);
  addPluginCommands(program);
  program
    .command('list')
    .description('List every available instrument (grouped by family)')
    .option('-f, --family <family>', 'only show one family (keys, strings, plucked, brass, woodwinds, percussion, electronic, voice, experimental)')
    .option('-s, --search <text>', 'filter by id, name, tag or description')
    .option('--json', 'output machine-readable JSON (great for agents)')
    .action(cmdList);

  program
    .command('inspect <instrument>')
    .description('Show an instrument\'s variables, articulations and demos')
    .option('--json', 'output machine-readable JSON')
    .action(cmdInspect);

  program
    .command('envs')
    .description('List available environments (reverb spaces and effects)')
    .option('--json', 'output machine-readable JSON')
    .action(cmdEnvs);

  const renderOpts = (cmd: Command): Command =>
    cmd
      .option('-o, --out <file>', 'output WAV path (use "-" to write WAV bytes to stdout)')
      .option('--env <id>', 'override the song environment (e.g. hall, cathedral, lofi, dry)')
      .option('--bpm <bpm>', 'override tempo in beats per minute', numberArg('bpm'))
      .option('--sample-rate <hz>', 'output sample rate (default 48000)', intArg('sample rate'))
      .option('--bit-depth <bits>', 'WAV bit depth: 16, 24 or 32 (float)', intArg('bit depth', [16, 24, 32]))
      .option('--no-normalize', 'disable peak normalization (keep raw levels)')
      .option('--master-gain <gain>', 'linear master gain applied before normalization', numberArg('master gain'))
      .option('--tail <seconds>', 'extra silence appended after the last voice (default 0.25)', numberArg('tail'))
      .option('--seed <seed>', 'deterministic seed (number or string)')
      .option('--no-dither', 'disable TPDF dither for 16/24-bit PCM')
      .option('--stats', 'print JSON render statistics')
      .option('-q, --quiet', 'suppress the render summary');

  renderOpts(
    program
      .command('render <song>')
      .description('Render a JSON composition (or "-" for stdin) to a WAV file; tracks with "vst3" use instrum-host'),
  ).action(cmdRender);

  renderOpts(
    program
      .command('demo <instrument>')
      .description('Render a built-in demo of an instrument to WAV'),
  )
    .option('--index <n>', 'demo index (default 0)', intArg('demo index'))
    .option('--name <text>', 'pick the demo whose name contains this text')
    .action(cmdDemo);

  renderOpts(
    program
      .command('play <song>')
      .description('Render a song and play it through your system audio player'),
  )
    .option('--keep', 'keep the temporary WAV preview file')
    .action(cmdPlay);

  program
    .command('init [name]')
    .description('Create a starter song (JSON or TypeScript) from an instrument\'s demo')
    .option('-i, --instrument <id>', 'instrument for the sketch (default piano-grand)')
    .option('-o, --out <file>', 'output file path')
    .option('--ts', 'generate a runnable TypeScript script instead of JSON')
    .option('--force', 'overwrite the file if it exists')
    .action(cmdInit);

  const skills = program
    .command('skills')
    .description('Browse and install Instrum agent skills');
  skills
    .command('list', { isDefault: true })
    .description('List bundled skills')
    .action(cmdSkillsList);
  skills
    .command('show <name>')
    .description('Print a skill\'s full SKILL.md to stdout')
    .action(cmdSkillsShow);
  skills
    .command('install')
    .description('Install every bundled skill into your project (default .agents/skills)')
    .option('-d, --dir <dir>', 'destination skills directory', '.agents/skills')
    .option('--force', 'overwrite existing skill folders')
    .action(cmdSkillsInstall);

  return program;
}

/** Run the CLI with the given argv (without node/script prefix) and return an exit code. */
export async function runCli(argv: string[]): Promise<number> {
  const program = createProgram();
  try {
    await program.parseAsync(argv, { from: 'user' });
    return typeof process.exitCode === 'number' ? process.exitCode : 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`${red('Error:')} ${message}`);
    return 1;
  }
}
