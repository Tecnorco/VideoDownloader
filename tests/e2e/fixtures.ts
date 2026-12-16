import { test as base, chromium, expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server } from 'node:http';
// @ts-expect-error – plain ESM helper without types
import { startServer } from './server.mjs';

const EXT = resolve(import.meta.dirname, '../../dist');

interface WorkerFixtures {
  ctx: BrowserContext;
  extId: string;
  origin: string;
}

export const test = base.extend<object, WorkerFixtures>({
  ctx: [async ({}, use) => {
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'framedrop-')), {
      channel: 'chromium',
      headless: true,
      acceptDownloads: true,
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    });
    await use(ctx);
    await ctx.close();
  }, { scope: 'worker' }],
  extId: [async ({ ctx }, use) => {
    let [sw] = ctx.serviceWorkers();
    sw ??= await ctx.waitForEvent('serviceworker');
    // Automatic detection starts once onInstalled has registered the content script.
    await expect.poll(() => sw!.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length), { timeout: 10_000 }).toBe(1);
    await use(new URL(sw.url()).host);
  }, { scope: 'worker' }],
  origin: [async ({}, use) => {
    const server: Server = await startServer(0);
    const addr = server.address() as { port: number };
    await use(`http://127.0.0.1:${addr.port}`);
    server.close();
  }, { scope: 'worker' }],
});

export { expect };

/** The extension's current service worker (it may have been restarted). */
export async function sw(ctx: BrowserContext): Promise<Worker> {
  const live = ctx.serviceWorkers().filter((w) => w.url().startsWith('chrome-extension://'));
  if (live.length) return live[live.length - 1]!;
  return ctx.waitForEvent('serviceworker');
}

export async function tabIdOf(ctx: BrowserContext, page: Page): Promise<number> {
  const url = page.url();
  const w = await sw(ctx);
  const id = await w.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  if (id === undefined) throw new Error(`tab not found for ${url}`);
  return id;
}

export async function badge(ctx: BrowserContext, tabId: number): Promise<string> {
  return (await sw(ctx)).evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
}

export async function openPopup(ctx: BrowserContext, extId: string, tabId: number): Promise<Page> {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 380, height: 600 });
  await p.goto(`chrome-extension://${extId}/popup/popup.html?tabId=${tabId}`);
  return p;
}

export interface DownloadInfo { url: string; filename: string; state: string; fileSize: number; exists: boolean; error?: string }

export async function chromeDownloads(ctx: BrowserContext): Promise<DownloadInfo[]> {
  return (await sw(ctx)).evaluate(async () =>
    (await chrome.downloads.search({ orderBy: ['-startTime'] })).map((d) => ({ url: d.url, filename: d.filename, state: d.state, fileSize: d.fileSize, exists: d.exists, error: d.error })));
}

export interface JobInfo { filename: string; state: string; warning?: string; fileSize?: number; error?: { code: string; message: string } }

/** Download jobs as stored by the extension (newest first). */
export async function jobs(ctx: BrowserContext): Promise<JobInfo[]> {
  return (await sw(ctx)).evaluate(async () => {
    const { jobs = [] } = await chrome.storage.local.get('jobs');
    return (jobs as JobInfo[]).slice().sort((a, b) => (b as unknown as { createdAt: number }).createdAt - (a as unknown as { createdAt: number }).createdAt);
  });
}
