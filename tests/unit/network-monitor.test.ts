import { describe, expect, it } from 'vitest';
import { candidateFromResponse, totalSizeFromHeaders } from '../../src/background/network-monitor';

const h = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }));

describe('network monitor', () => {
  it('reads total size from Content-Range for partial responses', () => {
    expect(totalSizeFromHeaders(h({ 'Content-Range': 'bytes 0-1023/52428800' }), 206)).toBe(52428800);
    expect(totalSizeFromHeaders(h({ 'Content-Length': '1024' }), 206)).toBeUndefined();
    expect(totalSizeFromHeaders(h({ 'Content-Length': '2048' }), 200)).toBe(2048);
  });
  it('accepts video files and manifests', () => {
    expect(candidateFromResponse({ url: 'https://c.test/watch?v=1', statusCode: 206, type: 'media', responseHeaders: h({ 'content-type': 'video/mp4', 'content-range': 'bytes 0-1/9000000' }) }))
      .toMatchObject({ kind: 'direct', sizeBytes: 9000000, source: 'network' });
    expect(candidateFromResponse({ url: 'https://c.test/x', statusCode: 200, type: 'xmlhttprequest', responseHeaders: h({ 'content-type': 'application/x-mpegURL' }) })?.kind).toBe('hls');
  });
  it('rejects small files, segments, errors, ad hosts and our own requests', () => {
    expect(candidateFromResponse({ url: 'https://c.test/tiny.mp4', statusCode: 200, type: 'media', responseHeaders: h({ 'content-type': 'video/mp4', 'content-length': '5000' }) })).toBeUndefined();
    expect(candidateFromResponse({ url: 'https://c.test/seg-5.mp4', statusCode: 200, type: 'media', responseHeaders: h({ 'content-type': 'video/mp4' }) })).toBeUndefined();
    expect(candidateFromResponse({ url: 'https://c.test/a.mp4', statusCode: 404, type: 'media' })).toBeUndefined();
    expect(candidateFromResponse({ url: 'https://ad.doubleclick.net/a.mp4', statusCode: 200, type: 'media' })).toBeUndefined();
    expect(candidateFromResponse({ url: 'https://c.test/a.m3u8', statusCode: 200, type: 'xmlhttprequest', initiator: 'chrome-extension://abc' })).toBeUndefined();
  });
});
