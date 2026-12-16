import { Logo, IconRefresh, IconSettings } from '../../ui/Icons';
import { hostnameOf } from '../../shared/utilities';

interface Props {
  pageUrl?: string;
  count: number;
  scanning: boolean;
  onRefresh(): void;
  onSettings(): void;
}

export function Header({ pageUrl, count, scanning, onRefresh, onSettings }: Props) {
  const host = hostnameOf(pageUrl);
  return (
    <header className="header">
      <div className="brand">
        <Logo />
        <div className="brand-text">
          <div className="brand-name">Framedrop</div>
          <div className="brand-site" title={pageUrl}>{host || 'This page'}</div>
        </div>
      </div>
      <div className="header-actions">
        <span className={`count ${count ? 'count-on' : ''}`} aria-live="polite" data-testid="video-count">
          {scanning && !count ? 'Scanning…' : `${count} video${count === 1 ? '' : 's'}`}
        </span>
        <button className="btn btn-ghost btn-icon" onClick={onRefresh} title="Refresh detection" aria-label="Refresh detection" disabled={scanning}>
          <IconRefresh className={scanning ? 'spin' : ''} />
        </button>
        <button className="btn btn-ghost btn-icon" onClick={onSettings} title="Settings" aria-label="Settings">
          <IconSettings />
        </button>
      </div>
    </header>
  );
}
