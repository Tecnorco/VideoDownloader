/** Metadata helpers for detected video elements (title, thumbnail, DRM, preview heuristics). */
import { LIMITS } from '../shared/constants';

const encryptedElements = new WeakSet<HTMLMediaElement>();
const thumbCache = new WeakMap<HTMLVideoElement, string>();

/** The `encrypted` event fires when the media uses EME (DRM). Media events don't bubble, so capture. */
export function watchEncryptedEvents(onChange: () => void): void {
  document.addEventListener('encrypted', (e) => {
    if (e.target instanceof HTMLMediaElement) {
      encryptedElements.add(e.target);
      onChange();
    }
  }, true);
}

export function isDrmProtected(v: HTMLMediaElement): boolean {
  try {
    return encryptedElements.has(v) || (v as HTMLMediaElement & { mediaKeys?: MediaKeys | null }).mediaKeys != null;
  } catch {
    return false;
  }
}

function cleanText(s: string | null | undefined, max = 160): string {
  return (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function metaContent(...names: string[]): string | undefined {
  for (const n of names) {
    const el = document.querySelector<HTMLMetaElement>(`meta[property="${n}"], meta[name="${n}"]`);
    const c = cleanText(el?.content, 2048);
    if (c) return c;
  }
  return undefined;
}

export function pageTitle(): string {
  return cleanText(metaContent('og:title', 'twitter:title') || document.title) || location.hostname;
}

export function elementTitle(v: HTMLElement): string | undefined {
  const direct = cleanText(v.getAttribute('title') || v.getAttribute('aria-label') || v.dataset.title || v.dataset.name);
  if (direct) return direct;
  const fig = v.closest('figure')?.querySelector('figcaption');
  const cap = cleanText(fig?.textContent);
  if (cap) return cap;
  const labelled = v.getAttribute('aria-labelledby');
  if (labelled) {
    const t = cleanText(document.getElementById(labelled)?.textContent);
    if (t) return t;
  }
  return undefined;
}

export function absoluteUrl(u: string | null | undefined): string | undefined {
  if (!u) return undefined;
  try {
    return new URL(u, document.baseURI).href;
  } catch {
    return undefined;
  }
}

/** Poster image, or a small captured frame if the video is same-origin (canvas not tainted). */
export function thumbnailFor(v: HTMLVideoElement): string | undefined {
  const poster = absoluteUrl(v.getAttribute('poster'));
  if (poster && /^https?:|^data:image\//.test(poster)) return poster;
  const cached = thumbCache.get(v);
  if (cached) return cached;
  if (v.readyState < 2 || !v.videoWidth || !v.videoHeight) return undefined;
  try {
    const w = LIMITS.thumbnailMaxWidth;
    const h = Math.max(1, Math.round((v.videoHeight / v.videoWidth) * w));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(v, 0, 0, w, h);
    const data = c.toDataURL('image/jpeg', 0.7); // throws SecurityError for tainted (cross-origin) canvases
    thumbCache.set(v, data);
    return data;
  } catch {
    return undefined;
  }
}

/**
 * Heuristic for decorative/preview clips (hover previews, background loops, tracking pixels):
 * tiny rendered size, or muted+looping+autoplay without controls and short duration.
 */
export function isPreviewClip(v: HTMLVideoElement): boolean {
  const r = v.getBoundingClientRect();
  if (r.width > 0 && r.height > 0 && r.width < LIMITS.minElementWidth && r.height < LIMITS.minElementHeight) return true;
  const decorative = v.muted && v.loop && v.autoplay && !v.controls;
  if (decorative && Number.isFinite(v.duration) && v.duration > 0 && v.duration < 30) return true;
  return false;
}
