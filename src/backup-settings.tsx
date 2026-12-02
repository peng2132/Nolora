import { useEffect, useRef, useState } from 'react';
import { ArchiveRestore, Check, CircleCheck, Copy, LoaderCircle, RefreshCw } from 'lucide-react';
import { FolderOpenIcon } from './icons';
import { backupNow, updateBackup, useBackupConfig } from './backups';
import { desktop } from './desktop';
import { formatDate, t } from './i18n';
import { ToggleRow } from './style-controls';
import { problem, type Vault } from './types';

function CopyPathButton({ path, report }: { path: string; report(message: string): void }) {
  const [copied, setCopied] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => { attempt.current++; window.clearTimeout(timer.current); }, []);

  async function copy() {
    const id = ++attempt.current;
    window.clearTimeout(timer.current);
    try {
      await desktop.copyText(path);
      if (id !== attempt.current) return;
      report('');
      setCopied(true);
      timer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      if (id !== attempt.current) return;
      setCopied(false);
      report(problem(error).message);
    }
  }
  return <button type="button" className="button copy-restored-path" data-copied={copied} onClick={() => void copy()}>
    {copied ? <Check size={14} /> : <Copy size={14} />}
    <span><span aria-hidden={copied}>{t('common.copyPath')}</span><span aria-hidden={!copied}>{t('code.copied')}</span></span>
  </button>;
}

/** 自动备份 and 从备份恢复, in Settings → 存储与备份. */
export function BackupSettings({ vault, session, disabled, flush, notify, onOpenRestored }: {
  vault: Vault; session: string; disabled: boolean; flush: () => Promise<void>;
  notify?: (message: string) => void; onOpenRestored?: (path: string) => void;
}) {
  const config = useBackupConfig(vault.vaultId);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [restored, setRestored] = useState<{ path: string; files: number } | null>(null);
  const [note, setNote] = useState('');

  async function pick(enable = false) {
    setPicking(true);
    try {
      const dir = await desktop.pickBackupDir();
      if (dir) updateBackup(vault.vaultId, { dir, failed: 0, error: '', ...(enable ? { enabled: true } : {}) });
    } catch (error) { setNote(problem(error).message); }
    finally { setPicking(false); }
  }

  async function now() {
    setBusy(true);
    setNote('');
    const result = await backupNow(session, vault.vaultId, flush);
    setBusy(false);
    if (!result) return;
    if ('error' in result) {
      setNote(t('backup.failed', { detail: problem(result.error).message }));
      return;
    }
    const warning = result.unsaved ? t('backup.unsavedWarning', { detail: problem(result.unsaved).message }) : '';
    setNote([warning, t('backup.savedTo', { path: result.path })].filter(Boolean).join(' '));
    notify?.(warning || t('backup.backupComplete'));
  }

  async function restore() {
    setNote('');
    try {
      const result = await desktop.restoreBackup();
      if (result) setRestored(result);
    } catch (error) { setNote(problem(error).message); }
  }

  return <>
    <h4 className="mac-section-title">{t('backup.automaticBackups')}</h4>
    <div className="mac-group">
      <ToggleRow label={t('backup.backUpEntireLibraryZipOnSchedule')} checked={config.enabled} disabled={disabled || picking}
        onChange={enabled => {
          if (enabled && !config.dir) void pick(true);
          else updateBackup(vault.vaultId, { enabled });
        }} />
      <div className="mac-row">
        {config.dir
          ? <code className="settings-path" title={config.dir}>{config.dir}</code>
          : <span className="mac-row-label mac-row-empty">{t('backup.noBackupFolderSelected')}</span>}
        <button type="button" className="button" disabled={disabled || picking} onClick={() => void pick()}><FolderOpenIcon size={13} />{t('backup.choose')}</button>
      </div>
      <label className="mac-row">
        <span className="mac-row-label">{t('backup.frequency')}</span>
        <select className="mac-row-input" value={config.interval} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { interval: event.target.value === 'weekly' ? 'weekly' : 'daily' })}>
          <option value="daily">{t('backup.daily')}</option>
          <option value="weekly">{t('backup.weekly')}</option>
        </select>
      </label>
      <label className="mac-row">
        <span className="mac-row-label">{t('backup.backupsKeep')}</span>
        <input className="mac-row-input" type="number" min={1} max={200} value={config.keep} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { keep: Math.min(200, Math.max(1, Math.round(Number(event.target.value)) || 10)) })} />
      </label>
    </div>
    <p className="settings-note-tip">
      {config.last ? t('backup.lastDate', { date: formatDate(config.last, { dateStyle: 'short', timeStyle: 'short' }) }) : t('backup.noAutomaticBackup')}
      {config.error ? ' ' + t('backup.lastFailure', { detail: problem(config.error).message }) : ''}
      {' '}{t('backup.whenAppOpensOrReturnsForegroundMakes')}
    </p>
    <div className="settings-actions">
      <button type="button" className="button" disabled={disabled} onClick={() => void restore()}>
        <ArchiveRestore size={14} />{t('backup.restoreFromBackup')}
      </button>
      <button type="button" className="button" disabled={disabled || busy || !config.dir} onClick={() => void now()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}{t('backup.backUpNow')}
      </button>
    </div>
    {restored && <div className="settings-confirm restored-backup" role="status">
      <strong><CircleCheck size={16} /><span>{t('backup.restoredFiles', { count: restored.files, path: restored.path })}</span></strong>
      <p className="settings-note-tip">{t('backup.restoredFilesInNewFolderYourCurrent')}</p>
      <div className="settings-actions">
        <CopyPathButton key={restored.path} path={restored.path} report={setNote} />
        {onOpenRestored && <button type="button" className="button primary" onClick={() => { const path = restored.path; setRestored(null); onOpenRestored(path); }}>{t('backup.openAsLibrary')}</button>}
      </div>
    </div>}
    {note && <p className="settings-storage-status" role="status">{note}</p>}
  </>;
}
