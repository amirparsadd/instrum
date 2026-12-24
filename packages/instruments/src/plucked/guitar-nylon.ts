import { defineInstrument } from '@instrum/core';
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
      case 'brightness': return { ...param, default: 0.46 };
      case 'body': return { ...param, default: 0.71 };
      case 'damping': return { ...param, default: 0.58 };
      default: return param;
    }
  }),
  render: (ctx) => renderString(ctx, true),
});
