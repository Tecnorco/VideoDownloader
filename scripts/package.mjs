// Zip dist/ into release/framedrop-<version>.zip for Chrome Web Store upload.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'dist/manifest.json'), 'utf8'));
if (manifest.host_permissions?.length) {
  console.error('dist/ is a test build (has host_permissions). Run `npm run build` first.');
  process.exit(1);
}
mkdirSync(join(root, 'release'), { recursive: true });
const out = join(root, 'release', `framedrop-${manifest.version}.zip`);
if (existsSync(out)) rmSync(out);
execFileSync('zip', ['-r', '-X', '-q', out, '.', '-x', '*.map'], { cwd: join(root, 'dist'), stdio: 'inherit' });
console.log('packaged', out);
