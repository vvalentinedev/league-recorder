import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Renderer (React) build. The Electron main process loads dist/renderer/index.html
// with loadFile, so asset URLs must be relative.
export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    target: 'esnext',
  },
});
