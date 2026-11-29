import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, Check, CircleAlert, Columns3, Image, LayoutGrid, LoaderCircle, Network, Presentation, Workflow } from 'lucide-react';
import { mac, native } from './desktop';
import { deferredView } from './deferred-view';
import { t, type MessageKey } from './i18n';
import { prefersReducedMotion } from './motion';
import { blockName, type DataBlock, type GraphBlock, type NoteBlock } from './note-blocks';
import { Dialog } from './ui';

const GraphEditor = deferredView(() => import('./graph-workspace').then(module => module.GraphEditor));
const DataEditor = deferredView(() => import('./block-editor').then(module => module.DataEditor));
const glyphs = { board: Presentation, mind: Network, flow: Workflow, grid: LayoutGrid, gallery: Image, kanban: Columns3, calendar: CalendarDays };

export type BlockImages = {
  loadImage(target: string): Promise<string>;
  pickImage(): Promise<string | null>;
  saveImage?(file: Blob, name?: string): Promise<string | null>;
};

const openEdits = new Set<() => void>();

/**
 * For an editor that writes its text when it loses focus: `commit` is also called when the block is saved with the
 * keyboard, so the save includes what is being typed and the caret stays where it is.
 */
export function useCommitOnSave(commit: () => void) {
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => {
    const run = () => latest.current();
    openEdits.add(run);
    return () => { openEdits.delete(run); };
  }, []);
}

export function BlockWorkspace({ block, write, save, status, saveIssue, onSession, onReturn, loadImage, pickImage, saveImage }: BlockImages & {
  block: NoteBlock;
  write(block: NoteBlock): boolean;
  save(): Promise<void>;
  status: MessageKey | '';
  saveIssue?: string;
  onSession(finish: (() => boolean) | null): void;
  onReturn(): void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(block);
  const [written, setWritten] = useState(block);
  const [writeIssue, setWriteIssue] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  // Set when leaving failed because the block could not be written back, to offer a way out.
  const [stuck, setStuck] = useState(false);
  const mounted = useRef(true);
  const current = useRef(block);
  const lastWritten = useRef(block);
  const publishTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const actions = useRef({ write, save, onReturn });
  actions.current = { write, save, onReturn };

  const publish = useCallback(() => {
    window.clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    const next = current.current;
    if (next === lastWritten.current) {
      setWriteIssue(null);
      return true;
    }
    if (!actions.current.write(next)) {
      setWriteIssue(t('block.couldNotUpdateBlockInNote'));
      return false;
    }
    lastWritten.current = next;
    setWritten(next);
    setWriteIssue(null);
    return true;
  }, []);

  const change = useCallback((next: NoteBlock) => {
    // A file picker or upload started here can finish after this workspace has closed. Its result
    // must not be written into the note: by then the tracked range belongs to another block.
    if (!mounted.current || current.current === next) return;
    current.current = next;
    setDraft(next);
    // Each write serialises the whole block and re-renders its card in the note, so batch edits.
    if (publishTimer.current === undefined) publishTimer.current = window.setTimeout(publish, 900);
  }, [publish]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const discard = useCallback(() => {
    window.clearTimeout(publishTimer.current);
    publishTimer.current = undefined;
    current.current = lastWritten.current;
    actions.current.onReturn();
  }, []);

  const changeData = useCallback((update: (block: DataBlock) => DataBlock) => {
    if (current.current.kind === 'data') change(update(current.current));
  }, [change]);

  const returnToNote = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && dialog.current?.contains(focused) && focused.matches('input,textarea,[contenteditable=true]')) {
      focused.blur();
    }
    if (!publish()) {
      setStuck(true);
      return false;
    }
    actions.current.onReturn();
    return true;
  }, [publish]);

  const returnAndSave = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && dialog.current?.contains(focused) && focused.matches('input,textarea,[contenteditable=true]')) {
      focused.blur();
    }
    if (!publish()) {
      setStuck(true);
      return;
    }
    if (prefersReducedMotion()) {
      actions.current.onReturn();
      void actions.current.save();
      return;
    }
    if (closing) return;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
      // Anything typed while the workspace was fading out still counts.
      publish();
      actions.current.onReturn();
      void actions.current.save();
    }, 130);
  }, [closing, publish]);

  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  useLayoutEffect(() => {
    onSession(returnToNote);
    return () => {
      window.clearTimeout(publishTimer.current);
      publishTimer.current = undefined;
      onSession(null);
    };
  }, [onSession, returnToNote]);

  const saving = draft !== written || status === 'editor.unsaved' || status === 'editor.saving';
  const failed = !!writeIssue || status === 'editor.needsAttention';
  const name = blockName(draft);
  const canvasWorkspace = block.kind !== 'data';
  const Glyph = glyphs[draft.kind === 'data' ? (draft.views.find(view => view.id === draft.active) ?? draft.views[0]).type : draft.kind];
  const saveState = failed ? 'editor.saveFailed' : saving ? 'editor.saving' : status || 'editor.saved';
  const editorFallback = <div className="block-workspace-loading" role="status" aria-label={t('common.opening')}><LoaderCircle size={21} className="spin" /></div>;
  const saveBadge = <span className={'block-save-state' + (failed ? ' failed' : '')} role="status" title={writeIssue ?? saveIssue}>
    {failed ? <CircleAlert size={14} /> : saving ? <LoaderCircle size={14} className="spin" />
      : saveState === 'editor.saved' ? <Check size={15} className="save-check" /> : null}
    {t(saveState)}
  </span>;

  return <Dialog.Root open>
    <Dialog.Portal>
      <Dialog.Content ref={dialog} tabIndex={-1}
        className={'block-workspace' + (canvasWorkspace ? ' block-workspace-graph' : '') + (native && mac ? ' block-workspace-mac' : '')}
        data-closing={closing || undefined}
        aria-describedby={undefined}
        onPointerDownOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => event.preventDefault()}
        onOpenAutoFocus={event => { event.preventDefault(); dialog.current?.focus({ preventScroll: true }); }}
        onCloseAutoFocus={event => event.preventDefault()}
        onKeyDownCapture={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            event.stopPropagation();
            // Leaving the workspace commits the cell being typed by taking its focus away; saving must include it too.
            for (const commit of [...openEdits]) commit();
            if (publish()) void save();
            else setStuck(true);
          }
        }}>
        {canvasWorkspace ? <>
          {native && mac && <div className="graph-window-drag" data-tauri-drag-region aria-hidden="true" />}
          <div className="graph-workspace-controls">
            <Dialog.Title className="graph-workspace-title">{name}</Dialog.Title>
            {saveBadge}
          </div>
        </> : <header className="block-workspace-header" data-tauri-drag-region="deep">
          <button type="button" className="block-return" onClick={returnAndSave}>
            <ArrowLeft size={16} />{t('block.backNote')}
          </button>
          <Dialog.Title className="block-workspace-title">
            <Glyph size={17} aria-hidden="true" />{name}
          </Dialog.Title>
          {saveBadge}
        </header>}
        {stuck && <div className="block-stuck" role="alertdialog" aria-label={t('block.couldNotWriteChangesNote')}>
          <CircleAlert size={16} />
          <p>{t('block.theseChangesCouldNotBeWrittenNote')}</p>
          <button type="button" className="button" onClick={() => setStuck(false)}>{t('editor.continueEditing')}</button>
          <button type="button" className="button destructive" onClick={discard}>{t('block.discardTheseChangesAndGoBack')}</button>
        </div>}
        {block.kind === 'data' && draft.kind === 'data'
          ? <DataEditor fallback={editorFallback} draft={draft} setDraft={changeData} loadImage={loadImage} pickImage={pickImage} />
          : <GraphEditor fallback={editorFallback} initial={block as GraphBlock} onChange={change} onExit={returnAndSave}
            loadImage={loadImage} pickImage={pickImage} saveImage={saveImage} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
