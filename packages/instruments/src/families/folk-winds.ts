import type { InstrumentDefinition } from '@instrum-music/core';
import { bagpipes } from '../woodwinds/bagpipes';
import { didgeridoo } from '../woodwinds/didgeridoo';
import { harmonica } from '../woodwinds/harmonica';
import { panFlute } from '../woodwinds/pan-flute';
import { recorder } from '../woodwinds/recorder';
import { shakuhachi } from '../woodwinds/shakuhachi';

// Folk & world winds: recorder, pan flute, harmonica, shakuhachi, didgeridoo, bagpipes.
export const folkWindsInstruments: InstrumentDefinition[] = [
  recorder,
  panFlute,
  harmonica,
  shakuhachi,
  didgeridoo,
  bagpipes,
];
