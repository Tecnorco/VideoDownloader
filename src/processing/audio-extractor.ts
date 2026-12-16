/** FFmpeg argument builders for audio extraction. Pure functions – unit tested. */
import type { AudioFormat } from '../shared/types';

export const AUDIO_FORMATS: Record<AudioFormat, { label: string; ext: string; bitrates: number[]; lossless?: boolean }> = {
  mp3: { label: 'MP3', ext: 'mp3', bitrates: [128, 192, 256, 320] },
  m4a: { label: 'M4A (AAC)', ext: 'm4a', bitrates: [96, 128, 192, 256] },
  opus: { label: 'Opus', ext: 'opus', bitrates: [64, 96, 128, 160] },
  wav: { label: 'WAV (uncompressed)', ext: 'wav', bitrates: [], lossless: true },
};

export function audioArgs(input: string, output: string, format: AudioFormat, bitrateKbps: number): string[] {
  const head = ['-hide_banner', '-i', input, '-vn', '-map', '0:a:0'];
  switch (format) {
    case 'mp3':
      return [...head, '-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`, '-y', output];
    case 'm4a':
      return [...head, '-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-movflags', '+faststart', '-y', output];
    case 'opus':
      return [...head, '-c:a', 'libopus', '-b:a', `${bitrateKbps}k`, '-y', output];
    case 'wav':
      return [...head, '-c:a', 'pcm_s16le', '-y', output];
  }
}

/** Copy the existing AAC track into M4A without re-encoding (lossless, instant). */
export function audioCopyArgs(input: string, output: string): string[] {
  return ['-hide_banner', '-i', input, '-vn', '-map', '0:a:0', '-c:a', 'copy', '-movflags', '+faststart', '-y', output];
}

export function clampBitrate(format: AudioFormat, kbps: number): number {
  const opts = AUDIO_FORMATS[format].bitrates;
  if (!opts.length) return 0;
  return opts.reduce((best, b) => (Math.abs(b - kbps) < Math.abs(best - kbps) ? b : best), opts[0]!);
}
