import { useState } from 'react';
import { ArchiveRestore, LoaderCircle, RefreshCw } from 'lucide-react';
import { FolderOpenIcon } from './icons';
import { backupNow, updateBackup, useBackupConfig } from './backups';
import { desktop } from './desktop';
import { problem, type Vault } from './types';

const stamp = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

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
    setNote(error ? '备份失败：' + error : '已备份到 ' + config.dir);
    if (!error) notify?.('已完成备份');
  }

  async function restore() {
    setNote('');
    try {
      const result = await desktop.restoreBackup();
      if (result) setRestored(result);
    } catch (error) { setNote(problem(error).message); }
  }

  return <section className="settings-storage-section">
    <div className="settings-storage-head"><strong>自动备份</strong></div>
    <label className="settings-toggle">
      定期把整个笔记库备份为 ZIP
      <input type="checkbox" role="switch" className="sr-only" checked={config.enabled} disabled={disabled}
        onChange={event => {
          updateBackup(vault.vaultId, { enabled: event.target.checked });
          if (event.target.checked && !config.dir) void pick();
        }} />
      <span aria-hidden="true" />
    </label>
    <div className="settings-path-row">
      <code title={config.dir}>{config.dir || '尚未选择备份文件夹'}</code>
      <button type="button" className="button" disabled={disabled} onClick={() => void pick()}><FolderOpenIcon size={13} />选择…</button>
    </div>
    <div className="settings-field-grid">
      <label className="settings-field">
        <span>频率</span>
        <select value={config.interval} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { interval: event.target.value === 'weekly' ? 'weekly' : 'daily' })}>
          <option value="daily">每天</option>
          <option value="weekly">每周</option>
        </select>
      </label>
      <label className="settings-field">
        <span>保留份数</span>
        <input type="number" min={1} max={200} value={config.keep} disabled={disabled}
          onChange={event => updateBackup(vault.vaultId, { keep: Math.min(200, Math.max(1, Math.round(Number(event.target.value)) || 10)) })} />
      </label>
    </div>
    <p className="settings-note-tip">
      {config.last ? '上次备份：' + stamp.format(config.last) : '还没有自动备份过。'}
      {config.error ? ' 上次失败：' + config.error : ''}
      {' '}启动和回到窗口时，到期就会在后台备份，只在失败时提示。
    </p>
    <div className="settings-backup-actions">
      <button type="button" className="button" disabled={disabled || busy || !config.dir} onClick={() => void now()}>
        {busy ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}立即备份
      </button>
      <button type="button" className="button" disabled={disabled} onClick={() => void restore()}>
        <ArchiveRestore size={14} />从备份恢复…
      </button>
    </div>
    {restored && <div className="settings-confirm" role="status">
      <strong>已恢复 {restored.files} 个文件到 {restored.path}</strong>
      <p className="settings-note-tip">恢复的内容放在新文件夹里，当前笔记库没有改动。</p>
      <div className="settings-backup-actions">
        <button type="button" className="button" onClick={() => void desktop.copyText(restored.path)}>复制路径</button>
        {onOpenRestored && <button type="button" className="button primary" onClick={() => { const path = restored.path; setRestored(null); onOpenRestored(path); }}>打开为笔记库</button>}
      </div>
    </div>}
    {note && <p className="settings-storage-status" role="status">{note}</p>}
  </section>;
}
