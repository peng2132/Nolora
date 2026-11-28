import { desktop } from './desktop';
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
  if (!document.writable) throw { code: 'readonly', message: '这篇笔记是只读的' };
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
  if (failed.length) {
    const conflict = failed.filter(item => problem(item.error).code === 'conflict').length;
    parts.push(failed.length + ' 篇未能写入' + (conflict ? `（${conflict} 篇刚在别处改过）` : '') + '：'
      + failed.slice(0, 3).map(item => item.path).join('、') + (failed.length > 3 ? ' 等' : ''));
  }
  if (drafts.length) parts.push(drafts.length + ' 篇有待处理的草稿，已跳过：' + drafts.slice(0, 3).join('、') + (drafts.length > 3 ? ' 等' : ''));
  return parts.join('；');
}
