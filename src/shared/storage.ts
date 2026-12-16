import { DEFAULT_SETTINGS, LIMITS, STORAGE_KEYS } from './constants';
import type { Settings } from './types';
import { clamp, normalizeDomainInput, uniq } from './utilities';
import { sanitizeSubfolder } from './filename';

/** Coerce anything read from storage into a valid Settings object. */
export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const s: Settings = { ...DEFAULT_SETTINGS };
  const bool = (k: keyof Settings) => {
    if (typeof r[k] === 'boolean') (s as unknown as Record<string, unknown>)[k] = r[k];
  };
  (['autoDetect', 'showBadge', 'notifications', 'askWhereToSave', 'oneClickDownload', 'hlsToMp4', 'showPreviewClips'] as const).forEach(bool);
  if (typeof r.downloadSubfolder === 'string') s.downloadSubfolder = sanitizeSubfolder(r.downloadSubfolder);
  if (r.preferredFormat === 'any' || r.preferredFormat === 'mp4' || r.preferredFormat === 'webm') s.preferredFormat = r.preferredFormat;
  if (['highest', 'lowest', 2160, 1440, 1080, 720, 480, 360].includes(r.preferredResolution as never)) s.preferredResolution = r.preferredResolution!;
  if (typeof r.maxConcurrent === 'number' && Number.isFinite(r.maxConcurrent)) s.maxConcurrent = clamp(Math.round(r.maxConcurrent), LIMITS.maxConcurrentMin, LIMITS.maxConcurrentMax);
  if (typeof r.segmentConcurrency === 'number' && Number.isFinite(r.segmentConcurrency)) s.segmentConcurrency = clamp(Math.round(r.segmentConcurrency), 1, 8);
  if (r.conflictAction === 'uniquify' || r.conflictAction === 'overwrite' || r.conflictAction === 'prompt') s.conflictAction = r.conflictAction;
  if (r.theme === 'system' || r.theme === 'light' || r.theme === 'dark') s.theme = r.theme;
  if (Array.isArray(r.excludedDomains)) {
    s.excludedDomains = uniq(r.excludedDomains.filter((d): d is string => typeof d === 'string').map((d) => normalizeDomainInput(d)).filter((d): d is string => !!d)).slice(0, 500);
  }
  return s;
}

export async function getSettings(): Promise<Settings> {
  const data = await chrome.storage.sync.get(STORAGE_KEYS.settings);
  return normalizeSettings(data[STORAGE_KEYS.settings]);
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = normalizeSettings({ ...(await getSettings()), ...patch });
  await chrome.storage.sync.set({ [STORAGE_KEYS.settings]: next });
  return next;
}

export async function resetSettings(): Promise<Settings> {
  await chrome.storage.sync.set({ [STORAGE_KEYS.settings]: DEFAULT_SETTINGS });
  return { ...DEFAULT_SETTINGS };
}

export function onSettingsChanged(cb: (s: Settings) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'sync' && changes[STORAGE_KEYS.settings]) cb(normalizeSettings(changes[STORAGE_KEYS.settings]!.newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
