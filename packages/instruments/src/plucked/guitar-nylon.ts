import { defineInstrument } from '@instrum-music/core';
import { guitarAcoustic } from './guitar-acoustic';
import { renderString } from './guitar-string';

export const guitarNylon = defineInstrument({
  ...guitarAcoustic,
  id: 'guitar-nylon',
  name: 'Nylon-String Guitar',
  description: 'Nylon trebles and wound basses with finger, nail, tap and harmonic attacks.',
  tags: ['nylon', 'classical', 'fingerstyle', 'flamenco'],
  params: guitarAcoustic.params?.map((param) => {
    switch (param.key) {
      case 'brightness': return { ...param, default: 0.07 };
      case 'sustain': return { ...param, default: 0.34 };
      case 'body': return { ...param, default: 0.75 };
      case 'pickNoise': return { ...param, default: 0.16 };
      case 'damping': return { ...param, default: 0.97 };
      default: return param;
    }
  }),
  render: (ctx) => renderString(ctx, true),
});
