import { useMemo, useState } from 'react';
import type { DetectedVideo, DownloadJob, PostProcess, Settings } from '../../shared/types';
import { formatBytes, formatDuration, hostnameOf } from '../../shared/utilities';
import { pickPreferredVariant } from '../../shared/variants';
import { IconDownload, IconFilm, IconLink, IconMusic, IconExternal, IconCheck } from '../../ui/Icons';
import { QualitySelector } from './QualitySelector';
import { OptionsMenu, type MenuItem } from './OptionsMenu';

interface Props {
  video: DetectedVideo;
  settings: Settings;
  jobs: DownloadJob[];
  processingAvailable: boolean;
  onDownload(videoId: string, variantId: string | undefined, post?: PostProcess): Promise<void>;
  onToast(msg: string): void;
}

const KIND_LABEL: Record<DetectedVideo['kind'], string> = { direct: '', hls: 'HLS', dash: 'DASH' };

export function VideoCard({ video, settings, jobs, processingAvailable, onDownload, onToast }: Props) {
  const preferred = useMemo(() => pickPreferredVariant(video.variants, settings), [video.variants, settings]);
  const requireChoice = !settings.oneClickDownload && video.variants.length > 1;
  const [selected, setSelected] = useState<string | undefined>(requireChoice ? undefined : preferred?.id);
  const [busy, setBusy] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const variant = video.variants.find((v) => v.id === selected) ?? (requireChoice ? undefined : preferred);
  const active = jobs.find((j) => j.videoId === video.id && ['queued', 'starting', 'downloading', 'paused', 'processing', 'saving'].includes(j.state));
  const done = jobs.find((j) => j.videoId === video.id && j.state === 'completed');
  const host = hostnameOf(variant?.url ?? video.url);
  const fmt = variant ? (variant.container === 'ts' && settings.hlsToMp4 ? 'MP4' : variant.container.toUpperCase()) : video.container.toUpperCase();
  const size = formatBytes(variant?.sizeBytes ?? video.sizeBytes, variant?.sizeEstimated);
  const pending = video.availability === 'pending';

  const run = async (post?: PostProcess, variantId = variant?.id) => {
    setBusy(true);
    try {
      await onDownload(video.id, variantId, post);
    } finally {
      setBusy(false);
    }
  };

  const audioVariant = video.variants.find((v) => !v.hasVideo && v.hasAudio);
  const menu: MenuItem[] = [
    {
      label: 'Copy video link',
      icon: <IconLink size={14} />,
      onSelect: () => {
        void navigator.clipboard.writeText(variant?.url ?? video.url).then(() => onToast('Link copied'));
      },
    },
  ];
  if (processingAvailable && variant) {
    menu.push({ label: 'Download audio as MP3', icon: <IconMusic size={14} />, onSelect: () => void run({ kind: 'extract-audio', format: 'mp3', bitrateKbps: 192 }, (audioVariant ?? variant).id) });
    menu.push({ label: 'Download audio as M4A', icon: <IconMusic size={14} />, onSelect: () => void run({ kind: 'extract-audio', format: 'm4a', bitrateKbps: 192 }, (audioVariant ?? variant).id) });
  }
  if (audioVariant) menu.push({ label: 'Download original audio track', icon: <IconMusic size={14} />, onSelect: () => void run(undefined, audioVariant.id) });
  if (video.kind === 'direct' && variant) {
    if (processingAvailable && variant.container !== 'mp4') menu.push({ label: 'Download & convert to MP4', icon: <IconFilm size={14} />, onSelect: () => void run({ kind: 'remux-mp4' }) });
    menu.push({ label: 'Open video in new tab', icon: <IconExternal size={14} />, onSelect: () => void chrome.tabs.create({ url: variant.url }) });
  }

  return (
    <li className="card" data-testid="video-card" data-kind={video.kind}>
      <div className="thumb">
        {video.thumbnail && !thumbFailed ? (
          <img src={video.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setThumbFailed(true)} />
        ) : (
          <IconFilm size={22} />
        )}
        {video.duration ? <span className="duration">{formatDuration(video.duration)}</span> : null}
      </div>
      <div className="card-body">
        <div className="card-title" title={video.title}>{video.title}</div>
        <div className="card-meta">
          <span className="chip chip-accent">{fmt}</span>
          {KIND_LABEL[video.kind] && <span className="chip">{KIND_LABEL[video.kind]}</span>}
          {variant?.label && variant.label !== 'Original' && variant.label.toUpperCase() !== fmt && video.variants.length <= 1 && <span className="meta-text">{variant.label}</span>}
          {size && video.variants.length <= 1 && <span className="meta-text">{size}</span>}
          <span className="meta-text meta-host" title={host}>{host}</span>
        </div>
        {pending ? (
          <div className="card-pending"><span className="dot-pulse" /> Reading stream details…</div>
        ) : (
          <div className="card-actions">
            {video.variants.length > 1 && (
              <QualitySelector variants={video.variants} value={variant?.id} onChange={setSelected} requireChoice={requireChoice} />
            )}
            <div className="card-buttons">
              <button className="btn btn-primary btn-download" onClick={() => void run()} disabled={busy || !variant}
                title={active ? 'Download again' : 'Download'} data-testid="download-button">
                {done && !active ? <IconCheck size={15} /> : <IconDownload size={15} />}
                {active ? (active.state === 'queued' ? 'Queued' : 'Downloading') : done ? 'Again' : 'Download'}
              </button>
              <OptionsMenu items={menu} />
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
