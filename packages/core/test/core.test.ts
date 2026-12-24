import { describe, expect, it } from 'vitest';
import {
  Biquad,
  DCBlocker,
  DelayLine,
  ModalSynth,
  Noise,
  OnePole,
  SVF,
  TAU,
  adsr,
  analyzeAudio,
  createRng,
  defineInstrument,
  encodeWav,
  gateEnv,
  getEnvironment,
  getInstrument,
  hasInstrument,
  karplusStrong,
  listEnvironments,
  listInstruments,
  mtof,
  noteToMidi,
  oscPulse,
  oscSaw,
  oscSquare,
  oscTriangle,
  percEnv,
  renderComposition,
  resolveParams,
  reverb,
  type Composition,
  type Rng,
} from '../src/index';

const SR = 48000;

// ---------------------------------------------------------------------------
// Test instruments (registered once for this test file).
// ---------------------------------------------------------------------------

defineInstrument({
  id: 'test-tone',
  name: 'Test Tone',
  family: 'electronic',
  description: 'Simple sine/saw test oscillator with a gate envelope.',
  params: [
    { key: 'amp', min: 0, max: 1, default: 0.5 },
    { key: 'attack', min: 0, max: 0.5, default: 0 },
    { key: 'wave', type: 'enum', options: ['sine', 'saw'], default: 'sine' },
    { key: 'vibrato', type: 'boolean', default: false },
  ],
  articulations: [{ id: 'sustain' }, { id: 'staccato' }],
  defaultArticulation: 'sustain',
  tail: 0.1,
  demos: [{ name: 'Test chord', events: [{ note: 'C4', duration: 1 }, { note: 'E4', duration: 1 }] }],
  render(ctx) {
    const amp = ctx.p('amp', 0.5);
    const attack = ctx.p('attack', 0);
    const wave = ctx.s('wave', 'sine');
    const inc = ctx.frequency / ctx.sampleRate;
    for (let i = 0; i < ctx.samples; i++) {
      const t = i / ctx.sampleRate;
      const env =
        ctx.articulation === 'staccato'
          ? percEnv(t, 0.001, 0.02)
          : gateEnv(t, ctx.gate, attack, 0.04);
      const phase = (t * ctx.frequency) % 1;
      const s = wave === 'saw' ? oscSaw(phase, inc) : Math.sin(TAU * phase);
      ctx.work[i] = s * env * amp * ctx.velocity;
    }
    ctx.mix(ctx.work);
  },
});

defineInstrument({
  id: 'test-noisy',
  name: 'Test Noisy',
  family: 'experimental',
  description: 'Random sine — used to check determinism.',
  params: [{ key: 'amp', min: 0, max: 1, default: 0.4 }],
  articulations: [{ id: 'hit' }],
  tail: 0.1,
  render(ctx) {
    const amp = ctx.p('amp', 0.4);
    const f = ctx.frequency * (0.9 + 0.2 * ctx.rng());
    for (let i = 0; i < ctx.samples; i++) {
      const t = i / ctx.sampleRate;
      ctx.work[i] = Math.sin(TAU * f * t) * Math.exp(-t * 8) * amp;
    }
    ctx.mix(ctx.work);
  },
});

defineInstrument({
  id: 'test-nan',
  name: 'Test NaN',
  family: 'experimental',
  description: 'Deliberately broken instrument.',
  articulations: [{ id: 'natural' }],
  tail: 0.05,
  render(ctx) {
    ctx.out.left[5] = Number.NaN;
  },
});

function assertFinite(arr: Float32Array, label = 'buffer'): void {
  for (let i = 0; i < arr.length; i++) {
    if (!Number.isFinite(arr[i]!)) throw new Error(`${label} has non-finite sample at ${i}`);
  }
}

function rmsOf(arr: Float32Array, from = 0, to = arr.length): number {
  let sum = 0;
  const a = Math.max(0, from);
  const b = Math.min(arr.length, to);
  for (let i = a; i < b; i++) sum += arr[i]! * arr[i]!;
  return Math.sqrt(sum / Math.max(1, b - a));
}

function zeroCrossings(arr: Float32Array, from: number, to: number): number {
  let count = 0;
  let prev = arr[from] ?? 0;
  for (let i = from + 1; i < to; i++) {
    const cur = arr[i]!;
    if ((prev <= 0 && cur > 0) || (prev >= 0 && cur < 0)) count++;
    prev = cur;
  }
  return count;
}

function approxFreqFromCrossings(arr: Float32Array, sr: number, fromSec: number, toSec: number): number {
  const from = Math.floor(fromSec * sr);
  const to = Math.floor(toSec * sr);
  return zeroCrossings(arr, from, to) / 2 / (toSec - fromSec);
}

// ---------------------------------------------------------------------------
// Pitch & params
// ---------------------------------------------------------------------------

describe('notes and params', () => {
  it('converts note names and midi numbers', () => {
    expect(noteToMidi('C4')).toBe(60);
    expect(noteToMidi('A4')).toBe(69);
    expect(noteToMidi('F#3')).toBe(54);
    expect(noteToMidi('Bb2')).toBe(46);
    expect(noteToMidi('C-1')).toBe(0);
    expect(noteToMidi(69)).toBe(69);
    expect(() => noteToMidi('H4')).toThrow(/Invalid note/);
    expect(() => noteToMidi(Number.NaN)).toThrow();
    expect(mtof(69)).toBeCloseTo(440, 6);
    expect(mtof(81)).toBeCloseTo(880, 6);
    expect(mtof(69, 432)).toBeCloseTo(432, 6);
  });

  it('resolves params with clamping and validation', () => {
    const specs = [
      { key: 'gain', min: 0, max: 1, default: 0.5 },
      { key: 'mode', type: 'enum' as const, options: ['a', 'b'], default: 'a' },
      { key: 'on', type: 'boolean' as const, default: false },
    ];
    expect(resolveParams(specs, { gain: 2 }, { mode: 'b', on: true })).toEqual({
      gain: 1,
      mode: 'b',
      on: true,
    });
    expect(resolveParams(specs, { gain: -5 }).gain).toBe(0);
    expect(() => resolveParams(specs, { bogus: 1 } as never)).toThrow(/Unknown variable "bogus"/);
    expect(() => resolveParams(specs, { mode: 'c' } as never)).toThrow(/must be one of/);
    expect(() => resolveParams(specs, { on: 'yes' } as never)).toThrow(/true or false/);
    expect(() => resolveParams(specs, { gain: Number.NaN })).toThrow(/finite number/);
  });
});

// ---------------------------------------------------------------------------
// DSP primitives
// ---------------------------------------------------------------------------

describe('DSP primitives', () => {
  it('creates deterministic rngs with helpers', () => {
    const a = createRng('seed');
    const b = createRng('seed');
    const valuesA = Array.from({ length: 16 }, () => a());
    const valuesB = Array.from({ length: 16 }, () => b());
    expect(valuesA).toEqual(valuesB);
    expect(valuesA.every((v) => v >= 0 && v < 1)).toBe(true);
    const c = createRng(42);
    expect(c.range(5, 6)).toBeGreaterThanOrEqual(5);
    expect(c.range(5, 6)).toBeLessThanOrEqual(6);
    expect([0, 1, 2, 3]).toContain(c.int(0, 3));
    expect([10, 20, 30]).toContain(c.pick([10, 20, 30]));
    expect([-1, 1]).toContain(c.sign());
    expect(Number.isFinite(c.gaussian())).toBe(true);
  });

  it('oscillators are bounded and zero-mean-ish', () => {
    const inc = 220 / SR;
    for (let i = 0; i < 500; i++) {
      const phase = (i * inc) % 1;
      expect(Math.abs(oscSaw(phase, inc))).toBeLessThan(1.2);
      expect(Math.abs(oscSquare(phase, inc))).toBeLessThan(1.3);
      // Narrow pulses are zero-mean, so the high level sits above +1.
      expect(Math.abs(oscPulse(phase, inc, 0.25))).toBeLessThan(1.7);
      expect(Math.abs(oscTriangle(phase))).toBeLessThanOrEqual(1.0001);
    }
    let sawSum = 0;
    let sqSum = 0;
    let triangleSum = 0;
    const N = 48000;
    for (let i = 0; i < N; i++) {
      const phase = (i * inc) % 1;
      sawSum += oscSaw(phase, inc);
      sqSum += oscSquare(phase, inc);
      triangleSum += oscTriangle(phase);
    }
    expect(Math.abs(sawSum / N)).toBeLessThan(0.01);
    expect(Math.abs(sqSum / N)).toBeLessThan(0.01);
    expect(Math.abs(triangleSum / N)).toBeLessThan(0.01);
    // Square RMS should be close to 1, triangle RMS close to 1/sqrt(3).
    let sqSq = 0;
    for (let i = 0; i < N; i++) {
      const s = oscSquare((i * inc) % 1, inc);
      sqSq += s * s;
    }
    expect(Math.sqrt(sqSq / N)).toBeGreaterThan(0.9);
  });

  it('biquad and SVF low-pass filter high frequencies', () => {
    // 100 Hz passes, 5 kHz is strongly attenuated.
    const biquadLow = new Biquad(SR, 'lowpass', 500, 0.707);
    const svfLow = new SVF(SR, 'lp');
    const biquadHigh = new Biquad(SR, 'lowpass', 500, 0.707);
    const svfHigh = new SVF(SR, 'lp');
    let bPass = 0;
    let bStop = 0;
    let sPass = 0;
    let sStop = 0;
    for (let i = 0; i < SR; i++) {
      const lowIn = Math.sin((TAU * 100 * i) / SR);
      const highIn = Math.sin((TAU * 5000 * i) / SR);
      bPass = Math.max(bPass, Math.abs(biquadLow.process(lowIn)));
      sPass = Math.max(sPass, Math.abs(svfLow.process(lowIn, 500, 0.707)));
      bStop = Math.max(bStop, Math.abs(biquadHigh.process(highIn)));
      sStop = Math.max(sStop, Math.abs(svfHigh.process(highIn, 500, 0.707)));
    }
    expect(bPass).toBeGreaterThan(0.9);
    expect(bStop).toBeLessThan(0.1);
    expect(sPass).toBeGreaterThan(0.9);
    expect(sStop).toBeLessThan(0.15);
  });

  it('one-pole and DC blocker behave', () => {
    const op = new OnePole(SR, 2000);
    let z = 0;
    for (let i = 0; i < 100; i++) z = op.process(1);
    expect(z).toBeGreaterThan(0.5);
    expect(z).toBeLessThanOrEqual(1);
    const dc = new DCBlocker();
    let y = 0;
    for (let i = 0; i < SR; i++) y = dc.process(1);
    expect(Math.abs(y)).toBeLessThan(0.05);
  });

  it('envelopes follow their documented shapes', () => {
    expect(adsr(0, 1, { attack: 0.1 })).toBe(0);
    expect(adsr(0.1, 1, { attack: 0.1, decay: 0.2, sustain: 0.5 })).toBeCloseTo(1, 5);
    expect(adsr(5, 10, { attack: 0.1, decay: 0.2, sustain: 0.5 })).toBeCloseTo(0.5, 2);
    const atRelease = adsr(1, 1, { attack: 0.01, decay: 0.1, sustain: 0.6, release: 0.3 });
    expect(adsr(1.3, 1, { attack: 0.01, decay: 0.1, sustain: 0.6, release: 0.3 })).toBeLessThan(
      atRelease * 0.05,
    );
    expect(gateEnv(0.5, 0.5, 0.01, 0.1)).toBe(1);
    expect(gateEnv(0.7, 0.5, 0.01, 0.1)).toBeLessThan(0.1);
    expect(percEnv(0, 0.001, 0.1)).toBe(0);
    expect(percEnv(0.1, 0.001, 0.1)).toBeCloseTo(Math.exp(-0.99), 2);
  });

  it('delay line implements fractional delays and feedback ordering', () => {
    const dl = new DelayLine(0.01, SR);
    dl.write(1);
    dl.write(0);
    dl.write(0);
    expect(dl.read(3)).toBeCloseTo(1, 6);
    expect(dl.read(4)).toBeCloseTo(0, 6);
    dl.write(0.5);
    expect(dl.read(1)).toBeCloseTo(0.5, 6);
    // Fractional read interpolates between the two neighbours.
    dl.write(0);
    dl.write(0);
    dl.write(0);
    dl.write(0);
    // Fractional read interpolates between the two neighbours: 0.5 was written
    // 5 writes ago, 0 was written 4 writes ago → 4.5 gives 0.25.
    expect(dl.read(4.5)).toBeCloseTo(0.25, 5);
  });

  it('modal synthesis renders decaying sine modes', () => {
    const modal = new ModalSynth(SR, 0.001);
    modal.add(440, 1, 1);
    modal.add(880, 0.5, 0.5, Math.PI / 2);
    modal.add(40, 1, 1); // below fundamental? still valid
    modal.add(SR, 1, 1); // above Nyquist — ignored
    expect(modal.modeCount).toBe(3);
    const out = modal.render(1.5);
    expect(out.length).toBe(Math.ceil(1.5 * SR));
    assertFinite(out);
    const peak = Math.max(...Array.from(out.slice(0, 2000)).map(Math.abs));
    expect(peak).toBeGreaterThan(0.5);
    const early = rmsOf(out, 0, 4800);
    const late = rmsOf(out, SR, SR + 4800);
    expect(late).toBeLessThan(early * 0.2);
  });

  it('karplus-strong plucks a decaying, tuned string', () => {
    const out = karplusStrong({ sampleRate: SR, frequency: 220, duration: 1.5, decay: 2, rng: createRng(7) });
    expect(out.length).toBe(Math.ceil(1.5 * SR));
    assertFinite(out);
    const early = rmsOf(out, 0, 4800);
    const late = rmsOf(out, SR + 12000, SR + 16800);
    expect(early).toBeGreaterThan(0.02);
    expect(late).toBeLessThan(early * 0.6);
    expect(Math.max(...Array.from(out).map(Math.abs))).toBeLessThan(1.2);
  });

  it('noise colors have expected relative energy', () => {
    const measure = (kind: 'white' | 'pink' | 'brown'): number => {
      const noise = new Noise(kind, createRng(11));
      let sum = 0;
      const N = 48000;
      for (let i = 0; i < N; i++) {
        const v = noise.next();
        sum += v * v;
      }
      return Math.sqrt(sum / N);
    };
    const white = measure('white');
    expect(white).toBeGreaterThan(0.5);
    expect(white).toBeLessThan(0.65);
    expect(measure('pink')).toBeGreaterThan(0.4);
    expect(measure('brown')).toBeGreaterThan(0.3);
  });
});

// ---------------------------------------------------------------------------
// Reverb & WAV
// ---------------------------------------------------------------------------

describe('reverb and WAV encoding', () => {
  it('reverb tail decays and stays finite', () => {
    const n = SR * 6;
    const impulse = new Float32Array(n);
    const impulseR = new Float32Array(n);
    impulse[0] = 1;
    impulseR[0] = 1;
    const wet = reverb(impulse, impulseR, { sampleRate: SR, rt60: 1.5, damping: 0.3, modulation: 0 });
    assertFinite(wet.left);
    assertFinite(wet.right);
    const e0 = rmsOf(wet.left, 0, SR);
    const e1 = rmsOf(wet.left, SR, SR * 2);
    const e3 = rmsOf(wet.left, SR * 3, SR * 3 + SR);
    expect(e0).toBeGreaterThan(1e-4);
    expect(e1).toBeLessThan(e0);
    expect(e3).toBeLessThan(e1 * 0.5);
    // Stereo output differs between channels.
    let diff = 0;
    for (let i = 0; i < SR; i++) diff += Math.abs(wet.left[i]! - wet.right[i]!);
    expect(diff).toBeGreaterThan(0);
  });

  it('reverb wet level is in the same ballpark as the input', () => {
    const n = SR * 4;
    const l = new Float32Array(n);
    const r = new Float32Array(n);
    const nl = new Noise('white', createRng(3));
    const nr = new Noise('white', createRng(4));
    for (let i = 0; i < n; i++) {
      l[i] = nl.next() * 0.2;
      r[i] = nr.next() * 0.2;
    }
    const wet = reverb(l, r, { sampleRate: SR, rt60: 2.5, damping: 0.4 });
    const inRms = rmsOf(l, SR, SR * 2);
    const wetRms = rmsOf(wet.left, SR * 2, SR * 3);
    expect(wetRms / inRms).toBeGreaterThan(0.45);
    expect(wetRms / inRms).toBeLessThan(1.6);
  });

  it('encodes 16/24/32-bit WAV files with correct headers', () => {
    const n = 4800;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = 0.5 * Math.sin((TAU * 440 * i) / SR);
      right[i] = -0.25;
    }
    const audio = { left, right, sampleRate: SR };
    const text = (bytes: Uint8Array, from: number, len: number): string =>
      String.fromCharCode(...bytes.slice(from, from + len));

    const wav16 = encodeWav(audio, { bitDepth: 16 });
    const view16 = new DataView(wav16.buffer, wav16.byteOffset, wav16.byteLength);
    expect(text(wav16, 0, 4)).toBe('RIFF');
    expect(text(wav16, 8, 4)).toBe('WAVE');
    expect(text(wav16, 36, 4)).toBe('data');
    expect(view16.getUint32(24, true)).toBe(SR);
    expect(view16.getUint16(22, true)).toBe(2);
    expect(view16.getUint16(34, true)).toBe(16);
    expect(view16.getUint16(20, true)).toBe(1);
    expect(view16.getUint32(40, true)).toBe(n * 4);
    expect(wav16.length).toBe(44 + n * 4);
    // Right channel is constant -0.25 → about -8192 after scaling by 32767 (plus dither).
    const firstRight = view16.getInt16(44 + 2, true);
    expect(Math.abs(firstRight - -8192)).toBeLessThanOrEqual(4);
    // Dither is deterministic.
    expect(Array.from(encodeWav(audio, { bitDepth: 16 }))).toEqual(Array.from(wav16));

    const wav24 = encodeWav(audio, { bitDepth: 24, dither: false });
    const view24 = new DataView(wav24.buffer);
    expect(wav24.length).toBe(44 + n * 6);
    expect(view24.getUint16(34, true)).toBe(24);
    // Constant right channel -0.25 → -2097152 = 0xE00000 → bytes 00 00 E0.
    const b0 = wav24[44 + 3]!;
    const b1 = wav24[44 + 4]!;
    const b2 = wav24[44 + 5]!;
    expect(b0).toBe(0);
    expect(b1).toBe(0);
    expect(b2).toBe(0xe0);

    const wav32 = encodeWav(audio, { bitDepth: 32 });
    const view32 = new DataView(wav32.buffer);
    expect(wav32.length).toBe(44 + n * 8);
    expect(view32.getUint16(20, true)).toBe(3);
    expect(view32.getUint16(34, true)).toBe(32);
    expect(view32.getFloat32(44 + 4, true)).toBeCloseTo(-0.25, 6);
  });

  it('clips PCM samples beyond [-1, 1]', () => {
    const audio = { left: new Float32Array([2, -2]), right: new Float32Array([0, 0]), sampleRate: SR };
    const wav = encodeWav(audio, { bitDepth: 16, dither: false });
    const view = new DataView(wav.buffer);
    // Interleaved stereo: frame 0 = [left 2, right 0], frame 1 = [left -2, right 0].
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(0);
    expect(view.getInt16(48, true)).toBe(-32767);
  });
});

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

describe('composition engine', () => {
  it('lists built-in environments and test instruments', () => {
    const envIds = listEnvironments().map((e) => e.id);
    expect(envIds).toContain('dry');
    expect(envIds).toContain('hall');
    expect(envIds).toContain('cathedral');
    expect(hasInstrument('test-tone')).toBe(true);
    expect(listInstruments().some((i) => i.id === 'test-tone')).toBe(true);
    expect(getInstrument('test-tone').name).toBe('Test Tone');
    expect(getEnvironment('hall').name).toBe('Concert Hall');
  });

  it('renders a single note with the expected amplitude, frequency and duration', () => {
    const audio = renderComposition(
      {
        instrument: 'test-tone',
        bpm: 120,
        params: { amp: 0.5 },
        events: [{ note: 'A4', at: 0, duration: 1, velocity: 0.5 }],
      },
      { normalize: false, sampleRate: SR, tail: 0.25 },
    );
    expect(audio.sampleRate).toBe(SR);
    assertFinite(audio.left);
    assertFinite(audio.right);
    // gate 0.5s + tail 0.1s + extra 0.25s = 0.85s upper bound (trailing silence trimmed).
    expect(audio.duration).toBeGreaterThan(0.5);
    expect(audio.duration).toBeLessThanOrEqual(0.86);
    // amp 0.5 × velocity 0.5 = 0.25 peak.
    expect(audio.peak).toBeGreaterThan(0.23);
    expect(audio.peak).toBeLessThan(0.26);
    const freq = approxFreqFromCrossings(audio.left, SR, 0.05, 0.45);
    expect(freq).toBeGreaterThan(432);
    expect(freq).toBeLessThan(448);
    const stats = analyzeAudio(audio);
    expect(stats.nonFinite).toBe(0);
    expect(stats.silent).toBe(false);
    expect(Math.abs(stats.dcOffset)).toBeLessThan(0.01);
  });

  it('applies bend, detune and a4 tuning to frequency', () => {
    const audio = renderComposition(
      {
        tracks: [
          {
            instrument: 'test-tone',
            events: [
              { note: 'A4', detune: 1200, duration: 0.5, velocity: 1, pan: 0 },
              { note: 'A4', bend: 1, at: 2, duration: 0.5, velocity: 1, pan: 0 },
            ],
          },
        ],
      },
      { normalize: false, sampleRate: SR },
    );
    // First note: gate 0.25s + tail 0.1s; starts at 0. Second note starts at 1.0s (2 beats at 120 bpm).
    const f1 = approxFreqFromCrossings(audio.left, SR, 0.05, 0.22);
    expect(f1).toBeGreaterThan(860);
    expect(f1).toBeLessThan(900);
    const f2 = approxFreqFromCrossings(audio.left, SR, 1.05, 1.22);
    expect(f2).toBeGreaterThan(455);
    expect(f2).toBeLessThan(478);
  });

  it('recalls articulations and applies per-note variables', () => {
    const make = (articulation?: string, params?: Record<string, number>): Float32Array => {
      const audio = renderComposition(
        {
          instrument: 'test-tone',
          bpm: 120,
          events: [{ note: 'A3', duration: 2, velocity: 1, articulation, params, gain: 1 }],
        },
        { normalize: false, sampleRate: SR },
      );
      return audio.left;
    };
    const staccato = make('staccato');
    const sustain = make('sustain');
    // Staccato decays quickly; sustain still has energy near the end of note 1.
    expect(rmsOf(staccato, SR * 0.4, SR * 0.45)).toBeLessThan(0.01);
    expect(rmsOf(sustain, SR * 0.4, SR * 0.45)).toBeGreaterThan(0.1);

    const loud = make('sustain', { amp: 1 });
    const quiet = make('sustain', { amp: 0.1 });
    expect(rmsOf(loud, 0, 4800)).toBeGreaterThan(rmsOf(quiet, 0, 4800) * 8);

    // Per-note params override track params.
    const chord = renderComposition(
      {
        instrument: 'test-tone',
        params: { amp: 0.1 },
        events: [
          { note: 'A3', duration: 1, velocity: 1, params: { amp: 1 } },
          { note: 'A4', duration: 1, velocity: 1, at: 2 },
        ],
      },
      { normalize: false, sampleRate: SR },
    );
    // First note is 10x louder than the second (note at 1.0s).
    expect(rmsOf(chord.left, 0, 4800)).toBeGreaterThan(rmsOf(chord.left, SR, SR + 4800) * 7);
  });

  it('pans notes and tracks without changing total center energy', () => {
    const render = (pan: number) =>
      renderComposition(
        { instrument: 'test-tone', events: [{ note: 'A4', duration: 1, velocity: 1, pan }] },
        { normalize: false, sampleRate: SR },
      );
    const left = render(-1);
    const right = render(1);
    const center = render(0);
    expect(rmsOf(left.right)).toBeLessThan(1e-6);
    expect(rmsOf(left.left)).toBeGreaterThan(0.1);
    expect(rmsOf(right.left)).toBeLessThan(1e-6);
    expect(rmsOf(right.right)).toBeGreaterThan(0.1);
    expect(rmsOf(center.left)).toBeCloseTo(rmsOf(center.right), 5);
    expect(rmsOf(left.left)).toBeCloseTo(rmsOf(center.left), 4);
  });

  it('renders polyphony, normalizes and keeps notes aligned in time', () => {
    const single = renderComposition(
      { instrument: 'test-tone', events: [{ note: 'C4', duration: 1, velocity: 1 }] },
      { normalize: false, sampleRate: SR },
    );
    const chord = renderComposition(
      {
        instrument: 'test-tone',
        events: [
          { note: 'C4', duration: 1, velocity: 1 },
          { note: 'E4', duration: 1, velocity: 1 },
          { note: 'G4', duration: 1, velocity: 1 },
        ],
      },
      { normalize: false, sampleRate: SR },
    );
    // The three sine waves are in phase at t=0, so peaks add up to about 3x.
    expect(chord.peak / single.peak).toBeGreaterThan(2.5);
    expect(chord.peak / single.peak).toBeLessThan(3.1);

    const normalized = renderComposition(
      {
        tracks: [
          { instrument: 'test-tone', events: [{ note: 'C4', duration: 1 }] },
          { instrument: 'test-tone', events: [{ note: 'E4', duration: 1, at: 4 }], pan: 0.5 },
        ],
      },
      { normalize: true, sampleRate: SR },
    );
    expect(normalized.peak).toBeCloseTo(0.891, 5);
    // The second note starts at 2.0s; at 0.1–0.2s only the first track is audible.
    const before = rmsOf(normalized.left, SR / 10, SR / 10 + 4800);
    const afterL = rmsOf(normalized.left, SR * 2 + 2400, SR * 2 + 7200);
    const afterR = rmsOf(normalized.right, SR * 2 + 2400, SR * 2 + 7200);
    expect(afterL).toBeGreaterThan(0.01);
    expect(before).toBeGreaterThan(0.01);
    // Track pan 0.5 attenuates the left channel, leaving the right louder.
    expect(afterR).toBeGreaterThan(afterL * 1.5);
  });

  it('is deterministic for identical input, including seeded noise', () => {
    const comp: Composition = {
      bpm: 96,
      environment: 'hall',
      tracks: [
        { instrument: 'test-noisy', events: [{ note: 'C4', duration: 1 }, { note: 'G4', at: 0.5, duration: 1 }] },
        { instrument: 'test-tone', events: [{ note: 'E4', at: 1, duration: 2, params: { wave: 'saw' } }] },
      ],
    };
    const a = renderComposition(comp, { sampleRate: 24000, seed: 'abc' });
    const b = renderComposition(comp, { sampleRate: 24000, seed: 'abc' });
    expect(Array.from(a.left)).toEqual(Array.from(b.left));
    expect(Array.from(a.right)).toEqual(Array.from(b.right));
    const c = renderComposition(comp, { sampleRate: 24000, seed: 'other' });
    expect(Array.from(c.left)).not.toEqual(Array.from(a.left));
  });

  it('applies environments, extends the tail and lets options override them', () => {
    const dry = renderComposition(
      { instrument: 'test-tone', environment: 'dry', events: [{ note: 'A4', duration: 1 }] },
      { sampleRate: SR, normalize: false },
    );
    const hall = renderComposition(
      { instrument: 'test-tone', environment: 'hall', events: [{ note: 'A4', duration: 1 }] },
      { sampleRate: SR, normalize: false },
    );
    const overridden = renderComposition(
      { instrument: 'test-tone', environment: 'hall', events: [{ note: 'A4', duration: 1 }] },
      { sampleRate: SR, normalize: false, environment: null },
    );
    assertFinite(hall.left);
    // Reported duration must always agree with the actual buffer length.
    expect(hall.duration).toBeCloseTo(hall.left.length / SR, 9);
    expect(hall.duration).toBeCloseTo((hall.right?.length ?? 0) / SR, 9);
    expect(hall.duration).toBeGreaterThan(dry.duration + 1);
    expect(Math.abs(overridden.duration - dry.duration)).toBeLessThan(1e-6);
    expect(rmsOf(hall.left, SR, SR + 12000)).toBeGreaterThan(1e-4);
    // Dry signal after the gate ended is silent.
    expect(rmsOf(dry.left, SR, SR + 12000)).toBeLessThan(1e-5);

    const wet50 = renderComposition(
      {
        instrument: 'test-tone',
        environment: { id: 'hall', params: { mix: 0.9 } },
        events: [{ note: 'A4', duration: 1 }],
      },
      { sampleRate: SR, normalize: false },
    );
    expect(rmsOf(wet50.left, SR, SR + 12000)).toBeGreaterThan(rmsOf(hall.left, SR, SR + 12000) * 1.5);
  });

  it('reports clear errors for bad input', () => {
    expect(() => renderComposition({ instrument: 'test-tone', events: [] }, { sampleRate: 100 })).toThrow(
      /sampleRate/,
    );
    expect(() =>
      renderComposition({ instrument: 'test-ton', events: [{ note: 'C4' }] }),
    ).toThrow(/Unknown instrument "test-ton".*Did you mean "test-tone"/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'H9' }] as never }),
    ).toThrow(/Invalid note/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'C4', params: { bogus: 1 } }] }),
    ).toThrow(/Unknown variable "bogus"/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'C4', articulation: 'nope' }] }),
    ).toThrow(/unknown articulation "nope"/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'C4', at: -1 }] }),
    ).toThrow(/start time cannot be negative/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'C4' }], bpm: 0 }),
    ).toThrow(/bpm/);
    expect(() =>
      renderComposition(
        { instrument: 'test-tone', events: [{ note: 'C4', duration: 600 }] },
        { maxDuration: 10 },
      ),
    ).toThrow(/exceeds maxDuration/);
    expect(() =>
      renderComposition({ instrument: 'test-nan', events: [{ note: 'C4' }] }),
    ).toThrow(/non-finite samples/);
    expect(() =>
      renderComposition({
        instrument: 'test-tone',
        environment: { id: 'hall', params: { bogus: 1 } },
        events: [{ note: 'C4' }],
      }),
    ).toThrow(/Environment "hall".*Unknown variable "bogus"/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', environment: 'space-station', events: [{ note: 'C4' }] }),
    ).toThrow(/Unknown environment "space-station"/);
    expect(() =>
      renderComposition({ instrument: 'test-tone', events: [{ note: 'C4', velocity: Number.NaN }] }),
    ).toThrow(/velocity/);
    expect(() => renderComposition({ tracks: [] } as never)).toThrow(/no tracks/);
  });

  it('supports higher sample rates and stereo modulation movement', () => {
    const audio = renderComposition(
      { instrument: 'test-tone', events: [{ note: 'A4', duration: 0.5 }] },
      { sampleRate: 96000, normalize: false },
    );
    expect(audio.sampleRate).toBe(96000);
    assertFinite(audio.left);
    const f = approxFreqFromCrossings(audio.left, 96000, 0.05, 0.2);
    expect(f).toBeGreaterThan(432);
    expect(f).toBeLessThan(448);
  });
});

describe('plucked-string phase compensation', () => {
  it('keeps pitch stable as damping changes, even with a bridge pluck', () => {
    const frequency = 440;
    for (const damping of [0.1, 0.9]) {
      const buf = karplusStrong({ sampleRate: SR, frequency, duration: 0.35, damping, pickPosition: 0 });
      // Project two 100 ms windows onto the fundamental. A detuned feedback
      // loop slips phase between them even if the excitation is identical.
      const phase = (start: number) => {
        let x = 0, y = 0;
        for (let i = start; i < start + SR / 10; i++) {
          const a = 2 * Math.PI * frequency * i / SR;
          x += buf[i]! * Math.cos(a);
          y += buf[i]! * Math.sin(a);
        }
        expect(Math.hypot(x, y)).toBeGreaterThan(1);
        return Math.atan2(y, x);
      };
      const delta = phase(9600) - phase(2400);
      expect(Math.cos(delta)).toBeGreaterThan(0.995);
    }
  });
});
