import { t } from './i18n';
import { useLocale } from './i18n/use-locale';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { Check, ChevronRight, FileText, X } from 'lucide-react';
import { TopicMarkerGlyph } from './graph-tools';
import { layoutGraph, topicTree } from './mind-map';
import type { GraphBlock, MindTopic, TopicMarker } from './note-blocks';
import { IconButton } from './ui';

export type OutlineActions = {
  rename(id: string, label: string): void;
  insert(id: string): void;
  indent(id: string): void;
  outdent(id: string): void;
  toggle(id: string): void;
  patch(id: string, change: Partial<MindTopic>): void;
  remove(id: string): void;
  select(id: string): void;
  close(): void;
};

type Row = {
  id: string; label: string; depth: number; children: number; collapsed: boolean; root: boolean;
  todo?: 'open' | 'done'; marker?: TopicMarker; tags?: string[]; hasNote?: boolean; progress?: { done: number; total: number };
};

function rows(block: GraphBlock) {
  const tree = topicTree(block);
  const progressById = new Map(layoutGraph(block).nodes.map(node => [node.id, node.topicView?.progress]));
  const list: Row[] = [];
  const walk = (id: string, depth: number) => {
    const topic = tree.topics.get(id);
    const children = tree.children.get(id) ?? [];
    const collapsed = !!topic?.topic?.collapsed && children.length > 0;
    list.push({
      id, label: topic?.label ?? '', depth, children: children.length, collapsed, root: depth === 0,
      todo: topic?.topic?.todo, marker: topic?.topic?.marker, tags: topic?.topic?.tags,
      hasNote: !!topic?.topic?.note, progress: progressById.get(id),
    });
    if (!collapsed) for (const child of children) walk(child, depth + 1);
  };
  for (const root of tree.roots) walk(root, 0);
  return list;
}

function OutlineRow({ row, focus, selected, actions, onFocused, move }: {
  row: Row; focus: boolean; selected: boolean; actions: OutlineActions; onFocused(): void; move(id: string, step: number): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    const element = input.current;
    if (element && document.activeElement !== element && element.value !== row.label) element.value = row.label;
  }, [row.label]);
  useLayoutEffect(() => {
    const element = input.current;
    if (!focus || !element) return;
    element.focus({ preventScroll: false });
    element.setSelectionRange(element.value.length, element.value.length);
    onFocused();
  }, [focus, onFocused]);
  const commit = () => {
    const value = input.current?.value ?? '';
    if (value !== row.label) actions.rename(row.id, value);
  };
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    event.stopPropagation();
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const run = (action: () => void) => { event.preventDefault(); commit(); action(); };
    if (event.key === 'Enter') run(() => actions.insert(row.id));
    else if (event.key === 'Tab' && event.shiftKey) run(() => actions.outdent(row.id));
    else if (event.key === 'Tab') run(() => actions.indent(row.id));
    else if (event.key === 'ArrowUp') run(() => move(row.id, -1));
    else if (event.key === 'ArrowDown') run(() => move(row.id, 1));
    else if (event.key === 'Escape') {
      // Esc abandons the rename, as it does on the canvas; blur then has nothing to commit.
      event.preventDefault();
      event.currentTarget.value = row.label;
      event.currentTarget.blur();
    }
    else if (event.key === 'Backspace' && !event.currentTarget.value && !row.root && !row.children) {
      event.preventDefault();
      move(row.id, -1);
      actions.remove(row.id);
    }
  }
  return <li className={'canvas-outline-row' + (row.root ? ' is-root' : '') + (selected ? ' is-selected' : '')}
    data-outline-id={row.id} data-done={row.todo === 'done' || undefined} style={{ paddingInlineStart: 10 + row.depth * 18 }}>
    {row.children > 0
      ? <button type="button" className="canvas-outline-toggle" aria-label={row.collapsed ? t('graph.expandChildTopicsLabel') : t('graph.collapseChildTopics')}
          aria-expanded={!row.collapsed} data-collapsed={row.collapsed || undefined}
          onMouseDown={event => event.preventDefault()} onClick={() => actions.toggle(row.id)}>
          <ChevronRight size={13} />
        </button>
      : <span className="canvas-outline-bullet" aria-hidden="true" />}
    {row.todo && <button type="button" className="canvas-outline-todo"
      data-done={row.todo === 'done' || undefined}
      aria-label={row.todo === 'done' ? t('graph.markAsIncomplete') : t('graph.markAsComplete')}
      onMouseDown={event => event.preventDefault()}
      onClick={() => actions.patch(row.id, { todo: row.todo === 'done' ? 'open' : 'done' })}>
      {row.todo === 'done' && <Check size={10} strokeWidth={2.8} />}
    </button>}
    {row.marker && <TopicMarkerGlyph marker={row.marker} size={12} />}
    <input ref={input} defaultValue={row.label} aria-label={t('graph.topic', { label: row.label || t('graph.newTopic') })} placeholder={t('graph.newTopic')} maxLength={160}
      onFocus={() => actions.select(row.id)} onBlur={commit} onKeyDown={keyDown}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
    {(row.progress?.total || row.tags?.length || row.hasNote) && <span className="canvas-outline-meta">
      {row.progress && row.progress.total > 0 && <span className="canvas-outline-progress">{row.progress.done}/{row.progress.total}</span>}
      {row.tags?.slice(0, 2).map(tag => <span key={tag} className="canvas-outline-tag">#{tag}</span>)}
      {row.hasNote && <FileText size={11} aria-label={t('graph.hasNotes')} />}
    </span>}
  </li>;
}

/** Feishu-style outline of a mind map: an indented, editable list kept in sync with the canvas. */
export const MindOutline = memo(function MindOutline({ block, focus, selectedId, onFocused, actions, state = 'open' }: {
  block: GraphBlock; focus: string | null; selectedId?: string | null; onFocused(): void; actions: OutlineActions; state?: 'open' | 'closed';
}) {
  useLocale();
  const list = useMemo(() => rows(block), [block]);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedId || !panel.current) return;
    if (panel.current.contains(document.activeElement)) return;
    panel.current.querySelector<HTMLElement>(`[data-outline-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId]);
  function move(id: string, step: number) {
    const index = list.findIndex(row => row.id === id);
    const next = list[index + step];
    if (!next) return;
    const element = panel.current?.querySelectorAll<HTMLInputElement>('.canvas-outline-row input')[index + step];
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }
  return <aside ref={panel} className="canvas-outline" data-state={state} inert={state === 'closed'} aria-label={t('editor.outline')}>
    <header>
      <strong>{t('editor.outline')}</strong>
      <span className="canvas-outline-hint">{t('graph.enterForSiblingTabIndentTabOutdent')}</span>
      <IconButton label={t('editor.closeOutline')} onClick={actions.close}><X size={15} /></IconButton>
    </header>
    <ul>
      {list.map(row => <OutlineRow key={row.id} row={row} focus={focus === row.id} selected={selectedId === row.id}
        actions={actions} onFocused={onFocused} move={move} />)}
    </ul>
  </aside>;
});
