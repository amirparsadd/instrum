import type { InstrumentFamily } from './instrum';

export const FAMILY_ORDER: InstrumentFamily[] = [
  'keys',
  'strings',
  'plucked',
  'brass',
  'woodwinds',
  'percussion',
  'electronic',
  'voice',
  'experimental',
];

export interface FamilyMeta {
  label: string;
  /** Very short kicker for cards. */
  kicker: string;
  blurb: string;
  accent: string;
}

export const FAMILY_META: Record<InstrumentFamily, FamilyMeta> = {
  keys: {
    label: 'Keys',
    kicker: 'Grand, tines & reeds',
    blurb: 'Concert grands, glassy tines, harpsichords, organs and reeds that breathe.',
    accent: '#d4ff4f',
  },
  strings: {
    label: 'Strings',
    kicker: 'Bowed & singing',
    blurb: 'From a whispering violin to a full string section — arco, pizzicato, spiccato and more.',
    accent: '#ffb26b',
  },
  plucked: {
    label: 'Plucked',
    kicker: 'Strings that snap',
    blurb: 'Steel-string guitars, basses, harps, banjos and sitars with pick noise and body.',
    accent: '#7fe8c7',
  },
  brass: {
    label: 'Brass',
    kicker: 'Lips & bells',
    blurb: 'Trumpets, trombones, horns and tubas with blooming filters and growling low ends.',
    accent: '#ffd166',
  },
  woodwinds: {
    label: 'Woodwinds',
    kicker: 'Air & reeds',
    blurb: 'Flutes, clarinets, oboes, saxophones, shakuhachi and bagpipes — breath included.',
    accent: '#8fd3ff',
  },
  percussion: {
    label: 'Percussion',
    kicker: 'Hits & grooves',
    blurb: 'Full kits, 808s, hand drums, marimbas, vibraphones and singing bowls.',
    accent: '#ff8a7a',
  },
  electronic: {
    label: 'Electronic',
    kicker: 'Circuits & sub',
    blurb: 'Fat analog leads, acid basses, supersaw pads, FM bells, chip synths and theremins.',
    accent: '#c2a8ff',
  },
  voice: {
    label: 'Voice',
    kicker: 'Formants & air',
    blurb: 'Vowel-shifting choirs, intimate solo voice pads and robot vocoders.',
    accent: '#ff9ec4',
  },
  experimental: {
    label: 'Experimental',
    kicker: 'Curious objects',
    blurb: 'Glass harmonicas, antique music boxes, singing bowls and sounds without a category.',
    accent: '#e8d9a8',
  },
};
