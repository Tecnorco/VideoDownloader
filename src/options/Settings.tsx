import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { getSettings, onSettingsChanged, resetSettings, saveSettings } from '../shared/storage';
import { sendMessage } from '../shared/messaging';
import type { PreferredResolution, Settings as SettingsT } from '../shared/types';
import { LIMITS, PRIVACY_URL } from '../shared/constants';
import { normalizeDomainInput } from '../shared/utilities';
import { applyTheme } from '../ui/theme';
import { Logo, IconX } from '../ui/Icons';

const ALL_SITES = ['http://*/*', 'https://*/*'];

function Row({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="row">
      <div className="row-text">
        <label htmlFor={htmlFor} className="row-label">{label}</label>
        {hint && <div className="row-hint">{hint}</div>}
      </div>
      <div className="row-control">{children}</div>
    </div>
  );
}

function Toggle({ id, checked, onChange, label }: { id: string; checked: boolean; onChange(v: boolean): void; label: string }) {
  return (
    <label className="switch" htmlFor={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="switch-track"><span className="switch-thumb" /></span>
    </label>
  );
}

export function Settings() {
  const [s, setS] = useState<SettingsT>();
  const [origins, setOrigins] = useState<string[]>([]);
  const [domainInput, setDomainInput] = useState('');
  const [domainError, setDomainError] = useState('');
  const [saved, setSaved] = useState(false);

  const loadOrigins = useCallback(async () => {
    const all = await chrome.permissions.getAll();
    setOrigins((all.origins ?? []).filter((o) => /^https?:|^\*:/.test(o)));
  }, []);

  useEffect(() => {
    void getSettings().then((v) => {
      setS(v);
      applyTheme(v.theme);
    });
    void loadOrigins();
    const off = onSettingsChanged((v) => setS(v));
    const onPerm = () => void loadOrigins();
    chrome.permissions.onAdded.addListener(onPerm);
    chrome.permissions.onRemoved.addListener(onPerm);
    return () => {
      off();
      chrome.permissions.onAdded.removeListener(onPerm);
      chrome.permissions.onRemoved.removeListener(onPerm);
    };
  }, [loadOrigins]);

  const update = async (patch: Partial<SettingsT>) => {
    const next = await saveSettings(patch);
    setS(next);
    if (patch.theme) applyTheme(next.theme);
    setSaved(true);
    setTimeout(() => setSaved(false), 1200);
  };

  if (!s) return null;
  const allSites = ALL_SITES.every((o) => origins.includes(o));
  const siteOrigins = origins.filter((o) => !ALL_SITES.includes(o));

  const toggleAllSites = async (on: boolean) => {
    if (on) await chrome.permissions.request({ origins: ALL_SITES });
    else await chrome.permissions.remove({ origins: ALL_SITES });
    await sendMessage({ type: 'HOST_ACCESS_CHANGED' }).catch(() => undefined);
    await loadOrigins();
  };

  const addDomain = () => {
    const d = normalizeDomainInput(domainInput);
    if (!d) {
      setDomainError('Enter a domain like example.com');
      return;
    }
    setDomainError('');
    setDomainInput('');
    void update({ excludedDomains: [...s.excludedDomains, d] });
  };

  return (
    <div className="page">
      <header className="page-header">
        <Logo size={30} />
        <div>
          <h1>Framedrop settings</h1>
          <p className="muted">Changes are saved automatically. {saved && <span className="saved" role="status">Saved</span>}</p>
        </div>
      </header>

      <section className="panel" aria-labelledby="general">
        <h2 id="general">General</h2>
        <Row label="Automatic detection" htmlFor="autoDetect" hint="Scan pages for videos as they load, on sites where you've allowed it (see Site access). When off, Framedrop scans only when you open it.">
          <Toggle id="autoDetect" label="Automatic detection" checked={s.autoDetect} onChange={(v) => void update({ autoDetect: v })} />
        </Row>
        <Row label="Show badge count" htmlFor="showBadge" hint="Number of videos found, on the toolbar icon.">
          <Toggle id="showBadge" label="Show badge count" checked={s.showBadge} onChange={(v) => void update({ showBadge: v })} />
        </Row>
        <Row label="Desktop notifications" htmlFor="notifications" hint="When a download completes or fails.">
          <Toggle id="notifications" label="Desktop notifications" checked={s.notifications} onChange={(v) => void update({ notifications: v })} />
        </Row>
        <Row label="Show preview clips" htmlFor="showPreviewClips" hint="Include tiny or looping background videos (usually decorative).">
          <Toggle id="showPreviewClips" label="Show preview clips" checked={s.showPreviewClips} onChange={(v) => void update({ showPreviewClips: v })} />
        </Row>
        <Row label="Theme" htmlFor="theme">
          <select id="theme" className="select" value={s.theme} onChange={(e) => void update({ theme: e.target.value as SettingsT['theme'] })}>
            <option value="system">Match system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </Row>
      </section>

      <section className="panel" aria-labelledby="downloads">
        <h2 id="downloads">Downloads</h2>
        <Row label="Save into folder" htmlFor="subfolder" hint="Inside your Chrome Downloads folder (Chrome doesn't let extensions choose other locations). Leave empty to save directly in Downloads.">
          <input id="subfolder" className="input" placeholder="e.g. Videos/Framedrop" defaultValue={s.downloadSubfolder}
            onBlur={(e) => void update({ downloadSubfolder: e.target.value })} />
        </Row>
        <Row label="Ask where to save each file" htmlFor="askWhereToSave" hint="Shows Chrome's Save As dialog for every download.">
          <Toggle id="askWhereToSave" label="Ask where to save each file" checked={s.askWhereToSave} onChange={(v) => void update({ askWhereToSave: v })} />
        </Row>
        <Row label="Preferred format" htmlFor="preferredFormat">
          <select id="preferredFormat" className="select" value={s.preferredFormat} onChange={(e) => void update({ preferredFormat: e.target.value as SettingsT['preferredFormat'] })}>
            <option value="any">No preference</option>
            <option value="mp4">MP4</option>
            <option value="webm">WebM</option>
          </select>
        </Row>
        <Row label="Preferred resolution" htmlFor="preferredResolution" hint="Used when several qualities are available. If it isn't offered, the closest lower one is chosen.">
          <select id="preferredResolution" className="select" value={String(s.preferredResolution)}
            onChange={(e) => {
              const v = e.target.value;
              void update({ preferredResolution: (v === 'highest' || v === 'lowest' ? v : Number(v)) as PreferredResolution });
            }}>
            <option value="highest">Highest available</option>
            <option value="2160">2160p (4K)</option>
            <option value="1440">1440p</option>
            <option value="1080">1080p (Full HD)</option>
            <option value="720">720p (HD)</option>
            <option value="480">480p</option>
            <option value="360">360p</option>
            <option value="lowest">Lowest available</option>
          </select>
        </Row>
        <Row label="One-click download" htmlFor="oneClickDownload" hint="Download the preferred quality straight away. Turn off to always choose a quality first.">
          <Toggle id="oneClickDownload" label="One-click download" checked={s.oneClickDownload} onChange={(v) => void update({ oneClickDownload: v })} />
        </Row>
        <Row label="Simultaneous downloads" htmlFor="maxConcurrent" hint="Further downloads wait in a queue.">
          <select id="maxConcurrent" className="select" value={s.maxConcurrent} onChange={(e) => void update({ maxConcurrent: Number(e.target.value) })}>
            {Array.from({ length: LIMITS.maxConcurrentMax }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
        <Row label="If a file with the same name exists" htmlFor="conflictAction">
          <select id="conflictAction" className="select" value={s.conflictAction} onChange={(e) => void update({ conflictAction: e.target.value as SettingsT['conflictAction'] })}>
            <option value="uniquify">Keep both (add a number)</option>
            <option value="overwrite">Replace the existing file</option>
            <option value="prompt">Ask me</option>
          </select>
        </Row>
        <Row label="Save HLS streams as MP4" htmlFor="hlsToMp4" hint="HLS streams made of .ts segments are repackaged to MP4 on your computer (no quality loss). Off: keep the .ts file.">
          <Toggle id="hlsToMp4" label="Save HLS streams as MP4" checked={s.hlsToMp4} onChange={(v) => void update({ hlsToMp4: v })} />
        </Row>
        <Row label="Parallel segment requests" htmlFor="segmentConcurrency" hint="For HLS/DASH. Lower this if a site rate-limits you.">
          <select id="segmentConcurrency" className="select" value={s.segmentConcurrency} onChange={(e) => void update({ segmentConcurrency: Number(e.target.value) })}>
            {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </Row>
      </section>

      <section className="panel" aria-labelledby="access">
        <h2 id="access">Site access</h2>
        <p className="muted">
          By default Framedrop only looks at a page when you click its icon. To detect videos automatically (badge count, streams loaded in
          the background), allow access to specific sites from the popup, or to all sites here. You can revoke access at any time.
        </p>
        <Row label="Allow on all sites" htmlFor="allSites" hint="Chrome will show a permission prompt. Needed for automatic detection everywhere.">
          <Toggle id="allSites" label="Allow on all sites" checked={allSites} onChange={(v) => void toggleAllSites(v)} />
        </Row>
        {siteOrigins.length > 0 && (
          <ul className="tag-list" aria-label="Sites with access">
            {siteOrigins.map((o) => (
              <li key={o} className="tag">
                {o.replace(/^\w+:\/\/|\/\*$/g, '')}
                <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Revoke ${o}`} onClick={() => void chrome.permissions.remove({ origins: [o] }).then(loadOrigins)}><IconX size={12} /></button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel" aria-labelledby="exclusions">
        <h2 id="exclusions">Website exclusions</h2>
        <p className="muted">Framedrop never scans these sites, even when you open it there (you can still scan once on request).</p>
        <form className="inline-form" onSubmit={(e) => { e.preventDefault(); addDomain(); }}>
          <input className="input" aria-label="Domain to exclude" placeholder="example.com" value={domainInput} onChange={(e) => setDomainInput(e.target.value)} />
          <button className="btn" type="submit">Add</button>
        </form>
        {domainError && <p className="error-text" role="alert">{domainError}</p>}
        {s.excludedDomains.length > 0 ? (
          <ul className="tag-list" aria-label="Excluded sites">
            {s.excludedDomains.map((d) => (
              <li key={d} className="tag">
                {d}
                <button className="btn btn-ghost btn-icon btn-sm" aria-label={`Remove ${d}`} onClick={() => void update({ excludedDomains: s.excludedDomains.filter((x) => x !== d) })}><IconX size={12} /></button>
              </li>
            ))}
          </ul>
        ) : <p className="muted small">No excluded sites.</p>}
      </section>

      <section className="panel" aria-labelledby="privacy">
        <h2 id="privacy">Privacy</h2>
        <ul className="checklist">
          <li>No tracking and no analytics – not even optional ones.</li>
          <li>No browsing history is collected or stored beyond the current tab's detected videos (cleared when the tab closes).</li>
          <li>Page contents are never sent anywhere. The only network requests Framedrop makes are to the video URLs you choose to download.</li>
          <li>Conversion and audio extraction run locally with WebAssembly. Your files never leave your computer.</li>
          <li>No remote code is loaded. Settings sync through your Chrome profile only.</li>
        </ul>
        <p><a href={chrome.runtime.getURL(PRIVACY_URL)} target="_blank" rel="noreferrer">Read the full privacy policy</a></p>
      </section>

      <section className="panel" aria-labelledby="about">
        <h2 id="about">Responsible use</h2>
        <p className="muted">
          Framedrop is for personal copies of content you own, public-domain or openly licensed material, and videos you have permission to
          download. It does not bypass DRM, encryption, paywalls or logins. Respect creators and each site's terms.
        </p>
        <button className="btn" onClick={() => { if (confirm('Reset all settings to defaults?')) void resetSettings().then(setS); }}>Reset settings</button>
      </section>
    </div>
  );
}
