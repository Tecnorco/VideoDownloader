/**
 * Network observation via chrome.webRequest (response headers only – never bodies).
 * Chrome only delivers events for hosts the user granted access to, so this is silent
 * until the user opts into automatic detection.
 */
import { LIMITS } from '../shared/constants';
import type { RawCandidate } from '../shared/types';
import { classifyMedia, isAdHost, looksLikeSegment, normalizeMime } from '../shared/url-classifier';

export type NetworkSink = (tabId: number, frameId: number, candidate: RawCandidate) => void;

function header(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string | undefined {
  return headers?.find((h) => h.name.toLowerCase() === name)?.value;
}

/** Total size from Content-Range ("bytes 0-99/12345") or Content-Length. */
export function totalSizeFromHeaders(headers: chrome.webRequest.HttpHeader[] | undefined, status: number): number | undefined {
  const range = header(headers, 'content-range');
  const total = range ? Number(/\/(\d+)\s*$/.exec(range)?.[1]) : NaN;
  if (Number.isFinite(total) && total > 0) return total;
  if (status === 206) return undefined;
  const len = Number(header(headers, 'content-length'));
  return Number.isFinite(len) && len > 0 ? len : undefined;
}

/** Pure decision function (unit tested): does this response describe a video we should list? */
export function candidateFromResponse(d: {
  url: string;
  statusCode: number;
  type: string;
  initiator?: string;
  responseHeaders?: chrome.webRequest.HttpHeader[];
}): RawCandidate | undefined {
  if (d.statusCode < 200 || d.statusCode >= 400) return undefined;
  if (d.initiator?.startsWith('chrome-extension://')) return undefined;
  const mime = normalizeMime(header(d.responseHeaders, 'content-type'));
  const cls = classifyMedia(d.url, mime);
  if (!cls) return undefined;
  if (isAdHost(d.url)) return undefined;
  const size = totalSizeFromHeaders(d.responseHeaders, d.statusCode);
  if (cls.kind === 'direct') {
    if (looksLikeSegment(d.url)) return undefined;
    if (size !== undefined && size < LIMITS.minNetworkFileBytes) return undefined;
    if (d.type === 'xmlhttprequest' && !mime.startsWith('video/')) return undefined;
  }
  return { url: d.url, source: 'network', kind: cls.kind, mimeType: mime || undefined, sizeBytes: size };
}

const recent = new Map<string, number>();

export function startNetworkMonitor(sink: NetworkSink): void {
  if (!chrome.webRequest?.onHeadersReceived) return;
  chrome.webRequest.onHeadersReceived.addListener(
    (d) => {
      if (d.tabId < 0) return undefined;
      // Players issue many range requests for one file – handle each URL once per tab per 10s.
      const key = `${d.tabId}|${d.url}`;
      const now = Date.now();
      if ((recent.get(key) ?? 0) > now - 10_000) return undefined;
      recent.set(key, now);
      if (recent.size > 2000) {
        for (const [k, t] of recent) if (t < now - 10_000) recent.delete(k);
      }
      const c = candidateFromResponse(d);
      if (c) sink(d.tabId, d.frameId, c);
      return undefined;
    },
    { urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'other', 'main_frame', 'sub_frame', 'object'] },
    ['responseHeaders'],
  );
}
