/** Kinds of media Framedrop can describe. */
export type MediaKind = 'direct' | 'hls' | 'dash';

/** Which detector found a candidate. */
export type DetectionSource = 'dom' | 'source-element' | 'performance' | 'network' | 'meta';

/**
 * Whether an item can be downloaded.
 * Everything except `ok` is shown in the "Can't be downloaded" section with `reason`.
 */
export type Availability =
  | 'ok'
  | 'pending'      // manifest still being inspected
  | 'drm'          // EME / ContentProtection / FairPlay
  | 'encrypted'    // HLS EXT-X-KEY (AES-128 / SAMPLE-AES)
  | 'live'         // live/event stream without an end
  | 'blob-only'    // MediaSource player with no detectable manifest
  | 'unsupported'  // format/structure we cannot assemble
  | 'error';       // manifest could not be fetched/parsed

export interface DashSelection {
  videoRepId?: string;
  audioRepId?: string;
}

/** One downloadable quality/format of a detected video. */
export interface VideoVariant {
  id: string;
  label: string;
  width?: number;
  height?: number;
  bandwidth?: number;
  codecs?: string;
  /** File container of the *download result*, e.g. mp4, webm, ts, m4a. */
  container: string;
  /** Direct file URL, HLS media playlist URL or DASH MPD URL. */
  url: string;
  /** HLS: separate audio rendition playlist. */
  audioUrl?: string;
  dash?: DashSelection;
  sizeBytes?: number;
  sizeEstimated?: boolean;
  hasVideo: boolean;
  hasAudio: boolean;
}

export interface DetectedVideo {
  id: string;
  tabId: number;
  kind: MediaKind;
  url: string;
  pageUrl: string;
  title: string;
  thumbnail?: string;
  mimeType?: string;
  container: string;
  width?: number;
  height?: number;
  duration?: number;
  sizeBytes?: number;
  variants: VideoVariant[];
  availability: Availability;
  reason?: string;
  sources: DetectionSource[];
  detectedAt: number;
  frameId?: number;
}

/** What content scripts / network monitor report before normalisation. */
export interface RawCandidate {
  url: string;
  source: DetectionSource;
  kind?: MediaKind;
  mimeType?: string;
  title?: string;
  thumbnail?: string;
  width?: number;
  height?: number;
  duration?: number;
  /** Quality label from <source label/size/res/data-quality>. */
  label?: string;
  /** Candidates with the same group key (same <video>) become variants of one item. */
  groupKey?: string;
  sizeBytes?: number;
  drm?: boolean;
  blobOnly?: boolean;
  /** Small/muted/looping/hidden element – likely a preview or decoration. */
  preview?: boolean;
}

export interface TabDetectionState {
  tabId: number;
  pageUrl: string;
  pageTitle: string;
  items: DetectedVideo[];
  /** URLs that are children of a resolved master playlist – never listed on their own. */
  suppressedUrls: string[];
  updatedAt: number;
  scanning: boolean;
  /** Detection is disabled for this site via settings. */
  excluded: boolean;
  /** Page can't be scripted (chrome://, Web Store, PDF viewer, ...). */
  restricted: boolean;
  /** Random id of the top frame's document (changes on navigation/reload). */
  docId?: string;
  /** When the last navigation in this tab started. */
  navStartedAt?: number;
  /** The user pressed "Clear list": what was detected so far stays hidden until Refresh or navigation. */
  cleared?: boolean;
}

export type JobState =
  | 'queued'
  | 'starting'
  | 'downloading'
  | 'paused'
  | 'processing'
  | 'saving'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type PostProcess =
  | { kind: 'none' }
  | { kind: 'extract-audio'; format: AudioFormat; bitrateKbps: number }
  | { kind: 'remux-mp4' };

export type AudioFormat = 'mp3' | 'm4a' | 'opus' | 'wav';
export type VideoTargetFormat = 'mp4' | 'webm';

export type ErrorCode =
  | 'NO_VIDEOS'
  | 'UNSUPPORTED_FORMAT'
  | 'INACCESSIBLE'
  | 'EXPIRED'
  | 'NETWORK'
  | 'NO_SPACE'
  | 'PERMISSION_DENIED'
  | 'NEEDS_HOST_PERMISSION'
  | 'DOWNLOAD_FAILED'
  | 'UNSUPPORTED_STREAM'
  | 'DRM'
  | 'SITE_RESTRICTED'
  | 'INTERRUPTED'
  | 'CANCELLED'
  | 'PROCESSING_FAILED'
  | 'TOO_LARGE'
  | 'INVALID_URL'
  | 'UNKNOWN';

export interface UserError {
  code: ErrorCode;
  message: string;
  /** Origins that, if granted, would likely fix the problem. */
  origins?: string[];
}

export interface DownloadJob {
  id: string;
  videoId: string;
  tabId: number;
  pageUrl: string;
  title: string;
  filename: string;
  sourceKind: MediaKind;
  /** direct → chrome.downloads; pipeline → offscreen document (segments and/or processing). */
  mode: 'direct' | 'pipeline';
  variant: VideoVariant;
  postProcess: PostProcess;
  state: JobState;
  chromeDownloadId?: number;
  bytesReceived: number;
  totalBytes?: number;
  progress?: number;
  speedBps?: number;
  etaSeconds?: number;
  /** Human readable sub-status ("Downloading segment 12/240", "Merging audio"). */
  phase?: string;
  canResume?: boolean;
  error?: UserError;
  warning?: string;
  attempts: number;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  finalPath?: string;
  fileSize?: number;
  /** Whether the user granted host access for the media origins when the job started. */
  hostAccess?: boolean;
}

export type Theme = 'system' | 'light' | 'dark';
export type PreferredResolution = 'highest' | 'lowest' | 2160 | 1440 | 1080 | 720 | 480 | 360;

export interface Settings {
  autoDetect: boolean;
  showBadge: boolean;
  notifications: boolean;
  downloadSubfolder: string;
  askWhereToSave: boolean;
  preferredFormat: 'any' | 'mp4' | 'webm';
  preferredResolution: PreferredResolution;
  maxConcurrent: number;
  /** true: the main Download button uses the preferred quality; false: always pick explicitly. */
  oneClickDownload: boolean;
  conflictAction: 'uniquify' | 'overwrite' | 'prompt';
  /** Remux HLS MPEG-TS output to MP4 with local processing. */
  hlsToMp4: boolean;
  excludedDomains: string[];
  theme: Theme;
  showPreviewClips: boolean;
  segmentConcurrency: number;
}
