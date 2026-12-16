/**
 * Downloads and assembles segmented streams (HLS / DASH) and runs optional post-processing.
 * Runs in the offscreen document (has fetch, Blob, URL.createObjectURL and Workers).
 *
 * Safety: refuses encrypted HLS segments and DRM-protected DASH representations even if the
 * manifest changed since detection. No keys are ever requested.
 */
import { LIMITS } from '../shared/constants';
import { parseM3u8, type HlsSegment } from '../shared/hls-parser';
import { expandSegments, DashParseError, type SegmentRef } from '../shared/dash-parser';
import { fromHttpStatus, userError, isUserError } from '../shared/errors';
import type { PipelineSpec, OffscreenEvent } from '../shared/messaging';
import type { UserError } from '../shared/types';
import { fetchWithTimeout, originPattern, sleep, uniq } from '../shared/utilities';
import { blobToBytes, type MediaProcessor } from '../processing/media-processor';
import { muxArgs, remuxArgs } from '../processing/format-converter';
import { audioArgs, audioCopyArgs } from '../processing/audio-extractor';

export interface PipelineControl {
  signal: AbortSignal;
  waitIfPaused(): Promise<void>;
  emit(ev: OffscreenEvent): void;
}

export interface PipelineResult {
  blob: Blob;
  extension: string;
  warning?: string;
}

interface Part { url: string; range?: { offset: number; length: number } | string }

interface Track {
  role: 'video' | 'audio' | 'muxed';
  parts: Part[];
  /** fmp4 / mp4 / webm / ts / m4a */
  container: string;
}

const MIME: Record<string, string> = { mp4: 'video/mp4', webm: 'video/webm', ts: 'video/mp2t', m4a: 'audio/mp4', mp3: 'audio/mpeg', opus: 'audio/ogg', wav: 'audio/wav' };

/** Shared byte/segment counter so several tracks report one progress figure. */
class Progress {
  bytes = 0;
  done = 0;
  private last = 0;
  constructor(private readonly total: number, private readonly emit: (ev: OffscreenEvent) => void, private readonly label: string) {}
  add(bytes: number) {
    this.bytes += bytes;
    this.done++;
    const now = Date.now();
    if (now - this.last > 250 || this.done === this.total) {
      this.last = now;
      this.emit({ kind: 'progress', bytesReceived: this.bytes, progress: this.total ? this.done / this.total : undefined, phase: `${this.label} ${this.done}/${this.total}` });
    }
  }
}

function rangeHeader(range: Part['range']): Record<string, string> {
  if (!range) return {};
  if (typeof range === 'string') return { Range: `bytes=${range}` };
  return { Range: `bytes=${range.offset}-${range.offset + range.length - 1}` };
}

async function fetchPart(part: Part, spec: PipelineSpec, ctl: PipelineControl): Promise<Blob> {
  let lastErr: UserError | undefined;
  for (let attempt = 0; attempt <= LIMITS.segmentRetries; attempt++) {
    await ctl.waitIfPaused();
    if (ctl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    try {
      const res = await fetchWithTimeout(part.url, {
        headers: rangeHeader(part.range),
        credentials: spec.hostAccess ? 'include' : 'omit',
        signal: ctl.signal,
        timeoutMs: LIMITS.segmentFetchTimeoutMs,
      });
      if (!res.ok) {
        const err = fromHttpStatus(res.status);
        // 4xx (except 408/429) won't fix itself with retries.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw err;
        lastErr = err;
      } else {
        return await res.blob();
      }
    } catch (e) {
      if (ctl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (isUserError(e)) throw e;
      // TypeError: network failure *or* CORS rejection – indistinguishable from script.
      lastErr = spec.hostAccess
        ? userError('NETWORK')
        : userError('NEEDS_HOST_PERMISSION', `The video server (${new URL(part.url).hostname}) doesn't allow extensions to read the stream. Grant access and retry.`, [originPattern(part.url)!].filter(Boolean));
      if (!spec.hostAccess && attempt >= 1) break;
    }
    await sleep(500 * 2 ** attempt, ctl.signal);
  }
  throw lastErr ?? userError('NETWORK');
}

/** Download parts with bounded parallelism, preserving order. */
async function downloadTrack(track: Track, spec: PipelineSpec, ctl: PipelineControl, progress: Progress): Promise<Blob> {
  const results: Blob[] = new Array(track.parts.length);
  let next = 0;
  let total = 0;
  let failed = false;
  const worker = async () => {
    try {
      while (next < track.parts.length && !failed) {
        const i = next++;
        const blob = await fetchPart(track.parts[i]!, spec, ctl);
        results[i] = blob;
        total += blob.size;
        if (total > LIMITS.maxPipelineBytes) throw userError('TOO_LARGE', 'This stream is too large to assemble in the browser.');
        progress.add(blob.size);
      }
    } catch (e) {
      failed = true; // stop sibling workers from fetching further segments
      throw e;
    }
  };
  const n = Math.max(1, Math.min(spec.segmentConcurrency, track.parts.length));
  await Promise.all(Array.from({ length: n }, worker));
  return new Blob(results, { type: MIME[track.container] ?? 'application/octet-stream' });
}

async function fetchText(url: string, spec: PipelineSpec, ctl: PipelineControl): Promise<{ text: string; finalUrl: string }> {
  const blob = await fetchPart({ url }, spec, ctl);
  return { text: await blob.text(), finalUrl: url };
}

function hlsParts(segments: HlsSegment[]): Part[] {
  const parts: Part[] = [];
  let lastMap: string | undefined;
  for (const s of segments) {
    if (s.map) {
      const key = `${s.map.uri}|${s.map.byteRange?.offset}`;
      if (key !== lastMap) {
        parts.push({ url: s.map.uri, range: s.map.byteRange });
        lastMap = key;
      }
    }
    parts.push({ url: s.uri, range: s.byteRange });
  }
  return parts;
}

async function hlsTrack(url: string, role: Track['role'], spec: PipelineSpec, ctl: PipelineControl): Promise<Track> {
  const { text, finalUrl } = await fetchText(url, spec, ctl);
  const pl = parseM3u8(text, finalUrl);
  if (pl.kind !== 'media') throw userError('UNSUPPORTED_STREAM', 'Expected a media playlist.');
  if (pl.encryption !== 'none') throw userError('DRM', 'This stream is encrypted. Framedrop does not decrypt protected streams.');
  if (!pl.endList) throw userError('UNSUPPORTED_STREAM', 'Live streams are not supported.');
  if (!pl.segments.length) throw userError('UNSUPPORTED_STREAM', 'The stream playlist is empty.');
  return { role, parts: hlsParts(pl.segments), container: pl.fmp4 ? (role === 'audio' ? 'm4a' : 'mp4') : 'ts' };
}

function dashParts(segs: { init?: SegmentRef; segments: SegmentRef[] }): Part[] {
  return [...(segs.init ? [segs.init] : []), ...segs.segments].map((s) => ({ url: s.url, range: s.range }));
}

async function buildTracks(spec: PipelineSpec, ctl: PipelineControl): Promise<Track[]> {
  const v = spec.variant;
  if (spec.sourceKind === 'hls') {
    const tracks = [await hlsTrack(v.url, v.audioUrl ? 'video' : v.hasVideo ? 'muxed' : 'audio', spec, ctl)];
    if (v.audioUrl) tracks.push(await hlsTrack(v.audioUrl, 'audio', spec, ctl));
    return tracks;
  }
  if (spec.sourceKind === 'dash') {
    const { text, finalUrl } = await fetchText(v.url, spec, ctl);
    const tracks: Track[] = [];
    try {
      if (v.dash?.videoRepId) {
        const s = expandSegments(text, finalUrl, v.dash.videoRepId);
        tracks.push({ role: v.dash.audioRepId ? 'video' : 'muxed', parts: dashParts(s), container: s.container });
      }
      if (v.dash?.audioRepId) {
        const s = expandSegments(text, finalUrl, v.dash.audioRepId);
        tracks.push({ role: 'audio', parts: dashParts(s), container: s.container === 'webm' ? 'webm' : 'm4a' });
      }
    } catch (e) {
      if (e instanceof DashParseError) {
        throw userError(/DRM/.test(e.message) ? 'DRM' : 'UNSUPPORTED_STREAM', `This DASH stream can't be downloaded: ${e.message}.`);
      }
      throw e;
    }
    if (!tracks.length) throw userError('UNSUPPORTED_STREAM');
    return tracks;
  }
  return [{ role: 'muxed', parts: [{ url: v.url }], container: v.container }];
}

/** Single file download with streaming progress (used for direct files that need processing). */
async function downloadDirect(spec: PipelineSpec, ctl: PipelineControl): Promise<Blob> {
  await ctl.waitIfPaused();
  let res: Response;
  try {
    res = await fetch(spec.variant.url, { credentials: spec.hostAccess ? 'include' : 'omit', signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    throw spec.hostAccess
      ? userError('NETWORK')
      : userError('NEEDS_HOST_PERMISSION', `The video server (${new URL(spec.variant.url).hostname}) doesn't allow extensions to read the file. Grant access and retry.`, [originPattern(spec.variant.url)!]);
  }
  if (!res.ok) throw fromHttpStatus(res.status);
  const total = Number(res.headers.get('content-length')) || undefined;
  if (total && total > LIMITS.maxProcessingBytes) throw userError('TOO_LARGE', 'This file is too large to process in the browser. Download it without conversion instead.');
  const reader = res.body?.getReader();
  if (!reader) return res.blob();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let last = 0;
  for (;;) {
    await ctl.waitIfPaused();
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.byteLength;
    if (received > LIMITS.maxProcessingBytes) {
      await reader.cancel();
      throw userError('TOO_LARGE', 'This file is too large to process in the browser. Download it without conversion instead.');
    }
    if (Date.now() - last > 250) {
      last = Date.now();
      ctl.emit({ kind: 'progress', bytesReceived: received, totalBytes: total, progress: total ? received / total : undefined, phase: 'Downloading' });
    }
  }
  ctl.emit({ kind: 'progress', bytesReceived: received, totalBytes: total ?? received, progress: 1, phase: 'Downloading' });
  return new Blob(chunks as BlobPart[], { type: res.headers.get('content-type') ?? 'video/mp4' });
}

function extOfContainer(c: string): string {
  return c === 'ts' ? 'ts' : c === 'webm' ? 'webm' : c === 'm4a' ? 'm4a' : 'mp4';
}

export async function runPipeline(spec: PipelineSpec, ctl: PipelineControl, processor: MediaProcessor): Promise<PipelineResult> {
  // 1) Acquire media.
  let video: { blob: Blob; container: string } | undefined;
  let audio: { blob: Blob; container: string } | undefined;
  if (spec.sourceKind === 'direct') {
    video = { blob: await downloadDirect(spec, ctl), container: spec.variant.container };
  } else {
    ctl.emit({ kind: 'progress', bytesReceived: 0, phase: 'Reading stream…' });
    const tracks = await buildTracks(spec, ctl);
    const totalParts = tracks.reduce((s, t) => s + t.parts.length, 0);
    const progress = new Progress(totalParts, ctl.emit, 'Segment');
    for (const t of tracks) {
      const blob = await downloadTrack(t, spec, ctl, progress);
      if (t.role === 'audio') audio = { blob, container: t.container };
      else video = { blob, container: t.container };
    }
    if (!video && audio) {
      video = audio;
      audio = undefined;
    }
  }
  if (!video) throw userError('UNSUPPORTED_STREAM');
  let warning: string | undefined;
  const phase = (p: string) => ctl.emit({ kind: 'phase', phase: p });
  const progressPhase = (p: string) => (r: number) => ctl.emit({ kind: 'phase', phase: p, progress: r });

  // 2) Combine separate audio/video tracks.
  let current = video;
  if (audio) {
    phase('Merging audio and video…');
    const outExt = spec.variant.container === 'webm' && video.container === 'webm' && audio.container === 'webm' ? 'webm' : 'mp4';
    try {
      const vName = `v.${extOfContainer(video.container)}`;
      const aName = `a.${extOfContainer(audio.container)}`;
      const out = await processor.run({
        inputs: [{ name: vName, data: await blobToBytes(video.blob) }, { name: aName, data: await blobToBytes(audio.blob) }],
        args: muxArgs(vName, aName, `out.${outExt}`),
        output: `out.${outExt}`,
        onProgress: progressPhase('Merging audio and video…'),
        signal: ctl.signal,
      });
      current = { blob: new Blob([out as BlobPart], { type: MIME[outExt] }), container: outExt };
    } catch (e) {
      if (ctl.signal.aborted) throw e;
      warning = `Audio could not be merged (${isUserError(e) ? e.message : 'processing failed'}). The video was saved without sound.`;
    }
  }

  // 3) Post-processing.
  const post = spec.postProcess;
  if (post.kind === 'extract-audio') {
    phase('Extracting audio…');
    const inName = `in.${extOfContainer(current.container)}`;
    const outName = `out.${post.format}`;
    const data = await blobToBytes(current.blob);
    let out: Uint8Array | undefined;
    if (post.format === 'm4a') {
      out = await processor.run({ inputs: [{ name: inName, data }], args: audioCopyArgs(inName, outName), output: outName, signal: ctl.signal }).catch(() => undefined);
    }
    out ??= await processor.run({ inputs: [{ name: inName, data }], args: audioArgs(inName, outName, post.format, post.bitrateKbps), output: outName, onProgress: progressPhase('Extracting audio…'), signal: ctl.signal });
    return { blob: new Blob([out as BlobPart], { type: MIME[post.format] }), extension: post.format, warning };
  }

  const wantMp4 = post.kind === 'remux-mp4' || (current.container === 'ts' && spec.hlsToMp4);
  if (wantMp4 && current.container !== 'mp4' && current.container !== 'm4a') {
    phase('Converting to MP4…');
    try {
      const inName = `in.${extOfContainer(current.container)}`;
      const out = await processor.run({
        inputs: [{ name: inName, data: await blobToBytes(current.blob) }],
        args: remuxArgs(inName, 'out.mp4'),
        output: 'out.mp4',
        onProgress: progressPhase('Converting to MP4…'),
        signal: ctl.signal,
      });
      current = { blob: new Blob([out as BlobPart], { type: 'video/mp4' }), container: 'mp4' };
    } catch (e) {
      if (ctl.signal.aborted) throw e;
      warning = [warning, `Saved as .ts because MP4 conversion failed (${isUserError(e) ? e.message : 'processing failed'}). VLC and most players open .ts files.`].filter(Boolean).join(' ');
    }
  }
  return { blob: current.blob, extension: extOfContainer(current.container), warning };
}

export function originsOf(spec: PipelineSpec): string[] {
  return uniq([spec.variant.url, spec.variant.audioUrl].filter((u): u is string => !!u).map(originPattern).filter((o): o is string => !!o));
}
