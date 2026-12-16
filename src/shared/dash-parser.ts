/**
 * MPEG-DASH MPD parser for static (VOD) manifests.
 * Supports SegmentTemplate ($Number$/$Time$/SegmentTimeline), SegmentList and SegmentBase/BaseURL.
 */
import { childNamed, childrenNamed, parseXml, type XmlNode } from './xml';
import { resolveUrl } from './utilities';

export type DashContentType = 'video' | 'audio' | 'text' | 'other';

export interface DashRepresentation {
  id: string;
  bandwidth?: number;
  width?: number;
  height?: number;
  codecs?: string;
  mimeType?: string;
  contentType: DashContentType;
  frameRate?: string;
  protected: boolean;
  language?: string;
}

export interface DashManifest {
  type: 'static' | 'dynamic';
  duration?: number;
  periodCount: number;
  protected: boolean;
  representations: DashRepresentation[];
}

export interface SegmentRef { url: string; range?: string }

export interface DashSegments {
  init?: SegmentRef;
  segments: SegmentRef[];
  /** container inferred from mimeType */
  container: string;
}

export class DashParseError extends Error {}

/** ISO-8601 duration (PnYnMnDTnHnMnS) → seconds. */
export function parseIsoDuration(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const m = /^-?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(v.trim());
  if (!m) return undefined;
  const [, y, mo, w, d, h, mi, s] = m.map((x) => (x ? Number(x) : 0));
  return (y! * 365 + mo! * 30 + w! * 7 + d!) * 86400 + h! * 3600 + mi! * 60 + s!;
}

function contentTypeOf(as: XmlNode, rep?: XmlNode): DashContentType {
  const ct = as.attrs.contentType ?? '';
  const mime = rep?.attrs.mimeType ?? as.attrs.mimeType ?? '';
  const codecs = (rep?.attrs.codecs ?? as.attrs.codecs ?? '').toLowerCase();
  const t = ct || mime.split('/')[0] || '';
  if (t === 'video' || t === 'audio' || t === 'text') return t;
  if (mime.startsWith('application/') && /ttml|vtt|stpp|wvtt/.test(mime + codecs)) return 'text';
  if (/^(avc|hvc|hev|vp0?8|vp0?9|av01|dvh)/.test(codecs)) return 'video';
  if (/^(mp4a|opus|ec-3|ac-3|flac|vorbis)/.test(codecs)) return 'audio';
  return 'other';
}

const hasProtection = (n: XmlNode | undefined) => childrenNamed(n, 'ContentProtection').length > 0;

function root(text: string): XmlNode {
  let mpd: XmlNode;
  try {
    mpd = parseXml(text);
  } catch (e) {
    throw new DashParseError(`Invalid MPD XML: ${(e as Error).message}`);
  }
  if (mpd.name !== 'MPD') throw new DashParseError('Not an MPD document');
  return mpd;
}

export function isDashText(text: string): boolean {
  return /<MPD[\s>]/.test(text.slice(0, 4096));
}

export function parseMpd(text: string): DashManifest {
  const mpd = root(text);
  const periods = childrenNamed(mpd, 'Period');
  const period = periods[0];
  const representations: DashRepresentation[] = [];
  let anyProtected = false;
  for (const as of childrenNamed(period, 'AdaptationSet')) {
    const asProtected = hasProtection(as);
    for (const rep of childrenNamed(as, 'Representation')) {
      const prot = asProtected || hasProtection(rep);
      anyProtected ||= prot;
      const num = (v?: string) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
      representations.push({
        id: rep.attrs.id ?? String(representations.length),
        bandwidth: num(rep.attrs.bandwidth),
        width: num(rep.attrs.width ?? as.attrs.width),
        height: num(rep.attrs.height ?? as.attrs.height),
        codecs: rep.attrs.codecs ?? as.attrs.codecs,
        mimeType: rep.attrs.mimeType ?? as.attrs.mimeType,
        contentType: contentTypeOf(as, rep),
        frameRate: rep.attrs.frameRate ?? as.attrs.frameRate,
        protected: prot,
        language: as.attrs.lang,
      });
    }
  }
  const duration = parseIsoDuration(mpd.attrs.mediaPresentationDuration) ?? parseIsoDuration(period?.attrs.duration);
  return {
    type: mpd.attrs.type === 'dynamic' ? 'dynamic' : 'static',
    duration,
    periodCount: periods.length,
    protected: anyProtected || hasProtection(mpd),
    representations,
  };
}

/** Replace $Identifier$ / $Identifier%0Nd$ placeholders. */
export function fillTemplate(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (m, name: string, width: string | undefined) => {
    if (name === '') return '$';
    const v = vars[name];
    if (v === undefined) return m;
    const s = String(v);
    return width ? s.padStart(Number(width), '0') : s;
  });
}

function baseUrlChain(mpdUrl: string, nodes: (XmlNode | undefined)[]): string {
  let base = mpdUrl;
  for (const n of nodes) {
    const b = childNamed(n, 'BaseURL')?.text.trim();
    if (b) base = resolveUrl(b, base);
  }
  return base;
}

/** Merge attributes of an element that can appear at Period/AdaptationSet/Representation level. */
function inherited(name: string, levels: (XmlNode | undefined)[]): { attrs: Record<string, string>; node?: XmlNode; timeline?: XmlNode; nodes: XmlNode[] } {
  const attrs: Record<string, string> = {};
  let node: XmlNode | undefined;
  let timeline: XmlNode | undefined;
  const nodes: XmlNode[] = [];
  for (const lvl of levels) {
    const n = childNamed(lvl, name);
    if (n) {
      Object.assign(attrs, n.attrs);
      node = n;
      nodes.push(n);
      timeline = childNamed(n, 'SegmentTimeline') ?? timeline;
    }
  }
  return { attrs, node, timeline, nodes };
}

/** Expand the full list of segment URLs for one representation. */
export function expandSegments(text: string, mpdUrl: string, repId: string): DashSegments {
  const mpd = root(text);
  if (mpd.attrs.type === 'dynamic') throw new DashParseError('Live DASH streams are not supported');
  const periods = childrenNamed(mpd, 'Period');
  if (periods.length !== 1) throw new DashParseError('Multi-period DASH manifests are not supported');
  const period = periods[0]!;
  let as: XmlNode | undefined;
  let rep: XmlNode | undefined;
  for (const a of childrenNamed(period, 'AdaptationSet')) {
    const r = childrenNamed(a, 'Representation').find((x) => (x.attrs.id ?? '') === repId);
    if (r) {
      as = a;
      rep = r;
      break;
    }
  }
  if (!as || !rep) throw new DashParseError(`Representation ${repId} not found`);
  if (hasProtection(as) || hasProtection(rep)) throw new DashParseError('DRM-protected representation');

  const base = baseUrlChain(mpdUrl, [mpd, period, as, rep]);
  const mime = rep.attrs.mimeType ?? as.attrs.mimeType ?? '';
  const container = mime.includes('webm') ? 'webm' : mime.startsWith('audio') ? 'm4a' : 'mp4';
  const periodDuration = parseIsoDuration(period.attrs.duration)
    ?? ((parseIsoDuration(mpd.attrs.mediaPresentationDuration) ?? 0) - (parseIsoDuration(period.attrs.start) ?? 0));
  const levels = [period, as, rep];
  const vars = { RepresentationID: repId, Bandwidth: rep.attrs.bandwidth ?? '' };

  // 1) SegmentTemplate
  const tpl = inherited('SegmentTemplate', levels);
  if (tpl.node) {
    const a = tpl.attrs;
    const timescale = Number(a.timescale ?? 1) || 1;
    const startNumber = Number(a.startNumber ?? 1);
    const init = a.initialization ? { url: resolveUrl(fillTemplate(a.initialization, vars), base) } : undefined;
    const media = a.media;
    if (!media) throw new DashParseError('SegmentTemplate without @media');
    const segments: SegmentRef[] = [];
    if (tpl.timeline) {
      let t = 0;
      let n = startNumber;
      const ss = childrenNamed(tpl.timeline, 'S');
      const periodEnd = periodDuration > 0 ? periodDuration * timescale : Infinity;
      ss.forEach((s, idx) => {
        if (s.attrs.t !== undefined) t = Number(s.attrs.t);
        const d = Number(s.attrs.d);
        if (!Number.isFinite(d) || d <= 0) throw new DashParseError('Invalid SegmentTimeline entry');
        let r = Number(s.attrs.r ?? 0);
        if (r < 0) {
          const nextT = ss[idx + 1]?.attrs.t !== undefined ? Number(ss[idx + 1]!.attrs.t) : periodEnd;
          if (!Number.isFinite(nextT)) throw new DashParseError('Open-ended SegmentTimeline');
          r = Math.ceil((nextT - t) / d) - 1;
        }
        for (let k = 0; k <= r; k++) {
          segments.push({ url: resolveUrl(fillTemplate(media, { ...vars, Number: n, Time: t }), base) });
          t += d;
          n++;
        }
      });
    } else {
      const dur = Number(a.duration);
      if (!Number.isFinite(dur) || dur <= 0) throw new DashParseError('SegmentTemplate without duration or timeline');
      if (!(periodDuration > 0)) throw new DashParseError('Unknown presentation duration');
      const count = Math.ceil((periodDuration * timescale) / dur - 1e-9);
      if (count > 100_000) throw new DashParseError('Too many segments');
      for (let k = 0; k < count; k++) {
        segments.push({ url: resolveUrl(fillTemplate(media, { ...vars, Number: startNumber + k, Time: k * dur }), base) });
      }
    }
    return { init, segments, container };
  }

  // 2) SegmentList
  const list = inherited('SegmentList', levels);
  if (list.node) {
    const initNode = childNamed(list.node, 'Initialization') ?? list.nodes.map((n) => childNamed(n, 'Initialization')).find(Boolean);
    const init = initNode
      ? { url: initNode.attrs.sourceURL ? resolveUrl(initNode.attrs.sourceURL, base) : base, range: initNode.attrs.range }
      : undefined;
    const segments = childrenNamed(list.node, 'SegmentURL').map((s) => ({
      url: s.attrs.media ? resolveUrl(s.attrs.media, base) : base,
      range: s.attrs.mediaRange,
    }));
    if (!segments.length) throw new DashParseError('Empty SegmentList');
    return { init, segments, container };
  }

  // 3) SegmentBase / plain BaseURL: the representation is one file.
  if (base === mpdUrl) throw new DashParseError('Representation has no media URL');
  return { segments: [{ url: base }], container };
}
