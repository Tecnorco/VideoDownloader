import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, tabIdOf, badge, openPopup, chromeDownloads, sw, jobs } from './fixtures';

const media = resolve(import.meta.dirname, 'fixtures/site/media');

function probe(file: string): { streams: string[]; duration: number } {
  const out = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', file]).toString());
  return { streams: out.streams.map((s: { codec_type: string }) => s.codec_type).sort(), duration: Number(out.format.duration) };
}

test.describe.configure({ mode: 'serial' });

test('detects direct MP4 and WebM, shows the badge, downloads a file', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/direct.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('2');

  const popup = await openPopup(ctx, extId, tabId);
  const cards = popup.getByTestId('video-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText('Test pattern MP4');
  await expect(cards.first()).toContainText('MP4');
  await expect(cards.nth(1)).toContainText('WEBM');
  await expect(popup.getByTestId('video-count')).toHaveText('2 videos');

  await cards.first().getByTestId('download-button').click();
  const job = popup.getByTestId('job').first();
  await expect(job).toHaveAttribute('data-state', 'completed', { timeout: 30_000 });
  await expect(job).toContainText('Download completed');
  await expect(job).toContainText('Test pattern MP4');
  await expect(job.getByRole('button', { name: 'Open' })).toBeVisible();
  await expect(job.getByRole('button', { name: 'Show in folder' })).toBeVisible();

  const [d] = await chromeDownloads(ctx);
  expect(d!.state).toBe('complete');
  expect(d!.fileSize).toBe(statSync(resolve(media, 'sample.mp4')).size);
  expect((await jobs(ctx))[0]!.filename).toBe('Test pattern MP4 (360p).mp4');
  await popup.screenshot({ path: 'test-results/popup-direct.png' });
  await popup.close();
  await page.close();
});

test('"Clear list" empties the list and badge; new videos still appear; Refresh restores all', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/direct.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('2');

  let popup = await openPopup(ctx, extId, tabId);
  await expect(popup.getByTestId('video-card')).toHaveCount(2);
  await popup.screenshot({ path: 'test-results/popup-clear-before.png' });
  await popup.getByTestId('clear-videos').click();
  await expect(popup.getByTestId('empty-cleared')).toBeVisible();
  await popup.screenshot({ path: 'test-results/popup-clear-after.png' });
  await expect(popup.getByTestId('video-card')).toHaveCount(0);
  await expect.poll(() => badge(ctx, tabId)).toBe('');
  await popup.close();

  // Reopening the popup rescans the page; cleared videos stay hidden.
  popup = await openPopup(ctx, extId, tabId);
  await expect(popup.getByTestId('empty-cleared')).toBeVisible();
  await popup.waitForTimeout(800);
  await expect(popup.getByTestId('video-card')).toHaveCount(0);

  // A video added to the page afterwards does show up.
  await page.evaluate(() => {
    const v = document.createElement('video');
    v.src = 'media/sample.mp4?copy=2';
    v.title = 'Added later';
    document.body.append(v);
  });
  await expect(popup.getByTestId('video-card')).toHaveCount(1, { timeout: 10_000 });
  await expect(popup.getByTestId('video-card')).toContainText('Added later');
  await expect.poll(() => badge(ctx, tabId)).toBe('1');

  // Refresh lists everything again.
  await popup.getByRole('button', { name: 'Refresh detection' }).first().click();
  await expect(popup.getByTestId('video-card')).toHaveCount(3, { timeout: 10_000 });
  await expect.poll(() => badge(ctx, tabId)).toBe('3');
  await popup.close();
  await page.close();
});

test('multiple videos, dynamic insertion, and preview clips are filtered', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/multiple.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('3');
  // A fourth player is inserted after 1.5s; the tiny muted loop is never counted.
  await expect.poll(() => badge(ctx, tabId), { timeout: 10_000 }).toBe('4');
  const popup = await openPopup(ctx, extId, tabId);
  await expect(popup.getByTestId('video-card')).toHaveCount(4);
  await expect(popup.getByTestId('video-card').filter({ hasText: 'MOV' })).toHaveCount(1);
  await popup.close();
  await page.close();
});

test('HLS: lists qualities, assembles segments and saves an MP4', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/hls.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('1');
  const popup = await openPopup(ctx, extId, tabId);
  const card = popup.getByTestId('video-card');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('data-kind', 'hls');
  const options = card.getByRole('combobox', { name: 'Quality' }).locator('option');
  await expect(options).toHaveCount(2);
  await expect(options.first()).toContainText('360p');
  await expect(options.nth(1)).toContainText('240p');
  await expect(popup.getByText("can't be downloaded")).toHaveCount(0); // the blob: player is explained by the manifest

  await card.getByTestId('download-button').click();
  await expect(popup.getByTestId('job').filter({ hasText: 'HLS player' })).toHaveAttribute('data-state', 'completed', { timeout: 60_000 });
  const [job] = await jobs(ctx);
  expect(job!.filename).toBe('HLS player (360p).mp4');
  expect(job!.warning).toBeUndefined(); // TS → MP4 remux succeeded
  // Playwright stores downloads under generated names; probe the bytes Chrome actually saved.
  const d = (await chromeDownloads(ctx)).find((x) => x.url.startsWith('blob:'));
  expect(existsSync(d!.filename)).toBe(true);
  const p = probe(d!.filename);
  expect(p.streams).toEqual(['audio', 'video']);
  expect(p.duration).toBeGreaterThan(5);
  await popup.close();
  await page.close();
});

test('DASH: downloads separate audio and video and merges them', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/dash.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('1');
  const popup = await openPopup(ctx, extId, tabId);
  const card = popup.getByTestId('video-card');
  await expect(card).toHaveAttribute('data-kind', 'dash');
  await expect(card.getByRole('combobox', { name: 'Quality' }).locator('option')).toHaveText([/360p/, /Audio only/]);
  await card.getByTestId('download-button').click();
  const dashJob = popup.getByTestId('job').filter({ hasText: 'DASH player' });
  await expect(dashJob).toHaveAttribute('data-state', 'completed', { timeout: 60_000 });
  await expect(dashJob).not.toContainText('without sound');
  const [job] = await jobs(ctx);
  expect(job!.filename).toBe('DASH player (360p).mp4');
  expect(job!.warning).toBeUndefined();
  const d = (await chromeDownloads(ctx)).find((x) => x.url.startsWith('blob:'));
  const p = probe(d!.filename);
  expect(p.streams).toEqual(['audio', 'video']);
  expect(p.duration).toBeGreaterThan(5);
  await popup.close();
  await page.close();
});

test('encrypted and live streams are explained, never offered', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/protected.html`);
  const tabId = await tabIdOf(ctx, page);
  const popup = await openPopup(ctx, extId, tabId);
  const blocked = popup.getByTestId('blocked-list');
  await expect(blocked).toContainText('Encrypted stream');
  await expect(blocked).toContainText('Live stream');
  await expect(popup.getByTestId('video-card')).toHaveCount(0);
  expect(await badge(ctx, tabId)).toBe('');
  await popup.close();
  await page.close();
});

test('blob-only players get a clear explanation; empty pages show the empty state', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/blob.html`);
  let popup = await openPopup(ctx, extId, await tabIdOf(ctx, page));
  await expect(popup.getByTestId('blocked-list')).toContainText('Streaming player');
  await expect(popup.getByTestId('blocked-list')).toContainText('press Refresh');
  await popup.close();

  await page.goto(`${origin}/empty.html`);
  popup = await openPopup(ctx, extId, await tabIdOf(ctx, page));
  await expect(popup.getByTestId('empty')).toContainText('No downloadable videos detected on this page.');
  await expect(popup.getByRole('button', { name: 'Refresh detection' }).first()).toBeVisible();
  await popup.screenshot({ path: 'test-results/popup-empty.png' });
  await popup.close();
  await page.close();
});

test('pause, resume and cancel a running download', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/slow.html`);
  const tabId = await tabIdOf(ctx, page);
  const popup = await openPopup(ctx, extId, tabId);
  await popup.getByTestId('download-button').click();
  const job = popup.locator('[data-testid="job"][data-state="downloading"]').first();
  await expect(job).toBeVisible();
  await expect(job.getByTestId('job-detail')).toContainText('%', { timeout: 15_000 });
  await popup.screenshot({ path: 'test-results/popup-downloading.png' });
  await job.getByRole('button', { name: 'Pause' }).click();
  const paused = popup.locator('[data-testid="job"][data-state="paused"]').first();
  await expect(paused).toBeVisible();
  await paused.getByRole('button', { name: 'Resume' }).click();
  await expect(popup.locator('[data-testid="job"][data-state="downloading"]').first()).toBeVisible();
  await popup.locator('[data-testid="job"][data-state="downloading"]').first().getByRole('button', { name: 'Cancel' }).click();
  await expect(popup.locator('[data-testid="job"][data-state="cancelled"]').first()).toBeVisible();
  await expect(popup.locator('[data-testid="job"][data-state="cancelled"]').first().getByRole('button', { name: 'Retry' })).toBeVisible();
  await popup.close();
  await page.close();
});

test('detections and the download list survive a service-worker restart', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/direct.html`);
  const tabId = await tabIdOf(ctx, page);
  await expect.poll(() => badge(ctx, tabId)).toBe('2');
  const before = await sw(ctx);
  await before.evaluate(() => { (self as unknown as { marker: number }).marker = 1; });

  // Stop the worker through DevTools protocol, like Chrome does after 30 s idle.
  const helper = await ctx.newPage();
  await helper.goto(`chrome-extension://${extId}/options/options.html`);
  const cdp = await ctx.newCDPSession(helper);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await expect.poll(() => ctx.serviceWorkers().length, { timeout: 3_000 }).toBe(0).catch(() => undefined);

  const popup = await openPopup(ctx, extId, tabId); // wakes the worker
  await expect(popup.getByTestId('video-card')).toHaveCount(2);
  await expect(popup.getByTestId('job').first()).toBeVisible(); // history from earlier tests restored
  const after = await sw(ctx);
  expect(await after.evaluate(() => (self as unknown as { marker?: number }).marker)).toBeUndefined();
  await popup.close();
  await helper.close();
  await page.close();
});

test('settings persist and take effect; exclusions stop detection', async ({ ctx, extId, origin }) => {
  const opts = await ctx.newPage();
  await opts.goto(`chrome-extension://${extId}/options/options.html`);
  const badgeToggle = opts.getByRole('switch', { name: 'Show badge count' });
  await expect(badgeToggle).toBeChecked();
  await badgeToggle.click({ force: true });
  await opts.reload();
  await expect(opts.getByRole('switch', { name: 'Show badge count' })).not.toBeChecked();

  const page = await ctx.newPage();
  await page.goto(`${origin}/direct.html`);
  const tabId = await tabIdOf(ctx, page);
  let popup = await openPopup(ctx, extId, tabId);
  await expect(popup.getByTestId('video-card')).toHaveCount(2);
  expect(await badge(ctx, tabId)).toBe('');
  await popup.close();
  await opts.getByRole('switch', { name: 'Show badge count' }).click({ force: true });

  // Exclude the test site.
  await opts.getByRole('textbox', { name: 'Domain to exclude' }).fill('127.0.0.1');
  await opts.getByRole('button', { name: 'Add' }).click();
  await expect(opts.getByRole('list', { name: 'Excluded sites' })).toContainText('127.0.0.1');
  await page.reload();
  popup = await openPopup(ctx, extId, tabId);
  await expect(popup.getByTestId('empty-excluded')).toBeVisible();
  await popup.getByRole('button', { name: 'Scan this page once' }).click();
  await expect(popup.getByTestId('video-card')).toHaveCount(2);
  await popup.close();
  await opts.getByRole('button', { name: 'Remove 127.0.0.1' }).click();
  await expect(opts.getByText('No excluded sites.')).toBeVisible();
  await opts.screenshot({ path: 'test-results/settings.png', fullPage: true });
  await opts.close();
  await page.close();
});

test('restricted browser pages are reported clearly', async ({ ctx, extId }) => {
  const page = await ctx.newPage();
  await page.goto('chrome://version');
  const id = await (await sw(ctx)).evaluate(async () => (await chrome.tabs.query({})).find((t) => t.url?.startsWith('chrome://version'))?.id);
  const popup = await openPopup(ctx, extId, id!);
  await expect(popup.getByTestId('empty-restricted')).toBeVisible();
  await popup.close();
  await page.close();
});

test('processing page extracts MP3 audio locally with FFmpeg WASM', async ({ ctx, extId }) => {
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/processing/processing.html`);
  await p.getByTestId('file-input').setInputFiles(resolve(media, 'sample.mp4'));
  await p.getByTestId('run').click();
  await expect(p.getByTestId('result')).toContainText('sample.mp3', { timeout: 60_000 });
  await p.screenshot({ path: 'test-results/processing.png', fullPage: true });
  await p.close();
});

test('processing page re-encodes WebM → MP4 and MP4 → WebM, and extracts Opus', async ({ ctx, extId }) => {
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${extId}/processing/processing.html`);
  await p.getByTestId('file-input').setInputFiles(resolve(media, 'sample.webm'));
  await p.getByRole('radio', { name: /Convert video/ }).click();
  await p.getByTestId('run').click();
  await expect(p.getByTestId('result')).toContainText('sample.mp4', { timeout: 90_000 });

  await p.getByTestId('file-input').setInputFiles(resolve(media, 'clip-b.mp4'));
  await p.getByRole('radio', { name: /Convert video/ }).click();
  await p.getByLabel('Format').selectOption('webm');
  await p.getByTestId('run').click();
  await expect(p.getByTestId('result')).toContainText('clip-b.webm', { timeout: 90_000 });

  await p.getByRole('radio', { name: /Extract audio/ }).click();
  await p.getByLabel('Format').selectOption('opus');
  await p.getByTestId('run').click();
  await expect(p.getByTestId('result')).toContainText('clip-b.opus', { timeout: 60_000 });
  await p.close();
});

test('popup "Download audio as MP3" runs the local pipeline', async ({ ctx, extId, origin }) => {
  const page = await ctx.newPage();
  await page.goto(`${origin}/direct.html`);
  const tabId = await tabIdOf(ctx, page);
  const popup = await openPopup(ctx, extId, tabId);
  await popup.emulateMedia({ colorScheme: 'dark' });
  const card = popup.getByTestId('video-card').first();
  await card.getByRole('button', { name: 'More options' }).click();
  await popup.screenshot({ path: 'test-results/popup-menu-dark.png' });
  await popup.getByRole('menuitem', { name: 'Download audio as MP3' }).click();
  const job = popup.getByTestId('job').filter({ hasText: 'Test pattern MP4.mp3' });
  await expect(job).toHaveAttribute('data-state', 'completed', { timeout: 60_000 });
  const d = (await chromeDownloads(ctx)).find((x) => x.url.startsWith('blob:') && x.state === 'complete');
  expect(probe(d!.filename).streams).toEqual(['audio']);
  await popup.close();
  await page.close();
});
