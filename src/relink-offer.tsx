import { t } from './i18n';
import { useRef, useState } from 'react';
import { isolateHistory } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { desktop } from './desktop';
import { editStoredNote, failureSummary, hasPendingDraft } from './note-edits';
import { inboundEdits, linksInto, relinkContext, relinkText, type Moves } from './relink-notes';
import { problem, type Note } from './types';
import { Modal } from './ui';

interface Plan {
  session: string;
  context: ReturnType<typeof relinkContext>;
  notes: string[];
  links: number;
  drafts: string[];
}

/**
 * After a note or folder moves, offers to point the links in other notes at its new place. The
 * count is shown first; nothing is written unless the user agrees.
 */
export function useRelinkOffer({ session, isCurrent, open, flush, notify, run }: {
  session: string | undefined;
  isCurrent(session: string): boolean;
  /** The open note and its editor. */
  open: () => { path: string; view: EditorView | null } | null;
  flush: () => Promise<void>;
  notify: (message: string) => void;
  run: (action: () => Promise<void>) => Promise<unknown>;
}) {
  const [offered, setPlan] = useState<Plan | null>(null);
  const plan = offered?.session === session ? offered : null;
  const latest = useRef(0);

  /** `before` is the catalog as it was before the move. */
  async function offer(id: string, before: Note[], moves: Moves) {
    if (!isCurrent(id)) return;
    const ask = ++latest.current;
    const context = relinkContext(before, moves);
    const candidates = before.filter(note => !moves.has(note.path) && linksInto(note, context));
    if (!candidates.length) return;
    const notes: string[] = [], drafts: string[] = [];
    let links = 0;
    for (const note of candidates) {
      if (!isCurrent(id) || ask !== latest.current) return;
      try {
        const current = open();
        let text: string;
        if (current?.path === note.path && current.view) text = current.view.state.doc.toString();
        else {
          const document = await desktop.read(id, note.path, undefined, true);
          if (hasPendingDraft(document)) { drafts.push(note.path); continue; }
          text = document.text;
        }
        const count = inboundEdits(text, note.path, context).length;
        if (count) { notes.push(note.path); links += count; }
      } catch { /* unreadable now; it is not offered */ }
    }
    if (!isCurrent(id) || ask !== latest.current) return;
    if (notes.length) setPlan({ session: id, context, notes, links, drafts });
    else if (drafts.length) notify(t('relink.linksInTheseNotesWereLeftAs', { value: failureSummary([], drafts) }));
  }

  async function apply(chosen: Plan) {
    setPlan(null);
    await run(async () => {
      if (!isCurrent(chosen.session)) return;
      let updated = 0;
      const failed: { path: string; error: unknown }[] = [], drafts = [...chosen.drafts];
      for (const path of chosen.notes) {
        try {
          const current = open();
          if (current?.path === path && current.view) {
            const { view } = current;
            const edits = inboundEdits(view.state.doc.toString(), path, chosen.context);
            if (!edits.length || view.state.readOnly) continue;
            view.dispatch({ changes: edits, userEvent: 'input', annotations: isolateHistory.of('full') });
            await flush();
            updated++;
          } else {
            const result = await editStoredNote(chosen.session, path, text => relinkText(text, path, chosen.context));
            if (result === 'saved') updated++;
            if (result === 'draft') drafts.push(path);
          }
        } catch (error) { failed.push({ path, error }); }
      }
      const rest = failureSummary(failed, drafts);
      notify([updated ? t('relink.updatedNotes', { count: updated }) : t('relink.noUpdates'), rest].filter(Boolean).join(' '));
    }).catch(error => notify(problem(error).message));
  }

  const dialog = <Modal open={!!plan} onOpenChange={value => { if (!value) setPlan(null); }} title={t('relink.updateLinks')}
    description={plan ? t('relink.confirm', { notes: plan.notes.length, links: plan.links }) : undefined}>
    {plan && <>
      <ul className="dialog-note-list">{plan.notes.slice(0, 8).map(path => <li key={path}>{path}</li>)}
        {plan.notes.length > 8 && <li>{t('relink.moreNotes', { count: plan.notes.length - 8 })}</li>}</ul>
      {plan.drafts.length > 0 && <p className="modal-description">{t('relink.pendingDrafts', { count: plan.drafts.length })}</p>}
      <div className="dialog-actions">
        <button type="button" className="button" onClick={() => setPlan(null)}>{t('relink.keepExistingLinks')}</button>
        <button type="button" className="button primary" autoFocus onClick={() => void apply(plan)}>{t('relink.updateLinks')}</button>
      </div>
    </>}
  </Modal>;

  return { offer, dialog };
}
