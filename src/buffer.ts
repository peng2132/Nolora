import { useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { desktop } from './desktop';
import { exampleSession } from './examples';
import type { NoteDocument, Problem, Snapshot } from './types';
import { problem } from './types';

type Status = 'clean' | 'dirty' | 'saving' | 'error';
interface Buffer {
  session: string;
  document: NoteDocument;
  seq: number;
  saved: number;
  checked: number;
  view: EditorView | null;
  saving: Promise<void> | null;
  checking: Promise<void> | null;
  checkpointTimer?: number;
  saveTimer?: number;
  /** When the next autosave is due, so a draft is not written moments before the real save. */
  saveDue: number;
  issue: Problem | null;
}

/** A notice that does not stop the note from being edited and saved. */
const informational = (issue: Problem | null) => issue?.code === 'format';
const saveDelay = 2000;

function capture(buffer: Buffer): Snapshot {
  if (buffer.view?.composing) throw { code: 'composition', messageKey: 'error.finishComposition' } satisfies Problem;
  const { path, draftId, baseRevision, format, text } = buffer.document;
  return { path, draftId, baseRevision, format, editSeq: buffer.seq, text: buffer.view?.state.doc.toString() ?? text };
}

export function useNoteBuffer() {
  const active = useRef<Buffer | null>(null);
  const inspection = useRef(0);
  const [loaded, setLoaded] = useState<{ session: string; document: NoteDocument; version: number } | null>(null);
  const [status, setStatus] = useState<Status>('clean');
  const [issue, setIssue] = useState<Problem | null>(null);

  function clearTimers(buffer: Buffer) {
    window.clearTimeout(buffer.saveTimer);
    window.clearTimeout(buffer.checkpointTimer);
  }

  function load(session: string, document: NoteDocument | null) {
    if (active.current) clearTimers(active.current);
    active.current = document ? {
      session, document, seq: document.editSeq, saved: document.recovered ? -1 : document.editSeq,
      checked: document.editSeq, view: null, saving: null, checking: null, saveDue: 0, issue: document.problem,
    } : null;
    setLoaded(old => document ? { session, document, version: (old?.version ?? 0) + 1 } : null);
    setStatus(document?.problem && !informational(document.problem) ? 'error' : document?.recovered ? 'dirty' : 'clean');
    setIssue(document?.problem ?? null);
  }

  /**
   * Points the open buffer at the same note under a new path (rename, move). The editor stays
   * mounted, so the cursor, scroll position and undo history survive. Only valid once every edit
   * is saved: the new document starts a fresh draft.
   */
  function rebase(session: string, document: NoteDocument) {
    const buffer = active.current;
    if (!buffer || buffer.seq !== buffer.saved) {
      load(session, document);
      return;
    }
    clearTimers(buffer);
    buffer.checkpointTimer = undefined;
    buffer.saveTimer = undefined;
    active.current = { ...buffer, session, document, seq: document.editSeq, saved: document.editSeq,
      checked: document.editSeq, saving: null, checking: null, saveDue: 0, issue: document.problem };
    setLoaded(old => ({ session, document, version: old?.version ?? 1 }));
    setStatus(document.problem && !informational(document.problem) ? 'error' : 'clean');
    setIssue(document.problem);
  }

  function setBufferIssue(buffer: Buffer, error: Problem | null) {
    if (active.current !== buffer) return;
    buffer.issue = error;
    setIssue(error);
    if (error) setStatus('error');
  }

  async function checkpoint(buffer: Buffer): Promise<void> {
    if (buffer.checking) await buffer.checking;
    if (buffer.seq <= Math.max(buffer.checked, buffer.saved)) return;
    const snapshot = capture(buffer);
    const work = desktop.checkpoint(buffer.session, snapshot).then(() => { buffer.checked = snapshot.editSeq; });
    buffer.checking = work;
    try { await work; }
    finally { if (buffer.checking === work) buffer.checking = null; }
  }

  async function commit(buffer: Buffer, overwrite = false): Promise<void> {
    if (buffer.saving) return buffer.saving;
    if (buffer.seq === buffer.saved || !buffer.document.writable) return;
    const snapshot = capture(buffer);
    window.clearTimeout(buffer.saveTimer);
    buffer.saveTimer = undefined;
    if (active.current === buffer) setStatus('saving');
    const work = (async () => {
      await buffer.checking;
      const result = await desktop.save(buffer.session, snapshot, overwrite);
      await desktop.confirm(buffer.session, snapshot.draftId, result.id);
      buffer.document = { ...buffer.document, ...snapshot, baseRevision: result.revision, recovered: false, problem: null };
      buffer.saved = result.editSeq;
      setBufferIssue(buffer, null);
      if (active.current === buffer) setStatus(buffer.seq === buffer.saved ? 'clean' : 'dirty');
    })();
    buffer.saving = work;
    try { await work; }
    catch (error) {
      if (problem(error).code !== 'composition') setBufferIssue(buffer, problem(error));
      throw error;
    } finally { if (buffer.saving === work) buffer.saving = null; }
  }

  function scheduleCheckpoint(buffer: Buffer) {
    if (buffer.checkpointTimer !== undefined || buffer.seq <= Math.max(buffer.checked, buffer.saved)) return;
    buffer.checkpointTimer = window.setTimeout(async () => {
      buffer.checkpointTimer = undefined;
      if (active.current !== buffer) return;
      // The real save is about to run and covers these edits: a draft now would write the same text
      // twice. Autosave pauses during a conflict, so drafts keep flowing then.
      const saveSoon = buffer.saveTimer !== undefined && buffer.saveDue - Date.now() < 700
        && buffer.issue?.code !== 'conflict';
      if (saveSoon) {
        scheduleCheckpoint(buffer);
        return;
      }
      try {
        await checkpoint(buffer);
        scheduleCheckpoint(buffer);
      } catch (error) {
        if (problem(error).code === 'composition') scheduleCheckpoint(buffer);
        else setBufferIssue(buffer, problem(error));
      }
    }, 1850);
  }

  function scheduleSave(buffer: Buffer) {
    window.clearTimeout(buffer.saveTimer);
    buffer.saveDue = Date.now() + saveDelay;
    buffer.saveTimer = window.setTimeout(async () => {
      buffer.saveTimer = undefined;
      try {
        await buffer.saving;
        if (active.current !== buffer || buffer.saveTimer !== undefined || buffer.issue?.code === 'conflict') return;
        if (buffer.view?.composing) scheduleSave(buffer);
        else await commit(buffer);
      } catch { /* The buffer already exposes persistence errors. */ }
    }, saveDelay);
  }

  function changed(view: EditorView) {
    const buffer = active.current;
    if (!buffer || buffer.view !== view || !buffer.document.writable || buffer.session === exampleSession) return;
    buffer.seq++;
    if (!buffer.issue || informational(buffer.issue)) setStatus(buffer.saving ? 'saving' : 'dirty');
    scheduleCheckpoint(buffer);
    scheduleSave(buffer);
  }

  function attach(view: EditorView | null) {
    if (active.current) active.current.view = view;
  }

  async function flush() {
    const buffer = active.current;
    if (!buffer || buffer.session === exampleSession) return;
    if (buffer.view?.composing) capture(buffer);
    while (active.current === buffer && buffer.document.writable && buffer.seq !== buffer.saved) {
      await commit(buffer);
    }
  }

  function keepDraft() {
    const buffer = active.current;
    return buffer ? checkpoint(buffer) : Promise.resolve();
  }

  /**
   * Settles a conflict in favour of the editor: saves its text over whatever is on disk now. The
   * host files the displaced disk version in the note's history. Only ever called for the user's
   * explicit choice; every other save still refuses to replace a file that changed underneath it.
   */
  async function overwrite() {
    const buffer = active.current;
    if (!buffer || buffer.session === exampleSession || !buffer.document.writable) return;
    if (buffer.view?.composing) capture(buffer);
    // A save already on its way was not asked to overwrite: let it finish, then decide.
    while (buffer.saving) await buffer.saving.catch(() => {});
    if (active.current !== buffer) return;
    if (buffer.seq === buffer.saved) {
      if (buffer.issue?.code !== 'conflict') return;
      // Flagged while nothing was unsaved (the disk changed mid-composition): the text still has to be written.
      buffer.seq++;
    }
    await commit(buffer, true);
    // Edits made while the conflict was open are saved by the usual timer again.
    if (active.current === buffer && buffer.seq !== buffer.saved) scheduleSave(buffer);
  }

  async function inspectDisk(canReload: () => boolean) {
    const buffer = active.current;
    if (!buffer || buffer.session === exampleSession || buffer.saving || buffer.document.recovered) return false;
    const request = ++inspection.current;
    const { baseRevision } = buffer.document;
    const saved = buffer.saved;
    const current = () => request === inspection.current && active.current === buffer && !buffer.saving
      && buffer.saved === saved && buffer.document.baseRevision === baseRevision && canReload();
    const revision = await desktop.revision(buffer.session, buffer.document.path);
    if (!current() || revision === baseRevision) return false;
    if (buffer.seq !== buffer.saved || buffer.view?.composing) {
      setBufferIssue(buffer, { code: 'conflict', messageKey: 'error.externalEdit' });
      return false;
    }
    if (!revision) {
      setBufferIssue(buffer, { code: 'missing', messageKey: 'error.externalRemoval' });
      return false;
    }
    const document = await desktop.read(buffer.session, buffer.document.path);
    if (current() && buffer.seq === buffer.saved && !buffer.view?.composing) {
      load(buffer.session, document);
      return true;
    }
    return false;
  }

  return { active, loaded, status, issue, load, rebase, attach, changed, flush, keepDraft, overwrite, inspectDisk, capture: () => {
    const buffer = active.current;
    return buffer ? capture(buffer) : null;
  } };
}
