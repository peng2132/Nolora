import { ChevronRight, Download, ExternalLink, RotateCw } from 'lucide-react';
import appIcon from '../src-tauri/icons/128x128@2x.png';
import { deferredView } from './deferred-view';
import type { DesktopUpdate } from './desktop-update';
import { t } from './i18n';
import { useLocale } from './i18n/use-locale';
import { Modal } from './ui';
import './update-prompt.css';

const UpdateNotes = deferredView(() => import('./update-notes').then(module => module.UpdateNotes));

export function UpdateActions({ updater, onLater, compact = false }: { updater: DesktopUpdate; onLater?: () => void; compact?: boolean }) {
  if (!updater.availableVersion || updater.installing || updater.status === 'checking') return null;
  const ActionIcon = updater.manualInstall ? ExternalLink : RotateCw;
  const label = t(updater.manualInstall ? 'update.viewRelease' : 'update.install');
  const compactLink = compact && updater.manualInstall;
  const later = onLater && <button type="button" className="button quiet" onClick={onLater}>{t('update.later')}</button>;
  return <div className="update-actions">
    {!compact && later}
    <button type="button" className={compact ? 'button soft' : 'button primary'} aria-label={compactLink ? label : undefined}
      title={compactLink ? label : undefined} onClick={updater.manualInstall ? updater.openRelease : updater.install}>
      <ActionIcon size={15} aria-hidden="true" />
      {compactLink ? 'GitHub' : label}
    </button>
    {compact && later}
  </div>;
}

function UpdateProgress({ updater }: { updater: DesktopUpdate }) {
  const { status, progress } = updater;
  if (status !== 'checking' && status !== 'downloading' && status !== 'installing' && status !== 'installFailed') return null;
  return <div className="update-progress">
    <p role={status === 'installFailed' ? 'alert' : 'status'}>{t(`update.${status}`)}</p>
    {status === 'downloading' && <progress max={100} value={progress} aria-label={t('update.downloading')} />}
  </div>;
}

export function UpdateCard({ updater, showDetails }: { updater: DesktopUpdate; showDetails: (opener: HTMLButtonElement) => void }) {
  useLocale();
  if (!updater.noticeVersion) return null;
  return <aside className="update-card" aria-label={t('update.title')}>
    <div className="update-card-header">
      <Download className="update-card-mark" size={16} aria-hidden="true" />
      <p className="update-card-title" role="status">{t('update.available', { version: updater.noticeVersion })}</p>
    </div>
    <button type="button" className="update-details-link" aria-haspopup="dialog"
      onClick={event => showDetails(event.currentTarget)}>{t('update.releaseNotes')}<ChevronRight size={13} aria-hidden="true" /></button>
    <UpdateProgress updater={updater} />
    <UpdateActions updater={updater} onLater={updater.defer} compact />
  </aside>;
}

export function UpdateDetails({ updater, opener, close }: { updater: DesktopUpdate; opener: HTMLButtonElement; close: () => void }) {
  useLocale();
  return <Modal open onOpenChange={open => { if (!open) close(); }} title={t('update.releaseNotes')}
    description={`Nolora ${updater.availableVersion}`} icon={<img src={appIcon} alt="" width={40} height={40} />}
    className="update-notes-dialog"
    onCloseAutoFocus={event => {
      if (!opener.isConnected) return;
      event.preventDefault();
      opener.focus({ preventScroll: true });
    }}>
    <div className="update-notes-content" role="region" aria-label={t('update.releaseNotes')} tabIndex={0}>
      {updater.notes?.trim()
        ? <UpdateNotes body={updater.notes} fallback={<p role="status">{t('common.reading')}</p>} />
        : <p className="update-notes-empty">{t('update.noNotes')}</p>}
      {updater.manualInstall && <p className="update-notes-empty">{t('update.msiLanguage')}</p>}
    </div>
    <footer className="update-notes-footer">
      <UpdateProgress updater={updater} />
      {!updater.manualInstall && (!updater.notes?.trim() || updater.status === 'installFailed') &&
        <button type="button" className="text-button" onClick={updater.openRelease}>{t('update.viewRelease')}</button>}
      <UpdateActions updater={updater} onLater={() => { updater.defer(); close(); }} />
    </footer>
  </Modal>;
}
