import { defineInstrument } from '@instrum/core';
import { guitarAcoustic } from './guitar-acoustic';
import { renderString } from './guitar-string';

export const guitarNylon = defineInstrument({
  ...guitarAcoustic,
  id: 'guitar-nylon',
  name: 'Nylon-String Guitar',
  description: 'Nylon trebles and wound basses with finger, nail, tap and harmonic attacks.',
  tags: ['nylon', 'classical', 'fingerstyle', 'flamenco'],
  render: (ctx) => renderString(ctx, true),
});
