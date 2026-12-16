/**
 * Offscreen document: runs segmented downloads and FFmpeg processing for the service worker,
 * holds the resulting Blob URLs until Chrome has finished saving them.
 */
import { createRouter, type OffscreenEvent, type PipelineSpec, type Request } from '../shared/messaging';
import { errorFromUnknown, userError } from '../shared/errors';
import { mediaProcessor } from '../processing/media-processor';
import { runPipeline } from './segment-downloader';

interface Running {
  ctrl: AbortController;
  paused: boolean;
  resumeWaiters: (() => void)[];
}

const running = new Map<string, Running>();
const held = new Map<string, string>();

function emit(jobId: string, event: OffscreenEvent) {
  chrome.runtime.sendMessage({ type: 'OFFSCREEN_EVENT', jobId, event } satisfies Request).catch(() => undefined);
}

async function start(spec: PipelineSpec) {
  if (running.has(spec.jobId)) return;
  const r: Running = { ctrl: new AbortController(), paused: false, resumeWaiters: [] };
  running.set(spec.jobId, r);
  try {
    const result = await runPipeline(
      spec,
      {
        signal: r.ctrl.signal,
        emit: (ev) => emit(spec.jobId, ev),
        waitIfPaused: () => (r.paused ? new Promise<void>((res) => r.resumeWaiters.push(res)) : Promise.resolve()),
      },
      mediaProcessor,
    );
    const url = URL.createObjectURL(result.blob);
    held.set(spec.jobId, url);
    // Safety net: never hold a large blob forever if the worker forgets to release it.
    setTimeout(() => release(spec.jobId), 30 * 60 * 1000);
    emit(spec.jobId, { kind: 'result', blobUrl: url, size: result.blob.size, extension: result.extension, warning: result.warning });
  } catch (e) {
    const error = r.ctrl.signal.aborted ? userError('CANCELLED') : errorFromUnknown(e, 'DOWNLOAD_FAILED');
    emit(spec.jobId, { kind: 'error', error });
  } finally {
    running.delete(spec.jobId);
  }
}

function release(jobId: string) {
  const url = held.get(jobId);
  if (url) URL.revokeObjectURL(url);
  held.delete(jobId);
}

chrome.runtime.onMessage.addListener(
  createRouter(
    {
      OFFSCREEN_START: ({ spec }) => {
        void start(spec);
      },
      OFFSCREEN_CONTROL: ({ jobId, action }) => {
        const r = running.get(jobId);
        if (action === 'release') return release(jobId);
        if (!r) return;
        if (action === 'pause') r.paused = true;
        if (action === 'resume') {
          r.paused = false;
          r.resumeWaiters.splice(0).forEach((f) => f());
        }
        if (action === 'cancel') {
          r.paused = false;
          r.resumeWaiters.splice(0).forEach((f) => f());
          r.ctrl.abort();
        }
      },
      OFFSCREEN_STATUS: () => ({ activeJobs: [...running.keys()], heldBlobs: [...held.keys()] }),
    },
    (msg) => 'target' in msg && msg.target === 'offscreen',
  ),
);
