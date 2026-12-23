import { createRng } from '../dsp/rng';
import type { StereoBuffer, WavEncodeOptions } from '../types';

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/**
 * Encode stereo float audio as a RIFF/WAVE file.
 *
 * - `bitDepth: 16` (default) or `24` → PCM with TPDF dither (default on).
 * - `bitDepth: 32` → IEEE 32-bit float, no dither.
 *
 * Samples outside [-1, 1] are clipped for PCM output.
 */
export function encodeWav(
  audio: StereoBuffer & { sampleRate: number },
  options: WavEncodeOptions = {},
): Uint8Array {
  const bitDepth = options.bitDepth ?? 16;
  if (bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) {
    throw new Error(`Unsupported bit depth ${String(bitDepth)}. Use 16, 24 or 32.`);
  }
  const sampleRate = Math.round(audio.sampleRate);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('encodeWav: invalid sampleRate');
  const n = Math.min(audio.left.length, audio.right.length);
  const channels = 2;
  const bytesPerSample = bitDepth / 8;
  const isFloat = bitDepth === 32;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = n * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, isFloat ? 3 : 1, true); // format tag
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  const useDither = options.dither !== false && !isFloat;
  const rng = createRng(0x51f15e);
  const pcmScale = bitDepth === 16 ? 32767 : 8388607;
  let offset = 44;
  const left = audio.left;
  const right = audio.right;

  for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 2; ch++) {
      let x = ch === 0 ? left[i]! : right[i]!;
      if (isFloat) {
        view.setFloat32(offset, x, true);
        offset += 4;
      } else {
        if (useDither) x += (rng() - rng()) / pcmScale;
        if (x > 1) x = 1;
        else if (x < -1) x = -1;
        const q = Math.round(x * pcmScale);
        if (bitDepth === 16) {
          view.setInt16(offset, q, true);
          offset += 2;
        } else {
          let v = q;
          if (v < 0) v += 0x1000000;
          view.setUint8(offset, v & 0xff);
          view.setUint8(offset + 1, (v >> 8) & 0xff);
          view.setUint8(offset + 2, (v >> 16) & 0xff);
          offset += 3;
        }
      }
    }
  }
  return new Uint8Array(buffer);
}
