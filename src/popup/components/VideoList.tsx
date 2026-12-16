import { useState } from 'react';
import type { DetectedVideo, DownloadJob, PostProcess, Settings } from '../../shared/types';
import { IconAlert, IconLock } from '../../ui/Icons';
import { VideoCard } from './VideoCard';

interface Props {
  videos: DetectedVideo[];
  settings: Settings;
  jobs: DownloadJob[];
  processingAvailable: boolean;
  onDownload(videoId: string, variantId: string | undefined, post?: PostProcess): Promise<void>;
  onToast(msg: string): void;
  onClear(): void;
}

const UNAVAILABLE_TITLE: Record<string, string> = {
  drm: 'DRM-protected',
  encrypted: 'Encrypted stream',
  live: 'Live stream',
  'blob-only': 'Streaming player',
  unsupported: 'Unsupported format',
  error: "Couldn't load stream",
};

export function VideoList({ videos, settings, jobs, processingAvailable, onDownload, onToast, onClear }: Props) {
  const ok = videos.filter((v) => v.availability === 'ok' || v.availability === 'pending');
  const blocked = videos.filter((v) => v.availability !== 'ok' && v.availability !== 'pending');
  const [showBlocked, setShowBlocked] = useState(ok.length === 0);
  return (
    <>
      <div className="section-head">
        <span>On this page</span>
        <button className="link-btn" onClick={onClear} title="Hide these videos. New ones still appear; Refresh shows all again." data-testid="clear-videos">Clear list</button>
      </div>
      {ok.length > 0 && (
        <ul className="video-list" aria-label="Detected videos">
          {ok.map((v) => (
            <VideoCard key={v.id} video={v} settings={settings} jobs={jobs} processingAvailable={processingAvailable} onDownload={onDownload} onToast={onToast} />
          ))}
        </ul>
      )}
      {blocked.length > 0 && (
        <section className="blocked">
          <button className="blocked-toggle" onClick={() => setShowBlocked((s) => !s)} aria-expanded={showBlocked}>
            <IconAlert size={14} />
            {blocked.length} video{blocked.length === 1 ? '' : 's'} can't be downloaded
            <span className="blocked-caret">{showBlocked ? '▾' : '▸'}</span>
          </button>
          {showBlocked && (
            <ul className="blocked-list" data-testid="blocked-list">
              {blocked.map((v) => (
                <li key={v.id} className="blocked-item" data-availability={v.availability}>
                  {v.availability === 'drm' || v.availability === 'encrypted' ? <IconLock size={14} /> : <IconAlert size={14} />}
                  <div>
                    <div className="blocked-title">{UNAVAILABLE_TITLE[v.availability] ?? 'Not available'} · <span className="muted">{v.title}</span></div>
                    <div className="blocked-reason">{v.reason}</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
