import '@instrum/core';
import type { InstrumentDefinition } from '@instrum/core';
import { referenceInstruments } from './families/reference';
import { keysInstruments } from './families/keys';
import { stringsInstruments } from './families/strings';
import { pluckedInstruments } from './families/plucked';
import { pluckedWorldInstruments } from './families/plucked-world';
import { brassInstruments } from './families/brass';
import { woodwindsInstruments } from './families/woodwinds';
import { folkWindsInstruments } from './families/folk-winds';
import { drumsInstruments } from './families/drums';
import { malletsInstruments } from './families/mallets';
import { electronicAInstruments } from './families/electronic-a';
import { electronicBInstruments } from './families/electronic-b';
import { voiceExperimentalInstruments } from './families/voice-experimental';

export * from './families/reference';
export * from './families/keys';
export * from './families/strings';
export * from './families/plucked';
export * from './families/plucked-world';
export * from './families/brass';
export * from './families/woodwinds';
export * from './families/folk-winds';
export * from './families/drums';
export * from './families/mallets';
export * from './families/electronic-a';
export * from './families/electronic-b';
export * from './families/voice-experimental';

/** Every instrument in the library. Importing this package registers them all. */
export const instruments: InstrumentDefinition[] = [
  ...referenceInstruments,
  ...keysInstruments,
  ...stringsInstruments,
  ...pluckedInstruments,
  ...pluckedWorldInstruments,
  ...brassInstruments,
  ...woodwindsInstruments,
  ...folkWindsInstruments,
  ...drumsInstruments,
  ...malletsInstruments,
  ...electronicAInstruments,
  ...electronicBInstruments,
  ...voiceExperimentalInstruments,
];
