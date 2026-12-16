/**
 * Detection coordinator: merges candidates from all detectors into a per-tab list,
 * filters false positives, groups <source> alternatives into quality variants,
 * resolves HLS/DASH manifests and persists the result in chrome.storage.session so it
 * survives service-worker restarts.
 */
import { LIMITS, STORAGE_KEYS } from '../shared/constants';
import type { DetectedVideo, MediaKind, RawCandidate, Settings, TabDetectionState, VideoVariant } from '../shared/types';
import {
  canonicalUrl, classifyMedia, heightFromText, isAdHost, isBlobUrl, isHttpUrl, looksLikeSegment, normalizeMime,
} from '../shared/url-classifier';
import { hashString, isExcludedHost, resolutionLabel } from '../shared/utilities';
import { titleFromUrl } from '../shared/filename';
import type { ProbeResult, ResolveResult, TextFetcher } from './manifest-resolver';

export interface CoordinatorDeps {
  getSettings(): Promise<Settings>;
  resolveHls(url: string, fetchText: TextFetcher): Promise<ResolveResult>;
  resolveDash(url: string, fetchText: TextFetcher): Promise<ResolveResult>;
  probeDirect(url: string): Promise<ProbeResult>;
  /** Fetch text for a manifest, falling back to the tab's content script. */
  makeFetcher(tabId: number, frameId: number | undefined): TextFetcher;
  onChange(tabId: number, state: TabDetectionState): void;
}

interface IngestContext {
  frameId?: number;
  /** Top-frame document id, when the report comes from the top frame. */
  docId?: string;
  pageUrl?: string;
  pageTitle?: string;
}

const SOURCE_RANK: Record<string, number> = { dom: 0, 'source-element': 1, meta: 2, network: 3, performance: 4 };

const THUMB_OK = /^(https?:\/\/|data:image\/(png|jpeg|webp|gif);base64,)/i;

/** Candidates come from page context (via the content script): never trust their shape. */
export function sanitizeCandidate(c: RawCandidate): RawCandidate {
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const thumb = str(c.thumbnail, 200_000);
  return {
    url: c.url,
    source: (['dom', 'source-element', 'performance', 'network', 'meta'] as const).includes(c.source) ? c.source : 'performance',
    kind: c.kind === 'direct' || c.kind === 'hls' || c.kind === 'dash' ? c.kind : undefined,
    mimeType: str(c.mimeType, 100),
    title: str(c.title, 200),
    thumbnail: thumb && THUMB_OK.test(thumb) ? thumb : undefined,
    width: num(c.width),
    height: num(c.height),
    duration: num(c.duration),
    label: str(c.label, 60),
    groupKey: str(c.groupKey, 64),
    sizeBytes: num(c.sizeBytes),
    drm: c.drm === true,
    blobOnly: c.blobOnly === true,
    preview: c.preview === true,
  };
}

export function emptyTabState(tabId: number, pageUrl = '', pageTitle = ''): TabDetectionState {
  return { tabId, pageUrl, pageTitle, items: [], suppressedUrls: [], updatedAt: Date.now(), scanning: false, excluded: false, restricted: false };
}

/** Number of items the badge should count. */
export function downloadableCount(state: TabDetectionState | undefined): number {
  return state ? state.items.filter((i) => i.availability === 'ok').length : 0;
}

function variantFromCandidate(c: RawCandidate, container: string): VideoVariant {
  const height = c.height ?? heightFromText(c.label) ?? heightFromText(c.url);
  const res = resolutionLabel(height, c.width);
  return {
    id: `d-${hashString(canonicalUrl(c.url))}`,
    label: res || c.label?.slice(0, 40) || 'Original',
    width: c.width,
    height,
    container,
    url: c.url,
    sizeBytes: c.sizeBytes,
    hasVideo: true,
    hasAudio: true,
  };
}

function sortVariants(vs: VideoVariant[]): VideoVariant[] {
  return [...vs].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
}

export class DetectionCoordinator {
  private readonly cache = new Map<number, TabDetectionState>();
  private readonly locks = new Map<number, Promise<unknown>>();
  private readonly resolving = new Set<string>();
  private readonly probed = new Set<string>();
  /** Tabs where the user explicitly asked to scan even though the site is excluded. */
  readonly forced = new Set<number>();

  constructor(private readonly deps: CoordinatorDeps) {}

  private key(tabId: number): string {
    return `${STORAGE_KEYS.tabPrefix}${tabId}`;
  }

  /** Serialise all mutations of one tab's state. */
  private withLock<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(tabId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(tabId, next.catch(() => undefined));
    return next;
  }

  async getTab(tabId: number): Promise<TabDetectionState> {
    const cached = this.cache.get(tabId);
    if (cached) return cached;
    const data = await chrome.storage.session.get(this.key(tabId));
    const stored = data[this.key(tabId)] as TabDetectionState | undefined;
    const state = stored && Array.isArray(stored.items) ? stored : emptyTabState(tabId);
    this.cache.set(tabId, state);
    return state;
  }

  peek(tabId: number): TabDetectionState | undefined {
    return this.cache.get(tabId);
  }

  private async save(state: TabDetectionState): Promise<void> {
    state.updatedAt = Date.now();
    this.cache.set(state.tabId, state);
    try {
      await chrome.storage.session.set({ [this.key(state.tabId)]: state });
    } catch {
      // Session storage quota (10MB) – keep in memory only; drop large data: thumbnails.
      const slim = { ...state, items: state.items.map((i) => ({ ...i, thumbnail: i.thumbnail?.startsWith('data:') ? undefined : i.thumbnail })) };
      await chrome.storage.session.set({ [this.key(state.tabId)]: slim }).catch(() => undefined);
    }
    this.deps.onChange(state.tabId, state);
  }

  async update(tabId: number, patch: Partial<TabDetectionState>): Promise<TabDetectionState> {
    return this.withLock(tabId, async () => {
      const state = { ...(await this.getTab(tabId)), ...patch };
      await this.save(state);
      return state;
    });
  }

  async reset(tabId: number, pageUrl?: string, pageTitle?: string): Promise<TabDetectionState> {
    return this.withLock(tabId, async () => {
      const prev = await this.getTab(tabId);
      const state = emptyTabState(tabId, pageUrl ?? prev.pageUrl, pageTitle ?? prev.pageTitle);
      state.excluded = prev.excluded;
      state.restricted = prev.restricted;
      state.docId = prev.docId;
      state.navStartedAt = prev.navStartedAt;
      await this.save(state);
      return state;
    });
  }

  /**
   * "Clear list": hide everything detected so far on this page. The same videos stay hidden when
   * the page reports them again; new ones still appear. Refresh or navigation brings all back.
   */
  async clearItems(tabId: number): Promise<TabDetectionState> {
    return this.withLock(tabId, async () => {
      const state = await this.getTab(tabId);
      const hidden = state.items.flatMap((i) => [i.id, canonicalUrl(i.url), ...i.variants.map((v) => canonicalUrl(v.url))]);
      state.suppressedUrls = [...new Set([...state.suppressedUrls, ...hidden])].slice(-2000);
      state.items = [];
      state.cleared = true;
      await this.save(state);
      return state;
    });
  }

  async removeTab(tabId: number): Promise<void> {
    this.cache.delete(tabId);
    this.forced.delete(tabId);
    this.locks.delete(tabId);
    await chrome.storage.session.remove(this.key(tabId)).catch(() => undefined);
  }

  /** A navigation started: remember when, so items detected afterwards survive the document switch. */
  async navigationStarted(tabId: number, url?: string): Promise<void> {
    this.forced.delete(tabId);
    await this.withLock(tabId, async () => {
      const state = await this.getTab(tabId);
      state.navStartedAt = Date.now();
      if (url) state.pageUrl = url;
      this.cache.set(tabId, state);
      await chrome.storage.session.set({ [this.key(tabId)]: state }).catch(() => undefined);
    });
  }

  /** New top-level document: drop items from the previous one, keep what arrived after navigation began. */
  private switchDocument(state: TabDetectionState, docId: string, pageUrl: string): void {
    if (state.docId === docId) return;
    const hadDoc = state.docId !== undefined;
    state.docId = docId;
    if (pageUrl) state.pageUrl = pageUrl;
    if (!hadDoc) return;
    const since = state.navStartedAt ?? Date.now();
    state.items = state.items.filter((i) => i.detectedAt >= since);
    state.suppressedUrls = [];
    state.cleared = false;
    state.pageTitle = '';
  }

  /** Called when a content script starts. Returns whether it should scan. */
  async hello(tabId: number, pageUrl: string, docId: string, isTop: boolean): Promise<boolean> {
    const settings = await this.deps.getSettings();
    if (isTop) {
      await this.withLock(tabId, async () => {
        const state = await this.getTab(tabId);
        const before = state.items.length;
        const prevDoc = state.docId;
        this.switchDocument(state, docId, pageUrl);
        if (prevDoc !== state.docId || before !== state.items.length) await this.save(state);
      });
    }
    const state = await this.getTab(tabId);
    const excluded = isExcludedHost(state.pageUrl || pageUrl, settings.excludedDomains);
    return this.forced.has(tabId) || (settings.autoDetect && !excluded);
  }

  /** Should reports for this tab be accepted? */
  private async accepting(tabId: number, pageUrl: string): Promise<boolean> {
    const settings = await this.deps.getSettings();
    if (this.forced.has(tabId)) return true;
    return !isExcludedHost(pageUrl, settings.excludedDomains);
  }

  async ingest(tabId: number, candidates: RawCandidate[], ctx: IngestContext = {}): Promise<TabDetectionState> {
    return this.withLock(tabId, async () => {
      const settings = await this.deps.getSettings();
      const state = await this.getTab(tabId);
      if (ctx.docId && ctx.frameId === 0) this.switchDocument(state, ctx.docId, ctx.pageUrl ?? '');
      if (ctx.pageUrl && ctx.frameId === 0) state.pageUrl = ctx.pageUrl;
      if (ctx.pageTitle && ctx.frameId === 0) state.pageTitle = ctx.pageTitle;
      if (!(await this.accepting(tabId, state.pageUrl || ctx.pageUrl || ''))) return state;

      const before = JSON.stringify(state.items);
      const suppressed = new Set(state.suppressedUrls);
      const fallbackTitle = state.pageTitle || ctx.pageTitle || '';

      for (const raw of candidates) {
        if (!raw || typeof raw.url !== 'string' || raw.url.length > 8192) continue;
        const c = sanitizeCandidate(raw);
        if (c.preview && !settings.showPreviewClips) continue;

        if (isBlobUrl(c.url)) {
          if (c.groupKey) this.upsertBlobItem(state, c, fallbackTitle);
          continue;
        }
        if (!isHttpUrl(c.url) || isAdHost(c.url)) continue;
        const url = canonicalUrl(c.url);
        if (suppressed.has(url)) continue;

        const cls = classifyMedia(url, c.mimeType);
        let kind: MediaKind | undefined = c.kind ?? cls?.kind;
        let container = cls?.container;
        const fromElement = c.source === 'dom' || c.source === 'source-element' || c.source === 'meta';
        if (!kind && fromElement && c.groupKey) {
          // <video src="/stream?id=1"> – the element proves it's video even without an extension.
          kind = 'direct';
          const mime = normalizeMime(c.mimeType);
          container = mime === 'video/webm' ? 'webm' : 'mp4';
        }
        if (!kind) continue;
        container ??= 'mp4';

        if (kind === 'direct' && !fromElement) {
          if (looksLikeSegment(url)) continue;
          if (c.sizeBytes !== undefined && c.sizeBytes < LIMITS.minNetworkFileBytes) continue;
        }

        if (kind === 'direct') this.upsertDirect(state, { ...c, url }, container, fallbackTitle, ctx.frameId);
        else this.upsertManifest(state, { ...c, url }, kind, fallbackTitle, ctx.frameId);
      }

      // Items cleared by the user (blob players and <video> groups are keyed by id, not URL).
      state.items = state.items.filter((i) => !suppressed.has(i.id));
      this.finalize(state, settings);
      if (JSON.stringify(state.items) !== before) await this.save(state);
      else this.deps.onChange(tabId, state);
      this.scheduleBackgroundWork(tabId, state);
      return state;
    });
  }

  private findItemByUrl(state: TabDetectionState, url: string): DetectedVideo | undefined {
    return state.items.find((i) => i.url === url || i.variants.some((v) => v.url === url && i.kind === 'direct'));
  }

  private upsertBlobItem(state: TabDetectionState, c: RawCandidate, fallbackTitle: string) {
    const id = `blob-${hashString(c.groupKey!)}`;
    const existing = state.items.find((i) => i.id === id);
    const availability = c.drm ? 'drm' : 'blob-only';
    const reason = c.drm
      ? 'This video is DRM-protected and cannot be downloaded.'
      : "This player streams the video in pieces and no downloadable source was found. Play the video for a few seconds, then press Refresh.";
    if (existing) {
      existing.availability = availability;
      existing.reason = reason;
      existing.thumbnail ??= c.thumbnail;
      return;
    }
    state.items.push({
      id, tabId: state.tabId, kind: 'direct', url: c.url, pageUrl: state.pageUrl, title: c.title || fallbackTitle || 'Streaming video',
      thumbnail: c.thumbnail, container: 'stream', width: c.width, height: c.height, duration: c.duration,
      variants: [], availability, reason, sources: [c.source], detectedAt: Date.now(),
    });
  }

  private upsertDirect(state: TabDetectionState, c: RawCandidate, container: string, fallbackTitle: string, frameId?: number) {
    const variant = variantFromCandidate(c, container);
    const groupId = c.groupKey ? `g-${hashString(c.groupKey)}` : undefined;
    const byUrl = this.findItemByUrl(state, c.url);
    let item = groupId ? state.items.find((i) => i.id === groupId) : byUrl;

    let folded: DetectedVideo | undefined;
    if (groupId && byUrl && byUrl.id !== groupId && !byUrl.id.startsWith('g-')) {
      // A network/performance item turned out to belong to a <video> – fold it in.
      state.items = state.items.filter((i) => i !== byUrl);
      folded = byUrl;
      variant.sizeBytes ??= byUrl.sizeBytes ?? byUrl.variants.find((v) => v.url === c.url)?.sizeBytes;
    } else if (groupId && byUrl && byUrl.id !== groupId) {
      // Same URL in two different players – keep the first.
      return;
    }

    if (!item) {
      item = {
        id: groupId ?? `u-${hashString(c.url)}`,
        tabId: state.tabId,
        kind: 'direct',
        url: c.url,
        pageUrl: state.pageUrl,
        title: c.title || fallbackTitle || titleFromUrl(c.url),
        thumbnail: c.thumbnail,
        mimeType: c.mimeType,
        container,
        width: c.width,
        height: variant.height,
        duration: c.duration,
        sizeBytes: c.sizeBytes,
        variants: [],
        availability: 'ok',
        sources: [],
        detectedAt: Date.now(),
        frameId,
      };
      state.items.push(item);
    }

    for (const src of [c.source, ...(folded?.sources ?? [])]) if (!item.sources.includes(src)) item.sources.push(src);
    if (folded) item.detectedAt = Math.min(item.detectedAt, folded.detectedAt);
    item.sources.sort((a, b) => (SOURCE_RANK[a] ?? 9) - (SOURCE_RANK[b] ?? 9));
    if (c.title && (!item.title || item.title === fallbackTitle)) item.title = c.title;
    if (c.thumbnail && (!item.thumbnail || (item.thumbnail.startsWith('data:') && !c.thumbnail.startsWith('data:')))) item.thumbnail = c.thumbnail;
    if (c.duration) item.duration = c.duration;
    if (c.drm) {
      item.availability = 'drm';
      item.reason = 'This video is DRM-protected and cannot be downloaded.';
    }

    const existing = item.variants.find((v) => v.url === c.url);
    if (existing) {
      existing.sizeBytes ??= c.sizeBytes;
      if (c.height && !existing.height) Object.assign(existing, { height: variant.height, width: c.width, label: variant.label });
    } else {
      item.variants.push(variant);
    }
    item.variants = sortVariants(item.variants);
    // Label clash ("MP4", "MP4") → disambiguate with file names.
    const labels = item.variants.map((v) => v.label);
    item.variants.forEach((v) => {
      if (labels.filter((l) => l === v.label).length > 1) v.label = `${v.label} · ${titleFromUrl(v.url).slice(0, 24)}`;
    });
    const top = item.variants[0]!;
    if (c.width && c.height && c.url === item.url) {
      item.width = c.width;
      item.height = c.height;
    }
    item.height ??= top.height;
    item.sizeBytes = top.sizeBytes ?? item.sizeBytes;
    item.container = top.container;
  }

  private upsertManifest(state: TabDetectionState, c: RawCandidate, kind: MediaKind, fallbackTitle: string, frameId?: number) {
    const id = `m-${hashString(c.url)}`;
    let item = state.items.find((i) => i.id === id);
    if (!item) {
      item = {
        id, tabId: state.tabId, kind, url: c.url, pageUrl: state.pageUrl,
        title: c.title || fallbackTitle || titleFromUrl(c.url),
        thumbnail: c.thumbnail, container: 'mp4', variants: [], availability: 'pending',
        sources: [], detectedAt: Date.now(), frameId, duration: c.duration,
      };
      state.items.push(item);
    }
    if (!item.sources.includes(c.source)) item.sources.push(c.source);
    if (c.title && item.title === fallbackTitle) item.title = c.title;
    if (c.thumbnail && !item.thumbnail) item.thumbnail = c.thumbnail;
    if (c.drm) {
      item.availability = 'drm';
      item.reason = 'This video is DRM-protected and cannot be downloaded.';
    }
  }

  /** Post-merge clean-up: hide blob placeholders explained by a manifest, titles, ordering, caps. */
  private finalize(state: TabDetectionState, settings: Settings) {
    const hasManifest = state.items.some((i) => i.kind !== 'direct');
    const blobItems = state.items.filter((i) => i.id.startsWith('blob-'));
    const anyDrmBlob = blobItems.some((i) => i.availability === 'drm');
    if (hasManifest) {
      // The MSE player is playing one of the manifests we found. Keep DRM markers (they explain a
      // protected manifest), drop "blob-only" placeholders.
      state.items = state.items.filter((i) => !(i.id.startsWith('blob-') && i.availability === 'blob-only'));
      if (anyDrmBlob) {
        for (const i of state.items) {
          if (i.kind !== 'direct' && i.availability === 'pending') i.reason = 'Checking whether this stream is protected…';
        }
      }
    }
    // Direct items that are also a variant inside a <video> group → drop the standalone copy.
    const grouped = new Set(state.items.filter((i) => i.id.startsWith('g-')).flatMap((i) => i.variants.map((v) => v.url)));
    state.items = state.items.filter((i) => i.id.startsWith('g-') || i.kind !== 'direct' || !grouped.has(i.url));
    if (!settings.showPreviewClips) {
      // Nothing extra: previews were filtered at ingest.
    }
    // Items first seen by the network monitor were named after their URL; use the page title once known.
    if (state.pageTitle) {
      for (const i of state.items) {
        if (i.title === titleFromUrl(i.url) || i.title === 'video') i.title = state.pageTitle;
      }
    }
    // Disambiguate identical titles.
    const counts = new Map<string, number>();
    for (const i of state.items) counts.set(i.title, (counts.get(i.title) ?? 0) + 1);
    for (const i of state.items) {
      if ((counts.get(i.title) ?? 0) > 1 && i.kind === 'direct' && i.variants[0]) {
        const name = titleFromUrl(i.variants[0].url);
        if (name && name !== 'video' && !i.title.includes(name)) i.title = `${i.title} – ${name}`;
      }
    }
    // Downloadable first, then in detection order.
    const rank = (i: DetectedVideo) => (i.availability === 'ok' ? 0 : i.availability === 'pending' ? 1 : 2);
    state.items.sort((a, b) => rank(a) - rank(b) || a.detectedAt - b.detectedAt);
    if (state.items.length > LIMITS.maxItemsPerTab) state.items = state.items.slice(0, LIMITS.maxItemsPerTab);
  }

  /** Manifest resolution and HEAD probes happen outside the lock. */
  private scheduleBackgroundWork(tabId: number, state: TabDetectionState) {
    for (const item of state.items) {
      if (item.kind !== 'direct' && item.availability === 'pending') {
        const key = `${tabId}|${item.id}`;
        if (this.resolving.has(key)) continue;
        this.resolving.add(key);
        void this.resolveItem(tabId, item.id, item.kind, item.url, item.frameId).finally(() => this.resolving.delete(key));
      } else if (item.kind === 'direct' && item.availability === 'ok') {
        for (const v of item.variants) {
          if (v.sizeBytes !== undefined) continue;
          const key = `${tabId}|${v.url}`;
          if (this.probed.has(key)) continue;
          this.probed.add(key);
          void this.probeVariant(tabId, item.id, v.url);
        }
      }
    }
  }

  private async resolveItem(tabId: number, itemId: string, kind: MediaKind, url: string, frameId?: number) {
    let result: ResolveResult;
    try {
      const fetcher = this.deps.makeFetcher(tabId, frameId);
      result = kind === 'hls' ? await this.deps.resolveHls(url, fetcher) : await this.deps.resolveDash(url, fetcher);
    } catch (e) {
      const status = (e as { status?: number }).status;
      result = {
        availability: 'error',
        reason: status === 403 || status === 401
          ? 'Access to the stream was refused. It may require a login or the link expired – reload the page and press Refresh.'
          : "The stream playlist couldn't be loaded. Reload the page, start the video, then press Refresh. Some sites block access from extensions.",
        variants: [],
        childUrls: [],
      };
    }
    await this.withLock(tabId, async () => {
      const state = await this.getTab(tabId);
      const item = state.items.find((i) => i.id === itemId);
      if (!item) return;
      const settings = await this.deps.getSettings();
      if (item.availability === 'drm' && result.availability === 'ok') {
        // The element reported EME use; trust that over the manifest.
        result = { ...result, availability: 'drm', variants: [] };
      }
      item.availability = result.availability;
      item.reason = result.availability === 'ok' ? undefined : result.reason ?? item.reason;
      item.variants = result.variants;
      item.duration = result.duration ?? item.duration;
      item.width = result.width ?? item.width;
      item.height = result.height ?? result.variants[0]?.height ?? item.height;
      item.sizeBytes = result.variants[0]?.sizeBytes;
      item.container = result.variants[0]?.container ?? item.container;
      if (result.childUrls.length) {
        const children = new Set(result.childUrls.map(canonicalUrl));
        state.suppressedUrls = [...new Set([...state.suppressedUrls, ...children])].slice(-2000);
        // A media playlist detected before its master → remove it now.
        state.items = state.items.filter((i) => i.id === item.id || !children.has(i.url));
      }
      this.finalize(state, settings);
      await this.save(state);
    });
  }

  private async probeVariant(tabId: number, itemId: string, url: string) {
    const p = await this.deps.probeDirect(url);
    if (!p.sizeBytes && !p.notVideo) return;
    await this.withLock(tabId, async () => {
      const state = await this.getTab(tabId);
      const item = state.items.find((i) => i.id === itemId);
      if (!item) return;
      if (p.notVideo) {
        item.variants = item.variants.filter((v) => v.url !== url);
        if (!item.variants.length) state.items = state.items.filter((i) => i !== item);
      } else {
        const v = item.variants.find((x) => x.url === url);
        if (v) v.sizeBytes = p.sizeBytes;
        item.variants = sortVariants(item.variants);
        item.sizeBytes = item.variants[0]?.sizeBytes;
      }
      await this.save(state);
    });
  }
}
