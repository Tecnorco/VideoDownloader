// Assemble the unpacked extension in dist/: manifest, icons, static pages, FFmpeg core.
// FRAMEDROP_E2E=1 adds host access for the local test server only (never in release builds).
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'dist');

// Vite emits HTML under dist/<name>/<name>.html already (root = src). Verify.
for (const page of ['popup/popup.html', 'options/options.html', 'processing/processing.html', 'offscreen/offscreen.html']) {
  if (!existsSync(join(dist, page))) throw new Error(`missing ${page} in dist`);
}
if (!existsSync(join(dist, 'background/service-worker.js'))) throw new Error('missing service worker');
if (!existsSync(join(dist, 'content/video-detector.js'))) throw new Error('missing content script');

const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
manifest.version = pkg.version;
if (process.env.FRAMEDROP_E2E === '1') {
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
  manifest.name += ' (test build)';
}
writeFileSync(join(dist, 'manifest.json'), JSON.stringify(manifest, null, 2));

mkdirSync(join(dist, 'icons'), { recursive: true });
cpSync(join(root, 'src/assets/icons'), join(dist, 'icons'), { recursive: true });
cpSync(join(root, 'static'), dist, { recursive: true });

// FFmpeg core (ESM build: loaded by the module worker via dynamic import).
const core = join(root, 'node_modules/@ffmpeg/core/dist/esm');
mkdirSync(join(dist, 'ffmpeg'), { recursive: true });
for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) cpSync(join(core, f), join(dist, 'ffmpeg', f));

// Sanity: no remote script URLs in the bundle (Chrome Web Store "no remote code" policy).
const offenders = [];
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|html)$/.test(e.name) && !p.includes('/ffmpeg/')) {
      const src = readFileSync(p, 'utf8');
      if (/<script[^>]+src=["']https?:/i.test(src) || /importScripts\(["']https?:/.test(src) || /unpkg\.com|jsdelivr\.net/.test(src)) offenders.push(p);
    }
  }
};
walk(dist);
if (offenders.length) {
  console.error('Remote code references found:', offenders);
  process.exit(1);
}
console.log(`dist ready (manifest v${manifest.version}${process.env.FRAMEDROP_E2E === '1' ? ', e2e host access' : ''})`);
