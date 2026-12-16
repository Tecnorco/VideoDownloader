/**
 * HLS playlist parser (RFC 8216 subset needed for VOD downloads).
 * Pure TypeScript – runs in the service worker, offscreen document and tests.
 */
import { resolveUrl } from './utilities';

export interface ByteRange { length: number; offset: number }

export interface HlsVariant {
  uri: string;
  bandwidth?: number;
  averageBandwidth?: number;
  width?: number;
  height?: number;
  codecs?: string;
  frameRate?: number;
  audioGroup?: string;
}

export interface HlsRendition {
  type: string;
  groupId: string;
  name: string;
  language?: string;
  uri?: string;
  isDefault: boolean;
  autoselect: boolean;
}

export interface HlsMaster {
  kind: 'master';
  variants: HlsVariant[];
  media: HlsRendition[];
  /** EXT-X-SESSION-KEY present – content is encrypted (often FairPlay). */
  sessionKey: boolean;
}

export type HlsEncryption = 'none' | 'aes-128' | 'sample-aes' | 'other';

export interface HlsSegment {
  uri: string;
  duration: number;
  byteRange?: ByteRange;
  map?: { uri: string; byteRange?: ByteRange };
  discontinuity: boolean;
}

export interface HlsMediaPlaylist {
  kind: 'media';
  segments: HlsSegment[];
  targetDuration?: number;
  endList: boolean;
  playlistType?: string;
  encryption: HlsEncryption;
  keyFormat?: string;
  totalDuration: number;
  /** Segments are fragmented MP4 (EXT-X-MAP present or .m4s/.mp4 segments). */
  fmp4: boolean;
}

export type HlsPlaylist = HlsMaster | HlsMediaPlaylist;

export class HlsParseError extends Error {}

/** Parse an attribute list: KEY=VALUE,KEY="quoted, value",... */
export function parseAttributes(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)(?:,|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    let v = m[2] ?? '';
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    out[m[1]!] = v;
    if (m[0] === '') re.lastIndex++;
  }
  return out;
}

function parseByteRange(v: string, prevEnd: number | undefined): ByteRange | undefined {
  const [len, off] = v.split('@');
  const length = Number(len);
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const offset = off !== undefined ? Number(off) : (prevEnd ?? 0);
  return { length, offset };
}

function num(v: string | undefined): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function isHlsText(text: string): boolean {
  return text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U');
}

export function parseM3u8(text: string, baseUrl: string): HlsPlaylist {
  if (!isHlsText(text)) throw new HlsParseError('Not an M3U8 playlist');
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  return isMaster ? parseMaster(lines, baseUrl) : parseMedia(lines, baseUrl);
}

function parseMaster(lines: string[], baseUrl: string): HlsMaster {
  const variants: HlsVariant[] = [];
  const media: HlsRendition[] = [];
  let sessionKey = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      let uri: string | undefined;
      while (++i < lines.length) {
        if (!lines[i]!.startsWith('#')) {
          uri = lines[i];
          break;
        }
      }
      if (!uri) continue;
      const [w, h] = (a.RESOLUTION ?? '').split('x').map(Number);
      variants.push({
        uri: resolveUrl(uri, baseUrl),
        bandwidth: num(a.BANDWIDTH),
        averageBandwidth: num(a['AVERAGE-BANDWIDTH']),
        width: w || undefined,
        height: h || undefined,
        codecs: a.CODECS,
        frameRate: num(a['FRAME-RATE']),
        audioGroup: a.AUDIO,
      });
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      media.push({
        type: a.TYPE ?? '',
        groupId: a['GROUP-ID'] ?? '',
        name: a.NAME ?? '',
        language: a.LANGUAGE,
        uri: a.URI ? resolveUrl(a.URI, baseUrl) : undefined,
        isDefault: a.DEFAULT === 'YES',
        autoselect: a.AUTOSELECT === 'YES',
      });
    } else if (line.startsWith('#EXT-X-SESSION-KEY:')) {
      const a = parseAttributes(line.slice('#EXT-X-SESSION-KEY:'.length));
      if (a.METHOD && a.METHOD !== 'NONE') sessionKey = true;
    }
  }
  return { kind: 'master', variants, media, sessionKey };
}

function parseMedia(lines: string[], baseUrl: string): HlsMediaPlaylist {
  const segments: HlsSegment[] = [];
  let duration = 0;
  let pendingRange: string | undefined;
  let discontinuity = false;
  let map: HlsSegment['map'];
  let encryption: HlsEncryption = 'none';
  let keyFormat: string | undefined;
  let targetDuration: number | undefined;
  let endList = false;
  let playlistType: string | undefined;
  let prevEnd: number | undefined;
  let prevUri: string | undefined;
  let sawInf = false;

  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      duration = Number(line.slice(8).split(',')[0]) || 0;
      sawInf = true;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length);
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      targetDuration = num(line.split(':')[1]);
    } else if (line === '#EXT-X-ENDLIST') {
      endList = true;
    } else if (line.startsWith('#EXT-X-PLAYLIST-TYPE:')) {
      playlistType = line.split(':')[1];
    } else if (line === '#EXT-X-DISCONTINUITY') {
      discontinuity = true;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (a.URI) map = { uri: resolveUrl(a.URI, baseUrl), byteRange: a.BYTERANGE ? parseByteRange(a.BYTERANGE, 0) : undefined };
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const a = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = (a.METHOD ?? 'NONE').toUpperCase();
      if (method !== 'NONE') {
        encryption = method === 'AES-128' ? 'aes-128' : method.startsWith('SAMPLE-AES') ? 'sample-aes' : 'other';
        keyFormat = a.KEYFORMAT;
      }
    } else if (!line.startsWith('#')) {
      if (!sawInf) continue;
      const uri = resolveUrl(line, baseUrl);
      let byteRange: ByteRange | undefined;
      if (pendingRange) {
        byteRange = parseByteRange(pendingRange, uri === prevUri ? prevEnd : undefined);
        if (byteRange) prevEnd = byteRange.offset + byteRange.length;
      }
      prevUri = uri;
      segments.push({ uri, duration, byteRange, map, discontinuity });
      pendingRange = undefined;
      discontinuity = false;
      sawInf = false;
    }
  }
  const totalDuration = segments.reduce((s, seg) => s + seg.duration, 0);
  const first = segments[0]?.uri ?? '';
  const fmp4 = !!segments[0]?.map || /\.(m4s|mp4|m4v|cmfv|fmp4)(\?|$)/i.test(first);
  return { kind: 'media', segments, targetDuration, endList: endList || playlistType === 'VOD', playlistType, encryption, keyFormat, totalDuration, fmp4 };
}
