/**
 * Popup data: initial POPUP_OPEN request + live updates over a port.
 * The popup is a pure view – closing it never affects downloads.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { PORT_NAMES } from '../shared/constants';
import { sendMessage, type PopupData, type PortMessage } from '../shared/messaging';
import type { UserError } from '../shared/types';
import { isUserError } from '../shared/errors';

async function resolveTabId(): Promise<number | undefined> {
  // ?tabId= lets the popup be opened as a page (keyboard users, automated tests).
  const fromQuery = Number(new URLSearchParams(location.search).get('tabId'));
  if (Number.isInteger(fromQuery) && fromQuery > 0) return fromQuery;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

export function usePopupData() {
  const [tabId, setTabId] = useState<number>();
  const [data, setData] = useState<PopupData>();
  const [error, setError] = useState<UserError>();
  const portRef = useRef<chrome.runtime.Port | null>(null);

  const load = useCallback(async () => {
    try {
      const id = await resolveTabId();
      if (id === undefined) throw { code: 'UNKNOWN', message: 'No active tab.' } satisfies UserError;
      setTabId(id);
      const d = await sendMessage({ type: 'POPUP_OPEN', tabId: id });
      setData(d);
      setError(undefined);
      return id;
    } catch (e) {
      setError(isUserError(e) ? e : { code: 'UNKNOWN', message: 'Framedrop could not start. Try reopening the popup.' });
      return undefined;
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let port: chrome.runtime.Port | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = (id: number) => {
      if (disposed) return;
      port = chrome.runtime.connect({ name: PORT_NAMES.popup });
      portRef.current = port;
      port.onMessage.addListener((msg: PortMessage) => {
        if (msg.type !== 'STATE') return;
        setData((prev) => (prev ? { ...prev, jobs: msg.jobs, ...(msg.tab ? { tab: msg.tab } : {}) } : prev));
      });
      // The service worker can restart (e.g. after an update); reconnect.
      port.onDisconnect.addListener(() => {
        if (!disposed) retry = setTimeout(() => connect(id), 500);
      });
      port.postMessage({ type: 'SUBSCRIBE', tabId: id } satisfies PortMessage);
    };
    void load().then((id) => {
      if (id !== undefined) connect(id);
    });
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      port?.disconnect();
    };
  }, [load]);

  const refresh = useCallback(async (force = false) => {
    if (tabId === undefined) return;
    setData((prev) => (prev ? { ...prev, tab: { ...prev.tab, scanning: true } } : prev));
    try {
      const tab = await sendMessage({ type: 'REFRESH', tabId, force });
      setData((prev) => (prev ? { ...prev, tab } : prev));
    } catch (e) {
      setError(isUserError(e) ? e : undefined);
    }
  }, [tabId]);

  const reloadAll = useCallback(async () => {
    await load();
  }, [load]);

  return { tabId, data, setData, error, setError, refresh, reloadAll };
}
