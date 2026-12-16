/**
 * In-memory fake of the Chrome extension APIs used by Framedrop. Good enough to exercise
 * storage persistence, downloads lifecycle, permissions and script registration in unit tests.
 */
import { vi } from 'vitest';

type Listener<A extends unknown[]> = (...args: A) => void;
export function event<A extends unknown[]>() {
  const ls = new Set<Listener<A>>();
  return {
    addListener: (l: Listener<A>) => ls.add(l),
    removeListener: (l: Listener<A>) => ls.delete(l),
    hasListener: (l: Listener<A>) => ls.has(l),
    emit: (...a: A) => ls.forEach((l) => l(...a)),
    clear: () => ls.clear(),
  };
}

function area(name: string, changes: ReturnType<typeof event<[Record<string, chrome.storage.StorageChange>, string]>>) {
  let data: Record<string, unknown> = {};
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    _data: () => data,
    _reset: () => { data = {}; },
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys == null) return clone(data);
      const ks = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(ks.filter((k) => k in data).map((k) => [k, clone(data[k])]));
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const ch: Record<string, chrome.storage.StorageChange> = {};
      for (const [k, v] of Object.entries(items)) {
        ch[k] = { oldValue: clone(data[k]), newValue: clone(v) };
        data[k] = clone(v);
      }
      changes.emit(ch, name);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    }),
  };
}

export interface FakeDownload extends Omit<Partial<chrome.downloads.DownloadItem>, "error" | "state"> {
  id: number;
  url: string;
  filename: string;
  state: 'in_progress' | 'complete' | 'interrupted';
  bytesReceived: number;
  totalBytes: number;
  paused: boolean;
  canResume: boolean;
  error?: string;
  fileSize: number;
  exists: boolean;
}

export function createChromeMock() {
  const storageChanged = event<[Record<string, chrome.storage.StorageChange>, string]>();
  const downloadsChanged = event<[chrome.downloads.DownloadDelta]>();
  const downloadsList: FakeDownload[] = [];
  let nextDownloadId = 1;
  let granted: string[] = [];
  let registered: chrome.scripting.RegisteredContentScript[] = [];

  const chromeMock = {
    runtime: {
      id: 'test-extension',
      getURL: (p: string) => `chrome-extension://test-extension/${p.replace(/^\//, '')}`,
      sendMessage: vi.fn(async () => undefined),
      onMessage: event<[unknown, chrome.runtime.MessageSender, (r: unknown) => void]>(),
      onConnect: event<[chrome.runtime.Port]>(),
      getContexts: vi.fn(async () => []),
      ContextType: { OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT' },
      lastError: undefined,
    },
    storage: {
      local: area('local', storageChanged),
      sync: area('sync', storageChanged),
      session: area('session', storageChanged),
      onChanged: storageChanged,
    },
    downloads: {
      _list: downloadsList,
      download: vi.fn(async (opts: chrome.downloads.DownloadOptions) => {
        if (!opts.url || !/^(https?|blob|data):/.test(opts.url)) throw new Error('Invalid URL');
        if (opts.filename && (opts.filename.startsWith('/') || opts.filename.includes('..'))) throw new Error('Invalid filename');
        const item: FakeDownload = {
          id: nextDownloadId++, url: opts.url, filename: `/home/me/Downloads/${opts.filename ?? 'file'}`, state: 'in_progress',
          bytesReceived: 0, totalBytes: 0, paused: false, canResume: true, fileSize: 0, exists: true,
        };
        downloadsList.push(item);
        return item.id;
      }),
      search: vi.fn(async (q: { id?: number; state?: string }) =>
        downloadsList.filter((d) => (q.id === undefined || d.id === q.id) && (q.state === undefined || d.state === q.state)).map((d) => ({ ...d }))),
      pause: vi.fn(async (id: number) => {
        const d = downloadsList.find((x) => x.id === id)!;
        d.paused = true;
      }),
      resume: vi.fn(async (id: number) => {
        const d = downloadsList.find((x) => x.id === id)!;
        if (!d.canResume) throw new Error('cannot resume');
        d.paused = false;
      }),
      cancel: vi.fn(async (id: number) => {
        const d = downloadsList.find((x) => x.id === id);
        if (d) {
          d.state = 'interrupted';
          d.error = 'USER_CANCELED';
        }
      }),
      erase: vi.fn(async () => []),
      open: vi.fn(),
      show: vi.fn(),
      showDefaultFolder: vi.fn(),
      onChanged: downloadsChanged,
    },
    permissions: {
      _grant: (origins: string[]) => { granted = [...new Set([...granted, ...origins])]; },
      _revokeAll: () => { granted = []; },
      getAll: vi.fn(async () => ({ permissions: [], origins: [...granted] })),
      contains: vi.fn(async ({ origins = [] }: { origins?: string[] }) => origins.every((o) => granted.includes(o) || granted.includes('https://*/*') && o.startsWith('https:') || granted.includes('http://*/*') && o.startsWith('http:'))),
      request: vi.fn(async ({ origins = [] }: { origins?: string[] }) => { granted = [...new Set([...granted, ...origins])]; return true; }),
      remove: vi.fn(async ({ origins = [] }: { origins?: string[] }) => { granted = granted.filter((g) => !origins.includes(g)); return true; }),
      onAdded: event<[unknown]>(),
      onRemoved: event<[unknown]>(),
    },
    scripting: {
      _registered: () => registered,
      executeScript: vi.fn(async () => []),
      getRegisteredContentScripts: vi.fn(async ({ ids }: { ids?: string[] } = {}) => registered.filter((r) => !ids || ids.includes(r.id))),
      registerContentScripts: vi.fn(async (s: chrome.scripting.RegisteredContentScript[]) => { registered.push(...s); }),
      updateContentScripts: vi.fn(async (s: chrome.scripting.RegisteredContentScript[]) => {
        registered = registered.map((r) => s.find((x) => x.id === r.id) ?? r);
      }),
      unregisterContentScripts: vi.fn(async ({ ids }: { ids?: string[] } = {}) => { registered = registered.filter((r) => ids && !ids.includes(r.id)); }),
    },
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: 'https://example.com/page', title: 'Example' })),
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com/page' }]),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(),
      onUpdated: event<[number, Record<string, unknown>]>(),
      onRemoved: event<[number]>(),
    },
    action: {
      setBadgeText: vi.fn(async () => undefined),
      setBadgeBackgroundColor: vi.fn(async () => undefined),
      setBadgeTextColor: vi.fn(async () => undefined),
      setIcon: vi.fn(async () => undefined),
      setTitle: vi.fn(async () => undefined),
    },
    notifications: { create: vi.fn(async () => ''), clear: vi.fn(), onClicked: event<[string]>() },
    offscreen: { createDocument: vi.fn(async () => undefined), closeDocument: vi.fn(async () => undefined), Reason: { BLOBS: 'BLOBS', WORKERS: 'WORKERS' } },
    webRequest: { onHeadersReceived: event<[unknown]>() },
  };
  return chromeMock;
}

export type ChromeMock = ReturnType<typeof createChromeMock>;

export function installChrome(): ChromeMock {
  const c = createChromeMock();
  (globalThis as unknown as { chrome: unknown }).chrome = c;
  return c;
}

/** Simulate Chrome progressing a download and firing onChanged. */
export function advanceDownload(c: ChromeMock, id: number, patch: Partial<FakeDownload>) {
  const d = c.downloads._list.find((x) => x.id === id)!;
  Object.assign(d, patch);
  const delta: chrome.downloads.DownloadDelta = { id };
  if (patch.state) delta.state = { current: patch.state } as chrome.downloads.DownloadDelta["state"];
  if (patch.paused !== undefined) delta.paused = { current: patch.paused };
  if (patch.error) delta.error = { current: patch.error } as chrome.downloads.DownloadDelta["error"];
  c.downloads.onChanged.emit(delta);
}
