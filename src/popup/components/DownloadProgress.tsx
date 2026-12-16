import type { DownloadJob } from '../../shared/types';
import { formatBytes, formatEta, formatSpeed } from '../../shared/utilities';
import { IconAlert, IconCheck, IconFile, IconFolder, IconPause, IconPlay, IconRetry, IconX } from '../../ui/Icons';
import { cancelJob, openFile, pauseJob, removeJob, requestOrigins, resumeJob, retryJob, showInFolder } from '../actions';

const STATE_TEXT: Partial<Record<DownloadJob['state'], string>> = {
  queued: 'Waiting in queue',
  starting: 'Starting…',
  paused: 'Paused',
  processing: 'Processing',
  saving: 'Saving…',
  cancelled: 'Cancelled',
};

export function jobName(job: DownloadJob): string {
  return job.filename.split('/').pop() || job.title;
}

export function DownloadProgress({ job, onError }: { job: DownloadJob; onError(msg: string): void }) {
  const name = jobName(job);
  const pct = job.progress !== undefined ? Math.round(job.progress * 100) : undefined;
  const wrap = (p: Promise<unknown>) => void p.catch((e: { message?: string }) => onError(e?.message ?? 'Action failed'));
  const quality = job.postProcess.kind === 'extract-audio'
    ? `Audio · ${job.postProcess.format.toUpperCase()}`
    : job.variant.label === 'Original' ? (name.split('.').pop() ?? '').toUpperCase() : job.variant.label;

  if (job.state === 'completed') {
    return (
      <li className="job job-done" data-testid="job" data-state={job.state}>
        <div className="job-icon ok"><IconCheck size={14} /></div>
        <div className="job-main">
          <div className="job-status ok">Download completed</div>
          <div className="job-name" title={job.finalPath ?? name}>{name}</div>
          <div className="job-sub">{[formatBytes(job.fileSize ?? job.totalBytes), quality].filter(Boolean).join(' · ')}</div>
          {job.warning && <div className="job-warning">{job.warning}</div>}
        </div>
        <div className="job-actions">
          <button className="btn btn-sm" onClick={() => openFile(job)} disabled={!!job.warning?.startsWith('File was moved')} title="Open file"><IconFile size={13} />Open</button>
          <button className="btn btn-sm btn-ghost btn-icon" onClick={() => showInFolder(job)} title="Show in folder" aria-label="Show in folder"><IconFolder size={14} /></button>
          <button className="btn btn-sm btn-ghost btn-icon" onClick={() => wrap(removeJob(job.id))} title="Remove from list" aria-label="Remove from list"><IconX size={13} /></button>
        </div>
      </li>
    );
  }

  if (job.state === 'failed' || job.state === 'cancelled') {
    const origins = job.error?.code === 'NEEDS_HOST_PERMISSION' ? job.error.origins ?? [] : [];
    return (
      <li className="job job-failed" data-testid="job" data-state={job.state}>
        <div className={`job-icon ${job.state === 'failed' ? 'bad' : ''}`}>{job.state === 'failed' ? <IconAlert size={14} /> : <IconX size={14} />}</div>
        <div className="job-main">
          <div className={`job-status ${job.state === 'failed' ? 'bad' : ''}`}>{job.state === 'failed' ? 'Download failed' : 'Cancelled'}</div>
          <div className="job-name" title={name}>{name}</div>
          {job.error && <div className="job-error">{job.error.message}</div>}
        </div>
        <div className="job-actions">
          {origins.length > 0 ? (
            <button className="btn btn-sm btn-primary" onClick={() => {
              // permissions.request must run inside the click; retry once granted.
              void requestOrigins(origins).then((ok) => ok && wrap(retryJob(job.id)));
            }}>Allow & retry</button>
          ) : (
            <button className="btn btn-sm" onClick={() => wrap(retryJob(job.id))} title="Retry"><IconRetry size={13} />Retry</button>
          )}
          <button className="btn btn-sm btn-ghost btn-icon" onClick={() => wrap(removeJob(job.id))} title="Remove from list" aria-label="Remove from list"><IconX size={13} /></button>
        </div>
      </li>
    );
  }

  const bytes = job.totalBytes ? `${formatBytes(job.bytesReceived)} of ${formatBytes(job.totalBytes)}` : formatBytes(job.bytesReceived);
  const detail = job.state === 'downloading'
    ? [pct !== undefined ? `${pct}%` : '', bytes, formatSpeed(job.speedBps), formatEta(job.etaSeconds)].filter(Boolean).join(' · ')
    : job.state === 'processing'
      ? [job.phase, pct !== undefined ? `${pct}%` : ''].filter(Boolean).join(' · ')
      : STATE_TEXT[job.state] ?? '';
  // chrome.downloads.pause works for any in-progress download (canResume only describes paused/interrupted ones).
  const canPause = job.state === 'downloading' && !(job.mode === 'pipeline' && job.phase?.startsWith('Saving'));
  return (
    <li className="job" data-testid="job" data-state={job.state}>
      <div className="job-main">
        <div className="job-name" title={name}>{name}</div>
        <div className="job-sub">{quality}{job.state === 'downloading' && job.phase ? ` · ${job.phase}` : ''}</div>
        <div className={`progress ${pct === undefined && job.state !== 'paused' && job.state !== 'queued' ? 'indeterminate' : ''} ${job.state === 'paused' ? 'paused' : ''}`}
          role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="progress-bar" style={{ width: `${pct ?? 0}%` }} />
        </div>
        <div className="job-detail" data-testid="job-detail">{detail}</div>
      </div>
      <div className="job-actions">
        {job.state === 'paused' ? (
          <button className="btn btn-sm btn-ghost btn-icon" onClick={() => wrap(resumeJob(job.id))} title="Resume" aria-label="Resume"><IconPlay size={13} /></button>
        ) : (
          <button className="btn btn-sm btn-ghost btn-icon" onClick={() => wrap(pauseJob(job.id))} title="Pause" aria-label="Pause" disabled={!canPause}><IconPause size={13} /></button>
        )}
        <button className="btn btn-sm btn-ghost btn-icon btn-danger" onClick={() => wrap(cancelJob(job.id))} title="Cancel" aria-label="Cancel"><IconX size={13} /></button>
      </div>
    </li>
  );
}
