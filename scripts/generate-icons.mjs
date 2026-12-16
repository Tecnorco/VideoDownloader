// Renders the original Framedrop logo SVG to PNG icons using the pre-installed Chromium.
// Usage: node scripts/generate-icons.mjs   (writes src/assets/icons/*.png)
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const out = resolve(import.meta.dirname, '../src/assets/icons');
mkdirSync(out, { recursive: true });

const logo = (bg, small) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="100%" height="100%">
  <rect x="1" y="1" width="30" height="30" rx="8" fill="${bg}"/>
  <path d="M10 8.5v10.2l8.4-5.1z" fill="#fff"/>
  <path d="M21 9v9.5M17.2 15.2 21 19l3.8-3.8" stroke="#fff" stroke-width="${small ? 2.8 : 2.4}" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  <rect x="8" y="22.5" width="16" height="2.6" rx="1.3" fill="#fff" opacity=".9"/>
</svg>`;

const variants = [
  { name: 'icon', bg: '#1a73e8', sizes: [16, 32, 48, 128] },
  { name: 'icon-active', bg: '#1a73e8', sizes: [16, 32] },
  { name: 'icon-idle', bg: '#6b7280', sizes: [16, 32] },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const v of variants) {
  for (const size of v.sizes) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${logo(v.bg, size <= 32)}</body></html>`);
    await page.screenshot({ path: `${out}/${v.name}-${size}.png`, omitBackground: true });
  }
}
await browser.close();
console.log('icons written to', out);
