/**
 * Turns a detected HLS/DASH manifest URL (or direct file URL) into downloadable variants,
 * and decides availability: ok / drm / encrypted / live / unsupported / error.
 * Never touches keys or licences: protected content is only *identified* and declined.
 */
import { LIMITS } from '../shared/constants';
import { parseM3u8, type HlsMaster, type HlsMediaPlaylist, HlsParseError } from '../shared/hls-parser';
import { expandSegments, parseMpd, DashParseError, type DashRepresentation } from '../shared/dash-parser';
import type { Availability, VideoVariant } from '../shared/types';
import { fetchWithTimeout, resolutionLabel } from '../shared/utilities';
import { MIME_TO_CONTAINER } from '../shared/constants';
import { normalizeMime } from '../shared/url-classifier';

export interface ResolveResult {
  availability: Availability;
  reason?: string;
  variants: VideoVariant[];
  duration?: number;
  width?: number;
  height?: number;
  /** Child playlist URLs that must not be listed as separate items. */
  childUrls: string[];
}

export type TextFetcher = (url: string) => Promise<{ text: string; finalUrl: string }>;

export class FetchError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

/** Fetch text from the service worker; callers may fall back to the content script on CORS errors. */
export const backgroundFetchText: TextFetcher = async (url) => {
  const res = await fetchWithTimeout(url, { credentials: 'include', timeoutMs: LIMITS.manifestFetchTimeoutMs, cache: 'no-store' });
  if (!res.ok) throw new FetchError(`HTTP ${res.status}`, res.status);
  const text = await res.text();
  return { text, finalUrl: res.url || url };
};

const FAIRPLAY = /com\.apple\.streamingkeydelivery|fairplay/i;

function labelFor(height?: number, width?: number, bandwidth?: number): string {
  const r = resolutionLabel(height, width);
  if (r) return r;
  if (bandwidth) return `${Math.round(bandwidth / 1000)} kbps`;
  return 'Original';
}

function estimate(bandwidth: number | undefined, duration: number | undefined): number | undefined {
  if (!bandwidth || !duration) return undefined;
  return Math.round((bandwidth * duration) / 8);
}

function checkMediaPlaylist(pl: HlsMediaPlaylist): { availability: Availability; reason?: string } {
  if (pl.encryption !== 'none') {
    if (FAIRPLAY.test(pl.keyFormat ?? '') || pl.encryption === 'sample-aes') {
      return { availability: 'drm', reason: 'This stream uses DRM (protected keys). Framedrop does not download protected media.' };
    }
    return { availability: 'encrypted', reason: 'This stream is encrypted. Framedrop does not decrypt protected streams.' };
  }
  if (!pl.endList) return { availability: 'live', reason: 'Live streams are not supported – only complete (on-demand) videos can be saved.' };
  if (!pl.segments.length) return { availability: 'unsupported', reason: 'The stream playlist is empty.' };
  return { availability: 'ok' };
}

export async function resolveHls(url: string, fetchText: TextFetcher): Promise<ResolveResult> {
  const { text, finalUrl } = await fetchText(url);
  let pl;
  try {
    pl = parseM3u8(text, finalUrl);
  } catch (e) {
    if (e instanceof HlsParseError) return { availability: 'unsupported', reason: 'The stream playlist could not be read.', variants: [], childUrls: [] };
    throw e;
  }

  if (pl.kind === 'media') {
    const check = checkMediaPlaylist(pl);
    return {
      ...check,
      duration: pl.totalDuration || undefined,
      childUrls: [],
      variants: check.availability === 'ok'
        ? [{ id: 'main', label: 'Original', container: pl.fmp4 ? 'mp4' : 'ts', url: finalUrl, hasVideo: true, hasAudio: true }]
        : [],
    };
  }

  const master: HlsMaster = pl;
  const childUrls = [...master.variants.map((v) => v.uri), ...master.media.flatMap((m) => (m.uri ? [m.uri] : []))];
  if (master.sessionKey) {
    return { availability: 'drm', reason: 'This stream uses DRM (protected keys). Framedrop does not download protected media.', variants: [], childUrls };
  }
  if (!master.variants.length) return { availability: 'unsupported', reason: 'No playable variants were found in the stream.', variants: [], childUrls };

  // Best variant first: by height, then bandwidth.
  const sorted = [...master.variants].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0));

  // Probe the best variant's media playlist: encryption, live-ness, segment type, duration.
  const best = sorted[0]!;
  let media: HlsMediaPlaylist | undefined;
  try {
    const sub = await fetchText(best.uri);
    const parsed = parseM3u8(sub.text, sub.finalUrl);
    if (parsed.kind === 'media') media = parsed;
  } catch {
    // Not fatal – the variant list is still useful; failure will surface at download time.
  }
  if (media) {
    const check = checkMediaPlaylist(media);
    if (check.availability !== 'ok') return { ...check, variants: [], childUrls };
  }
  const duration = media?.totalDuration || undefined;
  const container = media?.fmp4 ? 'mp4' : 'ts';

  const variants: VideoVariant[] = [];
  const seenLabels = new Set<string>();
  for (const v of sorted) {
    const audioOnly = !v.height && !!v.codecs && !/avc|hvc|hev|vp0?9|av01/i.test(v.codecs);
    const label = audioOnly ? 'Audio only' : labelFor(v.height, v.width, v.bandwidth);
    // Same resolution at several bitrates: keep the highest (first after sort).
    if (seenLabels.has(label)) continue;
    seenLabels.add(label);
    const group = v.audioGroup ? master.media.filter((m) => m.type === 'AUDIO' && m.groupId === v.audioGroup && m.uri) : [];
    const audio = group.find((m) => m.isDefault) ?? group[0];
    const hasAudio = !!audio || !v.codecs || /mp4a|ac-3|ec-3|opus|mp3/i.test(v.codecs);
    variants.push({
      id: `hls-${variants.length}-${v.height ?? 0}-${v.bandwidth ?? 0}`,
      label,
      width: v.width,
      height: v.height,
      bandwidth: v.averageBandwidth ?? v.bandwidth,
      codecs: v.codecs,
      container: audioOnly ? 'm4a' : container,
      url: v.uri,
      audioUrl: audio?.uri,
      sizeBytes: estimate(v.averageBandwidth ?? v.bandwidth, duration),
      sizeEstimated: true,
      hasVideo: !audioOnly,
      hasAudio,
    });
  }
  return { availability: 'ok', variants, duration, width: best.width, height: best.height, childUrls };
}

function pickAudio(audios: DashRepresentation[], videoMime?: string): DashRepresentation | undefined {
  if (!audios.length) return undefined;
  const family = videoMime?.includes('webm') ? 'webm' : 'mp4';
  const same = audios.filter((a) => (a.mimeType ?? '').includes(family));
  const pool = same.length ? same : audios;
  return [...pool].sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))[0];
}

export async function resolveDash(url: string, fetchText: TextFetcher): Promise<ResolveResult> {
  const { text, finalUrl } = await fetchText(url);
  let mpd;
  try {
    mpd = parseMpd(text);
  } catch (e) {
    if (e instanceof DashParseError) return { availability: 'unsupported', reason: 'The DASH manifest could not be read.', variants: [], childUrls: [] };
    throw e;
  }
  if (mpd.protected) return { availability: 'drm', reason: 'This video is DRM-protected (DASH ContentProtection). Framedrop does not download protected media.', variants: [], childUrls: [] };
  if (mpd.type === 'dynamic') return { availability: 'live', reason: 'Live DASH streams are not supported.', variants: [], childUrls: [] };
  if (mpd.periodCount > 1) return { availability: 'unsupported', reason: 'Multi-period DASH streams (e.g. with inserted ads) are not supported.', variants: [], childUrls: [] };

  const videos = mpd.representations.filter((r) => r.contentType === 'video').sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
  const audios = mpd.representations.filter((r) => r.contentType === 'audio');
  if (!videos.length && !audios.length) return { availability: 'unsupported', reason: 'No audio or video tracks were found.', variants: [], childUrls: [] };

  // Validate that segment addressing is something we can expand.
  try {
    const probe = videos[0] ?? audios[0]!;
    expandSegments(text, finalUrl, probe.id);
  } catch (e) {
    return { availability: 'unsupported', reason: `This DASH stream uses an unsupported structure${e instanceof Error ? ` (${e.message})` : ''}.`, variants: [], childUrls: [] };
  }

  const variants: VideoVariant[] = [];
  const seen = new Set<string>();
  for (const v of videos) {
    const label = labelFor(v.height, v.width, v.bandwidth);
    const key = `${label}|${(v.mimeType ?? '').includes('webm') ? 'webm' : 'mp4'}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const audio = pickAudio(audios, v.mimeType);
    const vContainer = (v.mimeType ?? '').includes('webm') ? 'webm' : 'mp4';
    const container = vContainer === 'webm' && audio && !(audio.mimeType ?? '').includes('webm') ? 'mp4' : vContainer;
    variants.push({
      id: `dash-${v.id}`,
      label,
      width: v.width,
      height: v.height,
      bandwidth: v.bandwidth,
      codecs: [v.codecs, audio?.codecs].filter(Boolean).join(', ') || undefined,
      container,
      url: finalUrl,
      dash: { videoRepId: v.id, audioRepId: audio?.id },
      sizeBytes: estimate((v.bandwidth ?? 0) + (audio?.bandwidth ?? 0), mpd.duration),
      sizeEstimated: true,
      hasVideo: true,
      hasAudio: !!audio,
    });
  }
  const bestAudio = pickAudio(audios);
  if (bestAudio) {
    variants.push({
      id: `dash-audio-${bestAudio.id}`,
      label: 'Audio only',
      bandwidth: bestAudio.bandwidth,
      codecs: bestAudio.codecs,
      container: (bestAudio.mimeType ?? '').includes('webm') ? 'webm' : 'm4a',
      url: finalUrl,
      dash: { audioRepId: bestAudio.id },
      sizeBytes: estimate(bestAudio.bandwidth, mpd.duration),
      sizeEstimated: true,
      hasVideo: false,
      hasAudio: true,
    });
  }
  return { availability: 'ok', variants, duration: mpd.duration, width: videos[0]?.width, height: videos[0]?.height, childUrls: [] };
}

export interface ProbeResult {
  sizeBytes?: number;
  mimeType?: string;
  container?: string;
  /** The URL is definitely not a video (e.g. an HTML error page). */
  notVideo?: boolean;
}

/** HEAD request for size/type of a direct file. Best effort – CORS or server policy may block it. */
export async function probeDirect(url: string): Promise<ProbeResult> {
  try {
    const res = await fetchWithTimeout(url, { method: 'HEAD', credentials: 'include', timeoutMs: 8000 });
    if (!res.ok) return {};
    const mime = normalizeMime(res.headers.get('content-type'));
    const len = Number(res.headers.get('content-length'));
    const notVideo = /^text\/(html|plain)|^application\/json/.test(mime);
    return {
      sizeBytes: Number.isFinite(len) && len > 0 ? len : undefined,
      mimeType: mime || undefined,
      container: MIME_TO_CONTAINER[mime],
      notVideo,
    };
  } catch {
    return {};
  }
}
