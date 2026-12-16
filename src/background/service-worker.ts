/**
 * Service worker entry. Event-driven: every listener is registered synchronously at top level
 * (required for MV3 wake-ups) and all state is recovered from storage on demand.
 */
import { PORT_NAMES, STORAGE_KEYS } from '../shared/constants';
import { createRouter, type PopupData, type PortMessage, type Request } from '../shared/messaging';
import { getSettings, onSettingsChanged } from '../shared/storage';
import { userError } from '../shared/errors';
import type { DownloadJob, Settings, TabDetectionState } from '../shared/types';
import { isHttpUrl } from '../shared/url-classifier';
import { isExcludedHost, sleep } from '../shared/utilities';
import { sendTabMessage } from '../shared/messaging';
import { updateBadge, forgetBadge } from './badge';
import { DetectionCoordinator, downloadableCount } from './detection-coordinator';
import { DownloadManager, pickPreferredVariant } from './download-manager';
import { backgroundFetchText, probeDirect, resolveDash, resolveHls, FetchError, type TextFetcher } from './manifest-resolver';
import { startNetworkMonitor } from './network-monitor';
import { hostAccessFor, injectDetector, syncRegisteredScripts } from './content-injector';
import { closeOffscreen, controlPipeline, pipelineStatus, startPipeline } from './offscreen-client';

// ---------- settings cache ----------
let settingsCache: Settings | null = null;
async function settings(): Promise<Settings> {
  settingsCache ??= await getSettings();
  return settingsCache;
}

// ---------- popup ports ----------
const ports = new Map<chrome.runtime.Port, { tabId?: number }>();
let ticker: ReturnType<typeof setInterval> | undefined;

function broadcast(tabId?: number, tab?: TabDetectionState): void {
  const jobs = downloads.list();
  for (const [port, sub] of ports) {
    const msg: PortMessage = { type: 'STATE', jobs, ...(tab && sub.tabId === tabId ? { tab } : {}) };
    try {
      port.postMessage(msg);
    } catch {
      ports.delete(port);
    }
  }
}

function ensureTicker(): void {
  if (ticker) return;
  ticker = setInterval(() => {
    if (!ports.size && !downloads.hasActiveWork()) {
      clearInterval(ticker);
      ticker = undefined;
      return;
    }
    void downloads.tick();
  }, 1000);
}

// ---------- detection ----------
function makeFetcher(tabId: number, frameId: number | undefined): TextFetcher {
  return async (url) => {
    try {
      return await backgroundFetchText(url);
    } catch (e) {
      // CORS-blocked from the extension origin: ask the page's own content script, which fetches
      // with the page's origin. Auth failures are not retried.
      if (e instanceof FetchError && (e.status === 401 || e.status === 403)) throw e;
      return sendTabMessage(tabId, { type: 'FETCH_TEXT', url }, frameId ?? 0);
    }
  };
}

const coordinator = new DetectionCoordinator({
  getSettings: settings,
  resolveHls,
  resolveDash,
  probeDirect,
  makeFetcher,
  onChange: (tabId, state) => {
    void settings().then((s) => updateBadge(tabId, downloadableCount(state), s.showBadge));
    broadcast(tabId, state);
  },
});

// ---------- downloads ----------
const downloads = new DownloadManager({
  getSettings: settings,
  pipeline: {
    start: startPipeline,
    control: controlPipeline,
    status: pipelineStatus,
    closeIfIdle: async () => {
      const st = await pipelineStatus();
      if (st && !st.activeJobs.length && !st.heldBlobs.length) await closeOffscreen();
    },
  },
  findVideo: async (tabId, videoId) => (await coordinator.getTab(tabId)).items.find((i) => i.id === videoId),
  notify: (job) => void notify(job),
});
downloads.onChange(() => {
  broadcast();
  if (downloads.hasActiveWork()) ensureTicker();
});

async function notify(job: DownloadJob): Promise<void> {
  const s = await settings();
  if (!s.notifications || !chrome.notifications) return;
  const name = job.filename.split('/').pop() ?? job.filename;
  await chrome.notifications.create(`job:${job.id}`, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
    title: job.state === 'completed' ? 'Download complete' : 'Download failed',
    message: job.state === 'completed' ? name : `${name}\n${job.error?.message ?? ''}`,
    priority: 0,
  }).catch(() => undefined);
}

// ---------- popup helpers ----------
let processingAvailable: boolean | undefined;
async function checkProcessing(): Promise<boolean> {
  if (processingAvailable !== undefined) return processingAvailable;
  try {
    const res = await fetch(chrome.runtime.getURL('ffmpeg/ffmpeg-core.wasm'), { method: 'HEAD' });
    processingAvailable = res.ok;
  } catch {
    processingAvailable = false;
  }
  return processingAvailable;
}

async function scanTab(tabId: number, opts: { reset: boolean; force?: boolean }): Promise<TabDetectionState> {
  const s = await settings();
  let tab: chrome.tabs.Tab | undefined;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw userError('UNKNOWN', 'That tab is no longer open.');
  }
  const url = tab.url ?? tab.pendingUrl ?? '';
  if (opts.force) coordinator.forced.add(tabId);
  const excluded = !!url && isExcludedHost(url, s.excludedDomains) && !coordinator.forced.has(tabId);
  const restricted = !!url && !isHttpUrl(url) && !url.startsWith('file:');
  if (opts.reset) await coordinator.reset(tabId, url || undefined, tab.title);
  let state = await coordinator.update(tabId, { excluded, restricted, ...(url ? { pageUrl: url } : {}), ...(tab.title ? { pageTitle: tab.title } : {}) });
  if (excluded || restricted) {
    // Nothing may be scanned here; never show leftovers from an earlier page or scan.
    await coordinator.reset(tabId, url || undefined, tab.title);
    return coordinator.update(tabId, { scanning: false, excluded, restricted });
  }

  await coordinator.update(tabId, { scanning: true });
  const result = await injectDetector(tabId);
  if (result === 'restricted') return coordinator.update(tabId, { scanning: false, restricted: true });
  try {
    await sendTabMessage(tabId, { type: 'RESCAN', force: opts.force });
  } catch {
    // Content script may still be initialising; it reports on its own after CONTENT_HELLO.
  }
  // Give manifest resolution a moment so the first paint is complete, without blocking long.
  await sleep(250);
  state = await coordinator.update(tabId, { scanning: false });
  return state;
}

// ---------- message router ----------
const router = createRouter(
  {
    POPUP_OPEN: async ({ tabId }): Promise<PopupData> => {
      await downloads.init();
      const tab = await scanTab(tabId, { reset: false });
      void downloads.refreshCompleted();
      return {
        tab,
        jobs: downloads.list(),
        settings: await settings(),
        hostAccess: await hostAccessFor(tab.pageUrl),
        processingAvailable: await checkProcessing(),
      };
    },
    REFRESH: ({ tabId, force }) => scanTab(tabId, { reset: true, force }),
    CLEAR_VIDEOS: ({ tabId }) => coordinator.clearItems(tabId),
    GET_JOBS: async () => {
      await downloads.init();
      return downloads.list();
    },
    START_DOWNLOAD: async ({ tabId, videoId, variantId, postProcess }) => {
      const state = await coordinator.getTab(tabId);
      const video = state.items.find((i) => i.id === videoId);
      if (!video) throw userError('NO_VIDEOS', 'That video is no longer on the page. Press Refresh.');
      const variant = variantId ? video.variants.find((v) => v.id === variantId) : pickPreferredVariant(video.variants, await settings());
      if (!variant) throw userError('UNSUPPORTED_FORMAT', 'No downloadable version of this video was found.');
      const job = await downloads.enqueue(video, variant, postProcess);
      ensureTicker();
      return { jobId: job.id };
    },
    PAUSE: ({ jobId }) => downloads.pause(jobId),
    RESUME: ({ jobId }) => downloads.resume(jobId),
    CANCEL: ({ jobId }) => downloads.cancel(jobId),
    RETRY: async ({ jobId }) => {
      const job = await downloads.retry(jobId);
      if (!job) throw userError('UNKNOWN', 'Download not found.');
      return { jobId: job.id };
    },
    REMOVE_JOB: ({ jobId }) => downloads.remove(jobId),
    CLEAR_FINISHED: () => downloads.clearFinished(),
    OPEN_FILE: async ({ jobId }) => {
      const id = downloads.get(jobId)?.chromeDownloadId;
      if (id !== undefined) await chrome.downloads.open(id);
    },
    SHOW_FILE: async ({ jobId }) => {
      const id = downloads.get(jobId)?.chromeDownloadId;
      if (id !== undefined) chrome.downloads.show(id);
      else chrome.downloads.showDefaultFolder();
    },
    HOST_ACCESS_CHANGED: async () => {
      await syncRegisteredScripts(await settings());
    },
    CONTENT_HELLO: async ({ pageUrl, docId, isTop }, sender) => {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return { scan: false };
      return { scan: await coordinator.hello(tabId, pageUrl, docId, isTop) };
    },
    CONTENT_REPORT: async ({ candidates, pageUrl, pageTitle, isTop, docId }, sender) => {
      const tabId = sender.tab?.id;
      if (tabId === undefined || !Array.isArray(candidates)) return;
      await coordinator.ingest(tabId, candidates.slice(0, 300), { frameId: isTop ? 0 : sender.frameId, pageUrl, pageTitle, docId: isTop ? docId : undefined });
    },
    OFFSCREEN_EVENT: async ({ jobId, event }) => {
      await downloads.onPipelineEvent(jobId, event);
    },
  },
  (msg: Request) => !('target' in msg),
);
chrome.runtime.onMessage.addListener(router);

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAMES.popup) return;
  ports.set(port, {});
  ensureTicker();
  port.onMessage.addListener((msg: PortMessage) => {
    if (msg.type === 'SUBSCRIBE') {
      ports.set(port, { tabId: msg.tabId });
      void coordinator.getTab(msg.tabId).then((tab) => port.postMessage({ type: 'STATE', tab, jobs: downloads.list() } satisfies PortMessage));
    }
  });
  port.onDisconnect.addListener(() => ports.delete(port));
});

// ---------- browser events ----------
chrome.downloads.onChanged.addListener((delta) => void downloads.onChromeChanged(delta));

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== 'loading') return;
  // Navigation, reload or SPA route change. Clear the badge now; a new document resets the list
  // when its content script says hello, and an SPA's existing content script is asked to rescan.
  void coordinator.navigationStarted(tabId, info.url);
  void updateBadge(tabId, 0, true);
  setTimeout(() => {
    sendTabMessage(tabId, { type: 'RESCAN' }, 0).catch(() => undefined);
  }, 1500);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  forgetBadge(tabId);
  void coordinator.removeTab(tabId);
});

startNetworkMonitor((tabId, frameId, candidate) => {
  void settings().then((s) => {
    if (!s.autoDetect) return;
    void coordinator.ingest(tabId, [candidate], { frameId });
  });
});

chrome.notifications?.onClicked.addListener((id) => {
  if (!id.startsWith('job:')) return;
  const job = downloads.get(id.slice(4));
  if (job?.state === 'completed' && job.chromeDownloadId !== undefined) chrome.downloads.show(job.chromeDownloadId);
  chrome.notifications.clear(id);
});

chrome.permissions.onAdded.addListener(() => void settings().then(syncRegisteredScripts));
chrome.permissions.onRemoved.addListener(() => void settings().then(syncRegisteredScripts));

onSettingsChanged((s) => {
  settingsCache = s;
  void syncRegisteredScripts(s);
  void downloads.pump();
  // Re-apply badge visibility to known tabs.
  void chrome.storage.session.get(null).then((all) => {
    for (const [k, v] of Object.entries(all)) {
      if (k.startsWith(STORAGE_KEYS.tabPrefix)) {
        const st = v as TabDetectionState;
        void updateBadge(st.tabId, downloadableCount(st), s.showBadge);
      }
    }
  });
});

chrome.runtime.onInstalled.addListener((details) => {
  void settings().then(syncRegisteredScripts);
  if (details.reason === 'install') void chrome.runtime.openOptionsPage?.().catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => {
  void settings().then(syncRegisteredScripts);
});

// Recover queue state whenever the worker starts.
void downloads.init().then(() => {
  if (downloads.hasActiveWork()) ensureTicker();
});
