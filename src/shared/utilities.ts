/** Small, dependency-free helpers shared by every context. */

export function hashString(input: string): string {
  // FNV-1a 32-bit, base36 – stable ids for URLs.
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatBytes(bytes: number | undefined, estimated = false): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const n = v >= 100 || u === 0 ? Math.round(v).toString() : v.toFixed(1);
  return `${estimated ? '~' : ''}${n} ${units[u]}`;
}

export function formatSpeed(bps: number | undefined): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '';
  return `${formatBytes(bps)}/s`;
}

export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export function formatEta(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s left`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  return `${(seconds / 3600).toFixed(1)} h left`;
}

/** Map a height to a familiar label: 1080 → "1080p Full HD". */
export function resolutionLabel(height: number | undefined, width?: number): string {
  if (!height) return '';
  // Portrait videos: use the shorter edge for the "p" number.
  const h = width && width < height ? width : height;
  const nominal = [4320, 2160, 1440, 1080, 720, 576, 480, 360, 240, 144].find((n) => h >= n * 0.92) ?? h;
  const suffix: Record<number, string> = { 4320: ' 8K', 2160: ' 4K', 1440: ' QHD', 1080: ' Full HD', 720: ' HD' };
  return `${nominal}p${suffix[nominal] ?? ''}`;
}

export function hostnameOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function originPattern(url: string): string | undefined {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return `${u.protocol}//${u.hostname}/*`;
  } catch {
    return undefined;
  }
}

/** Is `host` equal to or a subdomain of `domain`? */
export function hostMatchesDomain(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  const d = domain.toLowerCase().trim().replace(/^\*\./, '').replace(/^\./, '').replace(/\.$/, '');
  if (!d) return false;
  return h === d || h.endsWith(`.${d}`);
}

export function isExcludedHost(url: string, excluded: readonly string[]): boolean {
  const host = hostnameOf(url);
  return !!host && excluded.some((d) => hostMatchesDomain(host, d));
}

/** Normalise user input like "https://www.Example.com/path" → "www.example.com". */
export function normalizeDomainInput(input: string): string | undefined {
  let s = input.trim().toLowerCase();
  if (!s) return undefined;
  if (!/^[a-z]+:\/\//.test(s)) s = `https://${s.replace(/^\*\./, '')}`;
  try {
    const host = new URL(s).hostname.replace(/\.+$/, '');
    if (!/^[a-z0-9.-]+$/.test(host) || (!host.includes('.') && host !== 'localhost')) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): ((...args: A) => void) & { flush(): void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  let lastArgs: A | undefined;
  const d = (...args: A) => {
    lastArgs = args;
    if (t) clearTimeout(t);
    t = setTimeout(() => {
      t = undefined;
      fn(...(lastArgs as A));
    }, ms);
  };
  d.flush = () => {
    if (t) {
      clearTimeout(t);
      t = undefined;
      fn(...(lastArgs as A));
    }
  };
  return d;
}

/** fetch() with timeout + external abort signal. */
export async function fetchWithTimeout(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = 15000, signal, ...rest } = init;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Fetches the way media players do: without cross-site cookies first. A credentialed request is
 * rejected by the browser when the server answers `Access-Control-Allow-Origin: *`, which is
 * how most video CDNs serve playlists. Only when that fails (network/CORS error, 401 or 403)
 * is the request repeated with cookies, for sites whose media really needs the session.
 */
export async function fetchPlayerStyle(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  let first: Response | undefined;
  let firstError: unknown;
  try {
    first = await fetchWithTimeout(url, { ...init, credentials: 'same-origin' });
    if (first.status !== 401 && first.status !== 403) return first;
  } catch (e) {
    if (init.signal?.aborted) throw e;
    firstError = e;
  }
  try {
    return await fetchWithTimeout(url, { ...init, credentials: 'include' });
  } catch (e) {
    if (first) return first;
    throw firstError ?? e;
  }
}

export function resolveUrl(relative: string, base: string): string {
  return new URL(relative.trim(), base).href;
}

export function uniq<T>(arr: readonly T[]): T[] {
  return [...new Set(arr)];
}
