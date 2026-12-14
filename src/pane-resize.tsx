import { t } from './i18n';
import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useStored } from './persisted';

export type Pane = 'sidebar' | 'list' | 'note';
export const minWritingWidth = 480;
const panes = {
  sidebar: { key: 'nolora.sidebar-width', variable: '--sidebar-width', get label() { return t('nav.resizeSidebar'); }, min: 184, max: 420, initial: 232 },
  list: { key: 'nolora.list-width', variable: '--list-width', get label() { return t('nav.resizeNoteList'); }, min: 200, max: 480, initial: 244 },
  note: { key: 'nolora.note-panel-width', variable: '--note-panel-width', get label() { return t('nav.resizeRightPanel'); }, min: 176, max: 420, initial: 216 },
} as const;
const isWidth = (value: unknown): value is number => typeof value === 'number' && value >= 120 && value <= 800;
const optionalWidth = (value: unknown): value is number | null => value === null || isWidth(value);

function Separator({ pane, width, commit, reset }: {
  pane: Pane; width: number; commit: (width: number) => void; reset?: () => void;
}) {
  const { label, variable, initial, min } = panes[pane];
  const right = pane === 'note';
  const drag = useRef<{ x: number; width: number; last: number; max: number; layout: HTMLElement | null } | null>(null);
  const limit = (available: number) => Math.max(min, Math.min(panes[pane].max,
    right ? available - minWritingWidth : Math.round(available / 2)));
  const max = limit(window.innerWidth);
  const clamp = (value: number, upper: number) => Math.round(Math.min(upper, Math.max(min, value)));

  function sizes(element: HTMLElement) {
    const layout = element.parentElement;
    if (!right) {
      // Stop the drag at the page edge instead of making the divider disappear on release.
      const page = layout?.querySelector<HTMLElement>(':scope > .work-area:not([hidden])');
      return { width, max: page ? Math.min(max, width + page.clientWidth - minWritingWidth) : max };
    }
    const panel = layout?.querySelector<HTMLElement>(':scope > .note-side-panel');
    if (!layout || !panel) return { width, max };
    const style = getComputedStyle(layout);
    const available = layout.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return { width: panel.offsetWidth, max: limit(available) };
  }

  useEffect(() => () => {
    if (right) drag.current?.layout?.style.removeProperty('--note-panel-drag-width');
  }, [right]);

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const delta = (event.clientX - drag.current.x) * (right ? -1 : 1);
    drag.current.last = clamp(drag.current.width + delta, drag.current.max);
    // Update the layout directly while dragging to keep the divider with the pointer.
    const owner = drag.current.layout;
    owner?.style.setProperty(right ? '--note-panel-drag-width' : variable, drag.current.last + 'px');
    event.currentTarget.setAttribute('aria-valuenow', String(drag.current.last));
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    if (drag.current.last !== drag.current.width) commit(drag.current.last);
    if (right) drag.current.layout?.style.removeProperty('--note-panel-drag-width');
    drag.current = null;
    event.currentTarget.removeAttribute('data-dragging');
  }

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      restore();
      return;
    }
    const size = sizes(event.currentTarget);
    const step = event.shiftKey ? 48 : 12;
    const offset = right ? -step : step;
    const next = event.key === 'ArrowLeft' ? size.width - offset : event.key === 'ArrowRight' ? size.width + offset
      : event.key === 'Home' ? min : event.key === 'End' ? size.max : null;
    if (next === null) return;
    event.preventDefault();
    commit(clamp(next, size.max));
  }

  function restore() {
    if (reset) reset();
    else commit(initial);
  }

  return <div className={'pane-resizer pane-resizer-' + pane} role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} title={t('nav.dragResizeDoubleClickReset')}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.setAttribute('data-dragging', 'true');
      const size = sizes(event.currentTarget);
      const layout = right ? event.currentTarget.parentElement : event.currentTarget.closest<HTMLElement>('.app-shell');
      drag.current = { x: event.clientX, ...size, last: size.width, layout };
      event.currentTarget.setAttribute('aria-valuemax', String(size.max));
      event.currentTarget.setAttribute('aria-valuenow', String(size.width));
    }}
    onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onDoubleClick={restore} onKeyDown={keydown} />;
}

/**
 * The saved widths are shared by the layouts that show each pane.
 */
export function usePaneWidths(shown: { sidebar: boolean; list: boolean; note: boolean }) {
  const [sidebar, setSidebar] = useStored<number>(panes.sidebar.key, panes.sidebar.initial, isWidth);
  const [list, setList] = useStored<number>(panes.list.key, panes.list.initial, isWidth);
  const [note, setNote] = useStored<number | null>(panes.note.key, null, optionalWidth);
  const fit = (pane: Pane, value: number) => Math.round(Math.min(panes[pane].max, Math.max(panes[pane].min, value)));
  const sidebarWidth = fit('sidebar', sidebar);
  const listWidth = fit('list', list);
  const noteWidth = fit('note', note ?? panes.note.initial);
  const separators: ReactNode[] = [];
  if (shown.sidebar) separators.push(<Separator key="sidebar" pane="sidebar" width={sidebarWidth} commit={setSidebar} />);
  if (shown.list) separators.push(<Separator key="list" pane="list" width={listWidth} commit={setList} />);
  return {
    sidebarWidth, listWidth,
    style: { '--sidebar-width': sidebarWidth + 'px', '--list-width': listWidth + 'px', '--min-writing-width': minWritingWidth + 'px',
      '--note-panel-width': noteWidth + 'px', '--note-panel-min': panes.note.min + 'px' } as CSSProperties,
    separator: separators,
    noteSeparator: shown.note && <Separator pane="note" width={noteWidth} commit={setNote} reset={() => setNote(null)} />,
  };
}
