/**
 * Download manager: a persisted queue with a concurrency limit.
 *
 * - `direct` jobs are handed to chrome.downloads (Chrome handles disk, resume, Save-As).
 * - `pipeline` jobs (HLS/DASH or post-processing) run in the offscreen document, which hands
 *   back a blob: URL that is then saved through chrome.downloads.
 *
 * All state is written to chrome.storage.local so the queue survives service-worker restarts;
 * `init()` reconciles stored jobs with Chrome's download list and the offscreen document.
 */
import { STORAGE_KEYS } from '../shared/constants';
import { fromInterruptReason, userError } from '../shared/errors';
import { buildFilename } from '../shared/filename';
import type { OffscreenEvent, PipelineSpec } from '../shared/messaging';
import type { DetectedVideo, DownloadJob, JobState, PostProcess, Settings, UserError, VideoVariant } from '../shared/types';
import { isHttpUrl } from '../shared/url-classifier';
import { debounce, originPattern, randomId, uniq } from '../shared/utilities';

export interface PipelineClient {
  start(spec: PipelineSpec): Promise<void>;
  control(jobId: string, action: 'pause' | 'resume' | 'cancel' | 'release'): Promise<void>;
  status(): Promise<{ activeJobs: string[]; heldBlobs: string[] } | undefined>;
  closeIfIdle(): Promise<void>;
}

export interface DownloadManagerDeps {
  getSettings(): Promise<Settings>;
  pipeline: PipelineClient;
  /** Look up the current detection for a retry with a fresh URL. */
  findVideo?(tabId: number, videoId: string): Promise<DetectedVideo | undefined>;
  notify?(job: DownloadJob): void;
  now?(): number;
}

const ACTIVE: JobState[] = ['starting', 'downloading', 'paused', 'processing', 'saving'];
const FINISHED: JobState[] = ['completed', 'failed', 'cancelled'];
const MAX_HISTORY = 100;

export const isActive = (j: DownloadJob) => ACTIVE.includes(j.state);
export const isFinished = (j: DownloadJob) => FINISHED.includes(j.state);

/** Extension of the file the job will produce. */
export function outputExtension(sourceKind: DownloadJob['sourceKind'], variant: VideoVariant, post: PostProcess, settings: Pick<Settings, 'hlsToMp4'>): string {
  if (post.kind === 'extract-audio') return post.format;
  if (post.kind === 'remux-mp4') return 'mp4';
  if (sourceKind === 'hls' && variant.container === 'ts') return settings.hlsToMp4 ? 'mp4' : 'ts';
  return variant.container || 'mp4';
}

export function needsPipeline(sourceKind: DownloadJob['sourceKind'], post: PostProcess): boolean {
  return sourceKind !== 'direct' || post.kind !== 'none';
}

export { pickPreferredVariant } from '../shared/variants';

export class DownloadManager {
  private jobs = new Map<string, DownloadJob>();
  private ready: Promise<void> | null = null;
  private readonly listeners = new Set<(jobs: DownloadJob[]) => void>();
  private readonly samples = new Map<string, { t: number; bytes: number; speed?: number }>();
  private pumping = false;
  private readonly persistSoon = debounce(() => void this.persist(), 400);

  constructor(private readonly deps: DownloadManagerDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  init(): Promise<void> {
    this.ready ??= this.load();
    return this.ready;
  }

  private async load(): Promise<void> {
    const data = await chrome.storage.local.get(STORAGE_KEYS.jobs);
    const stored = (data[STORAGE_KEYS.jobs] as DownloadJob[] | undefined) ?? [];
    for (const j of stored) if (j && typeof j.id === 'string') this.jobs.set(j.id, j);
    await this.reconcile();
  }

  /** After a service-worker or browser restart, line stored jobs up with reality. */
  private async reconcile(): Promise<void> {
    const status = [...this.jobs.values()].some((j) => j.mode === 'pipeline' && isActive(j) && j.chromeDownloadId === undefined)
      ? await this.deps.pipeline.status().catch(() => undefined)
      : undefined;
    for (const job of this.jobs.values()) {
      if (!isActive(job)) continue;
      if (job.chromeDownloadId !== undefined) {
        const [item] = await chrome.downloads.search({ id: job.chromeDownloadId }).catch(() => []);
        if (!item) this.fail(job, userError('INTERRUPTED'), false);
        else this.applyItem(job, item);
      } else if (job.mode === 'pipeline') {
        if (!status?.activeJobs.includes(job.id)) this.fail(job, userError('INTERRUPTED'), false);
      } else {
        // Was "starting" when the worker died – start again.
        job.state = 'queued';
      }
    }
    await this.persist();
    void this.pump();
  }

  onChange(cb: (jobs: DownloadJob[]) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  list(): DownloadJob[] {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(jobId: string): DownloadJob | undefined {
    return this.jobs.get(jobId);
  }

  hasActiveWork(): boolean {
    return [...this.jobs.values()].some((j) => isActive(j) || j.state === 'queued');
  }

  private emit(immediatePersist = false): void {
    const jobs = this.list();
    for (const l of this.listeners) l(jobs);
    if (immediatePersist) void this.persist();
    else this.persistSoon();
  }

  private async persist(): Promise<void> {
    // Keep active + queued jobs and the most recent history.
    const all = this.list();
    const keep = [...all.filter((j) => !isFinished(j)), ...all.filter(isFinished).slice(0, MAX_HISTORY)];
    if (keep.length !== all.length) {
      const ids = new Set(keep.map((j) => j.id));
      for (const id of this.jobs.keys()) if (!ids.has(id)) this.jobs.delete(id);
    }
    await chrome.storage.local.set({ [STORAGE_KEYS.jobs]: keep });
  }

  async enqueue(video: DetectedVideo, variant: VideoVariant, postProcess: PostProcess = { kind: 'none' }): Promise<DownloadJob> {
    await this.init();
    if (video.availability !== 'ok') throw userError(video.availability === 'drm' ? 'DRM' : 'UNSUPPORTED_STREAM', video.reason);
    if (!isHttpUrl(variant.url) || (variant.audioUrl && !isHttpUrl(variant.audioUrl))) throw userError('INVALID_URL');
    const settings = await this.deps.getSettings();
    const job: DownloadJob = {
      id: randomId(),
      videoId: video.id,
      tabId: video.tabId,
      pageUrl: video.pageUrl,
      title: video.title,
      filename: '',
      sourceKind: video.kind,
      mode: needsPipeline(video.kind, postProcess) ? 'pipeline' : 'direct',
      variant,
      postProcess,
      state: 'queued',
      bytesReceived: 0,
      totalBytes: variant.sizeEstimated ? undefined : variant.sizeBytes,
      attempts: 1,
      createdAt: this.now(),
    };
    job.filename = this.filenameFor(job, settings);
    this.jobs.set(job.id, job);
    this.emit(true);
    void this.pump();
    return job;
  }

  private filenameFor(job: DownloadJob, settings: Settings, ext?: string): string {
    const extension = ext ?? outputExtension(job.sourceKind, job.variant, job.postProcess, settings);
    // Only tag real resolutions ("720p"), not generic labels like "MP4" or "Original".
    const quality = job.postProcess.kind === 'extract-audio' || !job.variant.height ? undefined : job.variant.label;
    return buildFilename({ title: job.title, qualityLabel: quality, extension, subfolder: settings.downloadSubfolder });
  }

  /** Start queued jobs while there are free slots. */
  async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      const settings = await this.deps.getSettings();
      for (;;) {
        const active = [...this.jobs.values()].filter(isActive).length;
        if (active >= settings.maxConcurrent) break;
        const next = [...this.jobs.values()].filter((j) => j.state === 'queued').sort((a, b) => a.createdAt - b.createdAt)[0];
        if (!next) break;
        await this.start(next, settings);
      }
      if (![...this.jobs.values()].some((j) => j.mode === 'pipeline' && (isActive(j) || j.state === 'queued'))) {
        await this.deps.pipeline.closeIfIdle().catch(() => undefined);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async start(job: DownloadJob, settings: Settings): Promise<void> {
    job.state = 'starting';
    job.startedAt = this.now();
    job.error = undefined;
    job.warning = undefined;
    job.bytesReceived = 0;
    job.progress = undefined;
    job.speedBps = undefined;
    job.etaSeconds = undefined;
    job.phase = undefined;
    this.samples.delete(job.id);
    this.emit(true);

    if (job.mode === 'direct') {
      try {
        job.chromeDownloadId = await this.chromeDownload(job.variant.url, job.filename, settings);
        job.state = 'downloading';
      } catch (e) {
        this.fail(job, e instanceof Error ? mapDownloadApiError(e.message) : userError('DOWNLOAD_FAILED'));
      }
      this.emit(true);
      return;
    }

    const origins = uniq([job.variant.url, job.variant.audioUrl].filter((u): u is string => !!u).map(originPattern).filter((o): o is string => !!o));
    job.hostAccess = origins.length ? await chrome.permissions.contains({ origins }).catch(() => false) : false;
    job.state = 'downloading';
    job.phase = 'Preparing…';
    this.emit(true);
    try {
      await this.deps.pipeline.start({
        jobId: job.id,
        sourceKind: job.sourceKind,
        variant: job.variant,
        postProcess: job.postProcess,
        outputName: job.filename,
        hostAccess: job.hostAccess,
        segmentConcurrency: settings.segmentConcurrency,
        hlsToMp4: settings.hlsToMp4,
      });
    } catch (e) {
      this.fail(job, (e as UserError)?.code ? (e as UserError) : userError('DOWNLOAD_FAILED', 'Could not start the stream downloader.'));
    }
  }

  private async chromeDownload(url: string, filename: string, settings: Settings): Promise<number> {
    const opts: chrome.downloads.DownloadOptions = {
      url,
      filename,
      conflictAction: settings.conflictAction,
      saveAs: settings.askWhereToSave,
    };
    try {
      return await chrome.downloads.download(opts);
    } catch (e) {
      // Some filesystems reject a generated name – fall back to a plain one rather than failing.
      if (/filename/i.test(String((e as Error)?.message))) {
        const ext = filename.split('.').pop() ?? 'mp4';
        return chrome.downloads.download({ ...opts, filename: `video-${Date.now()}.${ext}` });
      }
      throw e;
    }
  }

  private fail(job: DownloadJob, error: UserError, emit = true): void {
    job.state = error.code === 'CANCELLED' ? 'cancelled' : 'failed';
    job.error = error.code === 'CANCELLED' ? undefined : error;
    job.speedBps = undefined;
    job.etaSeconds = undefined;
    job.completedAt = this.now();
    job.phase = undefined;
    if (job.state === 'failed') this.deps.notify?.(job);
    if (emit) {
      this.emit(true);
      void this.pump();
    }
  }

  private complete(job: DownloadJob, item?: chrome.downloads.DownloadItem): void {
    job.state = 'completed';
    job.progress = 1;
    job.completedAt = this.now();
    job.speedBps = undefined;
    job.etaSeconds = 0;
    job.phase = undefined;
    if (item) {
      job.finalPath = item.filename || job.finalPath;
      job.fileSize = item.fileSize > 0 ? item.fileSize : item.bytesReceived || job.fileSize;
      job.bytesReceived = job.fileSize ?? job.bytesReceived;
      job.totalBytes = job.fileSize ?? job.totalBytes;
    }
    if (job.mode === 'pipeline') void this.deps.pipeline.control(job.id, 'release');
    this.deps.notify?.(job);
    this.emit(true);
    void this.pump();
  }

  private findByChromeId(id: number): DownloadJob | undefined {
    return [...this.jobs.values()].find((j) => j.chromeDownloadId === id);
  }

  /** Update a job from a chrome.downloads item snapshot. */
  private applyItem(job: DownloadJob, item: chrome.downloads.DownloadItem): void {
    job.finalPath = item.filename || job.finalPath;
    job.canResume = item.canResume;
    if (item.state === 'complete') return this.complete(job, item);
    if (item.state === 'interrupted') {
      if (job.mode === 'pipeline') void this.deps.pipeline.control(job.id, 'release');
      return this.fail(job, fromInterruptReason(item.error), false);
    }
    if (job.mode === 'pipeline') {
      job.state = 'saving';
      return;
    }
    job.state = item.paused ? 'paused' : 'downloading';
    job.bytesReceived = item.bytesReceived;
    if (item.totalBytes > 0) job.totalBytes = item.totalBytes;
    this.updateSpeed(job, item.estimatedEndTime);
  }

  private updateSpeed(job: DownloadJob, estimatedEndTime?: string): void {
    const t = this.now();
    if (job.totalBytes) job.progress = Math.min(1, job.bytesReceived / job.totalBytes);
    if (job.state === 'paused') {
      job.speedBps = undefined;
      job.etaSeconds = undefined;
      this.samples.delete(job.id);
      return;
    }
    const prev = this.samples.get(job.id);
    if (prev && t - prev.t >= 500) {
      const inst = ((job.bytesReceived - prev.bytes) * 1000) / (t - prev.t);
      // Exponential smoothing keeps the readout steady.
      const speed = prev.speed !== undefined ? prev.speed * 0.6 + inst * 0.4 : inst;
      this.samples.set(job.id, { t, bytes: job.bytesReceived, speed });
      job.speedBps = speed > 0 ? speed : undefined;
    } else if (!prev) {
      this.samples.set(job.id, { t, bytes: job.bytesReceived });
    }
    if (estimatedEndTime) {
      const eta = (Date.parse(estimatedEndTime) - Date.now()) / 1000;
      job.etaSeconds = eta > 0 ? eta : undefined;
    } else if (job.speedBps && job.totalBytes) {
      job.etaSeconds = (job.totalBytes - job.bytesReceived) / job.speedBps;
    }
  }

  /** chrome.downloads.onChanged */
  async onChromeChanged(delta: chrome.downloads.DownloadDelta): Promise<void> {
    await this.init();
    const job = this.findByChromeId(delta.id);
    if (!job || isFinished(job)) return;
    const [item] = await chrome.downloads.search({ id: delta.id }).catch(() => []);
    if (!item) return;
    const wasActive = isActive(job);
    this.applyItem(job, item);
    if (wasActive && isFinished(job) && job.state !== 'completed') {
      this.emit(true);
      void this.pump();
      return;
    }
    this.emit(!!delta.state || !!delta.paused);
  }

  /** Poll progress of running chrome downloads (onChanged doesn't report bytes). */
  async tick(): Promise<void> {
    await this.init();
    const running = [...this.jobs.values()].filter((j) => j.mode === 'direct' && j.chromeDownloadId !== undefined && (j.state === 'downloading' || j.state === 'paused'));
    if (!running.length) return;
    const items = await chrome.downloads.search({ state: 'in_progress' }).catch(() => []);
    for (const job of running) {
      const item = items.find((i) => i.id === job.chromeDownloadId);
      if (item) this.applyItem(job, item);
    }
    this.emit();
  }

  /** Events from the offscreen pipeline. */
  async onPipelineEvent(jobId: string, ev: OffscreenEvent): Promise<void> {
    await this.init();
    const job = this.jobs.get(jobId);
    if (!job || isFinished(job)) {
      if (ev.kind === 'result') void this.deps.pipeline.control(jobId, 'release');
      return;
    }
    switch (ev.kind) {
      case 'progress': {
        if (job.state !== 'paused') job.state = 'downloading';
        job.bytesReceived = ev.bytesReceived;
        if (ev.totalBytes) job.totalBytes = ev.totalBytes;
        if (ev.phase) job.phase = ev.phase;
        this.updateSpeed(job);
        if (ev.progress !== undefined) job.progress = ev.progress;
        if (ev.progress && job.speedBps && !job.totalBytes) {
          const elapsed = (this.now() - (job.startedAt ?? this.now())) / 1000;
          job.etaSeconds = elapsed > 2 ? (elapsed / ev.progress) * (1 - ev.progress) : undefined;
        }
        this.emit();
        break;
      }
      case 'phase':
        job.state = 'processing';
        job.phase = ev.phase;
        job.progress = ev.progress;
        job.speedBps = undefined;
        job.etaSeconds = undefined;
        this.emit();
        break;
      case 'result': {
        const settings = await this.deps.getSettings();
        job.state = 'saving';
        job.phase = 'Saving file…';
        job.warning = ev.warning;
        job.fileSize = ev.size;
        job.totalBytes = ev.size;
        job.bytesReceived = ev.size;
        job.filename = this.filenameFor(job, settings, ev.extension);
        this.emit(true);
        try {
          job.chromeDownloadId = await this.chromeDownload(ev.blobUrl, job.filename, settings);
          this.emit(true);
        } catch (e) {
          void this.deps.pipeline.control(job.id, 'release');
          this.fail(job, e instanceof Error ? mapDownloadApiError(e.message) : userError('DOWNLOAD_FAILED'));
        }
        break;
      }
      case 'error':
        this.fail(job, ev.error);
        break;
    }
  }

  async pause(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.state !== 'downloading') return;
    if (job.mode === 'direct' && job.chromeDownloadId !== undefined) await chrome.downloads.pause(job.chromeDownloadId);
    else if (job.mode === 'pipeline') await this.deps.pipeline.control(jobId, 'pause');
    job.state = 'paused';
    job.speedBps = undefined;
    job.etaSeconds = undefined;
    this.emit(true);
  }

  async resume(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || job.state !== 'paused') return;
    if (job.mode === 'direct' && job.chromeDownloadId !== undefined) {
      try {
        await chrome.downloads.resume(job.chromeDownloadId);
      } catch {
        // Server doesn't support resuming – restart from scratch.
        await chrome.downloads.cancel(job.chromeDownloadId).catch(() => undefined);
        job.chromeDownloadId = undefined;
        job.state = 'queued';
        this.emit(true);
        return this.pump();
      }
    } else if (job.mode === 'pipeline') await this.deps.pipeline.control(jobId, 'resume');
    job.state = 'downloading';
    this.samples.delete(jobId);
    this.emit(true);
  }

  async cancel(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job || isFinished(job)) return;
    if (job.chromeDownloadId !== undefined) await chrome.downloads.cancel(job.chromeDownloadId).catch(() => undefined);
    if (job.mode === 'pipeline') await this.deps.pipeline.control(jobId, 'cancel');
    this.fail(job, userError('CANCELLED'));
  }

  async retry(jobId: string): Promise<DownloadJob | undefined> {
    const job = this.jobs.get(jobId);
    if (!job || !isFinished(job) || job.state === 'completed') return job;
    // If the page re-detected the same video, use the fresh URL (signed links expire).
    const fresh = await this.deps.findVideo?.(job.tabId, job.videoId).catch(() => undefined);
    const freshVariant = fresh?.variants.find((v) => v.id === job.variant.id) ?? fresh?.variants.find((v) => v.label === job.variant.label);
    if (freshVariant) job.variant = freshVariant;
    if (job.chromeDownloadId !== undefined) await chrome.downloads.erase({ id: job.chromeDownloadId }).catch(() => undefined);
    job.chromeDownloadId = undefined;
    job.state = 'queued';
    job.error = undefined;
    job.attempts += 1;
    job.completedAt = undefined;
    job.createdAt = this.now();
    this.emit(true);
    void this.pump();
    return job;
  }

  async remove(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId);
    if (!job) return;
    if (!isFinished(job)) await this.cancel(jobId);
    this.jobs.delete(jobId);
    this.emit(true);
  }

  async clearFinished(): Promise<void> {
    for (const j of [...this.jobs.values()]) if (isFinished(j)) this.jobs.delete(j.id);
    this.emit(true);
  }

  /** Re-check whether completed files still exist (moved/deleted by the user). */
  async refreshCompleted(): Promise<void> {
    const done = [...this.jobs.values()].filter((j) => j.state === 'completed' && j.chromeDownloadId !== undefined);
    if (!done.length) return;
    let changed = false;
    for (const j of done) {
      const [item] = await chrome.downloads.search({ id: j.chromeDownloadId }).catch(() => []);
      const exists = item ? item.exists !== false : false;
      if (!exists && !j.warning?.startsWith('File was moved')) {
        j.warning = 'File was moved or deleted.';
        changed = true;
      }
    }
    if (changed) this.emit();
  }
}

export function mapDownloadApiError(message: string): UserError {
  if (/invalid url/i.test(message)) return userError('INVALID_URL');
  if (/filename/i.test(message)) return userError('PERMISSION_DENIED', 'Chrome rejected the file name or location. Check the download folder setting.');
  if (/user gesture|not allowed|denied/i.test(message)) return userError('PERMISSION_DENIED');
  return userError('DOWNLOAD_FAILED', `The download could not start (${message}).`);
}
