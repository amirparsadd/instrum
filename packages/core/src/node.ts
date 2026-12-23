import { writeFileSync } from 'node:fs';
import { encodeWav } from './engine/wav';
import { renderComposition } from './engine/render';
import type {
  CompositionInput,
  RenderOptions,
  RenderedAudio,
  WavEncodeOptions,
} from './types';

export { encodeWav } from './engine/wav';
export { renderComposition, renderScore, normalizeComposition } from './engine/render';
export * from './engine/analyze';

/** Write rendered audio to a WAV file. Returns the number of bytes written. */
export function writeWavFile(
  path: string,
  audio: RenderedAudio | (import('./types').StereoBuffer & { sampleRate: number }),
  options: WavEncodeOptions = {},
): number {
  const bytes = encodeWav(audio, options);
  writeFileSync(path, bytes);
  return bytes.byteLength;
}

/**
 * Render a composition and write it to a WAV file in one call.
 * Returns the rendered audio (with metadata) so callers can inspect the result.
 */
export function renderToWavFile(
  path: string,
  input: CompositionInput,
  renderOptions: RenderOptions = {},
  wavOptions: WavEncodeOptions = {},
): RenderedAudio {
  const audio = renderComposition(input, renderOptions);
  writeWavFile(path, audio, wavOptions);
  return audio;
}
