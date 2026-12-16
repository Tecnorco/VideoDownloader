import { describe, expect, it } from 'vitest';
import { parseAttributes, parseM3u8, HlsParseError } from '../../src/shared/hls-parser';

const MASTER = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=YES,URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2",AUDIO="aud"
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=29.97
1080/index.m3u8
`;

const MEDIA = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:6
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:6.0,
seg0.ts
#EXTINF:6.0,
seg1.ts
#EXTINF:3.5,
https://other.cdn/seg2.ts
#EXT-X-ENDLIST
`;

describe('HLS parser', () => {
  it('parses quoted attribute lists with commas', () => {
    expect(parseAttributes('BANDWIDTH=1,CODECS="avc1.4d,mp4a.40.2",NAME="a"')).toEqual({ BANDWIDTH: '1', CODECS: 'avc1.4d,mp4a.40.2', NAME: 'a' });
  });

  it('parses a master playlist with variants and audio renditions', () => {
    const pl = parseM3u8(MASTER, 'https://cdn.example.com/v/master.m3u8');
    expect(pl.kind).toBe('master');
    if (pl.kind !== 'master') return;
    expect(pl.variants).toHaveLength(2);
    expect(pl.variants[1]).toMatchObject({ uri: 'https://cdn.example.com/v/1080/index.m3u8', width: 1920, height: 1080, bandwidth: 5000000, averageBandwidth: 4500000, frameRate: 29.97 });
    expect(pl.variants[0]!.audioGroup).toBe('aud');
    expect(pl.media[0]).toMatchObject({ type: 'AUDIO', groupId: 'aud', uri: 'https://cdn.example.com/v/audio/en.m3u8', isDefault: true });
    expect(pl.sessionKey).toBe(false);
  });

  it('parses a VOD media playlist', () => {
    const pl = parseM3u8(MEDIA, 'https://cdn.example.com/v/360/index.m3u8');
    expect(pl.kind).toBe('media');
    if (pl.kind !== 'media') return;
    expect(pl.segments.map((s) => s.uri)).toEqual([
      'https://cdn.example.com/v/360/seg0.ts', 'https://cdn.example.com/v/360/seg1.ts', 'https://other.cdn/seg2.ts',
    ]);
    expect(pl.totalDuration).toBeCloseTo(15.5);
    expect(pl.endList).toBe(true);
    expect(pl.encryption).toBe('none');
    expect(pl.fmp4).toBe(false);
  });

  it('flags live playlists (no ENDLIST)', () => {
    const pl = parseM3u8(MEDIA.replace('#EXT-X-ENDLIST\n', '').replace('#EXT-X-PLAYLIST-TYPE:VOD\n', ''), 'https://x/a.m3u8');
    expect(pl.kind === 'media' && pl.endList).toBe(false);
  });

  it('flags encryption and FairPlay key formats', () => {
    const aes = parseM3u8(MEDIA.replace('#EXTINF:6.0,\nseg0.ts', '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:6.0,\nseg0.ts'), 'https://x/a.m3u8');
    expect(aes.kind === 'media' && aes.encryption).toBe('aes-128');
    const fp = parseM3u8(MEDIA.replace('#EXTINF:6.0,\nseg0.ts', '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"\n#EXTINF:6.0,\nseg0.ts'), 'https://x/a.m3u8');
    expect(fp.kind === 'media' && fp.encryption).toBe('sample-aes');
    const none = parseM3u8(MEDIA.replace('#EXT-X-VERSION:3', '#EXT-X-VERSION:3\n#EXT-X-KEY:METHOD=NONE'), 'https://x/a.m3u8');
    expect(none.kind === 'media' && none.encryption).toBe('none');
    const session = parseM3u8(`${MASTER}#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://k"\n`, 'https://x/m.m3u8');
    expect(session.kind === 'master' && session.sessionKey).toBe(true);
  });

  it('handles fMP4 maps and byte ranges', () => {
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXT-X-MAP:URI="main.mp4",BYTERANGE="700@0"
#EXTINF:4,
#EXT-X-BYTERANGE:1000@700
main.mp4
#EXTINF:4,
#EXT-X-BYTERANGE:1200
main.mp4
#EXT-X-ENDLIST`;
    const pl = parseM3u8(text, 'https://x/v/p.m3u8');
    if (pl.kind !== 'media') throw new Error('expected media');
    expect(pl.fmp4).toBe(true);
    expect(pl.segments[0]!.map).toEqual({ uri: 'https://x/v/main.mp4', byteRange: { length: 700, offset: 0 } });
    expect(pl.segments[0]!.byteRange).toEqual({ length: 1000, offset: 700 });
    expect(pl.segments[1]!.byteRange).toEqual({ length: 1200, offset: 1700 });
  });

  it('rejects non-playlists', () => {
    expect(() => parseM3u8('<html></html>', 'https://x/a.m3u8')).toThrow(HlsParseError);
  });
});
