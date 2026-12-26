import { curve, shift, processChain } from './controls';
import { assignStrings } from '../performance';
import { applyStereoFade } from '../dsp/effects';
import { clamp, panGains } from '../dsp/math';
import { createRng } from '../dsp/rng';
import { getEnvironment } from './environment-registry';
import { getInstrument } from '../instruments/registry';
import { resolveParams } from '../params';
import { noteToMidi } from '../notes';
import type {
  Composition,
  CompositionInput,
  EnvironmentContext,
  EnvironmentDefinition,
  EnvironmentRef,
  InstrumentDefinition,
  MixOptions,
  NoteEvent,
  ParamOverrides,
  RenderedAudio,
  RenderOptions,
  ResolvedParams,
  Rng,
  StereoBuffer,
  Track,
  VoiceContext,
} from '../types';

const DEFAULT_SAMPLE_RATE = 48000;
const DEFAULT_TAIL = 1.5;

function isComposition(input: CompositionInput): input is Composition {
  return !!input && typeof input === 'object' && Array.isArray((input as Composition).tracks);
}

/** Convert a single-instrument Score or full Composition into a Composition. */
export function normalizeComposition(input: CompositionInput): Composition {
  if (!input || typeof input !== 'object') {
    throw new Error('Composition input must be an object (a Composition with `tracks` or a Score with `instrument` + `events`)');
  }
  if (isComposition(input)) {
    if (input.tracks.length === 0) throw new Error('Composition has no tracks');
    for (let i = 0; i < input.tracks.length; i++) {
      const t = input.tracks[i]!;
      if (!t || (typeof t.instrument !== 'string' && t.vst3 === undefined)) {
        throw new Error(`Track ${i} is missing an "instrument" id (or a "vst3" plugin reference)`);
      }
      if (!Array.isArray(t.events)) throw new Error(`Track ${i} (${t.instrument ?? 'vst3'}) needs an "events" array`);
    }
    return input;
  }
  const score = input as { instrument?: unknown; events?: unknown };
  if (typeof score.instrument !== 'string' || !Array.isArray(score.events)) {
    throw new Error(
      'Unrecognized composition. Provide { tracks: [...] } or a single-instrument score { instrument, events: [...] }',
    );
  }
  const s = input as Exclude<CompositionInput, Composition>;
  return {
    title: s.title,
    bpm: s.bpm,
    a4: s.a4,
    environment: s.environment,
    tracks: [
      {
        instrument: s.instrument,
        effects: s.effects,
        params: s.params,
        articulation: s.articulation,
        gain: s.gain,
        pan: s.pan,
        events: s.events,
      },
    ],
  };
}

interface ResolvedEnv {
  def: EnvironmentDefinition;
  params: ResolvedParams;
}

function resolveEnvRef(
  comp: Composition,
  options: RenderOptions,
): ResolvedEnv | undefined {
  const ref: EnvironmentRef | null | undefined =
    options.environment === undefined ? comp.environment : options.environment;
  if (ref === null || ref === undefined) return undefined;
  const id = typeof ref === 'string' ? ref : ref?.id;
  if (typeof id !== 'string' || !id) {
    throw new Error('Invalid environment reference. Use a string id like "hall" or { id, params }.');
  }
  if (id === 'none' || id === 'dry') return undefined;
  const def = getEnvironment(id);
  let params: ResolvedParams;
  try {
    params = resolveParams(def.params, typeof ref === 'string' ? undefined : ref.params);
  } catch (err) {
    throw new Error(`Environment "${id}": ${(err as Error).message}`, { cause: err });
  }
  return { def, params };
}

interface PreparedEvent {
  expression: VoiceContext["expression"];
  gesture?: VoiceContext['gesture'];
  pedalDown?: boolean;
  explicitFret?: boolean;
  previousNote?: VoiceContext['previousNote'];
  dampAt?: number;
  index: number;
  note: number;
  startSec: number;
  gate: number;
  tail: number;
  voiceSamples: number;
  velocity: number;
  articulation: string;
  params: ResolvedParams;
  pan: number;
  gain: number;
  bend: number;
  detune: number;
}

interface PreparedTrack {
  trackIndex: number;
  def: InstrumentDefinition;
  events: PreparedEvent[];
}

function prepareTrack(
  track: Track,
  trackIndex: number,
  spb: number,
  sampleRate: number,
): { prepared: PreparedTrack; musicEnd: number } {
  if (track.vst3 !== undefined) {
    const plugin = typeof track.vst3 === 'string' ? track.vst3 : track.vst3.plugin;
    throw new Error(
      `Track ${trackIndex} uses the VST3 plugin "${plugin}". VST3 tracks are rendered by the CLI ("instrum render song.json -o song.wav"), which loads the plugin through instrum-host; remove "vst3" or use a built-in instrument id here.`,
    );
  }
  if (typeof track.instrument !== 'string') throw new Error(`Track ${trackIndex} is missing an "instrument" id`);
  const def = getInstrument(track.instrument);
  const articulationIds = new Set(def.articulations.map((a) => a.id));
  const defaultArticulation =
    def.defaultArticulation ?? def.articulations[0]?.id ?? 'natural';
  const tail = def.tail ?? DEFAULT_TAIL;

  let trackParams: ResolvedParams;
  try {
    trackParams = resolveParams(def.params, track.params);
  } catch (err) {
    throw new Error(`Track ${trackIndex} (${def.id}): ${(err as Error).message}`, { cause: err });
  }

  const events: PreparedEvent[] = [];
  let musicEnd = 0;

  for (let eventIndex = 0; eventIndex < track.events.length; eventIndex++) {
    const ev: NoteEvent = track.events[eventIndex]!;
    const where = `Track ${trackIndex} (${def.id}) event ${eventIndex}`;
    try {
      if (!ev || typeof ev !== 'object') throw new Error('event must be an object');
      const note = noteToMidi(ev.note);
      if (!Number.isFinite(note) || note < -24 || note > 180) {
        throw new Error(`note ${String(ev.note)} is out of range (MIDI -24..180)`);
      }

      const startSec = ev.time !== undefined ? ev.time : (ev.at ?? 0) * spb;
      if (!Number.isFinite(startSec)) throw new Error('start time must be a finite number');
      if (startSec < 0) throw new Error(`start time cannot be negative (got ${startSec})`);

      const rawGate = ev.durationSec !== undefined ? ev.durationSec : (ev.duration ?? 1) * spb;
      if (!Number.isFinite(rawGate)) throw new Error('duration must be a finite number');
      if (rawGate < 0) throw new Error(`duration cannot be negative (got ${rawGate})`);
      const gate = Math.max(0.01, rawGate);

      const rawVelocity = ev.velocity ?? 0.8;
      if (!Number.isFinite(rawVelocity)) throw new Error('velocity must be a finite number');
      const velocity = clamp(rawVelocity > 1 ? rawVelocity / 127 : rawVelocity, 0, 1);

      const articulation = ev.articulation ?? track.articulation ?? defaultArticulation;
      if (!articulationIds.has(articulation)) {
        throw new Error(
          `unknown articulation "${articulation}". Available: ${[...articulationIds].join(', ')}`,
        );
      }

      const params = resolveParams(def.params, trackParams, ev.params);

      const bend = ev.bend ?? 0;
      const detune = ev.detune ?? 0;
      const gain = ev.gain ?? 1;
      if (![bend, detune, gain].every((v) => typeof v === 'number' && Number.isFinite(v))) {
        throw new Error('bend, detune and gain must be finite numbers');
      }
      const pan = clamp(ev.pan ?? track.pan ?? 0, -1, 1);

      const voiceSamples = Math.max(1, Math.ceil((gate + tail) * sampleRate));
      const end = startSec + voiceSamples / sampleRate;
      if (end > musicEnd) musicEnd = end;

      events.push({
        index: eventIndex,
        expression: ev,
        explicitFret: ev.params?.fret !== undefined || track.params?.fret !== undefined,
        note,
        startSec,
        gate,
        tail,
        voiceSamples,
        velocity,
        articulation,
        params,
        pan,
        gain,
        bend,
        detune,
      });
    } catch (err) {
      throw new Error(`${where}: ${(err as Error).message}`, { cause: err });
    }
  }

  // Group by physical resource, independent of input order. Simultaneous
  // chord members must never be treated as legato transitions.
  const history = new Map<number, PreparedEvent>();
  events.sort((a, b) => a.startSec - b.startSec);
  if (def.id === 'guitar-acoustic' || def.id === 'guitar-nylon') assignStrings(events);
  let pedalUntil = -Infinity;
  for (const event of events) {
    if (!event.velocity || !event.gain) continue;
    if (def.id === 'piano-grand' && event.articulation === 'pedal') {
      event.pedalDown = event.startSec > pedalUntil + .001;
      pedalUntil = Math.max(pedalUntil, event.startSec + event.gate);
    }
    event.gesture = {};
    const string = def.family === 'plucked' && Number(event.params.string) > 0;
    const keyed = ['keys', 'percussion', 'plucked', 'experimental', 'electronic'].includes(def.family);
    const lane = string ? Number(event.params.string) : keyed ? event.note : 0;
    const previous = history.get(lane);
    if (previous && event.startSec > previous.startSec) {
      const { note, velocity, articulation, params } = previous;
      const elapsed = event.startSec - previous.startSec;
      event.previousNote = { gesture: previous.gesture, note, velocity, articulation, params, gap: elapsed - previous.gate };
      if (string) previous.dampAt = elapsed;
    }
    history.set(lane, event);
  }
  return { prepared: { trackIndex, def, events }, musicEnd };
}

function makeParamReaders(params: ResolvedParams): Pick<VoiceContext, 'p' | 's' | 'b'> {
  return {
    p(key: string, fallback = 0): number {
      const v = params[key];
      return typeof v === 'number' ? v : fallback;
    },
    s(key: string, fallback = ''): string {
      const v = params[key];
      return typeof v === 'string' ? v : fallback;
    },
    b(key: string, fallback = false): boolean {
      const v = params[key];
      return typeof v === 'boolean' ? v : fallback;
    },
  };
}

function createVoiceContext(args: {
  sampleRate: number;
  event: PreparedEvent;
  articulation: string;
  def: InstrumentDefinition;
  a4: number;
  rng: Rng;
}): { ctx: VoiceContext; out: StereoBuffer } {
  const { sampleRate, event, def, a4, rng } = args;
  const samples = event.voiceSamples;
  const out: StereoBuffer = {
    left: new Float32Array(samples),
    right: new Float32Array(samples),
  };
  const work = new Float32Array(samples);
  const frequency = a4 * Math.pow(2, (event.note + event.bend + event.detune / 100 - 69) / 12);
  const readers = makeParamReaders(event.params);
  const ctx: VoiceContext = {
    sampleRate,
    gesture: event.gesture,
    expression: event.expression,
    pedalDown: event.pedalDown,
    previousNote: event.previousNote,
    note: event.note,
    frequency,
    a4,
    velocity: event.velocity,
    gate: event.gate,
    duration: samples / sampleRate,
    samples,
    articulation: event.articulation,
    params: event.params,
    rng,
    out,
    work,
    ...readers,
    mix(layer: ArrayLike<number>, opts?: MixOptions): void {
      const gain = opts?.gain ?? 1;
      const offset = Math.max(0, Math.floor(opts?.offset ?? 0));
      const layerLen = Math.min(layer.length, opts?.length ?? layer.length);
      const outLen = samples;
      const pan = clamp(opts?.pan ?? 0, -1, 1);
      let gl = 1;
      let gr = 1;
      if (pan !== 0) {
        [gl, gr] = panGains(pan);
      }
      const end = Math.min(outLen, offset + layerLen);
      const left = out.left;
      const right = out.right;
      for (let i = offset; i < end; i++) {
        const v = layer[i - offset]! * gain;
        left[i]! += v * gl;
        right[i]! += v * gr;
      }
    },
  };
  return { ctx, out };
}

/**
 * Render a composition (or single-instrument score) to stereo float audio.
 *
 * The render is deterministic: same input + options → identical samples.
 */
export function renderComposition(
  input: CompositionInput,
  options: RenderOptions = {},
): RenderedAudio {
  const comp = normalizeComposition(input);

  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error(`sampleRate must be between 8000 and 192000 Hz (got ${sampleRate})`);
  }
  const sr = Math.round(sampleRate);

  const bpm = comp.bpm ?? 120;
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error(`bpm must be a positive number (got ${comp.bpm})`);
  const a4 = comp.a4 ?? 440;
  if (!Number.isFinite(a4) || a4 <= 0) throw new Error(`a4 must be a positive frequency (got ${comp.a4})`);
  const spb = 60 / bpm;

  const masterGain = options.masterGain ?? 1;
  if (!Number.isFinite(masterGain) || masterGain < 0) throw new Error('masterGain must be a finite number >= 0');
  const tailExtra = options.tail ?? 0.25;
  if (!Number.isFinite(tailExtra) || tailExtra < 0) throw new Error('tail must be a finite number >= 0');
  const seed = options.seed ?? 1;
  const maxDuration = options.maxDuration ?? 900;
  if (!Number.isFinite(maxDuration) || maxDuration <= 0) throw new Error('maxDuration must be > 0');

  // Resolve environment first: its tail contributes to the bus length.
  const env = resolveEnvRef(comp, options);
  const envTail = env?.def.tail ?? 0;

  // Prepare all tracks/events and find the end of the musical content.
  const preparedTracks: PreparedTrack[] = [];
  let musicEnd = 0;
  for (let ti = 0; ti < comp.tracks.length; ti++) {
    const { prepared, musicEnd: end } = prepareTrack(comp.tracks[ti]!, ti, spb, sr);
    preparedTracks.push(prepared);
    if (end > musicEnd) musicEnd = end;
  }
  if (comp.duration !== undefined) {
    if (!Number.isFinite(comp.duration) || comp.duration < 0) {
      throw new Error('composition duration must be a finite number of beats >= 0');
    }
    musicEnd = Math.max(musicEnd, comp.duration * spb);
  }

  const totalSeconds = musicEnd + tailExtra + envTail;
  if (totalSeconds > maxDuration) {
    throw new Error(
      `Rendered duration ${totalSeconds.toFixed(1)}s exceeds maxDuration ${maxDuration}s (raise options.maxDuration or shorten the piece)`,
    );
  }
  const masterSamples = Math.max(1, Math.ceil(totalSeconds * sr));
  const bufferL = new Float32Array(masterSamples);
  const bufferR = new Float32Array(masterSamples);

  // Render every note.
  for (const pt of preparedTracks) {
    const { def } = pt;
    const track = comp.tracks[pt.trackIndex]!;
    const trackGain = track.gain ?? 1;
    if (typeof trackGain !== 'number' || !Number.isFinite(trackGain)) {
      throw new Error(`Track ${pt.trackIndex} (${def.id}): gain must be a finite number`);
    }

    const isolated = def.resonate || def.processOutput || track.effects !== undefined;
    const trackL = isolated ? new Float32Array(masterSamples) : bufferL;
    const trackR = isolated ? new Float32Array(masterSamples) : bufferR;
    for (const event of pt.events) {
      const rng = createRng(`${seed}:${pt.trackIndex}:${event.index}:${event.note}:${event.articulation}`);
      const { ctx, out } = createVoiceContext({ sampleRate: sr, event, articulation: event.articulation, def, a4, rng });
      try {
        const { automation, harmonics, frets } = event.expression!;
        if (!def.expressiveString && (harmonics || frets || automation?.params))
          throw new Error('Use electric-string for harmonics, frets and parameter curves');
        def.render(ctx);
        if (automation) {
          const gainAt = automation.gain && curve(automation.gain, 0, 16);
          const toneAt = automation.tone && curve(automation.tone, 0, 1);
          const pitchAt = automation.pitch && !def.expressiveString && curve(automation.pitch,-24,24);
          if (pitchAt) shift([out.left,out.right],sr,pitchAt);
          for (const data of [out.left,out.right]) {
            let low = 0;
            if (toneAt || gainAt) for (let i=0;i<data.length;i++) {
              if (toneAt) {
                const hz = 100 * 200 ** toneAt(i/sr);
                low += (data[i]-low)*(1-Math.exp(-2*Math.PI*hz/sr));
                data[i] = low;
              }
              if (gainAt) data[i] *= gainAt(i/sr);
            }
          }
        }
      } catch (err) {
        throw new Error(
          `Instrument "${def.id}" failed on event ${event.index} (note ${event.note}, articulation "${event.articulation}"): ${(err as Error).message}`,
          { cause: err },
        );
      }

      const gain = trackGain * event.gain * (def.gain ?? 1);
      const pan = event.pan;
      // Stereo balance: attenuate the far channel, no boost.
      const gl = gain * (pan > 0 ? 1 - pan : 1);
      const gr = gain * (pan < 0 ? 1 + pan : 1);
      const start = Math.round(event.startSec * sr);
      const end = Math.min(event.voiceSamples, masterSamples - start);
      const left = out.left;
      const right = out.right;
      // A new contact stops the previous string over a short interval.
      const stop = event.dampAt === undefined ? end : Math.round(sr * event.dampAt);
      const fade = Math.max(1, Math.round(sr * .009));
      let nonFinite = false;
      for (let i = 0; i < end; i++) {
        const l = left[i]!;
        const r = right[i]!;
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          nonFinite = true;
          continue;
        }
        const damping = i < stop ? 1 : Math.max(0, 1 - (i - stop) / fade);
        trackL[start + i]! += l * gl * damping;
        trackR[start + i]! += r * gr * damping;
      }
      if (nonFinite) {
        throw new Error(
          `Instrument "${def.id}" produced non-finite samples on event ${event.index} (note ${event.note}, articulation "${event.articulation}")`,
        );
      }
    }
    if (isolated) {
      const bus = { left: trackL, right: trackR };
      def.resonate?.(bus, sr, a4, pt.events);
      def.processOutput?.(bus, sr, pt.events, trackGain * (def.gain ?? 1), createRng(`${seed}:${pt.trackIndex}:output`));
      if (track.effects !== undefined) processChain(bus, sr, track.effects);
      for (let i = 0; i < masterSamples; i++) {
        if (!Number.isFinite(trackL[i]) || !Number.isFinite(trackR[i])) {
          throw new Error('Non-finite resonance from ' + def.id);
        }
        bufferL[i] += trackL[i];
        bufferR[i] += trackR[i];
      }
    }
  }

  // Environment post-processing on the full stereo mix (including its tail).
  if (env) {
    const envRng = createRng(`${seed}:env:${env.def.id}`);
    const readers = makeParamReaders(env.params);
    const envCtx: EnvironmentContext = {
      sampleRate: sr,
      params: env.params,
      rng: envRng,
      ...readers,
    };
    try {
      env.def.process({ left: bufferL, right: bufferR }, envCtx);
    } catch (err) {
      throw new Error(`Environment "${env.def.id}" failed: ${(err as Error).message}`, { cause: err });
    }
    for (let i = 0; i < masterSamples; i++) {
      if (!Number.isFinite(bufferL[i]!) || !Number.isFinite(bufferR[i]!)) {
        throw new Error(`Environment "${env.def.id}" produced non-finite samples`);
      }
    }
  }

  // Master gain.
  if (masterGain !== 1) {
    for (let i = 0; i < masterSamples; i++) {
      bufferL[i]! *= masterGain;
      bufferR[i]! *= masterGain;
    }
  }

  // Trim trailing near-silence (-80 dB relative to peak) to keep files tight.
  let peak = 0;
  for (let i = 0; i < masterSamples; i++) {
    const a = Math.abs(bufferL[i]!);
    const b = Math.abs(bufferR[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  let keepSamples = masterSamples;
  if (peak > 1e-7) {
    const threshold = peak * 1e-4;
    let last = masterSamples - 1;
    while (last > 0 && Math.abs(bufferL[last]!) <= threshold && Math.abs(bufferR[last]!) <= threshold) {
      last--;
    }
    keepSamples = Math.min(masterSamples, Math.max(1, last + 1 + Math.floor(0.06 * sr)));
  }
  // Do not reassign the buffers filled above; slice into fresh bindings so the
  // final length is unambiguous.
  const outL = keepSamples < masterSamples ? bufferL.slice(0, keepSamples) : bufferL;
  const outR = keepSamples < masterSamples ? bufferR.slice(0, keepSamples) : bufferR;

  // Safety fade-out so the file never ends on a click.
  applyStereoFade(outL, outR, sr, 0, 0.008);

  // Optional peak normalization.
  const normalize = options.normalize ?? true;
  const normalizeTarget = options.normalizeTarget ?? 0.891;
  if (!Number.isFinite(normalizeTarget) || normalizeTarget <= 0 || normalizeTarget > 4) {
    throw new Error('normalizeTarget must be a finite number in (0, 4]');
  }
  peak = 0;
  for (let i = 0; i < outL.length; i++) {
    const a = Math.abs(outL[i]!);
    const b = Math.abs(outR[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  if (normalize && peak > 1e-9) {
    const scale = normalizeTarget / peak;
    for (let i = 0; i < outL.length; i++) {
      outL[i]! *= scale;
      outR[i]! *= scale;
    }
    peak = normalizeTarget;
  }

  // `duration` and `peak` are derived from the final buffers on access. This
  // keeps them consistent with the actual samples at all times.
  return {
    left: outL,
    right: outR,
    sampleRate: sr,
    channels: 2,
    get duration(): number {
      return this.left.length / this.sampleRate;
    },
    get peak(): number {
      let p = 0;
      const l = this.left;
      const r = this.right;
      for (let i = 0; i < l.length; i++) {
        const a = l[i]! < 0 ? -l[i]! : l[i]!;
        const b = r[i]! < 0 ? -r[i]! : r[i]!;
        if (a > p) p = a;
        if (b > p) p = b;
      }
      return p;
    },
  };
}

/**
 * Apply an environment (reverb / space / coloration) to an existing stereo mix.
 *
 * Mirrors the environment stage of `renderComposition`: the space's parameters are
 * resolved (`"hall"`, `{ id: "hall", params: { mix: 0.4 } }`), its tail is appended,
 * and it processes the whole buffer in place. `undefined`/`null`/`"dry"`/`"none"`
 * returns a copy of the input unchanged. Useful for mixing stems that were
 * rendered elsewhere (e.g. VST3 plugins in the CLI) with one shared space.
 */
export function applyEnvironment(
  audio: StereoBuffer,
  environment: EnvironmentRef | null | undefined,
  options: { sampleRate?: number; seed?: number | string } = {},
): { left: Float32Array; right: Float32Array; sampleRate: number; tailSeconds: number } {
  const sr = Math.round(options.sampleRate ?? DEFAULT_SAMPLE_RATE);
  if (!Number.isFinite(sr) || sr < 8000 || sr > 192000) {
    throw new Error(`sampleRate must be between 8000 and 192000 Hz (got ${options.sampleRate})`);
  }
  const frames = Math.max(audio.left.length, audio.right.length);
  if (environment === null || environment === undefined) {
    return { left: audio.left.slice(), right: audio.right.slice(), sampleRate: sr, tailSeconds: 0 };
  }
  const id = typeof environment === 'string' ? environment : environment?.id;
  if (typeof id !== 'string' || !id) {
    throw new Error('Invalid environment reference. Use a string id like "hall" or { id, params }.');
  }
  if (id === 'none' || id === 'dry') {
    return { left: audio.left.slice(), right: audio.right.slice(), sampleRate: sr, tailSeconds: 0 };
  }
  const def = getEnvironment(id);
  let params: ResolvedParams;
  try {
    params = resolveParams(def.params, typeof environment === 'string' ? undefined : environment.params);
  } catch (err) {
    throw new Error(`Environment "${id}": ${(err as Error).message}`, { cause: err });
  }
  const tailFrames = Math.max(0, Math.ceil(def.tail * sr));
  const total = frames + tailFrames;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  left.set(audio.left.subarray(0, Math.min(audio.left.length, total)));
  right.set(audio.right.subarray(0, Math.min(audio.right.length, total)));
  const readers: Parameters<typeof makeParamReaders>[0] = params;
  const envCtx: EnvironmentContext = {
    sampleRate: sr,
    params,
    rng: createRng(`${options.seed ?? 1}:env:${def.id}`),
    ...makeParamReaders(readers),
  };
  try {
    def.process({ left, right }, envCtx);
  } catch (err) {
    throw new Error(`Environment "${def.id}" failed: ${(err as Error).message}`, { cause: err });
  }
  for (let i = 0; i < total; i++) {
    if (!Number.isFinite(left[i]!) || !Number.isFinite(right[i]!)) {
      throw new Error(`Environment "${def.id}" produced non-finite samples`);
    }
  }
  return { left, right, sampleRate: sr, tailSeconds: def.tail };
}

/** Convenience alias for rendering a single-instrument score. */
export function renderScore(score: CompositionInput, options: RenderOptions = {}): RenderedAudio {
  return renderComposition(score, options);
}

/** Request for {@link renderNote}: one standalone note, rendered to its own stereo buffer. */
export interface NoteRenderRequest {
  instrument: string;
  /** MIDI note number or note name, e.g. `60` or `"C4"`. */
  note: number | string;
  /** Held duration (gate) in seconds. Clamped to at least 0.01 s, like score events. */
  gate: number;
  /** 0..1 (values above 1 are treated as MIDI 0..127). Default 0.8. */
  velocity?: number;
  articulation?: string;
  params?: ParamOverrides;
  /** Stereo position -1..1. */
  pan?: number;
  /** Linear gain multiplier (default 1). */
  gain?: number;
  /** Pitch offset in semitones (default 0). */
  bend?: number;
  /** Fine pitch offset in cents (default 0). */
  detune?: number;
  /** Reference pitch A4 in Hz (default 440). */
  a4?: number;
  /** Sample rate in Hz (default 48000). */
  sampleRate?: number;
  /** Deterministic seed (default 1). */
  seed?: number | string;
  /**
   * Override the instrument's ring-out tail in seconds. With `tail: 0` the
   * buffer is exactly `gate` seconds of held sound (no release, no trimming),
   * which is sample-identical to the beginning of a longer render and lets a
   * streaming host grow a held note without paying for the ring-out.
   */
  tail?: number;
}

/**
 * Render one standalone note of a registered instrument without composing a
 * score: no normalization, environment, shared resonators or effects.
 *
 * The voice is rendered with the given held duration (`gate`), then trimmed of
 * trailing near-silence. Identical requests produce identical samples, so a
 * note can be re-rendered with a different gate and the samples before the
 * shorter gate stay valid (the release only starts at the gate). This is what
 * the VST3 wrapper and live previews use to stream notes.
 */
export function renderNote(request: NoteRenderRequest): RenderedAudio {
  if (!request || typeof request !== 'object') throw new Error('renderNote expects a request object');
  const sr = Math.round(request.sampleRate ?? DEFAULT_SAMPLE_RATE);
  if (!Number.isFinite(sr) || sr < 8000 || sr > 192000) {
    throw new Error(`sampleRate must be between 8000 and 192000 Hz (got ${request.sampleRate})`);
  }
  if (typeof request.gate !== 'number' || !Number.isFinite(request.gate)) {
    throw new Error('gate must be a finite number of seconds');
  }
  const a4 = request.a4 ?? 440;
  if (!Number.isFinite(a4) || a4 <= 0) throw new Error(`a4 must be a positive frequency (got ${request.a4})`);

  const track: Track = {
    instrument: request.instrument,
    ...(request.articulation !== undefined ? { articulation: request.articulation } : {}),
    ...(request.params !== undefined ? { params: request.params } : {}),
    events: [
      {
        note: request.note,
        time: 0,
        durationSec: request.gate,
        ...(request.velocity !== undefined ? { velocity: request.velocity } : {}),
        ...(request.pan !== undefined ? { pan: request.pan } : {}),
        ...(request.gain !== undefined ? { gain: request.gain } : {}),
        ...(request.bend !== undefined ? { bend: request.bend } : {}),
        ...(request.detune !== undefined ? { detune: request.detune } : {}),
      },
    ],
  };

  // A neutral tempo only scales beats; the event uses absolute seconds.
  const { prepared } = prepareTrack(track, 0, 0.5, sr);
  const def = prepared.def;
  const event = prepared.events[0]!;
  const explicitTail = request.tail;
  if (explicitTail !== undefined) {
    if (typeof explicitTail !== 'number' || !Number.isFinite(explicitTail) || explicitTail < 0 || explicitTail > 60) {
      throw new Error(`tail must be a finite number of seconds between 0 and 60 (got ${request.tail})`);
    }
    event.tail = explicitTail;
    event.voiceSamples = Math.max(1, Math.ceil((event.gate + explicitTail) * sr));
  }
  const rng = createRng(`${request.seed ?? 1}:0:0:${event.note}:${event.articulation}`);
  const { ctx, out } = createVoiceContext({
    sampleRate: sr,
    event,
    articulation: event.articulation,
    def,
    a4,
    rng,
  });
  try {
    def.render(ctx);
    // Standalone gain and balance are applied below, after the electronics.
    def.processOutput?.(out, sr, [{ ...event, gain: 1, pan: 0 }], 1, createRng(`${request.seed ?? 1}:0:output`));
  } catch (err) {
    throw new Error(
      `Instrument "${def.id}" failed on note ${event.note}, articulation "${event.articulation}": ${(err as Error).message}`,
      { cause: err },
    );
  }

  const samples = out.left.length;
  const gain = event.gain * (def.gain ?? 1);
  const pan = event.pan;
  const gl = gain * (pan > 0 ? 1 - pan : 1);
  const gr = gain * (pan < 0 ? 1 + pan : 1);
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    const l = out.left[i]!;
    const r = out.right[i]!;
    if (!Number.isFinite(l) || !Number.isFinite(r)) {
      throw new Error(
        `Instrument "${def.id}" produced non-finite samples on note ${event.note}, articulation "${event.articulation}"`,
      );
    }
    const a = Math.abs(l * gl);
    const b = Math.abs(r * gr);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }

  // Trim trailing near-silence (-80 dB relative to peak) with a short padding.
  // An explicit tail means the caller asked for an exact-length buffer.
  let keep = samples;
  if (peak > 1e-7 && explicitTail === undefined) {
    const threshold = peak * 1e-4;
    let last = samples - 1;
    while (last > 0 && Math.abs(out.left[last]! * gl) <= threshold && Math.abs(out.right[last]! * gr) <= threshold) {
      last--;
    }
    keep = Math.min(samples, last + 1 + Math.round(0.01 * sr));
  }
  const left = new Float32Array(keep);
  const right = new Float32Array(keep);
  for (let i = 0; i < keep; i++) {
    left[i] = out.left[i]! * gl;
    right[i] = out.right[i]! * gr;
  }
  // Safety fade-out so a voice that is cut before its tail decays never clicks.
  applyStereoFade(left, right, sr, 0, 0.008);
  peak = 0;
  for (let i = 0; i < keep; i++) {
    const a = Math.abs(left[i]!);
    const b = Math.abs(right[i]!);
    if (a > peak) peak = a;
    if (b > peak) peak = b;
  }
  return {
    left,
    right,
    sampleRate: sr,
    channels: 2,
    duration: keep / sr,
    peak,
  };
}
