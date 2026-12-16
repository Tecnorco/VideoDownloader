/**
 * Content script lifecycle:
 * - On demand (default): injected into the active tab when the popup opens (activeTab grant).
 * - Automatic: registered for the origins the user granted (one site or all sites).
 */
import type { Settings } from '../shared/types';

export const CONTENT_SCRIPT_ID = 'framedrop-detector';
export const CONTENT_SCRIPT_FILE = 'content/video-detector.js';

export type InjectResult = 'ok' | 'restricted';

export async function injectDetector(tabId: number): Promise<InjectResult> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: [CONTENT_SCRIPT_FILE] });
    return 'ok';
  } catch {
    // Some frames may be off-limits (cross-origin without access); try the top frame alone.
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [CONTENT_SCRIPT_FILE] });
      return 'ok';
    } catch {
      return 'restricted';
    }
  }
}

export function exclusionPatterns(domains: readonly string[]): string[] {
  return domains.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);
}

export async function grantedOrigins(): Promise<string[]> {
  const all = await chrome.permissions.getAll();
  return (all.origins ?? []).filter((o) => /^(https?|\*):\/\//.test(o));
}

export function hasAllSites(origins: readonly string[]): boolean {
  return origins.includes('<all_urls>') || (origins.includes('http://*/*') && origins.includes('https://*/*')) || origins.includes('*://*/*');
}

/** Keep the dynamic content-script registration in sync with permissions + settings. */
export async function syncRegisteredScripts(settings: Settings): Promise<string[]> {
  const origins = await grantedOrigins();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => []);
  if (!settings.autoDetect || origins.length === 0) {
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => undefined);
    return [];
  }
  const script: chrome.scripting.RegisteredContentScript = {
    id: CONTENT_SCRIPT_ID,
    js: [CONTENT_SCRIPT_FILE],
    matches: origins,
    excludeMatches: exclusionPatterns(settings.excludedDomains),
    allFrames: true,
    runAt: 'document_idle',
    persistAcrossSessions: true,
  };
  try {
    if (existing.length) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  } catch (e) {
    console.warn('[Framedrop] content script registration failed', e);
    // Invalid exclusion pattern or stale registration – re-register from scratch without exclusions.
    await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] }).catch(() => undefined);
    await chrome.scripting.registerContentScripts([{ ...script, excludeMatches: [] }]).catch(() => undefined);
  }
  return origins;
}

export async function hostAccessFor(url: string | undefined): Promise<{ site: boolean; all: boolean; sitePattern?: string }> {
  const origins = await grantedOrigins();
  const all = hasAllSites(origins);
  let sitePattern: string | undefined;
  let site = all;
  try {
    if (url) {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        sitePattern = `${u.protocol}//${u.hostname}/*`;
        site = all || (await chrome.permissions.contains({ origins: [sitePattern] }));
      }
    }
  } catch {
    // ignore
  }
  return { site, all, sitePattern };
}
