/**
 * DOM-based detection: <video>, <source>, lazy data-src attributes, direct links to
 * video files and og:video meta tags. A MutationObserver re-triggers collection when
 * players are inserted or sources change (dynamic pages / SPAs).
 */
import type { RawCandidate } from '../shared/types';
import { classifyMedia, heightFromText, isBlobUrl, isHttpUrl } from '../shared/url-classifier';
import { absoluteUrl, elementTitle, isDrmProtected, isPreviewClip, metaContent, thumbnailFor } from './metadata';

const MAX_LINKS = 40;
let groupCounter = 0;
const groupKeys = new WeakMap<Element, string>();

function groupKeyOf(el: Element): string {
  let k = groupKeys.get(el);
  if (!k) {
    k = `v${++groupCounter}-${Math.random().toString(36).slice(2, 6)}`;
    groupKeys.set(el, k);
  }
  return k;
}

function sourceLabel(s: Element): string | undefined {
  for (const attr of ['label', 'size', 'res', 'data-res', 'data-quality', 'data-label', 'title', 'quality']) {
    const v = s.getAttribute(attr)?.trim();
    if (v) return /^\d{3,4}$/.test(v) ? `${v}p` : v;
  }
  return undefined;
}

function finite(n: number): number | undefined {
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function collectVideoElement(v: HTMLVideoElement): RawCandidate[] {
  const out: RawCandidate[] = [];
  const groupKey = groupKeyOf(v);
  const title = elementTitle(v);
  const thumbnail = thumbnailFor(v);
  const drm = isDrmProtected(v);
  const preview = isPreviewClip(v);
  const current = v.currentSrc || absoluteUrl(v.getAttribute('src')) || '';
  const base = { title, thumbnail, drm, preview, groupKey, duration: finite(v.duration) } satisfies Partial<RawCandidate>;

  if (current && isBlobUrl(current)) {
    out.push({ ...base, url: current, source: 'dom', blobOnly: true, width: v.videoWidth || undefined, height: v.videoHeight || undefined });
  } else if (current && isHttpUrl(current)) {
    out.push({
      ...base,
      url: current,
      source: 'dom',
      width: v.videoWidth || undefined,
      height: v.videoHeight || undefined,
      label: undefined,
    });
  }

  for (const s of Array.from(v.querySelectorAll('source'))) {
    const src = absoluteUrl(s.getAttribute('src') || s.getAttribute('data-src'));
    if (!src || src === current || !isHttpUrl(src)) continue;
    const label = sourceLabel(s);
    out.push({ ...base, url: src, source: 'source-element', mimeType: s.getAttribute('type') || undefined, label, height: heightFromText(label) });
  }

  // Lazy-loading players keep the real URL in data attributes until play.
  for (const attr of ['data-src', 'data-video-src', 'data-video', 'data-url', 'data-hls', 'data-dash']) {
    const src = absoluteUrl(v.getAttribute(attr));
    if (src && src !== current && classifyMedia(src)) out.push({ ...base, url: src, source: 'dom' });
  }
  // If the element has a currentSrc we know its dimensions belong to that URL only.
  return out;
}

export function collectLinks(): RawCandidate[] {
  const out: RawCandidate[] = [];
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    if (out.length >= MAX_LINKS) break;
    const href = a.href;
    const c = classifyMedia(href);
    if (!c || c.kind !== 'direct') continue;
    const text = (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    out.push({ url: href, source: 'dom', title: text && !/^(download|link|here|\S+\.\w{3,4})$/i.test(text) ? text : undefined, label: text || undefined, height: heightFromText(text) ?? heightFromText(href) });
  }
  return out;
}

export function collectMeta(): RawCandidate[] {
  const out: RawCandidate[] = [];
  const url = metaContent('og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream');
  const abs = absoluteUrl(url);
  if (abs && classifyMedia(abs, metaContent('og:video:type'))) {
    const w = Number(metaContent('og:video:width')) || undefined;
    const h = Number(metaContent('og:video:height')) || undefined;
    out.push({ url: abs, source: 'meta', mimeType: metaContent('og:video:type'), width: w, height: h, thumbnail: absoluteUrl(metaContent('og:image')) });
  }
  return out;
}

export function collectDom(): RawCandidate[] {
  const videos = Array.from(document.querySelectorAll('video'));
  return [...videos.flatMap(collectVideoElement), ...collectLinks(), ...collectMeta()];
}

/** Watches for inserted/changed players and media lifecycle events. */
export class DomObserver {
  private mo?: MutationObserver;
  private readonly onMediaEvent = (e: Event) => {
    if (e.target instanceof HTMLVideoElement) this.onChange();
  };

  constructor(private readonly onChange: () => void) {}

  start(): void {
    if (this.mo) return;
    this.mo = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') {
          if (r.target instanceof HTMLMediaElement || r.target instanceof HTMLSourceElement) return this.onChange();
        } else {
          for (const n of Array.from(r.addedNodes)) {
            if (n instanceof Element && (n.tagName === 'VIDEO' || n.tagName === 'SOURCE' || n.querySelector?.('video, source, a[href]'))) return this.onChange();
            if (n instanceof HTMLAnchorElement) return this.onChange();
          }
        }
      }
    });
    this.mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'poster', 'data-src'] });
    for (const ev of ['loadedmetadata', 'loadeddata', 'play', 'emptied']) document.addEventListener(ev, this.onMediaEvent, true);
  }

  stop(): void {
    this.mo?.disconnect();
    this.mo = undefined;
    for (const ev of ['loadedmetadata', 'loadeddata', 'play', 'emptied']) document.removeEventListener(ev, this.onMediaEvent, true);
  }
}
