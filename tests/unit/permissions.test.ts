import { describe, expect, it } from 'vitest';
import { exclusionPatterns, hasAllSites, hostAccessFor, injectDetector, syncRegisteredScripts, CONTENT_SCRIPT_ID } from '../../src/background/content-injector';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import type { ChromeMock } from './chrome-mock';

const c = () => (globalThis as unknown as { chrome: ChromeMock }).chrome;

describe('permission handling', () => {
  it('registers no automatic content script without host permission', async () => {
    expect(await syncRegisteredScripts(DEFAULT_SETTINGS)).toEqual([]);
    expect(c().scripting.registerContentScripts).not.toHaveBeenCalled();
  });

  it('registers for exactly the origins the user granted, minus exclusions', async () => {
    c().permissions._grant(['https://videos.example/*']);
    await syncRegisteredScripts({ ...DEFAULT_SETTINGS, excludedDomains: ['bank.example'] });
    const [reg] = c().scripting._registered();
    expect(reg).toMatchObject({ id: CONTENT_SCRIPT_ID, matches: ['https://videos.example/*'], allFrames: true, excludeMatches: ['*://bank.example/*', '*://*.bank.example/*'] });
    c().permissions._grant(['https://other.example/*']);
    await syncRegisteredScripts(DEFAULT_SETTINGS);
    expect(c().scripting._registered()[0]!.matches).toEqual(['https://videos.example/*', 'https://other.example/*']);
  });

  it('unregisters when automatic detection is turned off or access revoked', async () => {
    c().permissions._grant(['https://videos.example/*']);
    await syncRegisteredScripts(DEFAULT_SETTINGS);
    expect(c().scripting._registered()).toHaveLength(1);
    await syncRegisteredScripts({ ...DEFAULT_SETTINGS, autoDetect: false });
    expect(c().scripting._registered()).toHaveLength(0);
    await syncRegisteredScripts(DEFAULT_SETTINGS);
    c().permissions._revokeAll();
    await syncRegisteredScripts(DEFAULT_SETTINGS);
    expect(c().scripting._registered()).toHaveLength(0);
  });

  it('reports host access for the current page', async () => {
    expect(await hostAccessFor('https://videos.example/watch')).toEqual({ site: false, all: false, sitePattern: 'https://videos.example/*' });
    c().permissions._grant(['https://videos.example/*']);
    expect((await hostAccessFor('https://videos.example/watch')).site).toBe(true);
    c().permissions._grant(['http://*/*', 'https://*/*']);
    expect(await hostAccessFor('https://any.example/')).toMatchObject({ site: true, all: true });
    expect((await hostAccessFor('chrome://settings')).sitePattern).toBeUndefined();
    expect(hasAllSites(['<all_urls>'])).toBe(true);
  });

  it('reports restricted pages when injection is refused', async () => {
    c().scripting.executeScript.mockRejectedValue(new Error('Cannot access a chrome:// URL'));
    expect(await injectDetector(5)).toBe('restricted');
    c().scripting.executeScript.mockReset();
    c().scripting.executeScript.mockRejectedValueOnce(new Error('frame denied')).mockResolvedValueOnce([]);
    expect(await injectDetector(5)).toBe('ok');
    expect(c().scripting.executeScript).toHaveBeenLastCalledWith({ target: { tabId: 5, frameIds: [0] }, files: ['content/video-detector.js'] });
  });

  it('builds exclusion match patterns', () => {
    expect(exclusionPatterns(['a.com'])).toEqual(['*://a.com/*', '*://*.a.com/*']);
  });
});
