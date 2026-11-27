import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, Check, CircleAlert, Columns3, Image, LayoutGrid, LoaderCircle, Network, Presentation, Workflow } from 'lucide-react';
import { mac, native } from './desktop';
import { prefersReducedMotion } from './motion';
import { blockName, type DataBlock, type GraphBlock, type NoteBlock } from './note-blocks';
import { Dialog } from './ui';

const GraphEditor = lazy(() => import('./graph-workspace').then(module => ({ default: module.GraphEditor })));
const DataEditor = lazy(() => import('./block-editor').then(module => ({ default: module.DataEditor })));
const glyphs = { board: Presentation, mind: Network, flow: Workflow, grid: LayoutGrid, gallery: Image, kanban: Columns3, calendar: CalendarDays };

export type BlockImages = {
  loadImage(target: string): Promise<string>;
  pickImage(): Promise<string | null>;
  saveImage?(file: Blob, name?: string): Promise<string | null>;
};

export function BlockWorkspace({ block, write, save, status, saveIssue, onSession, onReturn, loadImage, pickImage, saveImage }: BlockImages & {
  block: NoteBlock;
  write(block: NoteBlock): boolean;
  save(): Promise<void>;
  status: string;
  saveIssue?: string;
  onSession(finish: (() => boolean) | null): void;
  onReturn(): void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(block);
  const [written, setWritten] = useState(block);
  const [writeIssue, setWriteIssue] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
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
      setWriteIssue('无法更新笔记中的块');
      return false;
    }
    lastWritten.current = next;
    setWritten(next);
    setWriteIssue(null);
    return true;
  }, []);

  const change = useCallback((next: NoteBlock) => {
    if (current.current === next) return;
    current.current = next;
    setDraft(next);
    if (publishTimer.current === undefined) publishTimer.current = window.setTimeout(publish, 280);
  }, [publish]);

  const changeData = useCallback((update: (block: DataBlock) => DataBlock) => {
    if (current.current.kind === 'data') change(update(current.current));
  }, [change]);

  const returnToNote = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && dialog.current?.contains(focused) && focused.matches('input,textarea,[contenteditable=true]')) {
      focused.blur();
    }
    if (!publish()) return false;
    actions.current.onReturn();
    return true;
  }, [publish]);

  const returnAndSave = useCallback(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && dialog.current?.contains(focused) && focused.matches('input,textarea,[contenteditable=true]')) {
      focused.blur();
    }
    if (!publish()) return;
    if (prefersReducedMotion()) {
      actions.current.onReturn();
      void actions.current.save();
      return;
    }
    if (closing) return;
    setClosing(true);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined;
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

  const saving = draft !== written || status === '待保存' || status === '正在保存';
  const failed = !!writeIssue || status === '需要处理';
  const name = blockName(draft);
  const canvasWorkspace = block.kind !== 'data';
  const Glyph = glyphs[draft.kind === 'data' ? (draft.views.find(view => view.id === draft.active) ?? draft.views[0]).type : draft.kind];
  const saveState = failed ? '保存失败' : saving ? '正在保存' : status || '已保存';
  const saveBadge = <span className={'block-save-state' + (failed ? ' failed' : '')} role="status" title={writeIssue ?? saveIssue}>
    {failed ? <CircleAlert size={14} /> : saving ? <LoaderCircle size={14} className="spin" />
      : saveState === '已保存' ? <Check size={15} className="save-check" /> : null}
    {saveState}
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
            if (publish()) void save();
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
            <ArrowLeft size={16} />返回文档
          </button>
          <Dialog.Title className="block-workspace-title">
            <Glyph size={17} aria-hidden="true" />{name}
          </Dialog.Title>
          {saveBadge}
        </header>}
        <Suspense fallback={<div className="block-workspace-loading" role="status" aria-label="正在打开"><LoaderCircle size={21} className="spin" /></div>}>
          {block.kind === 'data' && draft.kind === 'data'
            ? <DataEditor draft={draft} setDraft={changeData} loadImage={loadImage} pickImage={pickImage} />
            : <GraphEditor initial={block as GraphBlock} onChange={change} onExit={returnAndSave} loadImage={loadImage} pickImage={pickImage} saveImage={saveImage} />}
        </Suspense>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
