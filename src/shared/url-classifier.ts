import { AD_HOST_SUFFIXES, DIRECT_EXTENSIONS, MIME_TO_CONTAINER } from './constants';
import type { MediaKind } from './types';
import { hostMatchesDomain } from './utilities';

export interface Classification {
  kind: MediaKind;
  container: string;
}

const SEGMENT_EXT = new Set(['ts', 'm4s', 'aac', 'cmfv', 'cmfa', 'fmp4', 'm4a', 'mp3', 'vtt', 'webvtt', 'jpg', 'png', 'key']);

/** Only http(s) URLs are ever downloaded. Rejects javascript:, data:, file:, chrome-extension:, etc. */
export function isHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
}

export function isBlobUrl(url: string): boolean {
  return url.startsWith('blob:');
}

export function extensionOf(url: string): string {
  try {
    const path = new URL(url).pathname;
    const last = path.split('/').pop() ?? '';
    const dot = last.lastIndexOf('.');
    return dot >= 0 ? last.slice(dot + 1).toLowerCase() : '';
  } catch {
    return '';
  }
}

export function normalizeMime(mime: string | undefined | null): string {
  return (mime ?? '').split(';')[0]!.trim().toLowerCase();
}

/**
 * Classify a URL (optionally with a known MIME type) as direct file / HLS / DASH.
 * Returns undefined for anything that is not a video resource we handle.
 */
export function classifyMedia(url: string, mime?: string | null): Classification | undefined {
  if (!isHttpUrl(url)) return undefined;
  const m = normalizeMime(mime);
  const ext = extensionOf(url);

  if (m) {
    const c = MIME_TO_CONTAINER[m];
    if (c === 'm3u8') return { kind: 'hls', container: 'mp4' };
    if (c === 'mpd') return { kind: 'dash', container: 'mp4' };
    // video/mp4 that is actually a stream segment
    if (c && !SEGMENT_EXT.has(ext)) return { kind: 'direct', container: (DIRECT_EXTENSIONS as readonly string[]).includes(ext) ? ext : c };
    if (m === 'video/mp2t' || m === 'video/iso.segment' || m.startsWith('audio/')) return undefined;
  }

  if (ext === 'm3u8' || ext === 'm3u') return { kind: 'hls', container: 'mp4' };
  if (ext === 'mpd') return { kind: 'dash', container: 'mp4' };
  if ((DIRECT_EXTENSIONS as readonly string[]).includes(ext)) return { kind: 'direct', container: ext };

  // Query-string hints used by some CDNs: ...?format=m3u8 / mime=video%2Fmp4
  const lower = url.toLowerCase();
  if (/[?&](format|type)=m3u8\b/.test(lower) || lower.includes('.m3u8?')) return { kind: 'hls', container: 'mp4' };
  if (/[?&](format|type)=mpd\b/.test(lower) || lower.includes('.mpd?')) return { kind: 'dash', container: 'mp4' };
  return undefined;
}

export function isAdHost(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return AD_HOST_SUFFIXES.some((d) => hostMatchesDomain(host, d));
  } catch {
    return false;
  }
}

/**
 * URLs that look like a piece of a stream rather than a whole file:
 * byte-range query params, numbered segment/fragment paths, init segments.
 */
export function looksLikeSegment(url: string): boolean {
  const lower = url.toLowerCase();
  if (/[?&](range|bytes|bytestart|byterange)=/.test(lower)) return true;
  if (/[/_-](seg|segment|frag|fragment|chunk)[-_]?\d+/.test(lower)) return true;
  if (/\/(init|header)[-_.]?(\d+)?\.(mp4|m4v|m4s)(\?|$)/.test(lower)) return true;
  if (/[?&]sq=\d+/.test(lower)) return true;
  const ext = extensionOf(url);
  return SEGMENT_EXT.has(ext);
}

/**
 * Canonical form used for de-duplication: drops the fragment and common cache-busting params,
 * keeps signature/token params (they make the URL work).
 */
export function canonicalUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const p of ['_', 'cb', 'cachebust', 't', 'timestamp']) u.searchParams.delete(p);
    return u.href;
  } catch {
    return url;
  }
}

/** Extract a quality hint like "720p" from a URL or label. */
export function heightFromText(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const m = /(?:^|[^0-9])(2160|1440|1080|720|576|540|480|360|240|144)[pP](?:[^0-9a-z]|$)/.exec(text)
    ?? /(?:^|[_\-/.x])(?:\d{3,4})x(2160|1440|1080|720|576|540|480|360|240|144)(?:[^0-9]|$)/.exec(text);
  if (m) return Number(m[1]);
  if (/\b4k\b/i.test(text)) return 2160;
  if (/\bfull ?hd\b|\bfhd\b/i.test(text)) return 1080;
  if (/\bhd\b/i.test(text)) return 720;
  if (/\bsd\b/i.test(text)) return 480;
  return undefined;
}
