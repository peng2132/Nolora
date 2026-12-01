import { useState } from 'react';
import { Folder } from 'lucide-react';
import { t } from './i18n';
import type { BulkAction } from './navigation';
import type { NoteTarget } from './note-actions';
import type { Moves } from './relink-notes';
import { fileName, folderName, type Note } from './types';
import { Modal } from './ui';

export type MoveBatch = { moves: Moves; warnings: string[] };

/**
 * 移动到… / 移到废纸篓… / 收藏 for several notes at once. Each note goes through the same path as
 * when it is handled alone, one after another, and one toast sums up.
 */
export function useBulkActions({ vaultName, folders, target, move, trash, favorite, favorites, notify, catalog, offerRelink }: {
  vaultName: string; folders: string[];
  /** The current record of a note, or null when it is gone. */
  target: (path: string) => NoteTarget | null;
  move: (target: NoteTarget, folder: string, batch: MoveBatch) => Promise<boolean>;
  trash: (target: NoteTarget) => Promise<boolean>;
  favorite: (path: string) => Promise<boolean>;
  favorites: () => string[];
  notify: (message: string) => void;
  catalog: () => Note[];
  /** `before` is the catalog as it was before the first move. */
  offerRelink: (before: Note[], moves: Moves) => void;
}) {
  const [moving, setMoving] = useState<string[] | null>(null);
  const [trashing, setTrashing] = useState<string[] | null>(null);
  const [working, setWorking] = useState(false);

  async function each(paths: string[], step: (note: NoteTarget) => Promise<boolean | null>) {
    setWorking(true);
    let done = 0, failed = 0, skipped = 0;
    try {
      for (const path of paths) {
        const note = target(path);
        const result = note ? await step(note) : false;
        if (result === null) skipped++;
        else if (result) done++;
        else failed++;
      }
    } finally { setWorking(false); }
    return { done, failed, skipped };
  }
  const failedText = (count: number) => count ? t('bulk.failed', { count }) : '';

  async function moveAll(paths: string[], folder: string) {
    setMoving(null);
    const before = catalog();
    const batch: MoveBatch = { moves: new Map(), warnings: [] };
    const { done, failed, skipped } = await each(paths, note => folderName(note.path) === folder ? Promise.resolve(null) : move(note, folder, batch));
    notify([t('bulk.moved', { count: done, path: folder || vaultName }), failedText(failed),
      skipped ? t('bulk.alreadyHere', { count: skipped }) : '', ...new Set(batch.warnings)].filter(Boolean).join(' '));
    if (batch.moves.size) offerRelink(before, batch.moves);
  }

  async function trashAll(paths: string[]) {
    setTrashing(null);
    const { done, failed } = await each(paths, trash);
    notify([t('bulk.trashed', { count: done }), failedText(failed)].filter(Boolean).join(' '));
  }

  async function favoriteAll(paths: string[]) {
    const liked = new Set(favorites());
    const { done, failed, skipped } = await each(paths, note => liked.has(note.path) ? Promise.resolve(null) : favorite(note.path));
    notify([t('bulk.favorited', { count: done }), failedText(failed),
      skipped ? t('bulk.alreadyFavorited', { count: skipped }) : ''].filter(Boolean).join(' '));
  }

  function start(action: BulkAction, paths: string[]) {
    if (!paths.length || working) return;
    if (action === 'move') setMoving(paths);
    else if (action === 'trash') setTrashing(paths);
    else void favoriteAll(paths);
  }

  const targets = ['', ...[...folders].sort((a, b) => a.localeCompare(b, 'zh-CN'))];
  const dialogs = <>
    <Modal open={!!moving} onOpenChange={value => { if (!value) setMoving(null); }} title={t('bulk.moveTo', { count: moving?.length ?? 0 })}>
      <div className="dialog-list folder-choices">{moving && targets.map(folder => {
        const all = moving.every(path => folderName(path) === folder);
        return <button key={folder || '/'} disabled={working || all} style={{ paddingInlineStart: 10 + (folder ? folder.split('/').length : 0) * 14 }}
          onClick={() => void moveAll(moving, folder)}>
          <Folder size={17} />{folder ? fileName(folder) : vaultName}{all && <small>{t('app.currentLocation')}</small>}
        </button>;
      })}</div>
    </Modal>
    <Modal open={!!trashing} onOpenChange={value => { if (!value) setTrashing(null); }} title={t('note.trash')}
      description={trashing ? t('bulk.confirmTrash', { count: trashing.length }) : undefined}>
      <div className="dialog-actions"><button className="button" onClick={() => setTrashing(null)}>{t('common.cancel')}</button>
        <button className="button destructive" disabled={working} onClick={() => trashing && void trashAll(trashing)}>{t('note.trash')}</button></div>
    </Modal>
  </>;
  return { start, dialogs };
}
