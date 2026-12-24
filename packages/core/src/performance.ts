import type { InstrumentDefinition, Track, ResolvedParams } from './types';

// Comfortable sounding ranges for automatic performances. Explicit scores remain unrestricted.
const ranges: Record<string, [number, number]> = {
  'piano-grand': [21, 108],
  violin: [55, 100],
  viola: [48, 88],
  cello: [36, 81],
  contrabass: [28, 67],
  erhu: [62, 88],
  'guitar-acoustic': [40, 84],
  'guitar-nylon': [40, 83],
  'guitar-electric': [40, 88],
  'bass-electric': [28, 67],
  'synth-bass': [24, 60],
  'fm-bass': [24, 60],
  'wobble-bass': [24, 60],
  'pan-flute': [55, 84],
  shakuhachi: [62, 88],
  harmonica: [60, 96],
  didgeridoo: [28, 52],
  bagpipes: [57, 81],
  banjo: [50, 84],
  harp: [24, 103],
  oud: [36, 72],
  sitar: [48, 84],
  koto: [45, 81],
  guzheng: [38, 86],
  shamisen: [48, 79],
  'music-box': [60, 96],
  'tubular-bells': [60, 84],
  handpan: [45, 69],
  'steel-drum': [55, 85],
  flute: [60, 96],
  piccolo: [74, 108],
  clarinet: [50, 91],
  bassoon: [34, 75],
  oboe: [58, 91],
  saxophone: [49, 80],
  recorder: [60, 86],
  tuba: [28, 65],
  trombone: [40, 72],
  trumpet: [54, 82],
  'french-horn': [35, 77],
  choir: [40, 81],
  ukulele: [60, 84],
  glockenspiel: [79, 108],
  vibraphone: [53, 89],
  marimba: [45, 96],
  celesta: [60, 108],
  timpani: [38, 62],
};

export function auditionStart(id: string) {
  const [lo, hi] = ranges[id] ?? [48, 96];
  const center = id === 'piano-grand' ? 60 : (lo + hi) / 2;
  const base = 12 * Math.round((center - 12) / 12);
  return Math.max(lo, Math.min(hi - 24, base));
}

export function inRegister(id: string, note: number) {
  const range = ranges[id];
  if (!range) return note;
  const [lo, hi] = range;
  if (note < lo) return note + 12 * Math.ceil((lo - note) / 12);
  if (note > hi) return note - 12 * Math.ceil((note - hi) / 12);
  return note;
}

// Work on generated monophonic parts only, after swing and timing offsets.
export function phraseTrack(track: Track, def: InstrumentDefinition, bpm: number, connected: boolean) {
  if (!['strings', 'woodwinds', 'brass', 'voice'].includes(def.family)) return;
  const hasLegato = def.articulations.some((a) => a.id === 'legato');
  const events = track.events;
  let start = events[0]?.at ?? 0;
  for (let i = 0; i < events.length; i++) {
    const current = events[i];
    const next = events[i + 1];
    const at = current.at!;
    const span = next ? next.at! - at : 0;
    const age = ((at - start) * 60) / bpm;
    const join =
      connected &&
      next &&
      span > 0 &&
      span <= 1.55 &&
      age + (span * 60) / bpm < 5 &&
      Math.abs(Number(next.note) - Number(current.note)) <= 9 &&
      !next.articulation &&
      current.duration! / span > 0.7;
    if (join) {
      current.duration = span;
      if (hasLegato) next.articulation = 'legato';
    } else {
      if (next && span > 0)
        current.duration = Math.min(current.duration!, Math.max(span * 0.6, span - (0.09 * bpm) / 60));
      start = next?.at ?? at;
    }
    current.velocity = (current.velocity ?? 0.8) * (join ? 0.96 + 0.04 * Math.sin(age * 0.8) : age > 0 ? 0.89 : 1);
  }
}

type Pluck = {
  note: number;
  startSec: number;
  gate: number;
  velocity: number;
  gain: number;
  params: ResolvedParams;
  articulation: string;
  explicitFret?: boolean;
};

export function assignStrings(events: Pluck[]) {
  const tuning = [64, 59, 55, 50, 45, 40];
  const free = tuning.map(() => -1);
  const attack = tuning.map(() => -1);
  let hand = 2;
  // Reserve explicit strings first, then assign the highest voices of a chord.
  const ordered = [...events].sort(
    (a, b) => a.startSec - b.startSec || Number(!!b.params.string) - Number(!!a.params.string) || b.note - a.note,
  );
  for (const e of ordered) {
    if (!e.velocity || !e.gain) continue;
    let index = Number(e.params.string) - 1;
    if (index === -1) {
      let best = Infinity;
      for (let i = 0; i < tuning.length; i++) {
        const fret = Math.round(e.note - tuning[i]);
        if (attack[i] === e.startSec || fret < 0 || fret > 20 || (e.explicitFret && fret !== e.params.fret))
          continue;
        const cost = (free[i] > e.startSec + 1e-6 ? 40 : 0) + (fret ? Math.abs(hand - fret) + 0.42 * fret : 0);
        if (cost < best) {
          best = cost;
          index = i;
        }
      }
      if (index < 0) continue;
      e.params.string = index + 1;
    }
    if (!tuning[index]) continue;
    attack[index] = e.startSec;
    free[index] = e.startSec + e.gate;
    if (!e.explicitFret && !/harmonic|chime/.test(e.articulation))
      e.params.fret = Math.min(36, Math.max(0, Math.round(e.note - tuning[index])));
    if (Number(e.params.fret) > 0) hand = Number(e.params.fret);
  }
}
