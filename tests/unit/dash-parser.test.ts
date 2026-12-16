import { describe, expect, it } from 'vitest';
import { expandSegments, fillTemplate, parseIsoDuration, parseMpd, DashParseError } from '../../src/shared/dash-parser';
import { parseXml } from '../../src/shared/xml';

const TEMPLATE_MPD = `<?xml version="1.0" encoding="UTF-8"?>
<!-- comment -->
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT0M10S" minBufferTime="PT2S">
  <BaseURL>https://cdn.example.com/dash/</BaseURL>
  <Period id="1">
    <AdaptationSet mimeType="video/mp4" contentType="video" segmentAlignment="true">
      <SegmentTemplate timescale="1000" duration="4000" startNumber="1" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg-$Number%03d$.m4s"/>
      <Representation id="v720" bandwidth="2500000" width="1280" height="720" codecs="avc1.64001f"/>
      <Representation id="v360" bandwidth="700000" width="640" height="360" codecs="avc1.4d401e"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4" lang="en">
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2">
        <SegmentTemplate timescale="48000" initialization="audio/init.mp4" media="audio/$Time$.m4s">
          <SegmentTimeline><S t="0" d="192000" r="1"/><S d="96000"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>
    </AdaptationSet>
  </Period>
</MPD>`;

describe('XML parser', () => {
  it('parses elements, attributes, entities and strips namespaces', () => {
    const n = parseXml('<a:root x="1 &amp; 2" b=\'q\'><child>t&lt;x</child><e/><![CDATA[<raw>]]></a:root>');
    expect(n.name).toBe('root');
    expect(n.attrs).toEqual({ x: '1 & 2', b: 'q' });
    expect(n.children.map((c) => c.name)).toEqual(['child', 'e']);
    expect(n.children[0]!.text).toBe('t<x');
    expect(n.text).toContain('<raw>');
  });
  it('rejects malformed XML', () => {
    expect(() => parseXml('<a><b></a>')).toThrow();
    expect(() => parseXml('<a>')).toThrow();
  });
});

describe('DASH parser', () => {
  it('parses ISO durations', () => {
    expect(parseIsoDuration('PT1H2M3.5S')).toBeCloseTo(3723.5);
    expect(parseIsoDuration('P1DT1S')).toBe(86401);
    expect(parseIsoDuration('bogus')).toBeUndefined();
  });
  it('fills templates with width formatting', () => {
    expect(fillTemplate('$RepresentationID$/$Number%05d$.m4s?x=$$', { RepresentationID: 'v1', Number: 42 })).toBe('v1/00042.m4s?x=$');
  });
  it('lists representations with content types', () => {
    const m = parseMpd(TEMPLATE_MPD);
    expect(m.type).toBe('static');
    expect(m.duration).toBe(10);
    expect(m.protected).toBe(false);
    expect(m.representations.map((r) => [r.id, r.contentType, r.height])).toEqual([['v720', 'video', 720], ['v360', 'video', 360], ['a1', 'audio', undefined]]);
  });
  it('expands $Number$ templates from duration', () => {
    const s = expandSegments(TEMPLATE_MPD, 'https://site.example/m.mpd', 'v720');
    expect(s.init?.url).toBe('https://cdn.example.com/dash/v720/init.mp4');
    expect(s.segments.map((x) => x.url)).toEqual([
      'https://cdn.example.com/dash/v720/seg-001.m4s', 'https://cdn.example.com/dash/v720/seg-002.m4s', 'https://cdn.example.com/dash/v720/seg-003.m4s',
    ]);
    expect(s.container).toBe('mp4');
  });
  it('expands $Time$ with SegmentTimeline repeats', () => {
    const s = expandSegments(TEMPLATE_MPD, 'https://site.example/m.mpd', 'a1');
    expect(s.segments.map((x) => x.url.split('/').pop())).toEqual(['0.m4s', '192000.m4s', '384000.m4s']);
    expect(s.container).toBe('m4a');
  });
  it('supports SegmentList and SegmentBase', () => {
    const list = `<MPD type="static" mediaPresentationDuration="PT8S"><Period><AdaptationSet mimeType="video/webm">
      <Representation id="r" bandwidth="1"><BaseURL>vid/</BaseURL><SegmentList><Initialization sourceURL="init.webm"/>
      <SegmentURL media="1.webm"/><SegmentURL media="2.webm" mediaRange="0-99"/></SegmentList></Representation></AdaptationSet></Period></MPD>`;
    const s = expandSegments(list, 'https://h/x/m.mpd', 'r');
    expect(s.init?.url).toBe('https://h/x/vid/init.webm');
    expect(s.segments).toEqual([{ url: 'https://h/x/vid/1.webm', range: undefined }, { url: 'https://h/x/vid/2.webm', range: '0-99' }]);
    expect(s.container).toBe('webm');
    const base = `<MPD type="static"><Period><AdaptationSet mimeType="video/mp4"><Representation id="r"><BaseURL>full.mp4</BaseURL><SegmentBase indexRange="0-100"/></Representation></AdaptationSet></Period></MPD>`;
    expect(expandSegments(base, 'https://h/m.mpd', 'r').segments).toEqual([{ url: 'https://h/full.mp4' }]);
  });
  it('detects DRM, live and multi-period manifests', () => {
    const drm = TEMPLATE_MPD.replace('<Representation id="v720"', '<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/><Representation id="v720"');
    expect(parseMpd(drm).protected).toBe(true);
    expect(() => expandSegments(drm, 'https://h/m.mpd', 'v720')).toThrow(/DRM/);
    expect(parseMpd(TEMPLATE_MPD.replace('type="static"', 'type="dynamic"')).type).toBe('dynamic');
    expect(() => expandSegments(TEMPLATE_MPD.replace('type="static"', 'type="dynamic"'), 'https://h/m.mpd', 'v720')).toThrow(DashParseError);
    const multi = TEMPLATE_MPD.replace('</Period>', '</Period><Period id="2"></Period>');
    expect(parseMpd(multi).periodCount).toBe(2);
    expect(() => expandSegments(multi, 'https://h/m.mpd', 'v720')).toThrow(/Multi-period/);
  });
  it('rejects documents that are not MPDs', () => {
    expect(() => parseMpd('<html></html>')).toThrow(DashParseError);
  });
});
