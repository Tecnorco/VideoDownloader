import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadManager, outputExtension, type PipelineClient } from '../../src/background/download-manager';
import { pickPreferredVariant } from '../../src/shared/variants';
import { DEFAULT_SETTINGS } from '../../src/shared/constants';
import type { DetectedVideo, Settings, VideoVariant } from '../../src/shared/types';
import { advanceDownload, type ChromeMock } from './chrome-mock';

const chromeMock = () => (globalThis as unknown as { chrome: ChromeMock }).chrome;
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const variant = (over: Partial<VideoVariant> = {}): VideoVariant => ({ id: 'v1', label: '720p HD', height: 720, container: 'mp4', url: 'https://cdn.test/movie.mp4', hasVideo: true, hasAudio: true, ...over });
const video = (over: Partial<DetectedVideo> = {}): DetectedVideo => ({
  id: 'vid1', tabId: 1, kind: 'direct', url: 'https://cdn.test/movie.mp4', pageUrl: 'https://site.test/', title: 'My Movie', container: 'mp4',
  variants: [variant()], availability: 'ok', sources: ['dom'], detectedAt: 1, ...over,
});

const managers: DownloadManager[] = [];
// Debounced persists from earlier tests must not leak into the next test's fresh chrome mock.
afterEach(() => {
  for (const m of managers.splice(0)) (m as unknown as { persistSoon: { flush(): void } }).persistSoon.flush();
});

function makeManager(settings: Partial<Settings> = {}) {
  const pipeline: PipelineClient = {
    start: vi.fn(async () => undefined),
    control: vi.fn(async () => undefined),
    status: vi.fn(async () => ({ activeJobs: [], heldBlobs: [] })),
    closeIfIdle: vi.fn(async () => undefined),
  };
  const notify = vi.fn();
  const m = new DownloadManager({ getSettings: async () => ({ ...DEFAULT_SETTINGS, ...settings }), pipeline, notify });
  managers.push(m);
  // The service worker wires this listener; do the same here.
  chromeMock().downloads.onChanged.addListener((d) => void m.onChromeChanged(d));
  return { m, pipeline, notify };
}

describe('DownloadManager – direct downloads', () => {
  it('starts a chrome download with a safe filename', async () => {
    const { m } = makeManager({ downloadSubfolder: 'Videos' });
    const job = await m.enqueue(video({ title: 'My: Movie?' }), variant());
    await flush();
    expect(chromeMock().downloads.download).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://cdn.test/movie.mp4', filename: 'Videos/My Movie (720p).mp4', conflictAction: 'uniquify', saveAs: false }));
    expect(m.get(job.id)!.state).toBe('downloading');
  });

  it('reports progress, speed and completion', async () => {
    const { m, notify } = makeManager();
    let now = 1_000_000;
    (m as unknown as { deps: { now(): number } }).deps.now = () => now;
    const job = await m.enqueue(video(), variant());
    await flush();
    const id = m.get(job.id)!.chromeDownloadId!;
    advanceDownload(chromeMock(), id, { bytesReceived: 1_000_000, totalBytes: 10_000_000 });
    await m.tick();
    now += 1000;
    advanceDownload(chromeMock(), id, { bytesReceived: 3_000_000 });
    await m.tick();
    const j = m.get(job.id)!;
    expect(j.progress).toBeCloseTo(0.3);
    expect(j.speedBps).toBeCloseTo(2_000_000);
    expect(j.etaSeconds).toBeCloseTo(3.5);
    advanceDownload(chromeMock(), id, { state: 'complete', bytesReceived: 10_000_000, fileSize: 10_000_000 });
    await flush();
    expect(m.get(job.id)).toMatchObject({ state: 'completed', fileSize: 10_000_000, progress: 1 });
    expect(m.get(job.id)!.finalPath).toContain('My Movie (720p).mp4');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ state: 'completed' }));
  });

  it('pauses, resumes and cancels', async () => {
    const { m } = makeManager();
    const job = await m.enqueue(video(), variant());
    await flush();
    const id = m.get(job.id)!.chromeDownloadId!;
    await m.pause(job.id);
    expect(chromeMock().downloads.pause).toHaveBeenCalledWith(id);
    expect(m.get(job.id)!.state).toBe('paused');
    await m.resume(job.id);
    expect(m.get(job.id)!.state).toBe('downloading');
    await m.cancel(job.id);
    expect(chromeMock().downloads.cancel).toHaveBeenCalledWith(id);
    expect(m.get(job.id)!.state).toBe('cancelled');
  });

  it('maps failures to friendly messages and retries with a fresh URL', async () => {
    const { m, notify } = makeManager();
    const job = await m.enqueue(video(), variant());
    await flush();
    advanceDownload(chromeMock(), m.get(job.id)!.chromeDownloadId!, { state: 'interrupted', error: 'SERVER_FORBIDDEN' });
    await flush();
    expect(m.get(job.id)).toMatchObject({ state: 'failed', error: { code: 'EXPIRED' } });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ state: 'failed' }));
    (m as unknown as { deps: { findVideo: unknown } }).deps.findVideo = async () => video({ variants: [variant({ url: 'https://cdn.test/movie.mp4?fresh=1' })] });
    await m.retry(job.id);
    await flush();
    expect(m.get(job.id)).toMatchObject({ state: 'downloading', attempts: 2 });
    expect(chromeMock().downloads.download).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'https://cdn.test/movie.mp4?fresh=1' }));
  });

  it('reports disk-full errors', async () => {
    const { m } = makeManager();
    const job = await m.enqueue(video(), variant());
    await flush();
    advanceDownload(chromeMock(), m.get(job.id)!.chromeDownloadId!, { state: 'interrupted', error: 'FILE_NO_SPACE' });
    await flush();
    expect(m.get(job.id)!.error).toMatchObject({ code: 'NO_SPACE', message: expect.stringMatching(/disk space/) });
  });

  it('respects the concurrency limit and starts queued jobs when slots free up', async () => {
    const { m } = makeManager({ maxConcurrent: 2 });
    const jobs = [];
    for (let i = 0; i < 3; i++) jobs.push(await m.enqueue(video({ id: `v${i}` }), variant({ url: `https://cdn.test/${i}.mp4` })));
    await flush();
    expect(jobs.map((j) => m.get(j.id)!.state)).toEqual(['downloading', 'downloading', 'queued']);
    advanceDownload(chromeMock(), m.get(jobs[0]!.id)!.chromeDownloadId!, { state: 'complete' });
    await flush();
    expect(m.get(jobs[2]!.id)!.state).toBe('downloading');
  });

  it('refuses non-downloadable or invalid items', async () => {
    const { m } = makeManager();
    await expect(m.enqueue(video({ availability: 'drm' }), variant())).rejects.toMatchObject({ code: 'DRM' });
    await expect(m.enqueue(video(), variant({ url: 'file:///etc/passwd' }))).rejects.toMatchObject({ code: 'INVALID_URL' });
  });

  it('falls back to a plain filename if Chrome rejects the generated one', async () => {
    const c = chromeMock();
    c.downloads.download.mockImplementationOnce(async () => { throw new Error('Invalid filename'); });
    const { m } = makeManager();
    const job = await m.enqueue(video(), variant());
    await flush();
    expect(m.get(job.id)!.state).toBe('downloading');
    expect(c.downloads.download).toHaveBeenLastCalledWith(expect.objectContaining({ filename: expect.stringMatching(/^video-\d+\.mp4$/) }));
  });
});

describe('DownloadManager – pipeline (HLS/DASH/processing)', () => {
  it('runs segmented downloads in the offscreen pipeline and saves the result', async () => {
    const { m, pipeline } = makeManager();
    const hlsVariant = variant({ container: 'ts', url: 'https://cdn.test/720.m3u8', sizeEstimated: true });
    const job = await m.enqueue(video({ kind: 'hls', url: 'https://cdn.test/master.m3u8', variants: [hlsVariant] }), hlsVariant);
    await flush();
    expect(pipeline.start).toHaveBeenCalledWith(expect.objectContaining({ jobId: job.id, sourceKind: 'hls', hlsToMp4: true, hostAccess: false }));
    await m.onPipelineEvent(job.id, { kind: 'progress', bytesReceived: 500, progress: 0.5, phase: 'Segment 5/10' });
    expect(m.get(job.id)).toMatchObject({ state: 'downloading', progress: 0.5 });
    await m.onPipelineEvent(job.id, { kind: 'phase', phase: 'Converting to MP4…', progress: 0.2 });
    expect(m.get(job.id)!.state).toBe('processing');
    await m.onPipelineEvent(job.id, { kind: 'result', blobUrl: 'blob:chrome-extension://x/1', size: 1000, extension: 'mp4' });
    expect(chromeMock().downloads.download).toHaveBeenCalledWith(expect.objectContaining({ url: 'blob:chrome-extension://x/1', filename: 'My Movie (720p).mp4' }));
    advanceDownload(chromeMock(), m.get(job.id)!.chromeDownloadId!, { state: 'complete', fileSize: 1000 });
    await flush();
    expect(m.get(job.id)!.state).toBe('completed');
    expect(pipeline.control).toHaveBeenCalledWith(job.id, 'release');
  });

  it('surfaces permission errors with origins to grant', async () => {
    const { m } = makeManager();
    const v = variant({ url: 'https://cdn.test/720.m3u8' });
    const job = await m.enqueue(video({ kind: 'hls', variants: [v] }), v);
    await flush();
    await m.onPipelineEvent(job.id, { kind: 'error', error: { code: 'NEEDS_HOST_PERMISSION', message: 'Grant access', origins: ['https://cdn.test/*'] } });
    expect(m.get(job.id)).toMatchObject({ state: 'failed', error: { origins: ['https://cdn.test/*'] } });
  });

  it('routes direct files with post-processing through the pipeline', async () => {
    const { m, pipeline } = makeManager();
    const job = await m.enqueue(video(), variant(), { kind: 'extract-audio', format: 'mp3', bitrateKbps: 192 });
    await flush();
    expect(job.mode).toBe('pipeline');
    expect(job.filename).toBe('My Movie.mp3');
    expect(pipeline.start).toHaveBeenCalled();
  });
});

describe('DownloadManager – service worker lifecycle', () => {
  it('restores the queue after a restart and reconciles with Chrome', async () => {
    const first = makeManager();
    const job = await first.m.enqueue(video(), variant());
    await flush();
    const chromeId = first.m.get(job.id)!.chromeDownloadId!;
    const pv = variant({ url: 'https://cdn.test/a.m3u8' });
    const lost = await first.m.enqueue(video({ id: 'hls', kind: 'hls', variants: [pv] }), pv);
    await flush();
    await new Promise((r) => setTimeout(r, 450)); // debounced persist

    // "Restart": new manager instance, the Chrome download finished meanwhile, offscreen is gone.
    advanceDownload(chromeMock(), chromeId, { state: 'complete', fileSize: 42 });
    const second = makeManager();
    (second.pipeline.status as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await second.m.init();
    expect(second.m.get(job.id)).toMatchObject({ state: 'completed', fileSize: 42 });
    expect(second.m.get(lost.id)).toMatchObject({ state: 'failed', error: { code: 'INTERRUPTED' } });
  });
});

describe('variant selection and output naming', () => {
  const vs = [
    variant({ id: 'a', height: 1080, container: 'mp4' }), variant({ id: 'b', height: 720, container: 'webm' }),
    variant({ id: 'c', height: 480, container: 'mp4' }), variant({ id: 'd', height: undefined, hasVideo: false, container: 'm4a' }),
  ];
  it('honours preferred resolution and format', () => {
    expect(pickPreferredVariant(vs, { preferredFormat: 'any', preferredResolution: 'highest' })!.id).toBe('a');
    expect(pickPreferredVariant(vs, { preferredFormat: 'any', preferredResolution: 720 })!.id).toBe('b');
    expect(pickPreferredVariant(vs, { preferredFormat: 'mp4', preferredResolution: 720 })!.id).toBe('c');
    expect(pickPreferredVariant(vs, { preferredFormat: 'any', preferredResolution: 360 })!.id).toBe('c');
    expect(pickPreferredVariant(vs, { preferredFormat: 'any', preferredResolution: 'lowest' })!.id).toBe('c');
  });
  it('derives output extensions', () => {
    expect(outputExtension('hls', variant({ container: 'ts' }), { kind: 'none' }, { hlsToMp4: true })).toBe('mp4');
    expect(outputExtension('hls', variant({ container: 'ts' }), { kind: 'none' }, { hlsToMp4: false })).toBe('ts');
    expect(outputExtension('direct', variant({ container: 'webm' }), { kind: 'extract-audio', format: 'opus', bitrateKbps: 96 }, { hlsToMp4: true })).toBe('opus');
  });
});
