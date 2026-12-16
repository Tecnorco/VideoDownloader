import type { Settings } from './types';

export const PRODUCT_NAME = 'Framedrop';

export const DEFAULT_SETTINGS: Settings = {
  autoDetect: true,
  showBadge: true,
  notifications: true,
  downloadSubfolder: '',
  askWhereToSave: false,
  preferredFormat: 'any',
  preferredResolution: 'highest',
  maxConcurrent: 2,
  oneClickDownload: true,
  conflictAction: 'uniquify',
  hlsToMp4: true,
  excludedDomains: [],
  theme: 'system',
  showPreviewClips: false,
  segmentConcurrency: 4,
};

export const LIMITS = {
  maxConcurrentMin: 1,
  maxConcurrentMax: 6,
  /** Network/performance-only candidates smaller than this are ignored (segments, sprites). */
  minNetworkFileBytes: 300 * 1024,
  /** Rendered element smaller than this (CSS px) is treated as a preview/decoration. */
  minElementWidth: 160,
  minElementHeight: 90,
  /** FFmpeg WASM heap is ~2GB; inputs + outputs must fit. */
  maxProcessingBytes: 900 * 1024 * 1024,
  warnProcessingBytes: 300 * 1024 * 1024,
  /** Segmented downloads held in memory before saving. */
  maxPipelineBytes: 4 * 1024 * 1024 * 1024,
  manifestFetchTimeoutMs: 15_000,
  segmentFetchTimeoutMs: 60_000,
  segmentRetries: 3,
  maxItemsPerTab: 60,
  thumbnailMaxWidth: 160,
} as const;

export const STORAGE_KEYS = {
  settings: 'settings',
  jobs: 'jobs',
  tabPrefix: 'tab:',
} as const;

export const PORT_NAMES = { popup: 'popup' } as const;

export const DIRECT_EXTENSIONS = ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'] as const;

export const MIME_TO_CONTAINER: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'video/ogg': 'ogv',
  'video/x-matroska': 'mkv',
  'application/vnd.apple.mpegurl': 'm3u8',
  'application/x-mpegurl': 'm3u8',
  'audio/mpegurl': 'm3u8',
  'audio/x-mpegurl': 'm3u8',
  'application/dash+xml': 'mpd',
};

/**
 * Hosts that serve ads / ad-verification video. Media from these is never listed.
 * Matched as a suffix of the hostname.
 */
export const AD_HOST_SUFFIXES = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'imasdk.googleapis.com',
  'adnxs.com',
  'adsrvr.org',
  'advertising.com',
  'moatads.com',
  'serving-sys.com',
  'innovid.com',
  'spotxchange.com',
  'springserve.com',
  'teads.tv',
  'flashtalking.com',
  'tremorhub.com',
  'amazon-adsystem.com',
  'adform.net',
  'smartadserver.com',
  'pubmatic.com',
  'rubiconproject.com',
  'criteo.com',
  'taboola.com',
  'outbrain.com',
];

export const HELP_URL = 'help/help.html';
export const PRIVACY_URL = 'help/privacy.html';
