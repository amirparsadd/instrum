import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  // The imports package and alphaTab (used for Guitar Pro / MusicXML) are bundled
  // and split into a lazy chunk so `instrum make` / `render` start without loading them.
  noExternal: ['@instrum-music/core', '@instrum-music/instruments', '@instrum-music/imports', '@coderline/alphatab'],
  splitting: true,
  dts: false,
  clean: true,
  sourcemap: false,
  target: 'node20',
  banner: {
    js: '#!/usr/bin/env node',
  },
});
