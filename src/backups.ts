import { t } from './i18n';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { desktop, native } from './desktop';
import { exampleSession } from './examples';
import { problem, type Problem, type Vault } from './types';

export interface BackupConfig {
  enabled: boolean;
  dir: string;
  interval: 'daily' | 'weekly';
  keep: number;
  /** When the last backup finished, or 0. */
  last: number;
  /** When the last attempt failed, so a failing backup is not retried on every focus. */
  failed: number;
  error: string | Problem;
}

export const defaultBackup: BackupConfig = { enabled: false, dir: '', interval: 'daily', keep: 10, last: 0, failed: 0, error: '' };
const day = 86_400_000;
const keyOf = (vaultId: string) => 'nolora.backup.' + vaultId;
const listeners = new Set<() => void>();
const cache = new Map<string, BackupConfig>();

export function backupConfig(vaultId: string): BackupConfig {
  let config = cache.get(vaultId);
  if (!config) {
    try { config = { ...defaultBackup, ...JSON.parse(localStorage.getItem(keyOf(vaultId)) ?? '{}') as Partial<BackupConfig> }; }
    catch { config = defaultBackup; }
    if (!config.dir && config.enabled) config = { ...config, enabled: false };
    cache.set(vaultId, config);
  }
  return config;
}

export function updateBackup(vaultId: string, patch: Partial<BackupConfig>) {
  const next = { ...backupConfig(vaultId), ...patch };
  cache.set(vaultId, next);
  try { localStorage.setItem(keyOf(vaultId), JSON.stringify(next)); } catch { /* kept for this session */ }
  listeners.forEach(listener => listener());
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useBackupConfig = (vaultId: string) => useSyncExternalStore(subscribe, () => backupConfig(vaultId));

type BackupAttempt = { path: string; unsaved: Problem | null } | { error: Problem };
const running = new Map<string, Promise<BackupAttempt>>();

/** Attempts to save the open note, then backs up the disk files. The caller reports either failure. */
export function backupNow(session: string, vaultId: string, flush: () => Promise<void>): Promise<BackupAttempt | null> {
  const pending = running.get(vaultId);
  if (pending) return pending;
  const config = backupConfig(vaultId);
  if (!config.dir) return Promise.resolve(null);
  const attempt = (async (): Promise<BackupAttempt> => {
    let unsaved: Problem | null = null;
    try { await flush(); }
    catch (error) { unsaved = problem(error); }
    try {
      const result = await desktop.backupTo(session, config.dir, Math.max(1, config.keep));
      updateBackup(vaultId, { last: Date.now(), failed: 0, error: '' });
      return { path: result.path, unsaved };
    } catch (error) {
      const issue = problem(error);
      updateBackup(vaultId, { failed: Date.now(), error: issue });
      return { error: issue };
    }
  })().finally(() => { running.delete(vaultId); });
  running.set(vaultId, attempt);
  return attempt;
}

function due(config: BackupConfig) {
  if (!config.enabled || !config.dir) return false;
  const now = Date.now();
  if (config.failed && now - config.failed < 3_600_000) return false;
  return now - config.last >= (config.interval === 'weekly' ? 7 * day : day);
}

/** Backs the library up when a backup is due: on opening it and whenever the window comes back. */
export function useAutoBackup(vault: Vault | null, flush: () => Promise<void>, notify: (message: string) => void) {
  const latest = useRef({ flush, notify });
  latest.current = { flush, notify };
  const session = vault?.sessionId, vaultId = vault?.vaultId;
  useEffect(() => {
    if (!native || !session || !vaultId || session === exampleSession) return;
    let active = true;
    const check = () => {
      if (running.has(vaultId) || !due(backupConfig(vaultId))) return;
      void backupNow(session, vaultId, () => latest.current.flush()).then(result => {
        if (!active || !result) return;
        if ('error' in result) latest.current.notify(t('backup.automaticBackupFailed', { detail: problem(result.error).message }));
        else if (result.unsaved) latest.current.notify(t('backup.unsavedWarning', { detail: problem(result.unsaved).message }));
      });
    };
    // Not in the first seconds after opening: the library is still being read then.
    const timer = window.setTimeout(check, 8000);
    window.addEventListener('focus', check);
    return () => { active = false; window.clearTimeout(timer); window.removeEventListener('focus', check); };
  }, [session, vaultId]);
}
