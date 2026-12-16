import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const r = (p: string) => resolve(import.meta.dirname, p);

// Content script: one self-contained IIFE, no imports at runtime.
export default defineConfig(({ mode }) => ({
  publicDir: false,
  build: {
    outDir: r('dist/content'),
    emptyOutDir: false,
    sourcemap: mode === 'development' ? 'inline' : false,
    minify: mode !== 'development',
    target: 'chrome116',
    lib: {
      entry: r('src/content/video-detector.ts'),
      formats: ['iife'],
      name: 'FramedropDetector',
      fileName: () => 'video-detector.js',
    },
  },
}));
