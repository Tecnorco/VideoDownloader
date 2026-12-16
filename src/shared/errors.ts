import type { ErrorCode, UserError } from './types';

const MESSAGES: Record<ErrorCode, string> = {
  NO_VIDEOS: 'No downloadable videos detected on this page.',
  UNSUPPORTED_FORMAT: "This file type isn't supported.",
  INACCESSIBLE: "The video couldn't be reached. The site may block direct downloads.",
  EXPIRED: 'The video link has expired or access was refused. Reload the page, play the video, then press Refresh.',
  NETWORK: 'Network problem – check your connection and retry.',
  NO_SPACE: 'Not enough disk space to save the file.',
  PERMISSION_DENIED: 'Chrome refused to save the file. Check your download folder permissions.',
  NEEDS_HOST_PERMISSION: 'Framedrop needs your permission to access this site to assemble the stream.',
  DOWNLOAD_FAILED: 'The download failed.',
  UNSUPPORTED_STREAM: "This stream type can't be downloaded.",
  DRM: 'This video is DRM-protected and cannot be downloaded.',
  SITE_RESTRICTED: "Chrome doesn't allow extensions to run on this page.",
  INTERRUPTED: 'The download was interrupted (the browser or extension restarted). Retry to start again.',
  CANCELLED: 'Cancelled.',
  PROCESSING_FAILED: 'Local processing failed.',
  TOO_LARGE: 'This file is too large to process in the browser.',
  INVALID_URL: 'The video address is not valid.',
  UNKNOWN: 'Something went wrong.',
};

export function userError(code: ErrorCode, message?: string, origins?: string[]): UserError {
  return { code, message: message ?? MESSAGES[code], ...(origins ? { origins } : {}) };
}

export function defaultMessage(code: ErrorCode): string {
  return MESSAGES[code];
}

/** Map a chrome.downloads InterruptReason to a friendly error. */
export function fromInterruptReason(reason: string | undefined): UserError {
  switch (reason) {
    case 'FILE_NO_SPACE':
    case 'FILE_TOO_LARGE':
      return userError('NO_SPACE');
    case 'FILE_ACCESS_DENIED':
    case 'FILE_NAME_TOO_LONG':
      return userError('PERMISSION_DENIED');
    case 'FILE_BLOCKED':
    case 'FILE_SECURITY_CHECK_FAILED':
    case 'FILE_VIRUS_INFECTED':
      return userError('PERMISSION_DENIED', 'The download was blocked by Chrome or your system security policy.');
    case 'NETWORK_FAILED':
    case 'NETWORK_TIMEOUT':
    case 'NETWORK_DISCONNECTED':
    case 'NETWORK_SERVER_DOWN':
    case 'FILE_TRANSIENT_ERROR':
      return userError('NETWORK');
    case 'NETWORK_INVALID_REQUEST':
    case 'SERVER_BAD_CONTENT':
    case 'SERVER_NO_RANGE':
    case 'SERVER_CONTENT_LENGTH_MISMATCH':
      return userError('EXPIRED', 'The server stopped providing the file – the link may have expired. Reload the page and retry.');
    case 'SERVER_UNAUTHORIZED':
    case 'SERVER_FORBIDDEN':
    case 'SERVER_CERT_PROBLEM':
      return userError('EXPIRED');
    case 'SERVER_FAILED':
      return userError('INACCESSIBLE');
    case 'USER_CANCELED':
    case 'USER_SHUTDOWN':
      return userError('CANCELLED');
    case 'CRASH':
      return userError('INTERRUPTED');
    default:
      return userError('DOWNLOAD_FAILED', reason ? `The download failed (${reason.toLowerCase().replace(/_/g, ' ')}).` : undefined);
  }
}

/** Map an HTTP status to a friendly error. */
export function fromHttpStatus(status: number): UserError {
  if (status === 401 || status === 403 || status === 410) return userError('EXPIRED');
  if (status === 404) return userError('EXPIRED', 'The video file was not found (404). The link may have expired.');
  if (status === 429) return userError('NETWORK', 'The server is rate-limiting requests. Wait a moment and retry.');
  if (status >= 500) return userError('INACCESSIBLE', `The server returned an error (${status}). Try again later.`);
  return userError('INACCESSIBLE', `Unexpected server response (${status}).`);
}

export function errorFromUnknown(e: unknown, fallback: ErrorCode = 'UNKNOWN'): UserError {
  if (isUserError(e)) return e;
  if (e instanceof DOMException && e.name === 'AbortError') return userError('CANCELLED');
  if (e instanceof TypeError && /fetch|network/i.test(e.message)) return userError('NETWORK', "The media server couldn't be reached or doesn't allow access from extensions.");
  return userError(fallback);
}

export function isUserError(e: unknown): e is UserError {
  return typeof e === 'object' && e !== null && 'code' in e && 'message' in e && typeof (e as UserError).message === 'string';
}

export class FramedropError extends Error implements UserError {
  code: ErrorCode;
  origins?: string[];
  constructor(err: UserError) {
    super(err.message);
    this.code = err.code;
    this.origins = err.origins;
  }
}
