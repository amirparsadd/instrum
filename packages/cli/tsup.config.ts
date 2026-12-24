import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  noExternal: ['@instrum/core', '@instrum/instruments'],
  dts: false,
  clean: true,
  sourcemap: false,
  target: 'node20',
  splitting: false,
  banner: {
    js: '#!/usr/bin/env node',
  },
});
