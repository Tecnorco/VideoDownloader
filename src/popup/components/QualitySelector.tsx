import type { VideoVariant } from '../../shared/types';
import { formatBytes } from '../../shared/utilities';

interface Props {
  variants: VideoVariant[];
  value?: string;
  onChange(id: string): void;
  requireChoice?: boolean;
}

export function variantText(v: VideoVariant): string {
  const size = formatBytes(v.sizeBytes, v.sizeEstimated);
  const fmt = v.container === 'ts' ? 'TS' : v.container.toUpperCase();
  return [v.label, fmt, size].filter(Boolean).join(' · ');
}

export function QualitySelector({ variants, value, onChange, requireChoice }: Props) {
  if (variants.length <= 1) {
    const v = variants[0];
    return v ? <span className="quality-static" title={v.codecs}>{variantText(v)}</span> : null;
  }
  return (
    <select className="select quality-select" aria-label="Quality" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      {requireChoice && !value && <option value="" disabled>Choose quality…</option>}
      {variants.map((v) => (
        <option key={v.id} value={v.id}>{variantText(v)}</option>
      ))}
    </select>
  );
}
