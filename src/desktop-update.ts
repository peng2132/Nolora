import { useCallback, useEffect, useRef, useState } from 'react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { desktop, type DesktopUpdateInfo } from './desktop';

export const releasesUrl = 'https://github.com/peng2132/Nolora/releases';
const checkInterval = 6 * 60 * 60 * 1000;
type Status = 'idle' | 'checking' | 'current' | 'checkFailed' | 'available' | 'downloading' | 'installing' | 'installFailed';

export function useDesktopUpdate(installAfterSaving: (install: () => Promise<void>) => Promise<boolean>) {
  const [info, setInfo] = useState<DesktopUpdateInfo | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [progress, setProgress] = useState<number>();
  const [deferredVersion, setDeferredVersion] = useState<string>();
  const active = useRef(false);
  const pending = useRef(false);

  useEffect(() => {
    active.current = true;
    void desktop.updateInfo().then(value => {
      if (active.current) setInfo(value);
    }).catch(console.error);
    return () => { active.current = false; };
  }, []);
  useEffect(() => () => { void update?.close().catch(console.error); }, [update]);

  const checkNow = useCallback(async (manual: boolean) => {
    if (!info || pending.current) return;
    pending.current = true;
    setStatus('checking');
    try {
      const next = await check({ target: info.target ?? undefined, timeout: 15000 });
      if (!active.current) {
        await next?.close();
        return;
      }
      setUpdate(next);
      setStatus(next ? 'available' : 'current');
    } catch (error) {
      if (active.current) {
        setUpdate(null);
        setStatus('checkFailed');
      }
      if (manual) console.error(error);
    } finally {
      pending.current = false;
    }
  }, [info]);

  useEffect(() => {
    if (!info) return;
    const start = window.setTimeout(() => void checkNow(false), 5000);
    const interval = window.setInterval(() => void checkNow(false), checkInterval);
    return () => { window.clearTimeout(start); window.clearInterval(interval); };
  }, [info, checkNow]);

  async function install() {
    if (!info || !update || info.manualInstall || pending.current) return;
    pending.current = true;
    setProgress(undefined);
    setStatus('downloading');
    let total = 0;
    let loaded = 0;
    try {
      await update.download(event => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        if (event.event === 'Progress' && total > 0) {
          loaded += event.data.chunkLength;
          setProgress(Math.min(100, Math.floor(loaded * 100 / total)));
        }
      }, { timeout: 5 * 60 * 1000 });
      setStatus('installing');
      const installed = await installAfterSaving(async () => {
        await update.install();
        // The Windows installer exits the app and takes care of relaunching it.
        if (info.restartAfterInstall) await desktop.finishClose(true);
      });
      if (!installed) setStatus('installFailed');
    } catch (error) {
      console.error(error);
      setStatus('installFailed');
    } finally {
      pending.current = false;
    }
  }

  function openRelease() {
    if (!update) return;
    void desktop.openExternal(`${releasesUrl}/tag/v${encodeURIComponent(update.version)}`).catch(console.error);
  }

  return info ? {
    version: info.version,
    availableVersion: update?.version,
    noticeVersion: update?.version === deferredVersion ? undefined : update?.version,
    manualInstall: info.manualInstall,
    installing: status === 'downloading' || status === 'installing',
    status,
    progress,
    check: () => void checkNow(true),
    install: () => void install(),
    defer: () => setDeferredVersion(update?.version),
    openRelease,
  } : null;
}

export type DesktopUpdate = NonNullable<ReturnType<typeof useDesktopUpdate>>;
