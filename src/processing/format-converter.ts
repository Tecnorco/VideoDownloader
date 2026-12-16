/** FFmpeg argument builders for container/format conversion. Pure functions – unit tested. */
import type { VideoTargetFormat } from '../shared/types';

export type QualityPreset = 'high' | 'medium' | 'low';

export const VIDEO_QUALITY: Record<QualityPreset, { x264crf: number; vpxcrf: number; audioKbps: number; label: string }> = {
  high: { x264crf: 20, vpxcrf: 12, audioKbps: 192, label: 'High (larger file)' },
  medium: { x264crf: 24, vpxcrf: 24, audioKbps: 128, label: 'Balanced' },
  low: { x264crf: 29, vpxcrf: 36, audioKbps: 96, label: 'Small file' },
};

/** Lossless container change (no re-encode). Fast. */
export function remuxArgs(input: string, output: string): string[] {
  const args = ['-hide_banner', '-i', input, '-map', '0:v?', '-map', '0:a?', '-c', 'copy'];
  if (output.endsWith('.mp4') || output.endsWith('.m4a')) args.push('-movflags', '+faststart');
  return [...args, '-y', output];
}

/** Combine a separate video and audio track (DASH / HLS alternate audio) without re-encoding. */
export function muxArgs(video: string, audio: string, output: string): string[] {
  const args = ['-hide_banner', '-i', video, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-shortest'];
  if (output.endsWith('.mp4')) args.push('-movflags', '+faststart');
  return [...args, '-y', output];
}

/** Re-encode to MP4 (H.264/AAC) or WebM (VP8/Opus). Slow in WASM. */
export function convertArgs(input: string, output: string, target: VideoTargetFormat, quality: QualityPreset, maxHeight?: number): string[] {
  const q = VIDEO_QUALITY[quality];
  const scale = maxHeight ? ['-vf', `scale=-2:'min(${maxHeight},ih)'`] : [];
  if (target === 'mp4') {
    return ['-hide_banner', '-i', input, ...scale, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(q.x264crf), '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', `${q.audioKbps}k`, '-movflags', '+faststart', '-y', output];
  }
  return ['-hide_banner', '-i', input, ...scale, '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-crf', String(q.vpxcrf), '-b:v', '4M',
    '-c:a', 'libopus', '-b:a', `${q.audioKbps}k`, '-y', output];
}

/** Can the streams likely be copied into the target container without re-encoding? */
export function canRemuxTo(target: VideoTargetFormat, codecs: string | undefined): boolean {
  if (!codecs) return false;
  const c = codecs.toLowerCase();
  if (target === 'mp4') return /avc|h264|hvc|hev|av01/.test(c) && !/vorbis|opus/.test(c);
  return /vp8|vp9|vp09|av01/.test(c) && !/mp4a|aac/.test(c);
}

export function outputNameFor(inputName: string, ext: string): string {
  const base = inputName.replace(/\.[^.]+$/, '') || 'output';
  return `${base}.${ext}`;
}
