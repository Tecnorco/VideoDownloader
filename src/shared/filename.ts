/**
 * Safe filename handling for chrome.downloads.
 * chrome.downloads.download rejects absolute paths and "..", but invalid characters,
 * reserved Windows names and over-long names also fail – so we sanitise defensively.
 */

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f\u007f​-‏‪-‮⁦-⁩~]/g;
const MAX_BASENAME = 120;

export function sanitizeSegment(name: string, fallback = 'video'): string {
  let s = (name ?? '').normalize('NFC').replace(ILLEGAL, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[.\s]+|[.\s]+$/g, ''); // no leading dots (hidden/relative) or trailing dots/spaces (Windows)
  if (!s || RESERVED.test(s)) s = s ? `_${s}` : fallback;
  if (s.length > MAX_BASENAME) s = s.slice(0, MAX_BASENAME).trim();
  return s || fallback;
}

/** Sub-folder setting → "Folder/Sub" relative path or '' – never escapes Downloads. */
export function sanitizeSubfolder(folder: string): string {
  return (folder ?? '')
    .split(/[\\/]+/)
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => sanitizeSegment(p, 'Framedrop'))
    .slice(0, 4)
    .join('/');
}

export function stripExtension(name: string): string {
  return name.replace(/\.(mp4|webm|mov|m4v|ogv|mkv|ts|m3u8|mpd|m4a|mp3|opus|wav|ogg)$/i, '');
}

export interface FilenameParts {
  title: string;
  qualityLabel?: string;
  extension: string;
  subfolder?: string;
}

export function buildFilename({ title, qualityLabel, extension, subfolder }: FilenameParts): string {
  const ext = sanitizeSegment(extension.replace(/^\./, '').toLowerCase(), 'mp4').replace(/\s/g, '').slice(0, 8) || 'mp4';
  let base = sanitizeSegment(stripExtension(title));
  const q = qualityLabel ? sanitizeSegment(qualityLabel.split(' ')[0]!, '') : '';
  if (q && !base.toLowerCase().includes(q.toLowerCase())) base = `${base} (${q})`;
  const file = `${base}.${ext}`;
  const folder = sanitizeSubfolder(subfolder ?? '');
  return folder ? `${folder}/${file}` : file;
}

/** Derive a title from the URL's last path segment, e.g. ".../My%20Clip.mp4?x=1" → "My Clip". */
export function titleFromUrl(url: string): string {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    return stripExtension(last) || 'video';
  } catch {
    return 'video';
  }
}
