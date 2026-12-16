import { useEffect, useState } from 'react';
import { usePopupData } from './usePopupData';
import { Header } from './components/Header';
import { VideoList } from './components/VideoList';
import { DownloadQueue } from './components/DownloadQueue';
import { EmptyState } from './components/EmptyState';
import { PermissionBanner } from './components/PermissionBanner';
import { clearVideos, openExtensionPage, openOptions, requestOrigins, startDownload } from './actions';
import { applyTheme } from '../ui/theme';
import { saveSettings } from '../shared/storage';
import { HELP_URL, PRIVACY_URL } from '../shared/constants';
import { hostnameOf } from '../shared/utilities';
import type { PostProcess } from '../shared/types';
import { IconAlert } from '../ui/Icons';

const BANNER_KEY = 'bannerDismissed';

export function App() {
  const { tabId, data, setData, error, setError, refresh, reloadAll } = usePopupData();
  const [toast, setToast] = useState<string>();
  const [bannerDismissed, setBannerDismissed] = useState(true);

  useEffect(() => {
    if (data) applyTheme(data.settings.theme);
  }, [data?.settings.theme]);

  useEffect(() => {
    void chrome.storage.local.get(BANNER_KEY).then((v) => setBannerDismissed(!!v[BANNER_KEY]));
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(undefined), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const onDownload = async (videoId: string, variantId: string | undefined, post?: PostProcess) => {
    if (tabId === undefined) return;
    try {
      await startDownload(tabId, videoId, variantId, post);
      setError(undefined);
    } catch (e) {
      setToast((e as { message?: string })?.message ?? 'Download could not start');
    }
  };

  const onClearVideos = async () => {
    if (tabId === undefined) return;
    try {
      const tab = await clearVideos(tabId);
      setData((prev) => (prev ? { ...prev, tab } : prev));
    } catch (e) {
      setToast((e as { message?: string })?.message ?? 'The list could not be cleared');
    }
  };

  if (error && !data) {
    return (
      <div className="popup">
        <Header count={0} scanning={false} onRefresh={() => void reloadAll()} onSettings={() => openOptions()} />
        <div className="error-box"><IconAlert size={16} /> {error.message}</div>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="popup">
        <Header count={0} scanning onRefresh={() => undefined} onSettings={() => openOptions()} />
      </div>
    );
  }

  const { tab, jobs, settings, hostAccess, processingAvailable } = data;
  const count = tab.items.filter((i) => i.availability === 'ok').length;
  const showBanner = !bannerDismissed && !hostAccess.site && !!hostAccess.sitePattern && settings.autoDetect && !tab.restricted && !tab.excluded;

  return (
    <div className="popup">
      <Header pageUrl={tab.pageUrl} count={count} scanning={tab.scanning} onRefresh={() => void refresh()} onSettings={() => openOptions()} />
      <main className="content">
        {showBanner && (
          <PermissionBanner
            pageUrl={tab.pageUrl}
            sitePattern={hostAccess.sitePattern!}
            onEnable={() => {
              void requestOrigins([hostAccess.sitePattern!]).then((ok) => {
                if (ok) {
                  setToast(`Automatic detection enabled on ${hostnameOf(tab.pageUrl)}`);
                  void reloadAll();
                }
              });
            }}
            onDismiss={() => {
              setBannerDismissed(true);
              void chrome.storage.local.set({ [BANNER_KEY]: true });
            }}
          />
        )}
        {error && <div className="error-box"><IconAlert size={16} /> {error.message}</div>}
        {tab.items.length > 0 && !tab.excluded && !tab.restricted ? (
          <VideoList videos={tab.items} onClear={() => void onClearVideos()} settings={settings} jobs={jobs} processingAvailable={processingAvailable} onDownload={onDownload} onToast={setToast} />
        ) : (
          <EmptyState
            scanning={tab.scanning}
            cleared={!!tab.cleared}
            restricted={tab.restricted}
            excluded={tab.excluded}
            onRefresh={() => void refresh()}
            onScanOnce={() => void refresh(true)}
            onUnexclude={() => {
              const host = hostnameOf(tab.pageUrl);
              void saveSettings({ excludedDomains: settings.excludedDomains.filter((d) => !(host === d || host.endsWith(`.${d}`))) }).then(() => reloadAll());
            }}
          />
        )}
        <DownloadQueue jobs={jobs} onError={setToast} />
      </main>
      <footer className="footer">
        <button className="link-btn" onClick={() => openOptions()}>Settings</button>
        {processingAvailable && <button className="link-btn" onClick={() => openExtensionPage('processing/processing.html')}>Convert a file</button>}
        <button className="link-btn" onClick={() => openExtensionPage(HELP_URL)}>Help</button>
        <button className="link-btn" onClick={() => openExtensionPage(PRIVACY_URL)}>Privacy</button>
      </footer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
