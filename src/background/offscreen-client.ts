/** Creates/closes the offscreen document used for segmented downloads and FFmpeg processing. */
import type { PipelineSpec } from '../shared/messaging';
import { sendMessage } from '../shared/messaging';

const OFFSCREEN_PATH = 'offscreen/offscreen.html';
let creating: Promise<void> | null = null;

export async function hasOffscreenDocument(): Promise<boolean> {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  if (chrome.runtime.getContexts) {
    const ctx = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT], documentUrls: [url] });
    return ctx.length > 0;
  }
  return false;
}

export async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: [chrome.offscreen.Reason.BLOBS, chrome.offscreen.Reason.WORKERS],
        justification: 'Assemble segmented (HLS/DASH) videos into a file and run local media processing (FFmpeg WebAssembly) in a worker.',
      })
      .catch((e: unknown) => {
        // "Only a single offscreen document may be created" – a race we can ignore.
        if (!String(e).includes('single offscreen')) throw e;
      })
      .finally(() => {
        creating = null;
      });
  }
  await creating;
}

export async function closeOffscreen(): Promise<void> {
  if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument().catch(() => undefined);
}

export async function startPipeline(spec: PipelineSpec): Promise<void> {
  await ensureOffscreen();
  await sendMessage({ type: 'OFFSCREEN_START', target: 'offscreen', spec });
}

export async function controlPipeline(jobId: string, action: 'pause' | 'resume' | 'cancel' | 'release'): Promise<void> {
  if (!(await hasOffscreenDocument())) return;
  await sendMessage({ type: 'OFFSCREEN_CONTROL', target: 'offscreen', jobId, action }).catch(() => undefined);
}

export async function pipelineStatus(): Promise<{ activeJobs: string[]; heldBlobs: string[] } | undefined> {
  if (!(await hasOffscreenDocument())) return undefined;
  return sendMessage({ type: 'OFFSCREEN_STATUS', target: 'offscreen' }).catch(() => undefined);
}
