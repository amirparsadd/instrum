import type { InstrumentDefinition } from '@instrum-music/core';
import { drumKit } from '../percussion/drum-kit';
import { drum808 } from '../percussion/drum-808';
import { djembe } from '../percussion/djembe';
import { tabla } from '../percussion/tabla';
import { taiko } from '../percussion/taiko';
import { cajon } from '../percussion/cajon';

export const drumsInstruments: InstrumentDefinition[] = [drumKit, drum808, djembe, tabla, taiko, cajon];
