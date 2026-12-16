import { describe, expect, it } from 'vitest';
import { resolveDash, resolveHls, type TextFetcher } from '../../src/background/manifest-resolver';

const files: Record<string, string> = {
  'https://cdn.test/master.m3u8': `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,URI="aud.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=854x480,CODECS="avc1.4d401f",AUDIO="a"
480.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d401f",AUDIO="a"
720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f",AUDIO="a"
720b.m3u8
`,
  'https://cdn.test/720.m3u8': `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\na.ts\n#EXTINF:10,\nb.ts\n#EXT-X-ENDLIST\n`,
  'https://cdn.test/live.m3u8': `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\na.ts\n`,
  'https://cdn.test/aes.m3u8': `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:10,\na.ts\n#EXT-X-ENDLIST\n`,
};
const fetcher: TextFetcher = async (url) => {
  if (!(url in files)) throw Object.assign(new Error('404'), { status: 404 });
  return { text: files[url]!, finalUrl: url };
};

describe('resolveHls', () => {
  it('lists variants best-first, de-duplicates resolutions, links audio and estimates size', async () => {
    const r = await resolveHls('https://cdn.test/master.m3u8', fetcher);
    expect(r.availability).toBe('ok');
    expect(r.variants.map((v) => v.label)).toEqual(['720p HD', '480p']);
    expect(r.variants[0]).toMatchObject({ url: 'https://cdn.test/720.m3u8', audioUrl: 'https://cdn.test/aud.m3u8', container: 'ts', hasAudio: true });
    expect(r.duration).toBe(20);
    expect(r.variants[0]!.sizeBytes).toBe((3000000 * 20) / 8);
    expect(r.childUrls).toContain('https://cdn.test/480.m3u8');
    expect(r.childUrls).toContain('https://cdn.test/aud.m3u8');
  });
  it('refuses live and encrypted streams', async () => {
    expect((await resolveHls('https://cdn.test/live.m3u8', fetcher)).availability).toBe('live');
    const aes = await resolveHls('https://cdn.test/aes.m3u8', fetcher);
    expect(aes.availability).toBe('encrypted');
    expect(aes.variants).toEqual([]);
  });
});

describe('resolveDash', () => {
  const mpd = (extra = '') => `<MPD type="static" mediaPresentationDuration="PT20S"><Period>
    <AdaptationSet mimeType="video/mp4">${extra}<SegmentTemplate duration="4" media="$RepresentationID$/$Number$.m4s" initialization="$RepresentationID$/i.mp4"/>
      <Representation id="hi" bandwidth="4000000" width="1920" height="1080"/>
      <Representation id="lo" bandwidth="1000000" width="640" height="360"/></AdaptationSet>
    <AdaptationSet mimeType="audio/mp4"><SegmentTemplate duration="4" media="a/$Number$.m4s" initialization="a/i.mp4"/>
      <Representation id="aud" bandwidth="128000" codecs="mp4a.40.2"/></AdaptationSet></Period></MPD>`;
  it('pairs video with the best audio and adds an audio-only option', async () => {
    const r = await resolveDash('https://d.test/m.mpd', async (u) => ({ text: mpd(), finalUrl: u }));
    expect(r.availability).toBe('ok');
    expect(r.variants.map((v) => v.label)).toEqual(['1080p Full HD', '360p', 'Audio only']);
    expect(r.variants[0]!.dash).toEqual({ videoRepId: 'hi', audioRepId: 'aud' });
    expect(r.variants[2]).toMatchObject({ hasVideo: false, container: 'm4a' });
    expect(r.variants[0]!.sizeBytes).toBe(Math.round(((4000000 + 128000) * 20) / 8));
  });
  it('declines DRM-protected manifests', async () => {
    const r = await resolveDash('https://d.test/m.mpd', async (u) => ({ text: mpd('<ContentProtection schemeIdUri="urn:mpeg:dash:mp4protection:2011" value="cenc"/>'), finalUrl: u }));
    expect(r.availability).toBe('drm');
  });
});
