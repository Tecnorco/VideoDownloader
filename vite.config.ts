import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const r = (p: string) => resolve(import.meta.dirname, p);

/**
 * @ffmpeg/ffmpeg ships a fallback CDN URL for its core. Framedrop always passes the bundled core,
 * so replace the fallback with the local path: the package must not reference remote code.
 */
function noRemoteFfmpegCore(): Plugin {
  return {
    name: 'framedrop-no-remote-ffmpeg-core',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@ffmpeg') || !code.includes('unpkg.com')) return null;
      return code.replace(/https:\/\/unpkg\.com\/@ffmpeg\/core@[^'"`]+\/dist\/umd\/ffmpeg-core\.js/g, '/ffmpeg/ffmpeg-core.js');
    },
  };
}

// Builds every extension page plus the module service worker.
// The content script is built separately (vite.content.config.ts) because
// content scripts cannot be ES modules.
export default defineConfig(({ mode }) => ({
  plugins: [noRemoteFfmpegCore(), react()],
  root: r('src'),
  base: '',
  publicDir: false,
  build: {
    outDir: r('dist'),
    emptyOutDir: true,
    modulePreload: false,
    sourcemap: mode === 'development',
    minify: mode !== 'development',
    target: 'chrome116',
    chunkSizeWarningLimit: 800,
    rollupOptions: {
      input: {
        popup: r('src/popup/popup.html'),
        options: r('src/options/options.html'),
        processing: r('src/processing/processing.html'),
        offscreen: r('src/offscreen/offscreen.html'),
        'service-worker': r('src/background/service-worker.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'service-worker' ? 'background/service-worker.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks: (id) => (/node_modules\/(react|react-dom|scheduler)\//.test(id) ? 'vendor-react' : undefined),
      },
    },
  },
  worker: { format: 'es', plugins: () => [noRemoteFfmpegCore()] },
}));
