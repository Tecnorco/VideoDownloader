/** Per-tab toolbar badge and icon. */

const ACTIVE_ICON = { 16: '/icons/icon-active-16.png', 32: '/icons/icon-active-32.png' };
const IDLE_ICON = { 16: '/icons/icon-idle-16.png', 32: '/icons/icon-idle-32.png' };

const lastShown = new Map<number, string>();

export async function updateBadge(tabId: number, count: number, showBadge: boolean): Promise<void> {
  const text = showBadge && count > 0 ? (count > 99 ? '99+' : String(count)) : '';
  const key = `${text}|${count > 0}`;
  if (lastShown.get(tabId) === key) return;
  lastShown.set(tabId, key);
  try {
    await Promise.all([
      chrome.action.setBadgeText({ tabId, text }),
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#1a73e8' }),
      chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' }),
      chrome.action.setIcon({ tabId, path: count > 0 ? ACTIVE_ICON : IDLE_ICON }),
      chrome.action.setTitle({ tabId, title: count > 0 ? `Framedrop – ${count} video${count === 1 ? '' : 's'} found` : 'Framedrop' }),
    ]);
  } catch {
    // Tab closed in the meantime.
    lastShown.delete(tabId);
  }
}

export function forgetBadge(tabId: number): void {
  lastShown.delete(tabId);
}
