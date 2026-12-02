import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Relative base so the build works on GitHub Pages or any static folder.
// Two pages: the sensor viewer (index.html) and the magnetic theremin (theremin.html).
// three.js (the 3D view) is its own lazily loaded chunk of ~140 kB gzipped: expected, so raise the warning limit.
export default defineConfig({
  base: './',
  build: {
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        theremin: resolve(import.meta.dirname, 'theremin.html'),
      },
    },
  },
});
