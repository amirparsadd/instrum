import type { InstrumentDefinition } from '@instrum-music/core';
import { synthLead } from '../electronic/synth-lead';
import { synthBass } from '../electronic/synth-bass';
import { synthPad } from '../electronic/synth-pad';
import { synthPluck } from '../electronic/synth-pluck';
import { chipSynth } from '../electronic/chip-synth';
import { theremin } from '../electronic/theremin';

export const electronicAInstruments: InstrumentDefinition[] = [
  synthLead,
  synthBass,
  synthPad,
  synthPluck,
  chipSynth,
  theremin,
];
