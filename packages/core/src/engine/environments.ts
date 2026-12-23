import type {
  EnvironmentContext,
  EnvironmentDefinition,
  NumberParamSpec,
  StereoBuffer,
} from '../types';
import {
  applyChorus,
  applyEcho,
  applyFilter,
  applySaturation,
  applyTape,
} from '../dsp/effects';
import { reverb, type ReverbOptions } from '../dsp/reverb';
import { clamp } from '../dsp/math';
import { defineEnvironment } from './environment-registry';

const mixSpec = (def: number): NumberParamSpec => ({
  key: 'mix',
  label: 'Mix',
  type: 'number',
  min: 0,
  max: 1,
  default: def,
  step: 0.01,
  description: 'Wet amount of the space (0 = dry, 1 = full wet)',
});

const sizeSpec: NumberParamSpec = {
  key: 'size',
  label: 'Size',
  type: 'number',
  min: 0.4,
  max: 2.5,
  default: 1,
  step: 0.05,
  description: 'Scales the perceived size and decay time of the space',
};

const toneSpec: NumberParamSpec = {
  key: 'tone',
  label: 'Tone',
  type: 'number',
  min: 0,
  max: 1,
  default: 0.5,
  step: 0.01,
  description: 'Dark (0) to bright (1) character of the space',
};

function addWet(buffer: StereoBuffer, wet: StereoBuffer, mix: number): void {
  const l = buffer.left;
  const r = buffer.right;
  const wl = wet.left;
  const wr = wet.right;
  const n = Math.min(l.length, r.length, wl.length, wr.length);
  for (let i = 0; i < n; i++) {
    l[i]! += wl[i]! * mix;
    r[i]! += wr[i]! * mix;
  }
}

function addReverb(
  buffer: StereoBuffer,
  ctx: EnvironmentContext,
  rt60: number,
  mix: number,
  options: Partial<ReverbOptions>,
): void {
  if (mix <= 0.0005) return;
  const wet = reverb(buffer.left, buffer.right, {
    sampleRate: ctx.sampleRate,
    rt60,
    ...options,
  });
  addWet(buffer, wet, mix);
}

/** Creates the standard `{mix, size, tone}` parameter list for an environment. */
function spaceParams(mix: number, tone = 0.5): NumberParamSpec[] {
  return [mixSpec(mix), sizeSpec, { ...toneSpec, default: tone }];
}

export const dryEnvironment = defineEnvironment({
  id: 'dry',
  name: 'Dry',
  description: 'No space at all — the raw instrument mix, straight to your ears.',
  params: [mixSpec(0)],
  tail: 0,
  process() {
    // Intentionally empty.
  },
});

export const roomEnvironment = defineEnvironment({
  id: 'room',
  name: 'Room',
  description: 'A small, natural room with short reflections and a slightly warm top end.',
  params: spaceParams(0.28, 0.5),
  tail: 3,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.5);
    addReverb(buffer, ctx, 0.75 * size, ctx.p('mix', 0.28), {
      damping: 0.38,
      preDelay: 0.008,
      diffusion: 0.65,
      modulation: 0.08,
      lowCut: 110,
      highCut: 3200 + tone * 9000,
    });
  },
});

export const studioEnvironment = defineEnvironment({
  id: 'studio',
  name: 'Studio',
  description: 'A tight, controlled live room. Adds glue and air without washing out transients.',
  params: spaceParams(0.18, 0.65),
  tail: 2,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.65);
    addReverb(buffer, ctx, 0.45 * size, ctx.p('mix', 0.18), {
      damping: 0.25,
      preDelay: 0.004,
      diffusion: 0.6,
      modulation: 0.05,
      lowCut: 140,
      highCut: 4500 + tone * 8500,
    });
  },
});

export const chamberEnvironment = defineEnvironment({
  id: 'chamber',
  name: 'Chamber',
  description: 'A wood-panelled recital chamber: intimate, detailed and resonant.',
  params: spaceParams(0.3, 0.55),
  tail: 4,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.55);
    addReverb(buffer, ctx, 1.4 * size, ctx.p('mix', 0.3), {
      damping: 0.35,
      preDelay: 0.012,
      diffusion: 0.72,
      modulation: 0.12,
      lowCut: 90,
      highCut: 3500 + tone * 9000,
    });
  },
});

export const hallEnvironment = defineEnvironment({
  id: 'hall',
  name: 'Concert Hall',
  description: 'A grand symphony hall with a wide, blooming tail and rich late reflections.',
  params: spaceParams(0.36, 0.5),
  tail: 5.5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.5);
    addReverb(buffer, ctx, 2.8 * size, ctx.p('mix', 0.36), {
      damping: 0.4,
      preDelay: 0.028,
      diffusion: 0.76,
      modulation: 0.2,
      lowCut: 70,
      highCut: 3000 + tone * 9000,
    });
  },
});

export const cathedralEnvironment = defineEnvironment({
  id: 'cathedral',
  name: 'Cathedral',
  description: 'Stone, height and forever. A huge, slow-decaying sacred space.',
  params: spaceParams(0.48, 0.45),
  tail: 9.5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.45);
    addReverb(buffer, ctx, 6.5 * size, ctx.p('mix', 0.48), {
      damping: 0.5,
      preDelay: 0.045,
      diffusion: 0.82,
      modulation: 0.25,
      lowCut: 60,
      highCut: 2500 + tone * 6500,
    });
  },
});

export const plateEnvironment = defineEnvironment({
  id: 'plate',
  name: 'Plate',
  description: 'A bright, dense studio plate. Lush on vocals, keys and drums.',
  params: spaceParams(0.32, 0.75),
  tail: 4.5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.75);
    addReverb(buffer, ctx, 2.0 * size, ctx.p('mix', 0.32), {
      damping: 0.12,
      preDelay: 0.012,
      diffusion: 0.92,
      modulation: 0.1,
      lowCut: 160,
      highCut: 4500 + tone * 7500,
    });
  },
});

export const caveEnvironment = defineEnvironment({
  id: 'cave',
  name: 'Cave',
  description: 'A dark subterranean cavern: long decay, ping-pong echoes and a muffled top end.',
  params: spaceParams(0.42, 0.3),
  tail: 7.5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.3);
    applyEcho(buffer.left, buffer.right, ctx.sampleRate, {
      time: 0.37 * size,
      feedback: 0.36,
      mix: 0.26,
      pingPong: true,
    });
    addReverb(buffer, ctx, 4.5 * size, ctx.p('mix', 0.42), {
      damping: 0.58,
      preDelay: 0.03,
      diffusion: 0.7,
      modulation: 0.28,
      lowCut: 90,
      highCut: 1500 + tone * 4000,
    });
  },
});

export const arenaEnvironment = defineEnvironment({
  id: 'arena',
  name: 'Arena',
  description: 'A huge stadium: distant slap, long dark tail, bigger-than-life drums and leads.',
  params: spaceParams(0.36, 0.4),
  tail: 6.5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.4);
    applyEcho(buffer.left, buffer.right, ctx.sampleRate, {
      time: 0.09,
      feedback: 0.2,
      mix: 0.12,
      pingPong: true,
    });
    addReverb(buffer, ctx, 3.8 * size, ctx.p('mix', 0.36), {
      damping: 0.45,
      preDelay: 0.065,
      diffusion: 0.74,
      modulation: 0.18,
      lowCut: 80,
      highCut: 2500 + tone * 7000,
    });
  },
});

export const outdoorEnvironment = defineEnvironment({
  id: 'outdoor',
  name: 'Open Air',
  description: 'A festival field or rooftop: dry and open, with a distant slapback and no walls.',
  params: spaceParams(0.22, 0.7),
  tail: 2.2,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.7);
    applyEcho(buffer.left, buffer.right, ctx.sampleRate, {
      time: 0.12 * size,
      feedback: 0.18,
      mix: 0.22,
      pingPong: false,
    });
    addReverb(buffer, ctx, 0.35 * size, ctx.p('mix', 0.22), {
      damping: 0.3,
      preDelay: 0.02,
      diffusion: 0.42,
      modulation: 0.05,
      lowCut: 120,
      highCut: 3000 + tone * 8000,
    });
  },
});

export const underwaterEnvironment = defineEnvironment({
  id: 'underwater',
  name: 'Underwater',
  description: 'Submerged and dreamy: everything is filtered, wobbling with chorus and deep blue reverb.',
  params: spaceParams(0.55, 0.3),
  tail: 5,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.3);
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'lowpass', 520 + tone * 900, 1.1);
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'highpass', 70, 0.707);
    applyChorus(buffer.left, buffer.right, ctx.sampleRate, {
      rate: 0.21,
      depthMs: 5.5,
      delayMs: 14,
      mix: 0.75,
    });
    addReverb(buffer, ctx, 2.6 * size, ctx.p('mix', 0.55), {
      damping: 0.62,
      preDelay: 0.02,
      diffusion: 0.78,
      modulation: 0.45,
      lowCut: 120,
      highCut: 1500 + tone * 3000,
    });
  },
});

export const lofiEnvironment = defineEnvironment({
  id: 'lofi',
  name: 'Lo-Fi Tape',
  description: 'Warped cassette nostalgia: wow and flutter, saturation, hiss and a dusty little room.',
  params: spaceParams(0.28, 0.55),
  tail: 2,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.55);
    applyTape(buffer.left, buffer.right, ctx.sampleRate, {
      wow: 0.3,
      flutter: 0.16,
      drive: 1.5,
      tone: 0.35 + tone * 0.45,
      hiss: 0.045,
      rng: ctx.rng,
    });
    addReverb(buffer, ctx, 0.7 * size, ctx.p('mix', 0.28), {
      damping: 0.6,
      preDelay: 0.004,
      diffusion: 0.5,
      modulation: 0.05,
      lowCut: 180,
      highCut: 2200 + tone * 3200,
    });
  },
});

export const radioEnvironment = defineEnvironment({
  id: 'radio',
  name: 'Vintage Radio',
  description: 'A crackly old transistor radio: narrow band, warm distortion and a tiny speaker box.',
  params: spaceParams(0.16, 0.5),
  tail: 1.2,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.5);
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'highpass', 360, 0.9);
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'lowpass', 2500 + tone * 900, 0.95);
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'peak', 1400, 1.2, 3);
    applySaturation(buffer.left, buffer.right, 2.2);
    // Re-filter after saturation to tame the harmonics again.
    applyFilter(buffer.left, buffer.right, ctx.sampleRate, 'lowpass', 3200 + tone * 900, 0.8);
    addReverb(buffer, ctx, 0.35 * size, ctx.p('mix', 0.16), {
      damping: 0.5,
      preDelay: 0.003,
      diffusion: 0.42,
      modulation: 0,
      lowCut: 300,
      highCut: 3200,
    });
  },
});

export const etherealEnvironment = defineEnvironment({
  id: 'ethereal',
  name: 'Ethereal',
  description: 'Weightless and endless: a bright, slowly modulating shimmer-cloud for ambient pads and bells.',
  params: spaceParams(0.55, 0.55),
  tail: 10,
  process(buffer, ctx) {
    const size = ctx.p('size', 1);
    const tone = ctx.p('tone', 0.55);
    applyChorus(buffer.left, buffer.right, ctx.sampleRate, {
      rate: 0.13,
      depthMs: 4,
      delayMs: 18,
      mix: 0.28,
    });
    applyEcho(buffer.left, buffer.right, ctx.sampleRate, {
      time: 0.52 * clamp(size, 0.5, 2),
      feedback: 0.34,
      mix: 0.18,
      pingPong: true,
    });
    addReverb(buffer, ctx, 7.0 * size, ctx.p('mix', 0.55), {
      damping: 0.28,
      preDelay: 0.06,
      diffusion: 0.88,
      modulation: 0.5,
      lowCut: 110,
      highCut: 3500 + tone * 7500,
    });
  },
});

/** Every built-in environment, in a pleasant presentation order. */
export const BUILTIN_ENVIRONMENTS: EnvironmentDefinition[] = [
  dryEnvironment,
  studioEnvironment,
  roomEnvironment,
  chamberEnvironment,
  hallEnvironment,
  cathedralEnvironment,
  plateEnvironment,
  arenaEnvironment,
  caveEnvironment,
  outdoorEnvironment,
  underwaterEnvironment,
  lofiEnvironment,
  radioEnvironment,
  etherealEnvironment,
];
