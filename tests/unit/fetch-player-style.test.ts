import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPlayerStyle } from '../../src/shared/utilities';
import { backgroundFetchText } from '../../src/background/manifest-resolver';

/** Simulates a CDN answering `Access-Control-Allow-Origin: *`: credentialed requests fail CORS. */
function wildcardCorsServer(body = '#EXTM3U') {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.credentials === 'include') throw new TypeError('Failed to fetch');
    return new Response(body, { status: 200 });
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('fetchPlayerStyle', () => {
  it('reads playlists from wildcard-CORS CDNs (no cookies sent)', async () => {
    const f = wildcardCorsServer();
    vi.stubGlobal('fetch', f);
    const res = await fetchPlayerStyle('https://cdn.example.com/master.m3u8');
    expect(await res.text()).toBe('#EXTM3U');
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![1]!.credentials).toBe('same-origin');
  });

  it('backgroundFetchText works against a wildcard-CORS CDN', async () => {
    vi.stubGlobal('fetch', wildcardCorsServer('#EXTM3U\n'));
    const r = await backgroundFetchText('https://cdn.example.com/a.m3u8');
    expect(r.text).toBe('#EXTM3U\n');
  });

  it('retries with cookies when the first attempt is refused (403)', async () => {
    const f = vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(init?.credentials === 'include' ? 'ok' : 'no', { status: init?.credentials === 'include' ? 200 : 403 }));
    vi.stubGlobal('fetch', f);
    const res = await fetchPlayerStyle('https://site.example/v.m3u8');
    expect(res.status).toBe(200);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('retries with cookies after a CORS/network error, and reports the 403 if both are refused', async () => {
    const f = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.credentials !== 'include') throw new TypeError('Failed to fetch');
      return new Response('', { status: 200 });
    });
    vi.stubGlobal('fetch', f);
    expect((await fetchPlayerStyle('https://x.example/a')).status).toBe(200);

    vi.stubGlobal('fetch', vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.credentials === 'include') throw new TypeError('Failed to fetch');
      return new Response('', { status: 403 });
    }));
    expect((await fetchPlayerStyle('https://x.example/a')).status).toBe(403);
  });

  it('does not retry ordinary HTTP errors such as 404', async () => {
    const f = vi.fn(async () => new Response('', { status: 404 }));
    vi.stubGlobal('fetch', f);
    expect((await fetchPlayerStyle('https://x.example/a')).status).toBe(404);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
