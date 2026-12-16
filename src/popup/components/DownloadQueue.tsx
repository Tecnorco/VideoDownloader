import { useState } from 'react';
import type { DownloadJob } from '../../shared/types';
import { clearFinished } from '../actions';
import { DownloadProgress } from './DownloadProgress';

const ACTIVE = new Set(['queued', 'starting', 'downloading', 'paused', 'processing', 'saving']);
const RECENT_LIMIT = 4;

export function DownloadQueue({ jobs, onError }: { jobs: DownloadJob[]; onError(msg: string): void }) {
  const [expanded, setExpanded] = useState(false);
  const active = jobs.filter((j) => ACTIVE.has(j.state));
  const finished = jobs.filter((j) => !ACTIVE.has(j.state));
  if (!jobs.length) return null;
  const shown = expanded ? finished : finished.slice(0, RECENT_LIMIT);
  return (
    <section className="queue" aria-label="Downloads" data-testid="queue">
      <div className="section-head">
        <span>Downloads{active.length ? <span className="pill">{active.length} active</span> : null}</span>
        {finished.length > 0 && <button className="link-btn" onClick={() => void clearFinished()}>Clear finished</button>}
      </div>
      <ul className="job-list">
        {active.map((j) => <DownloadProgress key={j.id} job={j} onError={onError} />)}
        {shown.map((j) => <DownloadProgress key={j.id} job={j} onError={onError} />)}
      </ul>
      {finished.length > RECENT_LIMIT && (
        <button className="link-btn queue-more" onClick={() => setExpanded((e) => !e)}>
          {expanded ? 'Show less' : `Show ${finished.length - RECENT_LIMIT} more`}
        </button>
      )}
    </section>
  );
}
