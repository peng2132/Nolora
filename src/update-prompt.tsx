import { ArrowUpCircle } from 'lucide-react';
import { deferredView } from './deferred-view';
import type { DesktopUpdate } from './desktop-update';
import { t } from './i18n';
import { useLocale } from './i18n/use-locale';
import { Modal } from './ui';
import './update-prompt.css';

const UpdateNotes = deferredView(() => import('./update-notes').then(module => module.UpdateNotes));

export function UpdateActions({ updater, onLater }: { updater: DesktopUpdate; onLater?: () => void }) {
  if (!updater.availableVersion || updater.installing || updater.status === 'checking') return null;
  return <div className="update-actions">
    <button type="button" className="button primary" onClick={updater.manualInstall ? updater.openRelease : updater.install}>
      {t(updater.manualInstall ? 'update.viewRelease' : 'update.install')}
    </button>
    {onLater && <button type="button" className="button" onClick={onLater}>{t('update.later')}</button>}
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
      <ArrowUpCircle className="update-card-mark" size={18} aria-hidden="true" />
      <div>
        <p className="update-card-title" role="status">{t('update.available', { version: updater.noticeVersion })}</p>
        <button type="button" className="text-button" aria-haspopup="dialog"
          onClick={event => showDetails(event.currentTarget)}>{t('update.releaseNotes')}</button>
      </div>
    </div>
    <UpdateProgress updater={updater} />
    <UpdateActions updater={updater} onLater={updater.defer} />
  </aside>;
}

export function UpdateDetails({ updater, opener, close }: { updater: DesktopUpdate; opener: HTMLButtonElement; close: () => void }) {
  useLocale();
  return <Modal open onOpenChange={open => { if (!open) close(); }} title={t('update.releaseNotes')}
    description={t('update.available', { version: updater.availableVersion })} className="update-notes-dialog"
    onCloseAutoFocus={event => {
      if (!opener.isConnected) return;
      event.preventDefault();
      opener.focus({ preventScroll: true });
    }}>
    {updater.notes?.trim()
      ? <UpdateNotes body={updater.notes} fallback={<p role="status">{t('common.reading')}</p>} />
      : <p className="update-notes-empty">{t('update.noNotes')}</p>}
    {updater.manualInstall && <p className="update-notes-empty">{t('update.msiLanguage')}</p>}
    <UpdateProgress updater={updater} />
    <div className="update-notes-footer">
      {!updater.manualInstall && (!updater.notes?.trim() || updater.status === 'installFailed') &&
        <button type="button" className="text-button" onClick={updater.openRelease}>{t('update.viewRelease')}</button>}
      <UpdateActions updater={updater} onLater={() => { updater.defer(); close(); }} />
    </div>
  </Modal>;
}
