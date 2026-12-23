import type { InstrumentDefinition } from '@instrum/core';
import { guitarElectric } from '../plucked/guitar-electric';
import { bassElectric } from '../plucked/bass-electric';
import { ukulele } from '../plucked/ukulele';
import { banjo } from '../plucked/banjo';
import { harp } from '../plucked/harp';
import { sitar } from '../plucked/sitar';

export const pluckedInstruments: InstrumentDefinition[] = [
  guitarElectric,
  bassElectric,
  ukulele,
  banjo,
  harp,
  sitar,
];
