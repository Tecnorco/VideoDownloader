import type { Settings, VideoVariant } from './types';

/** Pick the variant matching the user's preferences (format, then resolution). */
export function pickPreferredVariant(variants: VideoVariant[], settings: Pick<Settings, 'preferredFormat' | 'preferredResolution'>): VideoVariant | undefined {
  const withVideo = variants.filter((v) => v.hasVideo);
  let pool = withVideo.length ? withVideo : variants;
  if (settings.preferredFormat !== 'any') {
    const fmt = pool.filter((v) => v.container === settings.preferredFormat);
    if (fmt.length) pool = fmt;
  }
  if (!pool.length) return undefined;
  const byHeight = [...pool].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? b.sizeBytes ?? 0) - (a.bandwidth ?? a.sizeBytes ?? 0));
  const pref = settings.preferredResolution;
  if (pref === 'highest') return byHeight[0];
  if (pref === 'lowest') return byHeight[byHeight.length - 1];
  // Closest at or below the preference; otherwise the smallest above it.
  return byHeight.find((v) => v.height && v.height <= pref) ?? byHeight[byHeight.length - 1];
}
