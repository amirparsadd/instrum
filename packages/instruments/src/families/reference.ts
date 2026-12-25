import type { InstrumentDefinition } from '@instrum-music/core';
import { pianoGrand } from '../keys/piano-grand';
import { guitarAcoustic } from '../plucked/guitar-acoustic';
import { violin } from '../strings/violin';

export const referenceInstruments: InstrumentDefinition[] = [pianoGrand, guitarAcoustic, violin];
