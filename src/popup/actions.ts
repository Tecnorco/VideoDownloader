/** Popup actions – thin wrappers around typed messages and Chrome APIs that need a user gesture. */
import { sendMessage } from '../shared/messaging';
import type { DownloadJob, PostProcess } from '../shared/types';

export const startDownload = (tabId: number, videoId: string, variantId?: string, postProcess?: PostProcess) =>
  sendMessage({ type: 'START_DOWNLOAD', tabId, videoId, variantId, postProcess });

export const pauseJob = (jobId: string) => sendMessage({ type: 'PAUSE', jobId });
export const resumeJob = (jobId: string) => sendMessage({ type: 'RESUME', jobId });
export const cancelJob = (jobId: string) => sendMessage({ type: 'CANCEL', jobId });
export const retryJob = (jobId: string) => sendMessage({ type: 'RETRY', jobId });
export const removeJob = (jobId: string) => sendMessage({ type: 'REMOVE_JOB', jobId });
export const clearFinished = () => sendMessage({ type: 'CLEAR_FINISHED' });
export const clearVideos = (tabId: number) => sendMessage({ type: 'CLEAR_VIDEOS', tabId });

/** chrome.downloads.open requires a user gesture, so it is called directly from the click. */
export function openFile(job: DownloadJob): void {
  if (job.chromeDownloadId !== undefined) chrome.downloads.open(job.chromeDownloadId);
}
export function showInFolder(job: DownloadJob): void {
  if (job.chromeDownloadId !== undefined) chrome.downloads.show(job.chromeDownloadId);
  else chrome.downloads.showDefaultFolder();
}

/** permissions.request must be called synchronously inside the click handler. */
export async function requestOrigins(origins: string[]): Promise<boolean> {
  const granted = await chrome.permissions.request({ origins });
  if (granted) await sendMessage({ type: 'HOST_ACCESS_CHANGED' }).catch(() => undefined);
  return granted;
}

export function openOptions(hash = ''): void {
  if (hash) void chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html${hash}`) });
  else void chrome.runtime.openOptionsPage();
}

export function openExtensionPage(path: string): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(path) });
}
