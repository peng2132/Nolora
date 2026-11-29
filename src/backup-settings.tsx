import { useState } from 'react';
import { ArchiveRestore, LoaderCircle, RefreshCw } from 'lucide-react';
import { FolderOpenIcon } from './icons';
import { backupNow, updateBackup, useBackupConfig } from './backups';
import { desktop } from './desktop';
import { formatDate, t } from './i18n';
import { problem, type Vault } from './types';

/** 自动备份 and 从备份恢复, in Settings → 存储与备份. */
export function BackupSettings({ vault, session, disabled, flush, notify, onOpenRestored }: {
  vault: Vault; session: string; disabled: boolean; flush: () => Promise<void>;
  notify?: (message: string) => void; onOpenRestored?: (path: string) => void;
}) {
  const config = useBackupConfig(vault.vaultId);
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState<{ path: string; files: number } | null>(null);
  const [note, setNote] = useState('');

  async function pick() {
    try {
      const dir = await desktop.pickBackupDir();
      if (dir) updateBackup(vault.vaultId, { dir, failed: 0, error: '' });
    } catch (error) { setNote(problem(error).message); }
  }

  async function now() {
    setBusy(true);
    setNote('');
    const error = await backupNow(session, vault.vaultId, flush);
    setBusy(false);
    setNote(error ? t('backup.failed', { detail: problem(error).message }) : t('backup.savedTo', { path: config.dir }));
    if (!error) notify?.(t('backup.backupComplete'));
  }

  async function restore() {
    setNote('');
    try {
      const result = await desktop.restoreBackup();
      if (result) setRestored(result);
    } catch (error) { setNote(problem(error).message); }
  }

  return <section className="settings-storage-section">
    <div className="settings-storage-head"><strong>{t('backup.automaticBackups')}</strong></div>
    <label className="settings-toggle">
      {t('backup.backUpEntireLibraryZipOnSchedule')}
      <input type="checkbox" role="switch" className="sr-only" checked={config.enabled} disabled={disabled}
        onChange={event => {
          updateBackup(vault.vaultId, { enabled: event.target.checked });
          if (event.target.checked && !config.dir) void pick();
        }} />
      <span aria-hidden="true" />
    </label>
    <div className="settings-path-row">
      <code title={config.dir}>{config.dir || t('backup.noBackupFolderSelected')}</code>
      <button type="button" className="button" disabled={disabled} onClick={() => void pick()}><FolderOpenIcon size={13} />{t('backup.choose')}</button>
    </div>
    <div className="settings-field-grid">
      <label className="settings-field">
        <span>{t('backup.frequency')}</span>
        <select value={config.interval} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { interval: event.target.value === 'weekly' ? 'weekly' : 'daily' })}>
          <option value="daily">{t('backup.daily')}</option>
          <option value="weekly">{t('backup.weekly')}</option>
        </select>
      </label>
      <label className="settings-field">
        <span>{t('backup.backupsKeep')}</span>
        <input type="number" min={1} max={200} value={config.keep} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { keep: Math.min(200, Math.max(1, Math.round(Number(event.target.value)) || 10)) })} />
      </label>
    </div>
    <p className="settings-note-tip">
      {config.last ? t('backup.lastDate', { date: formatDate(config.last, { dateStyle: 'short', timeStyle: 'short' }) }) : t('backup.noAutomaticBackup')}
      {config.error ? ' ' + t('backup.lastFailure', { detail: problem(config.error).message }) : ''}
      {' '}{t('backup.whenAppOpensOrReturnsForegroundMakes')}
    </p>
    <div className="settings-backup-actions">
      <button type="button" className="button" disabled={disabled || busy || !config.dir} onClick={() => void now()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}{t('backup.backUpNow')}
      </button>
      <button type="button" className="button" disabled={disabled} onClick={() => void restore()}>
        <ArchiveRestore size={14} />{t('backup.restoreFromBackup')}
      </button>
    </div>
    {restored && <div className="settings-confirm" role="status">
      <strong>{t('backup.restoredFiles', { count: restored.files, path: restored.path })}</strong>
      <p className="settings-note-tip">{t('backup.restoredFilesInNewFolderYourCurrent')}</p>
      <div className="settings-backup-actions">
        <button type="button" className="button" onClick={() => void desktop.copyText(restored.path)}>{t('common.copyPath')}</button>
        {onOpenRestored && <button type="button" className="button primary" onClick={() => { const path = restored.path; setRestored(null); onOpenRestored(path); }}>{t('backup.openAsLibrary')}</button>}
      </div>
    </div>}
    {note && <p className="settings-storage-status" role="status">{note}</p>}
  </section>;
}
