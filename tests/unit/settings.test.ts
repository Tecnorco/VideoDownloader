import { describe, expect, it, vi } from 'vitest';
import { getSettings, normalizeSettings, onSettingsChanged, resetSettings, saveSettings } from '../../src/shared/storage';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';

describe('settings', () => {
  it('returns defaults when nothing is stored', async () => {
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('persists changes in chrome.storage.sync and reads them back', async () => {
    await saveSettings({ maxConcurrent: 4, preferredResolution: 720, theme: 'dark', askWhereToSave: true });
    const s = await getSettings();
    expect(s).toMatchObject({ maxConcurrent: 4, preferredResolution: 720, theme: 'dark', askWhereToSave: true, notifications: true });
    expect(chrome.storage.sync.set).toHaveBeenCalled();
  });

  it('normalises invalid or malicious values', () => {
    const s = normalizeSettings({
      maxConcurrent: 99, segmentConcurrency: -3, preferredResolution: 999, theme: 'neon', conflictAction: 'delete',
      downloadSubfolder: '../../Windows/System32', excludedDomains: ['https://WWW.Example.com/path', 'not a domain', 42, 'example.com.', 'www.example.com'],
      autoDetect: 'yes',
    });
    expect(s.maxConcurrent).toBe(6);
    expect(s.segmentConcurrency).toBe(1);
    expect(s.preferredResolution).toBe('highest');
    expect(s.theme).toBe('system');
    expect(s.conflictAction).toBe('uniquify');
    expect(s.downloadSubfolder).toBe('Windows/System32');
    expect(s.excludedDomains).toEqual(['www.example.com', 'example.com']);
    expect(s.autoDetect).toBe(true);
  });

  it('notifies listeners and resets', async () => {
    const cb = vi.fn();
    const off = onSettingsChanged(cb);
    await saveSettings({ showBadge: false });
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ showBadge: false }));
    off();
    await resetSettings();
    expect(await getSettings()).toEqual(DEFAULT_SETTINGS);
    expect(cb).toHaveBeenCalledTimes(1);
  });
});
