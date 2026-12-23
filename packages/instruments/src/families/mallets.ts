import type { InstrumentDefinition } from '@instrum/core';
import { marimba } from '../percussion/marimba';
import { vibraphone } from '../percussion/vibraphone';
import { glockenspiel } from '../percussion/glockenspiel';
import { timpani } from '../percussion/timpani';
import { kalimba } from '../percussion/kalimba';
import { steelDrum } from '../percussion/steel-drum';
import { tubularBells } from '../percussion/tubular-bells';
import { handpan } from '../percussion/handpan';

export const malletsInstruments: InstrumentDefinition[] = [
  marimba,
  vibraphone,
  glockenspiel,
  timpani,
  kalimba,
  steelDrum,
  tubularBells,
  handpan,
];
