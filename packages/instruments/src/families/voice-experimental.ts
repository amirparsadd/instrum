import type { InstrumentDefinition } from '@instrum-music/core';
import { choir } from '../voice/choir';
import { voicePad } from '../voice/voice-pad';
import { vocoder } from '../voice/vocoder';
import { glassHarmonica } from '../experimental/glass-harmonica';
import { musicBox } from '../experimental/music-box';
import { singingBowl } from '../experimental/singing-bowl';

export const voiceExperimentalInstruments: InstrumentDefinition[] = [
  choir,
  voicePad,
  vocoder,
  glassHarmonica,
  musicBox,
  singingBowl,
];
