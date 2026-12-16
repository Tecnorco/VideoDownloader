import { IconBolt, IconX } from '../../ui/Icons';
import { hostnameOf } from '../../shared/utilities';

interface Props {
  pageUrl: string;
  sitePattern: string;
  onEnable(): void;
  onDismiss(): void;
}

/** Offers automatic detection for this site (optional host permission) – never requested silently. */
export function PermissionBanner({ pageUrl, onEnable, onDismiss }: Props) {
  return (
    <div className="banner" role="note">
      <IconBolt size={16} className="banner-icon" />
      <div className="banner-text">
        <strong>Detect videos automatically on {hostnameOf(pageUrl)}</strong>
        <span>Shows the badge without opening Framedrop and catches streams the player loads in the background.</span>
      </div>
      <div className="banner-actions">
        <button className="btn btn-sm btn-primary" onClick={onEnable}>Enable</button>
        <button className="btn btn-sm btn-ghost btn-icon" onClick={onDismiss} aria-label="Dismiss" title="Not now"><IconX size={13} /></button>
      </div>
    </div>
  );
}
