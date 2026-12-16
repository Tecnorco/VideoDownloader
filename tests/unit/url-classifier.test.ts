import { describe, expect, it } from 'vitest';
import { canonicalUrl, classifyMedia, heightFromText, isAdHost, isHttpUrl, looksLikeSegment } from '../../src/shared/url-classifier';

describe('classifyMedia', () => {
  it('detects direct files by extension', () => {
    for (const ext of ['mp4', 'webm', 'mov', 'm4v', 'ogv']) {
      expect(classifyMedia(`https://cdn.example.com/a/clip.${ext}?sig=1`)).toEqual({ kind: 'direct', container: ext });
    }
  });
  it('detects HLS and DASH by extension and MIME', () => {
    expect(classifyMedia('https://x.com/master.m3u8')?.kind).toBe('hls');
    expect(classifyMedia('https://x.com/manifest.mpd')?.kind).toBe('dash');
    expect(classifyMedia('https://x.com/play?id=1', 'application/vnd.apple.mpegurl')?.kind).toBe('hls');
    expect(classifyMedia('https://x.com/play?id=1', 'application/dash+xml; charset=utf-8')?.kind).toBe('dash');
    expect(classifyMedia('https://x.com/stream?format=m3u8')?.kind).toBe('hls');
  });
  it('uses MIME for extension-less URLs', () => {
    expect(classifyMedia('https://x.com/video?id=7', 'video/webm')).toEqual({ kind: 'direct', container: 'webm' });
  });
  it('rejects segments, audio, non-http and unknown resources', () => {
    expect(classifyMedia('https://x.com/seg-1.ts', 'video/mp2t')).toBeUndefined();
    expect(classifyMedia('https://x.com/chunk.m4s', 'video/mp4')).toBeUndefined();
    expect(classifyMedia('https://x.com/song.mp3', 'audio/mpeg')).toBeUndefined();
    expect(classifyMedia('blob:https://x.com/abc')).toBeUndefined();
    expect(classifyMedia('javascript:alert(1)')).toBeUndefined();
    expect(classifyMedia('https://x.com/page.html')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('validates http(s) URLs only', () => {
    expect(isHttpUrl('https://a.b/c')).toBe(true);
    expect(isHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isHttpUrl('data:video/mp4;base64,AAA')).toBe(false);
    expect(isHttpUrl('not a url')).toBe(false);
  });
  it('recognises ad hosts', () => {
    expect(isAdHost('https://pagead2.googlesyndication.com/v.mp4')).toBe(true);
    expect(isAdHost('https://imasdk.googleapis.com/x.mp4')).toBe(true);
    expect(isAdHost('https://videos.example.com/x.mp4')).toBe(false);
  });
  it('recognises stream segments', () => {
    expect(looksLikeSegment('https://x.com/v/seg-12.mp4')).toBe(true);
    expect(looksLikeSegment('https://x.com/v.mp4?range=0-1000')).toBe(true);
    expect(looksLikeSegment('https://x.com/v/init.mp4')).toBe(true);
    expect(looksLikeSegment('https://x.com/v/movie.mp4')).toBe(false);
  });
  it('canonicalises URLs for de-duplication', () => {
    expect(canonicalUrl('https://x.com/a.mp4?_=123&sig=abc#t=10')).toBe('https://x.com/a.mp4?sig=abc');
  });
  it('extracts heights from labels and URLs', () => {
    expect(heightFromText('720p')).toBe(720);
    expect(heightFromText('https://x.com/video_1080p.mp4')).toBe(1080);
    expect(heightFromText('https://x.com/v_1920x1080.mp4')).toBe(1080);
    expect(heightFromText('4K')).toBe(2160);
    expect(heightFromText('HD')).toBe(720);
    expect(heightFromText('trailer')).toBeUndefined();
  });
});
