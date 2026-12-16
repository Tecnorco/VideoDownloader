/**
 * Resource Timing based detection. Sees every URL the page fetched (including XHR/fetch done
 * by JavaScript players), which is how HLS/DASH manifests behind blob: players are found.
 * Only URLs are read – never request/response bodies or headers.
 */
import type { RawCandidate } from '../shared/types';
import { classifyMedia, looksLikeSegment } from '../shared/url-classifier';

export class ResourceMonitor {
  private readonly seen = new Map<string, RawCandidate>();
  private po?: PerformanceObserver;

  constructor(private readonly onChange: () => void) {}

  start(): void {
    if (this.po || typeof PerformanceObserver === 'undefined') return;
    try {
      this.po = new PerformanceObserver((list) => {
        if (this.ingest(list.getEntries() as PerformanceResourceTiming[])) this.onChange();
      });
      this.po.observe({ type: 'resource', buffered: true });
    } catch {
      this.ingest(performance.getEntriesByType('resource') as PerformanceResourceTiming[]);
    }
  }

  stop(): void {
    this.po?.disconnect();
    this.po = undefined;
  }

  /** Returns true if something new was found. */
  ingest(entries: PerformanceResourceTiming[]): boolean {
    let changed = false;
    for (const e of entries) {
      const url = e.name;
      if (this.seen.has(url)) {
        const existing = this.seen.get(url)!;
        if (!existing.sizeBytes && e.decodedBodySize > 0) existing.sizeBytes = e.decodedBodySize;
        continue;
      }
      const c = classifyMedia(url);
      if (!c) continue;
      if (c.kind === 'direct' && looksLikeSegment(url)) continue;
      const size = e.decodedBodySize > 0 ? e.decodedBodySize : undefined;
      this.seen.set(url, { url, source: 'performance', kind: c.kind, sizeBytes: size });
      changed = true;
    }
    return changed;
  }

  collect(): RawCandidate[] {
    // A fresh scan also re-reads the buffer in case the observer missed early entries.
    this.ingest(performance.getEntriesByType('resource') as PerformanceResourceTiming[]);
    return [...this.seen.values()];
  }
}
