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
  issue: Problem | null;
}

function capture(buffer: Buffer): Snapshot {
  if (buffer.view?.composing) throw { code: 'composition', message: '请先确认正在输入的文字' };
  const { path, draftId, baseRevision, format, text } = buffer.document;
  return { path, draftId, baseRevision, format, editSeq: buffer.seq, text: buffer.view?.state.doc.toString() ?? text };
}

export function useNoteBuffer() {
  const active = useRef<Buffer | null>(null);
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
      checked: document.editSeq, view: null, saving: null, checking: null, issue: document.problem,
    } : null;
    setLoaded(old => document ? { session, document, version: (old?.version ?? 0) + 1 } : null);
    setStatus(document?.problem ? 'error' : document?.recovered ? 'dirty' : 'clean');
    setIssue(document?.problem ?? null);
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

  async function commit(buffer: Buffer): Promise<void> {
    if (buffer.saving) return buffer.saving;
    if (buffer.seq === buffer.saved || !buffer.document.writable) return;
    const snapshot = capture(buffer);
    window.clearTimeout(buffer.saveTimer);
    buffer.saveTimer = undefined;
    if (active.current === buffer) setStatus('saving');
    const work = (async () => {
      await buffer.checking;
      const result = await desktop.save(buffer.session, snapshot);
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
    buffer.saveTimer = window.setTimeout(async () => {
      buffer.saveTimer = undefined;
      try {
        await buffer.saving;
        if (active.current !== buffer || buffer.saveTimer !== undefined || buffer.issue?.code === 'conflict') return;
        if (buffer.view?.composing) scheduleSave(buffer);
        else await commit(buffer);
      } catch { /* The buffer already exposes persistence errors. */ }
    }, 2000);
  }

  function changed(view: EditorView) {
    const buffer = active.current;
    if (!buffer || buffer.view !== view || !buffer.document.writable || buffer.session === exampleSession) return;
    buffer.seq++;
    if (!buffer.issue) setStatus(buffer.saving ? 'saving' : 'dirty');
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

  async function inspectDisk(canReload: () => boolean) {
    const buffer = active.current;
    if (!buffer || buffer.session === exampleSession || buffer.saving || buffer.document.recovered) return false;
    const revision = await desktop.revision(buffer.session, buffer.document.path);
    if (!canReload() || active.current !== buffer || buffer.saving || revision === buffer.document.baseRevision) return false;
    if (buffer.seq !== buffer.saved || buffer.view?.composing) {
      setBufferIssue(buffer, { code: 'conflict', message: '磁盘笔记已改变，本地编辑已保留' });
      return false;
    }
    if (!revision) {
      setBufferIssue(buffer, { code: 'missing', message: '笔记已在外部移动或删除' });
      return false;
    }
    const document = await desktop.read(buffer.session, buffer.document.path);
    if (canReload() && active.current === buffer && buffer.seq === buffer.saved && !buffer.view?.composing) {
      load(buffer.session, document);
      return true;
    }
    return false;
  }

  return { active, loaded, status, issue, load, attach, changed, flush, keepDraft, inspectDisk, capture: () => {
    const buffer = active.current;
    return buffer ? capture(buffer) : null;
  } };
}
