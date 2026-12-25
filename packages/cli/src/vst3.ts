// VST3 support for the CLI: talks to the native `instrum-host` helper (scan /
// inspect / offline render) and mixes VST3 stems with built-in Instrum tracks.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applyEnvironment,
  encodeWav,
  noteToMidi,
  normalizeComposition,
  renderComposition,
  type Composition,
  type CompositionInput,
  type NoteEvent,
  type RenderedAudio,
  type Track,
  type Vst3TrackTarget,
  type WavEncodeOptions,
} from '@instrum-music/core';

// ---------------------------------------------------------------------------
// instrum-host bridge
// ---------------------------------------------------------------------------

export interface HostParamInfo {
  index: number;
  id: number;
  title: string;
  shortTitle: string;
  units: string;
  stepCount: number;
  defaultNormalized: number;
  normalized: number;
  flags: number;
}

export interface HostInspectResult {
  path: string;
  name: string;
  vendor: string;
  version: string;
  subCategories: string;
  cid: string;
  audioOutputChannels: number;
  eventInputs: number;
  parameters: HostParamInfo[];
}

export interface HostScanClass {
  name: string;
  category: string;
  subCategories: string;
  version: string;
  cid: string;
  isInstrument: boolean;
}

export interface HostScanResult {
  plugins: Array<{
    path: string;
    name: string;
    vendor: { name: string; url: string; email: string };
    classes: HostScanClass[];
  }>;
  errors: Array<{ path: string; error: string }>;
}

/** Locate the native host helper: $INSTRUM_HOST, then the repo build, then PATH. */
export function findHostBinary(): string {
  const explicit = process.env.INSTRUM_HOST;
  if (explicit) {
    if (existsSync(explicit)) return explicit;
    throw new Error(`INSTRUM_HOST points to a missing file: ${explicit}`);
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../native/host/build/instrum-host'), // packages/cli/dist → repo root
    resolve(here, '../../../native/host/build/instrum-host'), // packages/cli/src → repo root
    resolve(process.cwd(), 'native/host/build/instrum-host'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['instrum-host'], { encoding: 'utf8' });
  if (which.status === 0) {
    const found = which.stdout.split(/\r?\n/).find((line) => line.trim());
    if (found) return found.trim();
  }
  throw new Error(
    'instrum-host was not found. Build the native host helper with "pnpm native:host:build", or point INSTRUM_HOST at an instrum-host binary.',
  );
}

function runHost(args: string[], timeoutMs = 10 * 60 * 1000): string {
  const host = findHostBinary();
  const result = spawnSync(host, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`instrum-host failed to start: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').filter(Boolean).slice(0, 6).join('; ');
    throw new Error(`instrum-host ${args[0] ?? ''} failed${detail ? `: ${detail}` : ` (exit ${result.status})`}`);
  }
  return result.stdout;
}

/** Scan the installed VST3 folders (plus optional extra directories). */
export function hostScan(paths: string[] = []): HostScanResult {
  const args = ['scan', '--json'];
  for (const path of paths) args.push('--path', path);
  return JSON.parse(runHost(args)) as HostScanResult;
}

/** Instantiate a plugin in the host and read its parameters and buses. */
export function hostInspect(plugin: string, opts: { class?: string; paths?: string[] } = {}): HostInspectResult {
  const args = ['inspect', plugin, '--json'];
  if (opts.class) args.push('--class', opts.class);
  for (const path of opts.paths ?? []) args.push('--path', path);
  return JSON.parse(runHost(args)) as HostInspectResult;
}

interface HostRenderResult {
  ok: boolean;
  plugin: string;
  bundle: string;
  output: string;
  sampleRate: number;
  channels: number;
  frames: number;
  seconds: number;
  tailSeconds: number;
  peak: number;
  rms: number;
  finite: boolean;
  events: number;
  params: number;
}

function hostRender(args: string[]): HostRenderResult {
  return JSON.parse(runHost(['render', ...args, '--json'])) as HostRenderResult;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function vst3TargetOf(track: Track): Vst3TrackTarget | undefined {
  if (track.vst3 === undefined) return undefined;
  return typeof track.vst3 === 'string' ? { plugin: track.vst3 } : track.vst3;
}

export function hasVst3Tracks(input: CompositionInput): boolean {
  if (!input || typeof input !== 'object') return false;
  if (!Array.isArray((input as Composition).tracks)) return false;
  return (input as Composition).tracks.some((track) => track && track.vst3 !== undefined);
}

interface FloatWav {
  sampleRate: number;
  channels: Float32Array[];
}

/** Read a 32-bit float RIFF/WAVE file (what instrum-host writes). */
function readFloatWav(path: string): FloatWav {
  const buffer = readFileSync(path);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path}: not a WAV file`);
  }
  let format = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bits = 0;
  let data: Buffer | undefined;
  let pos = 12;
  while (pos + 8 <= buffer.length) {
    const id = buffer.toString('ascii', pos, pos + 4);
    const size = buffer.readUInt32LE(pos + 4);
    if (id === 'fmt ') {
      format = buffer.readUInt16LE(pos + 8);
      channelCount = buffer.readUInt16LE(pos + 10);
      sampleRate = buffer.readUInt32LE(pos + 12);
      bits = buffer.readUInt16LE(pos + 22);
    } else if (id === 'data') {
      data = buffer.subarray(pos + 8, Math.min(buffer.length, pos + 8 + size));
    }
    pos += 8 + size + (size % 2);
  }
  if (!data || !channelCount) throw new Error(`${path}: WAV has no audio data`);
  if (format !== 3 || bits !== 32) throw new Error(`${path}: expected a 32-bit float WAV (format ${format}, ${bits}-bit)`);
  const frames = Math.floor(data.length / (4 * channelCount));
  const channels: Float32Array[] = [];
  for (let c = 0; c < channelCount; c++) {
    const channel = new Float32Array(frames);
    for (let i = 0; i < frames; i++) channel[i] = data.readFloatLE((i * channelCount + c) * 4);
    channels.push(channel);
  }
  return { sampleRate, channels };
}

/** Resolve a param map key ("3" or a title like "brightness") to the plugin's parameter id. */
function resolveParamId(key: string, plugin: string, inspected: Map<string, HostInspectResult>, className?: string): { id: number; title: string } {
  if (/^\d+$/.test(key)) return { id: Number(key), title: `#${key}` };
  let info = inspected.get(plugin);
  if (!info) {
    info = hostInspect(plugin, className ? { class: className } : {});
    inspected.set(plugin, info);
  }
  const needle = key.toLowerCase().replace(/[_\s-]+/g, ' ').trim();
  const match = info.parameters.find((p) => {
    const titles = [p.title, p.shortTitle].filter(Boolean).map((t) => t.toLowerCase().replace(/[_\s-]+/g, ' ').trim());
    return titles.includes(needle);
  });
  if (!match) {
    throw new Error(
      `Unknown parameter "${key}" for VST3 plugin "${plugin}". Available: ${info.parameters
        .map((p) => `[${p.id}] ${p.title}`)
        .join(', ')}`,
    );
  }
  return { id: match.id, title: match.title };
}

function secondsForEvent(event: NoteEvent, spb: number): { start: number; duration: number } {
  const start = event.time !== undefined ? event.time : (event.at ?? 0) * spb;
  const duration = event.durationSec !== undefined ? event.durationSec : (event.duration ?? 1) * spb;
  return { start: Math.max(0, start), duration: Math.max(0.01, duration) };
}

// ---------------------------------------------------------------------------
// Mixed rendering: built-in tracks (TS engine) + VST3 tracks (instrum-host)
// ---------------------------------------------------------------------------

export interface Vst3MixOptions {
  sampleRate?: number;
  bitDepth?: number;
  normalize?: boolean;
  masterGain?: number;
  tail?: number;
  seed?: string;
  bpm?: number;
  noDither?: boolean;
  paths?: string[];
}

export interface Vst3MixOutcome {
  audio: RenderedAudio;
  outPath: string;
  bytes: number;
  summary: { title: string; instruments: string[]; tracks: number; events: number };
  renderMs: number;
}

/**
 * Render a composition that contains one or more VST3 tracks (`track.vst3`).
 * Built-in tracks are rendered by the TypeScript engine; each VST3 track is
 * rendered offline through instrum-host and mixed in with its gain/pan. The
 * composition's environment is then applied to the complete mix (appending its
 * tail), and the result is trimmed, optionally normalized and encoded like
 * `instrum render` does for ordinary scores.
 */
export function renderCompositionWithVst3(input: CompositionInput, outPath: string, opts: Vst3MixOptions = {}): Vst3MixOutcome {
  const started = performance.now();
  const comp = normalizeComposition(input);
  const sr = Math.round(opts.sampleRate ?? 48000);
  if (!Number.isFinite(sr) || sr < 8000 || sr > 192000) throw new Error(`sampleRate must be between 8000 and 192000 Hz (got ${opts.sampleRate})`);
  const bitDepth = (opts.bitDepth ?? 16) as 16 | 24 | 32;
  const masterGain = opts.masterGain ?? 1;
  if (!Number.isFinite(masterGain) || masterGain < 0) throw new Error('masterGain must be a finite number >= 0');
  const spb = 60 / (opts.bpm ?? comp.bpm ?? 120);

  const builtinTracks = comp.tracks.filter((t) => t.vst3 === undefined);
  const vstTracks = comp.tracks.filter((t) => t.vst3 !== undefined);
  const instruments: string[] = [];
  let events = 0;
  for (const track of builtinTracks) {
    if (track.instrument && !instruments.includes(track.instrument)) instruments.push(track.instrument);
    events += track.events.length;
  }
  for (const track of vstTracks) {
    const target = vst3TargetOf(track)!;
    const label = `vst3:${target.plugin}`;
    if (!instruments.includes(label)) instruments.push(label);
    events += track.events.length;
  }

  const seedValue = opts.seed !== undefined && opts.seed !== '' && Number.isFinite(Number(opts.seed)) ? Number(opts.seed) : opts.seed;

  // 1. Built-in part, rendered dry: the composition's environment is applied to the
  //    complete mix below so it also colours the VST3 stems.
  let baseL: Float32Array = new Float32Array(0);
  let baseR: Float32Array = new Float32Array(0);
  if (builtinTracks.length > 0) {
    const sub: Composition = { ...comp, tracks: builtinTracks };
    const rendered = renderComposition(sub, {
      sampleRate: sr,
      normalize: false,
      masterGain,
      environment: null,
      ...(opts.tail !== undefined ? { tail: opts.tail } : {}),
      ...(seedValue !== undefined ? { seed: seedValue } : {}),
    });
    baseL = rendered.left;
    baseR = rendered.right;
  }

  // 2. Length of the mix.
  let lastVstEnd = 0;
  for (const track of vstTracks) {
    for (const ev of track.events) {
      const { start, duration } = secondsForEvent(ev, spb);
      lastVstEnd = Math.max(lastVstEnd, start + duration);
    }
  }
  // VST3 tracks may ring out past the built-in part (and vice versa); leave room for
  // both and trim trailing silence afterwards.
  const vstWindow = Math.ceil((lastVstEnd + (opts.tail ?? 0.25) + 3.0) * sr);
  const totalFrames = Math.max(builtinTracks.length > 0 ? baseL.length : 0, vstTracks.length > 0 ? vstWindow : 0);
  const mixL = new Float32Array(totalFrames);
  const mixR = new Float32Array(totalFrames);
  mixL.set(baseL.subarray(0, Math.min(baseL.length, totalFrames)));
  mixR.set(baseR.subarray(0, Math.min(baseR.length, totalFrames)));

  // 3. VST3 stems.
  const tmp = mkdtempSync(join(tmpdir(), 'instrum-vst3-'));
  const inspected = new Map<string, HostInspectResult>();
  try {
    let stemIndex = 0;
    for (const track of vstTracks) {
      const target = vst3TargetOf(track)!;
      const label = track.name ?? target.plugin;
      const notes = track.events.map((ev) => {
        const { start, duration } = secondsForEvent(ev, spb);
        const velocity = ev.velocity ?? 0.8;
        return { time: start, duration, note: noteToMidi(ev.note), velocity, channel: 0 };
      });
      const eventsFile = join(tmp, `track-${stemIndex}.json`);
      const wavFile = join(tmp, `track-${stemIndex}.wav`);
      writeFileSync(eventsFile, JSON.stringify({ notes }));

      const args = [target.plugin, '--events', eventsFile, '--out', wavFile, '--sample-rate', String(sr), '--seconds', String(totalFrames / sr)];
      if (target.class) args.push('--class', target.class);
      if (target.state) {
        const statePath = resolve(target.state);
        if (!existsSync(statePath)) throw new Error(`Track "${label}": state file not found: ${statePath}`);
        args.push('--state', statePath);
      }
      for (const path of opts.paths ?? []) args.push('--path', path);
      for (const [key, value] of Object.entries(target.params ?? {})) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          throw new Error(`Track "${label}": parameter "${key}" must be a finite number (normalized 0..1)`);
        }
        const { id, title } = resolveParamId(key, target.plugin, inspected, target.class);
        if (value < 0 || value > 1) {
          throw new Error(`Track "${label}": parameter "${title}" must be normalized 0..1 (got ${value})`);
        }
        args.push('--param', `${id}=${value}`);
      }
      const result = hostRender(args);
      if (!result.finite) throw new Error(`Track "${label}": VST3 plugin "${target.plugin}" produced non-finite samples`);
      const wav = readFloatWav(wavFile);
      if (wav.sampleRate !== sr) throw new Error(`Track "${label}": VST3 plugin rendered at ${wav.sampleRate} Hz instead of ${sr} Hz`);
      const stemL = wav.channels[0]!;
      const stemR = wav.channels[1] ?? stemL;

      const gain = track.gain ?? 1;
      if (typeof gain !== 'number' || !Number.isFinite(gain)) throw new Error(`Track "${label}": gain must be a finite number`);
      const pan = Math.max(-1, Math.min(1, track.pan ?? 0));
      const gl = masterGain * gain * (pan > 0 ? 1 - pan : 1);
      const gr = masterGain * gain * (pan < 0 ? 1 + pan : 1);
      const frames = Math.min(totalFrames, stemL.length);
      for (let i = 0; i < frames; i++) {
        mixL[i]! += stemL[i]! * gl;
        mixR[i]! += (stemR[i] ?? stemL[i]!) * gr;
      }
      stemIndex++;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 4. Environment on the whole mix (built-in + VST3 stems), appending its tail.
  let finalL: Float32Array = mixL;
  let finalR: Float32Array = mixR;
  const envRef = comp.environment;
  const envId = typeof envRef === 'string' ? envRef : envRef?.id;
  if (envRef !== undefined && envRef !== null && envId !== 'dry' && envId !== 'none') {
    const wet = applyEnvironment({ left: mixL, right: mixR }, envRef, {
      sampleRate: sr,
      ...(seedValue !== undefined ? { seed: seedValue } : {}),
    });
    finalL = wet.left;
    finalR = wet.right;
  }
  const framesAfterEnv = finalL.length;

  // 5. Trim trailing near-silence (-80 dB relative to peak) with a short pad, like renderComposition.
  let peak = 0;
  for (let i = 0; i < framesAfterEnv; i++) {
    const a = Math.abs(finalL[i]!);
    const b = Math.abs(finalR[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (!(peak > 0)) throw new Error('The rendered mix is silent');
  let keep = framesAfterEnv;
  {
    const threshold = peak * 1e-4;
    let last = framesAfterEnv - 1;
    while (last > 0 && Math.abs(finalL[last]!) <= threshold && Math.abs(finalR[last]!) <= threshold) last--;
    keep = Math.min(framesAfterEnv, Math.max(1, last + 1 + Math.floor(0.06 * sr)));
  }
  const left = finalL.slice(0, keep);
  const right = finalR.slice(0, keep);
  // Short safety fade so the file never ends on a click.
  const fade = Math.min(Math.floor(0.008 * sr), Math.floor(keep / 2));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    left[keep - 1 - i]! *= g;
    right[keep - 1 - i]! *= g;
  }

  // 6. Optional peak normalization.
  peak = 0;
  for (let i = 0; i < keep; i++) {
    const a = Math.abs(left[i]!);
    const b = Math.abs(right[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (opts.normalize !== false && peak > 1e-9) {
    const scale = 0.891 / peak;
    for (let i = 0; i < keep; i++) {
      left[i]! *= scale;
      right[i]! *= scale;
    }
    peak = 0.891;
  }

  const audio: RenderedAudio = { left, right, sampleRate: sr, channels: 2, duration: keep / sr, peak };
  const wavOptions: WavEncodeOptions = { bitDepth, dither: opts.noDither ? false : true };
  const wav = encodeWav(audio, wavOptions);
  let bytes = wav.byteLength;
  if (outPath === '-') {
    process.stdout.write(wav);
  } else {
    const target = resolve(process.cwd(), outPath);
    writeFileSync(target, wav);
    bytes = statSync(target).size;
  }

  return {
    audio,
    outPath,
    bytes,
    summary: { title: comp.title ?? 'Untitled', instruments, tracks: comp.tracks.length, events },
    renderMs: performance.now() - started,
  };
}
