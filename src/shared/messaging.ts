/**
 * Strongly typed message contracts between popup, options, content scripts,
 * the service worker and the offscreen document.
 *
 * - `Request` is a discriminated union; `ResponseMap[type]` is the reply payload.
 * - Replies are always wrapped in `Result` so errors cross contexts as data, not exceptions.
 */
import { FramedropError, errorFromUnknown, userError } from './errors';
import type {
  DownloadJob, PostProcess, RawCandidate, Settings, TabDetectionState, UserError, VideoVariant, MediaKind,
} from './types';

export interface HostAccess {
  /** Automatic detection enabled on this page's site (host permission granted). */
  site: boolean;
  /** Host permission for all http(s) sites. */
  all: boolean;
  /** Origin pattern for the active page, if it is http(s). */
  sitePattern?: string;
}

export interface PopupData {
  tab: TabDetectionState;
  jobs: DownloadJob[];
  settings: Settings;
  hostAccess: HostAccess;
  processingAvailable: boolean;
}

/** Job spec sent to the offscreen document. */
export interface PipelineSpec {
  jobId: string;
  sourceKind: MediaKind;
  variant: VideoVariant;
  postProcess: PostProcess;
  outputName: string;
  hostAccess: boolean;
  segmentConcurrency: number;
  hlsToMp4: boolean;
}

export type OffscreenEvent =
  | { kind: 'progress'; bytesReceived: number; totalBytes?: number; progress?: number; phase?: string }
  | { kind: 'phase'; phase: string; progress?: number }
  | { kind: 'result'; blobUrl: string; size: number; extension: string; warning?: string }
  | { kind: 'error'; error: UserError };

export type Request =
  // popup / options → service worker
  | { type: 'POPUP_OPEN'; tabId: number }
  | { type: 'REFRESH'; tabId: number; force?: boolean }
  | { type: 'CLEAR_VIDEOS'; tabId: number }
  | { type: 'GET_JOBS' }
  | { type: 'START_DOWNLOAD'; tabId: number; videoId: string; variantId?: string; postProcess?: PostProcess }
  | { type: 'PAUSE'; jobId: string }
  | { type: 'RESUME'; jobId: string }
  | { type: 'CANCEL'; jobId: string }
  | { type: 'RETRY'; jobId: string }
  | { type: 'REMOVE_JOB'; jobId: string }
  | { type: 'CLEAR_FINISHED' }
  | { type: 'OPEN_FILE'; jobId: string }
  | { type: 'SHOW_FILE'; jobId: string }
  | { type: 'HOST_ACCESS_CHANGED' }
  // content script → service worker
  | { type: 'CONTENT_REPORT'; candidates: RawCandidate[]; pageUrl: string; pageTitle: string; docId: string; isTop: boolean }
  | { type: 'CONTENT_HELLO'; pageUrl: string; docId: string; isTop: boolean }
  // offscreen → service worker
  | { type: 'OFFSCREEN_EVENT'; jobId: string; event: OffscreenEvent }
  // service worker → offscreen
  | { type: 'OFFSCREEN_START'; target: 'offscreen'; spec: PipelineSpec }
  | { type: 'OFFSCREEN_CONTROL'; target: 'offscreen'; jobId: string; action: 'pause' | 'resume' | 'cancel' | 'release' }
  | { type: 'OFFSCREEN_STATUS'; target: 'offscreen' }
  // service worker → content script (chrome.tabs.sendMessage)
  | { type: 'RESCAN'; force?: boolean }
  | { type: 'FETCH_TEXT'; url: string };

export type RequestType = Request['type'];
export type RequestOf<K extends RequestType> = Extract<Request, { type: K }>;

export interface ResponseMap {
  POPUP_OPEN: PopupData;
  REFRESH: TabDetectionState;
  CLEAR_VIDEOS: TabDetectionState;
  GET_JOBS: DownloadJob[];
  START_DOWNLOAD: { jobId: string };
  PAUSE: void;
  RESUME: void;
  CANCEL: void;
  RETRY: { jobId: string };
  REMOVE_JOB: void;
  CLEAR_FINISHED: void;
  OPEN_FILE: void;
  SHOW_FILE: void;
  HOST_ACCESS_CHANGED: void;
  CONTENT_REPORT: void;
  CONTENT_HELLO: { scan: boolean };
  OFFSCREEN_EVENT: void;
  OFFSCREEN_START: void;
  OFFSCREEN_CONTROL: void;
  OFFSCREEN_STATUS: { activeJobs: string[]; heldBlobs: string[] };
  RESCAN: { count: number };
  FETCH_TEXT: { text: string; finalUrl: string };
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: UserError };

/** Messages pushed over the long-lived "popup" port. */
export type PortMessage =
  | { type: 'STATE'; tab?: TabDetectionState; jobs: DownloadJob[] }
  | { type: 'SUBSCRIBE'; tabId: number };

function unwrap<T>(res: Result<T> | undefined): T {
  if (!res) throw new FramedropError(userError('UNKNOWN', 'No response from the extension background. Try again.'));
  if (!res.ok) throw new FramedropError(res.error);
  return res.data;
}

/** Send to the service worker (or offscreen document) and get the typed reply. */
export async function sendMessage<K extends RequestType>(msg: RequestOf<K>): Promise<ResponseMap[K]> {
  const res = (await chrome.runtime.sendMessage(msg)) as Result<ResponseMap[K]> | undefined;
  return unwrap(res);
}

/** Send to a content script in a tab. */
export async function sendTabMessage<K extends RequestType>(tabId: number, msg: RequestOf<K>, frameId?: number): Promise<ResponseMap[K]> {
  const res = (await chrome.tabs.sendMessage(tabId, msg, frameId === undefined ? {} : { frameId })) as Result<ResponseMap[K]> | undefined;
  return unwrap(res);
}

export type Handler<K extends RequestType> = (msg: RequestOf<K>, sender: chrome.runtime.MessageSender) => Promise<ResponseMap[K]> | ResponseMap[K];
export type Handlers = { [K in RequestType]?: Handler<K> };

/**
 * Build a chrome.runtime.onMessage listener from a handler table.
 * Unknown message types are ignored (returns false) so several contexts can coexist.
 * `accept` lets a context ignore messages addressed to someone else.
 */
export function createRouter(handlers: Handlers, accept: (msg: Request) => boolean = () => true) {
  return (msg: Request, sender: chrome.runtime.MessageSender, sendResponse: (r: Result<unknown>) => void): boolean => {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string' || !accept(msg)) return false;
    const handler = handlers[msg.type] as Handler<RequestType> | undefined;
    if (!handler) return false;
    Promise.resolve()
      .then(() => handler(msg as never, sender))
      .then((data) => sendResponse({ ok: true, data }))
      .catch((e: unknown) => {
        console.warn(`[Framedrop] ${msg.type} failed`, e);
        sendResponse({ ok: false, error: errorFromUnknown(e) });
      });
    return true;
  };
}
