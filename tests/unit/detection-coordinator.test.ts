import { describe, expect, it, vi } from 'vitest';
import { DetectionCoordinator, downloadableCount, type CoordinatorDeps } from '../../src/background/detection-coordinator';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import type { RawCandidate, Settings } from '../../src/shared/types';
import type { ResolveResult } from '../../src/background/manifest-resolver';

const flush = () => new Promise((r) => setTimeout(r, 0));

function makeCoordinator(over: Partial<CoordinatorDeps> = {}, settings: Partial<Settings> = {}) {
  const onChange = vi.fn();
  const deps: CoordinatorDeps = {
    getSettings: async () => ({ ...DEFAULT_SETTINGS, ...settings }),
    resolveHls: vi.fn(async (): Promise<ResolveResult> => ({
      availability: 'ok', childUrls: ['https://cdn.test/720.m3u8'], duration: 60,
      variants: [{ id: 'h1', label: '720p HD', height: 720, container: 'ts', url: 'https://cdn.test/720.m3u8', hasVideo: true, hasAudio: true }],
    })),
    resolveDash: vi.fn(async (): Promise<ResolveResult> => ({ availability: 'drm', reason: 'DRM', variants: [], childUrls: [] })),
    probeDirect: vi.fn(async () => ({})),
    makeFetcher: () => async () => ({ text: '', finalUrl: '' }),
    onChange,
    ...over,
  };
  return { c: new DetectionCoordinator(deps), deps, onChange };
}

const vid = (url: string, extra: Partial<RawCandidate> = {}): RawCandidate => ({ url, source: 'dom', groupKey: `g-${url}`, ...extra });

describe('DetectionCoordinator', () => {
  it('lists direct videos and counts them for the badge', async () => {
    const { c, onChange } = makeCoordinator();
    const s = await c.ingest(1, [vid('https://a.test/one.mp4'), vid('https://a.test/two.webm')], { frameId: 0, pageTitle: 'Page' });
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/one.mp4', 'https://a.test/two.webm']);
    expect(s.items[1]!.container).toBe('webm');
    expect(downloadableCount(s)).toBe(2);
    expect(onChange).toHaveBeenCalled();
  });

  it('"Clear list" hides detected videos, keeps them hidden on re-report, and still shows new ones', async () => {
    const { c, onChange } = makeCoordinator();
    await c.ingest(1, [vid('https://a.test/one.mp4'), { url: 'blob:https://a.test/x', source: 'dom', groupKey: 'player' }], { frameId: 0 });
    onChange.mockClear();
    const cleared = await c.clearItems(1);
    expect(cleared.items).toHaveLength(0);
    expect(cleared.cleared).toBe(true);
    expect(downloadableCount(cleared)).toBe(0);
    expect(onChange).toHaveBeenCalled(); // badge update

    // The page reports the same videos again (periodic rescan, popup reopened): still hidden.
    let s = await c.ingest(1, [vid('https://a.test/one.mp4'), { url: 'blob:https://a.test/x', source: 'dom', groupKey: 'player' }], { frameId: 0 });
    expect(s.items).toHaveLength(0);

    // A new video appears on the page.
    s = await c.ingest(1, [vid('https://a.test/two.mp4')], { frameId: 0 });
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/two.mp4']);

    // Refresh (reset) brings everything back.
    await c.reset(1);
    s = await c.ingest(1, [vid('https://a.test/one.mp4')], { frameId: 0 });
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/one.mp4']);
    expect(s.cleared).toBeFalsy();
  });

  it('a new page in the tab forgets what was cleared', async () => {
    const { c } = makeCoordinator();
    await c.ingest(1, [vid('https://a.test/one.mp4')], { frameId: 0, docId: 'doc1', pageUrl: 'https://a.test/' });
    await c.clearItems(1);
    await c.navigationStarted(1, 'https://a.test/');
    const s = await c.ingest(1, [vid('https://a.test/one.mp4')], { frameId: 0, docId: 'doc2', pageUrl: 'https://a.test/' });
    expect(s.items).toHaveLength(1);
    expect(s.cleared).toBe(false);
  });

  it('groups <source> alternatives of one player into variants, best first', async () => {
    const { c } = makeCoordinator();
    const s = await c.ingest(1, [
      { url: 'https://a.test/v-480.mp4', source: 'source-element', groupKey: 'g1', label: '480p' },
      { url: 'https://a.test/v-1080.mp4', source: 'source-element', groupKey: 'g1', label: '1080p' },
    ]);
    expect(s.items).toHaveLength(1);
    expect(s.items[0]!.variants.map((v) => v.label)).toEqual(['1080p Full HD', '480p']);
  });

  it('merges the same URL seen by several detectors', async () => {
    const { c } = makeCoordinator();
    await c.ingest(1, [{ url: 'https://a.test/movie.mp4', source: 'performance', sizeBytes: 9_000_000 }]);
    const s = await c.ingest(1, [vid('https://a.test/movie.mp4', { title: 'Movie' })]);
    expect(s.items).toHaveLength(1);
    expect(s.items[0]!.sources).toEqual(['dom', 'performance']);
    expect(s.items[0]!.variants[0]!.sizeBytes).toBe(9_000_000);
    expect(s.items[0]!.title).toBe('Movie');
  });

  it('filters ads, tiny network files, segments and preview clips', async () => {
    const { c } = makeCoordinator();
    const s = await c.ingest(1, [
      { url: 'https://googleads.g.doubleclick.net/ad.mp4', source: 'network' },
      { url: 'https://a.test/small.mp4', source: 'network', sizeBytes: 10_000 },
      { url: 'https://a.test/frag-12.mp4', source: 'performance' },
      vid('https://a.test/bg-loop.mp4', { preview: true }),
      { url: 'javascript:alert(1)', source: 'dom' },
    ]);
    expect(s.items).toHaveLength(0);
  });

  it('shows preview clips when the setting allows it', async () => {
    const { c } = makeCoordinator({}, { showPreviewClips: true });
    const s = await c.ingest(1, [vid('https://a.test/bg-loop.mp4', { preview: true })]);
    expect(s.items).toHaveLength(1);
  });

  it('resolves HLS manifests and suppresses their child playlists', async () => {
    const { c, deps } = makeCoordinator();
    await c.ingest(1, [{ url: 'https://cdn.test/720.m3u8', source: 'performance' }, { url: 'https://cdn.test/master.m3u8', source: 'performance' }]);
    await flush();
    await flush();
    const s = await c.getTab(1);
    expect(deps.resolveHls).toHaveBeenCalledWith('https://cdn.test/master.m3u8', expect.any(Function));
    const master = s.items.find((i) => i.url === 'https://cdn.test/master.m3u8')!;
    expect(master.availability).toBe('ok');
    expect(master.variants[0]!.label).toBe('720p HD');
    expect(s.items.find((i) => i.url === 'https://cdn.test/720.m3u8')).toBeUndefined();
    // Reported again later: still suppressed.
    const s2 = await c.ingest(1, [{ url: 'https://cdn.test/720.m3u8', source: 'network' }]);
    expect(s2.items.filter((i) => i.kind === 'hls')).toHaveLength(1);
  });

  it('marks DRM manifests as not downloadable (not counted)', async () => {
    const { c } = makeCoordinator();
    await c.ingest(1, [{ url: 'https://cdn.test/protected.mpd', source: 'network' }]);
    await flush();
    await flush();
    const s = await c.getTab(1);
    expect(s.items[0]!.availability).toBe('drm');
    expect(downloadableCount(s)).toBe(0);
  });

  it('explains blob-only players, and hides them once a manifest explains them', async () => {
    const { c } = makeCoordinator();
    let s = await c.ingest(1, [{ url: 'blob:https://a.test/xyz', source: 'dom', groupKey: 'p1', blobOnly: true }]);
    expect(s.items[0]!.availability).toBe('blob-only');
    expect(s.items[0]!.reason).toMatch(/Refresh/);
    expect(downloadableCount(s)).toBe(0);
    s = await c.ingest(1, [{ url: 'https://cdn.test/master.m3u8', source: 'performance' }]);
    expect(s.items.some((i) => i.availability === 'blob-only')).toBe(false);
  });

  it('marks EME-protected blob players as DRM', async () => {
    const { c } = makeCoordinator();
    const s = await c.ingest(1, [{ url: 'blob:https://a.test/xyz', source: 'dom', groupKey: 'p1', blobOnly: true, drm: true }]);
    expect(s.items[0]!.availability).toBe('drm');
  });

  it('ignores reports from excluded sites unless forced', async () => {
    const { c } = makeCoordinator({}, { excludedDomains: ['blocked.test'] });
    await c.update(1, { pageUrl: 'https://www.blocked.test/watch' });
    expect((await c.ingest(1, [vid('https://cdn.test/a.mp4')])).items).toHaveLength(0);
    expect(await c.hello(1, 'https://www.blocked.test/watch', 'doc1', true)).toBe(false);
    c.forced.add(1);
    expect((await c.ingest(1, [vid('https://cdn.test/a.mp4')])).items).toHaveLength(1);
  });

  it('clears the previous page on a new document but keeps media detected after navigation started', async () => {
    const { c } = makeCoordinator();
    await c.hello(1, 'https://a.test/page1', 'doc1', true);
    await c.ingest(1, [vid('https://a.test/old.mp4')], { frameId: 0, docId: 'doc1' });
    await new Promise((r) => setTimeout(r, 5));
    await c.navigationStarted(1);
    await new Promise((r) => setTimeout(r, 5));
    await c.ingest(1, [{ url: 'https://a.test/new.mp4', source: 'network', sizeBytes: 5_000_000 }]);
    await c.hello(1, 'https://a.test/page2', 'doc2', true);
    const s = await c.getTab(1);
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/new.mp4']);
    expect(s.pageUrl).toBe('https://a.test/page2');
  });

  it('survives a service-worker restart (state persisted in storage.session)', async () => {
    const { c } = makeCoordinator();
    await c.ingest(7, [vid('https://a.test/keep.mp4')]);
    const { c: fresh } = makeCoordinator();
    const s = await fresh.getTab(7);
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/keep.mp4']);
    await fresh.removeTab(7);
    const { c: again } = makeCoordinator();
    expect((await again.getTab(7)).items).toHaveLength(0);
  });

  it('drops probed URLs that turn out not to be video, records sizes of others', async () => {
    const probeDirect = vi.fn(async (url: string) => (url.includes('html') ? { notVideo: true } : { sizeBytes: 1234567 }));
    const { c } = makeCoordinator({ probeDirect });
    await c.ingest(1, [{ url: 'https://a.test/fake-html.mp4', source: 'network' }, vid('https://a.test/real.mp4')]);
    await flush();
    await flush();
    const s = await c.getTab(1);
    expect(s.items.map((i) => i.url)).toEqual(['https://a.test/real.mp4']);
    expect(s.items[0]!.sizeBytes).toBe(1234567);
  });

  it('disambiguates identical titles with file names', async () => {
    const { c } = makeCoordinator();
    const s = await c.ingest(1, [vid('https://a.test/intro.mp4'), vid('https://a.test/outro.mp4')], { frameId: 0, pageTitle: 'Course' });
    expect(s.items.map((i) => i.title)).toEqual(['Course – intro', 'Course – outro']);
  });
});

describe('titles', () => {
  it('replaces URL-derived titles with the page title once it is known', async () => {
    const { c } = makeCoordinator();
    await c.ingest(3, [{ url: 'https://cdn.test/master.m3u8', source: 'network' }]);
    expect((await c.getTab(3)).items[0]!.title).toBe('master');
    const s = await c.ingest(3, [], { frameId: 0, pageTitle: 'Great talk' });
    expect(s.items[0]!.title).toBe('Great talk');
  });
});

describe('input hardening', () => {
  it('drops unsafe thumbnails and malformed fields from page-provided candidates', async () => {
    const { sanitizeCandidate } = await import('../../src/background/detection-coordinator');
    const c = sanitizeCandidate({ url: 'https://a.test/v.mp4', source: 'evil' as never, thumbnail: 'javascript:alert(1)', width: -5, height: Infinity, title: 'x'.repeat(1000), drm: 'yes' as never });
    expect(c.thumbnail).toBeUndefined();
    expect(c.source).toBe('performance');
    expect(c.width).toBeUndefined();
    expect(c.height).toBeUndefined();
    expect(c.title).toHaveLength(200);
    expect(c.drm).toBe(false);
    expect(sanitizeCandidate({ url: 'u', source: 'dom', thumbnail: 'data:image/svg+xml;base64,PHN2Zz4=' }).thumbnail).toBeUndefined();
    expect(sanitizeCandidate({ url: 'u', source: 'dom', thumbnail: 'https://cdn.test/p.jpg' }).thumbnail).toBe('https://cdn.test/p.jpg');
  });
});
