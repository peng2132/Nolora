import { desktop } from './desktop';
import { getLocale, t } from './i18n';
import { problem, type NoteDocument, type Snapshot } from './types';

export type StoredEdit = 'saved' | 'unchanged' | 'draft';

/** Whether a note read from disk has edits waiting in a draft, which an edit from here would bypass. */
export const hasPendingDraft = (document: NoteDocument) => document.recovered || document.problem?.code === 'conflict';

/**
 * Changes a note that is not open: reads it, applies `edit` to its text and saves the result
 * against the revision it was read at, so a note changed meanwhile is refused (code `conflict`)
 * instead of overwritten. A note with a pending draft is left alone.
 */
export async function editStoredNote(session: string, path: string, edit: (text: string) => string | null): Promise<StoredEdit> {
  const document = await desktop.read(session, path, undefined, true);
  if (hasPendingDraft(document)) return 'draft';
  if (!document.writable) throw { code: 'readonly', message: t('error.noteReadOnly') };
  const text = edit(document.text);
  if (text === null || text === document.text) return 'unchanged';
  const snapshot: Snapshot = { path, text, draftId: document.draftId, editSeq: document.editSeq + 1,
    baseRevision: document.baseRevision, format: document.format };
  const commit = await desktop.save(session, snapshot);
  await desktop.confirm(session, snapshot.draftId, commit.id);
  return 'saved';
}

/** One line for the end of a toast about notes that could not be changed. */
export function failureSummary(failed: { path: string; error: unknown }[], drafts: string[]) {
  const parts: string[] = [];
  const list = new Intl.ListFormat(getLocale());
  const pathsOf = (paths: string[]) => {
    const preview = list.format(paths.slice(0, 3));
    return paths.length > 3 ? t('bulk.morePaths', { paths: preview }) : preview;
  };
  if (failed.length) {
    const conflict = failed.filter(item => problem(item.error).code === 'conflict').length;
    parts.push(t('bulk.writeFailures', { count: failed.length, paths: pathsOf(failed.map(item => item.path)) }));
    if (conflict) parts.push(t('bulk.conflicts', { count: conflict }));
  }
  if (drafts.length) parts.push(t('bulk.skippedDrafts', { count: drafts.length, paths: pathsOf(drafts) }));
  return parts.join(' ');
}
