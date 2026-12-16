/** Content-script detection against DOM fixtures (jsdom). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collectDom, DomObserver } from '../../src/content/dom-observer';
import { ResourceMonitor } from '../../src/content/resource-monitor';

afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('DOM detection', () => {
  it('detects a direct MP4 <video src>', () => {
    document.body.innerHTML = `<video src="/media/clip.mp4" poster="/p.jpg" title="Sample clip"></video>`;
    const c = collectDom();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ url: 'http://localhost:3000/media/clip.mp4', source: 'dom', title: 'Sample clip', thumbnail: 'http://localhost:3000/p.jpg' });
    expect(c[0]!.groupKey).toBeTruthy();
  });

  it('detects WebM <source> alternatives with quality labels in one group', () => {
    document.body.innerHTML = `<video controls>
      <source src="https://cdn.test/v-720.webm" type="video/webm" label="720p">
      <source src="https://cdn.test/v-480.mp4" type="video/mp4" size="480">
    </video>`;
    const c = collectDom();
    expect(c.map((x) => [x.url, x.mimeType, x.label, x.height])).toEqual([
      ['https://cdn.test/v-720.webm', 'video/webm', '720p', 720],
      ['https://cdn.test/v-480.mp4', 'video/mp4', '480p', 480],
    ]);
    expect(new Set(c.map((x) => x.groupKey)).size).toBe(1);
  });

  it('detects multiple videos as separate groups', () => {
    document.body.innerHTML = `<video src="https://a.test/one.mp4"></video><video src="https://a.test/two.webm"></video><video src="https://a.test/three.mov"></video>`;
    const c = collectDom();
    expect(c).toHaveLength(3);
    expect(new Set(c.map((x) => x.groupKey)).size).toBe(3);
  });

  it('reports blob: players as blob-only', () => {
    document.body.innerHTML = `<video src="blob:https://site.test/1234-abcd"></video>`;
    const [c] = collectDom();
    expect(c).toMatchObject({ blobOnly: true, url: 'blob:https://site.test/1234-abcd' });
  });

  it('finds lazy data-src, direct file links and og:video', () => {
    document.head.innerHTML = `<meta property="og:video" content="https://cdn.test/og.mp4"><meta property="og:video:type" content="video/mp4"><meta property="og:image" content="https://cdn.test/og.jpg">`;
    document.body.innerHTML = `<video data-src="https://cdn.test/lazy.m3u8"></video>
      <a href="https://archive.test/films/old-film_720p.mp4">Old film (720p)</a>
      <a href="https://archive.test/page.html">not a video</a>`;
    const c = collectDom();
    expect(c.find((x) => x.url.endsWith('lazy.m3u8'))).toBeTruthy();
    expect(c.find((x) => x.url.endsWith('old-film_720p.mp4'))).toMatchObject({ title: 'Old film (720p)', height: 720 });
    expect(c.find((x) => x.source === 'meta')).toMatchObject({ url: 'https://cdn.test/og.mp4', thumbnail: 'https://cdn.test/og.jpg' });
    expect(c.some((x) => x.url.endsWith('page.html'))).toBe(false);
  });

  it('marks decorative loops as previews', () => {
    document.body.innerHTML = `<video src="https://a.test/bg.mp4" muted loop autoplay></video>`;
    const v = document.querySelector('video')!;
    Object.defineProperty(v, 'duration', { value: 8 });
    Object.defineProperty(v, 'muted', { value: true });
    expect(collectDom()[0]!.preview).toBe(true);
  });

  it('flags DRM when mediaKeys are attached', () => {
    document.body.innerHTML = `<video src="https://a.test/x.mp4"></video>`;
    Object.defineProperty(document.querySelector('video')!, 'mediaKeys', { value: {} });
    expect(collectDom()[0]!.drm).toBe(true);
  });
});

describe('dynamic insertion', () => {
  it('notifies when a player is inserted or its source changes', async () => {
    const onChange = vi.fn();
    const obs = new DomObserver(onChange);
    obs.start();
    const wrapper = document.createElement('div');
    wrapper.innerHTML = '<video src="https://a.test/late.mp4"></video>';
    document.body.appendChild(wrapper);
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(onChange).toHaveBeenCalled();
    onChange.mockClear();
    document.querySelector('video')!.setAttribute('src', 'https://a.test/other.mp4');
    await new Promise((r) => setTimeout(r, 0));
    expect(onChange).toHaveBeenCalled();
    expect(collectDom()[0]!.url).toBe('https://a.test/other.mp4');
    obs.stop();
  });
});

describe('resource timing detection', () => {
  const entry = (name: string, size = 0) => ({ name, decodedBodySize: size, initiatorType: 'xmlhttprequest' }) as unknown as PerformanceResourceTiming;
  it('keeps manifests and whole files, ignores segments and non-media', () => {
    const m = new ResourceMonitor(() => undefined);
    const changed = m.ingest([
      entry('https://cdn.test/master.m3u8'),
      entry('https://cdn.test/manifest.mpd'),
      entry('https://cdn.test/seg-001.ts'),
      entry('https://cdn.test/chunk-3.m4s'),
      entry('https://cdn.test/movie.mp4', 5_000_000),
      entry('https://cdn.test/app.js'),
    ]);
    expect(changed).toBe(true);
    const urls = m.collect().map((c) => c.url);
    expect(urls).toEqual(['https://cdn.test/master.m3u8', 'https://cdn.test/manifest.mpd', 'https://cdn.test/movie.mp4']);
    expect(m.collect().find((c) => c.url.endsWith('movie.mp4'))!.sizeBytes).toBe(5_000_000);
    expect(m.ingest([entry('https://cdn.test/master.m3u8')])).toBe(false);
  });
});
