import { describe, expect, it } from 'vitest';
import { audioArgs, audioCopyArgs, clampBitrate } from '../../src/processing/audio-extractor';
import { canRemuxTo, convertArgs, muxArgs, outputNameFor, remuxArgs } from '../../src/processing/format-converter';

describe('FFmpeg argument builders', () => {
  it('extracts audio in each format with the chosen bitrate', () => {
    expect(audioArgs('in.mp4', 'out.mp3', 'mp3', 192)).toEqual(['-hide_banner', '-i', 'in.mp4', '-vn', '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '192k', '-y', 'out.mp3']);
    expect(audioArgs('in.mp4', 'out.m4a', 'm4a', 128)).toContain('aac');
    expect(audioArgs('in.webm', 'out.opus', 'opus', 96)).toContain('libopus');
    expect(audioArgs('in.mp4', 'out.wav', 'wav', 0)).toContain('pcm_s16le');
    expect(audioCopyArgs('in.mp4', 'out.m4a')).toContain('copy');
  });
  it('snaps bitrates to supported values', () => {
    expect(clampBitrate('mp3', 200)).toBe(192);
    expect(clampBitrate('opus', 300)).toBe(160);
    expect(clampBitrate('wav', 192)).toBe(0);
  });
  it('remuxes and muxes without re-encoding', () => {
    expect(remuxArgs('in.ts', 'out.mp4')).toEqual(['-hide_banner', '-i', 'in.ts', '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', '-y', 'out.mp4']);
    expect(muxArgs('v.mp4', 'a.m4a', 'out.mp4')).toEqual(expect.arrayContaining(['-map', '0:v:0', '1:a:0', '-c', 'copy']));
  });
  it('re-encodes with quality presets and optional downscale', () => {
    const mp4 = convertArgs('in.webm', 'out.mp4', 'mp4', 'high', 720);
    expect(mp4).toEqual(expect.arrayContaining(['libx264', '-crf', '20', '-vf', "scale=-2:'min(720,ih)'", 'aac']));
    const webm = convertArgs('in.mp4', 'out.webm', 'webm', 'low');
    expect(webm).toEqual(expect.arrayContaining(['libvpx', 'libopus']));
    expect(webm).not.toContain('-vf');
  });
  it('knows when a remux is possible', () => {
    expect(canRemuxTo('mp4', 'avc1.64001f, mp4a.40.2')).toBe(true);
    expect(canRemuxTo('mp4', 'vp9, opus')).toBe(false);
    expect(canRemuxTo('webm', 'vp09.00.10.08, opus')).toBe(true);
    expect(outputNameFor('clip.final.mov', 'mp4')).toBe('clip.final.mp4');
  });
});
