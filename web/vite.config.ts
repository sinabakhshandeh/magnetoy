import { defineConfig } from 'vite';

// Relative base so the build works on GitHub Pages or any static folder.
// three.js (the 3D view) is its own lazily loaded chunk of ~140 kB gzipped: expected, so raise the warning limit.
export default defineConfig({ base: './', build: { chunkSizeWarningLimit: 700 } });
