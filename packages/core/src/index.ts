/**
 * @instrum-music/core — deterministic music synthesis engine, DSP toolkit and
 * composition renderer.
 */

export * from './types';
export { INSTRUMENT_FAMILIES } from './types';
export * from './params';
export * from './notes';
export * from './dsp/index';
export {
  defineInstrument,
  registerInstrument,
  validateInstrument,
  getInstrument,
  hasInstrument,
  listInstruments,
  listInstrumentIds,
  clearInstrumentRegistry,
} from './instruments/registry';
export {
  defineEnvironment,
  registerEnvironment,
  validateEnvironment,
  getEnvironment,
  hasEnvironment,
  listEnvironments,
  listEnvironmentIds,
  clearEnvironmentRegistry,
} from './engine/environment-registry';
export * from './engine/environments';
export { normalizeComposition, renderComposition, renderScore, renderNote, applyEnvironment } from './engine/render';
export type { NoteRenderRequest } from './engine/render';
export { encodeWav } from './engine/wav';
export * from './engine/analyze';

export { auditionStart, inRegister, phraseTrack } from './performance';
export * from './engine/controls';
export * from './engine/reference';
