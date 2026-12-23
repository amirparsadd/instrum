import type { InstrumentDefinition } from '@instrum/core';
import { fmBell } from '../electronic/fm-bell';
import { fmBass } from '../electronic/fm-bass';
import { fmKeys } from '../electronic/fm-keys';
import { wobbleBass } from '../electronic/wobble-bass';
import { synthBrass } from '../electronic/synth-brass';
import { padAmbient } from '../electronic/pad-ambient';

export const electronicBInstruments: InstrumentDefinition[] = [
  fmBell,
  fmBass,
  fmKeys,
  wobbleBass,
  synthBrass,
  padAmbient,
];
