import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // Relative asset paths so the static build works from any sub-path (GitHub Pages etc.).
  base: './',
  resolve: {
    alias: {
      '@instrum-music/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@instrum-music/instruments': fileURLToPath(
        new URL('../../packages/instruments/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    fs: { allow: ['../..'] },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
});
