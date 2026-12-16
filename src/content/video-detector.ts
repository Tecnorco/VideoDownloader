/**
 * Content script entry. Injected either automatically (sites the user granted access to)
 * or on demand when the popup opens (activeTab). Idempotent: a second injection reuses the
 * running instance.
 */
import { createRouter, type Request } from '../shared/messaging';
import type { RawCandidate } from '../shared/types';
import { debounce, fetchPlayerStyle, randomId } from '../shared/utilities';
import { userError } from '../shared/errors';
import { isHttpUrl } from '../shared/url-classifier';
import { collectDom, DomObserver } from './dom-observer';
import { ResourceMonitor } from './resource-monitor';
import { pageTitle, watchEncryptedEvents } from './metadata';

const MAX_FETCH_TEXT = 5 * 1024 * 1024;

interface DetectorInstance {
  scan(): Promise<number>;
}

declare global {
  interface Window {
    __framedropDetector?: DetectorInstance;
  }
}

export function createDetector(): DetectorInstance {
  const docId = randomId();
  const isTop = window === window.top;
  let started = false;
  let lastSignature = '';
  const resources = new ResourceMonitor(() => schedule());
  const dom = new DomObserver(() => schedule());

  function collect(): RawCandidate[] {
    return [...collectDom(), ...resources.collect()];
  }

  async function report(force = false): Promise<number> {
    const candidates = collect();
    const signature = JSON.stringify(candidates.map((c) => [c.url, c.width, c.height, c.drm, c.thumbnail?.length, c.sizeBytes, c.preview]));
    if (force || signature !== lastSignature) {
      lastSignature = signature;
      try {
        await chrome.runtime.sendMessage({ type: 'CONTENT_REPORT', candidates, pageUrl: location.href, pageTitle: pageTitle(), docId, isTop } satisfies Request);
      } catch {
        // Extension reloaded/updated – this orphaned script stops itself.
        stop();
      }
    }
    return candidates.length;
  }

  const schedule = debounce(() => void report(), 400);

  function start() {
    if (started) return;
    started = true;
    watchEncryptedEvents(() => schedule());
    dom.start();
    resources.start();
  }

  function stop() {
    dom.stop();
    resources.stop();
    started = false;
  }

  chrome.runtime.onMessage.addListener(
    createRouter({
      RESCAN: async () => {
        start();
        return { count: await report(true) };
      },
      FETCH_TEXT: async ({ url }) => {
        // Used only for manifests (.m3u8/.mpd) the page itself loaded and the extension
        // couldn't read due to CORS. Runs with the page's own origin; nothing is sent elsewhere.
        if (!isHttpUrl(url)) throw userError('INVALID_URL');
        const res = await fetchPlayerStyle(url, { cache: 'no-store' });
        if (!res.ok) throw userError('INACCESSIBLE', `Manifest request failed (${res.status}).`);
        const len = Number(res.headers.get('content-length') ?? 0);
        if (len > MAX_FETCH_TEXT) throw userError('UNSUPPORTED_STREAM', 'Manifest is too large.');
        const text = await res.text();
        return { text: text.slice(0, MAX_FETCH_TEXT), finalUrl: res.url || url };
      },
    }, (msg) => msg.type === 'RESCAN' || msg.type === 'FETCH_TEXT'),
  );

  // Ask the service worker whether this page should be scanned (settings, exclusions, popup request).
  chrome.runtime.sendMessage({ type: 'CONTENT_HELLO', pageUrl: location.href, docId, isTop } satisfies Request)
    .then((res: { ok: boolean; data?: { scan: boolean } } | undefined) => {
      if (res?.ok && res.data?.scan) {
        start();
        void report(true);
      }
    })
    .catch(() => undefined);

  return {
    scan: async () => {
      start();
      return report(true);
    },
  };
}

if (!window.__framedropDetector && typeof chrome !== 'undefined' && chrome.runtime?.id) {
  window.__framedropDetector = createDetector();
}
