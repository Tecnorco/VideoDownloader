import { IconRefresh, IconSearch, IconLock } from '../../ui/Icons';
import { HELP_URL } from '../../shared/constants';
import { openExtensionPage } from '../actions';

interface Props {
  scanning: boolean;
  cleared?: boolean;
  restricted: boolean;
  excluded: boolean;
  onRefresh(): void;
  onScanOnce(): void;
  onUnexclude(): void;
}

export function EmptyState({ scanning, cleared, restricted, excluded, onRefresh, onScanOnce, onUnexclude }: Props) {
  if (scanning) {
    return (
      <div className="empty" data-testid="empty-scanning">
        <IconRefresh size={26} className="spin empty-icon" />
        <p className="empty-title">Looking for videos…</p>
      </div>
    );
  }
  if (restricted) {
    return (
      <div className="empty" data-testid="empty-restricted">
        <IconLock size={26} className="empty-icon" />
        <p className="empty-title">Framedrop can't run on this page</p>
        <p className="empty-text">Chrome doesn't allow extensions on its own pages, the Chrome Web Store or some built-in viewers.</p>
      </div>
    );
  }
  if (excluded) {
    return (
      <div className="empty" data-testid="empty-excluded">
        <IconSearch size={26} className="empty-icon" />
        <p className="empty-title">Detection is turned off for this site</p>
        <p className="empty-text">You excluded this site in settings.</p>
        <div className="empty-actions">
          <button className="btn" onClick={onScanOnce}>Scan this page once</button>
          <button className="btn btn-ghost" onClick={onUnexclude}>Turn detection back on</button>
        </div>
      </div>
    );
  }
  if (cleared) {
    return (
      <div className="empty" data-testid="empty-cleared">
        <IconSearch size={26} className="empty-icon" />
        <p className="empty-title">List cleared</p>
        <p className="empty-text">New videos on this page will show up here. Press Refresh to list every video again.</p>
        <div className="empty-actions">
          <button className="btn" onClick={onRefresh}><IconRefresh size={14} />Refresh detection</button>
        </div>
      </div>
    );
  }
  return (
    <div className="empty" data-testid="empty">
      <IconSearch size={26} className="empty-icon" />
      <p className="empty-title">No downloadable videos detected on this page.</p>
      <p className="empty-text">
        Framedrop finds MP4, WebM, MOV, M4V and OGV files, HTML5 players, and unencrypted HLS (.m3u8) and DASH (.mpd) streams.
        If a video loads when you press play, start it and refresh.
      </p>
      <div className="empty-actions">
        <button className="btn btn-primary" onClick={onRefresh}><IconRefresh size={14} />Refresh detection</button>
        <button className="btn btn-ghost" onClick={() => openExtensionPage(HELP_URL)}>Help</button>
      </div>
    </div>
  );
}
