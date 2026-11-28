import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useStored } from './persisted';

export type Pane = 'sidebar' | 'list';
const panes = {
  sidebar: { key: 'nolora.sidebar-width', label: '调整目录栏宽度', min: 184, max: 420 },
  list: { key: 'nolora.list-width', label: '调整笔记列表宽度', min: 200, max: 480 },
} as const;
const initial = 224;
const isWidth = (value: unknown): value is number => typeof value === 'number' && value >= 120 && value <= 800;

/**
 * The widths of the folder sidebar and the note list, which share one column of the window. Returns
 * the style for `.app-shell` that sizes that column for the pane on show, and the separator that drags its edge.
 * `pane` is null when neither is laid out as a column (focus mode, the graph without a sidebar).
 */
export function usePaneWidths(pane: Pane | null) {
  const [sidebar, setSidebar] = useStored<number>(panes.sidebar.key, initial, isWidth);
  const [list, setList] = useStored<number>(panes.list.key, initial, isWidth);
  const drag = useRef<{ x: number; width: number; last: number } | null>(null);
  if (!pane) return { style: undefined, separator: null };

  const { label, min } = panes[pane];
  // Never more than half the window, so the note itself always keeps room.
  const max = Math.max(min, Math.min(panes[pane].max, Math.round(window.innerWidth / 2)));
  const clamp = (value: number) => Math.round(Math.min(max, Math.max(min, value)));
  const width = clamp(pane === 'sidebar' ? sidebar : list);
  const commit = pane === 'sidebar' ? setSidebar : setList;

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    drag.current.last = clamp(drag.current.width + event.clientX - drag.current.x);
    // Written straight to the shell while dragging: rendering the whole window per pixel would lag behind the pointer.
    event.currentTarget.closest<HTMLElement>('.app-shell')?.style.setProperty('--sidebar-width', drag.current.last + 'px');
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    commit(drag.current.last);
    drag.current = null;
    event.currentTarget.removeAttribute('data-dragging');
  }

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey || event.altKey) return;
    const step = event.shiftKey ? 48 : 12;
    const next = event.key === 'ArrowLeft' ? width - step : event.key === 'ArrowRight' ? width + step
      : event.key === 'Home' ? min : event.key === 'End' ? max : event.key === 'Enter' ? initial : null;
    if (next === null) return;
    event.preventDefault();
    commit(clamp(next));
  }

  return {
    style: { '--sidebar-width': width + 'px' } as CSSProperties,
    separator: <div className="pane-resizer" role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} title="拖动调整宽度，双击恢复默认"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.setAttribute('data-dragging', 'true');
        drag.current = { x: event.clientX, width, last: width };
      }}
      onPointerMove={move} onPointerUp={finish} onPointerCancel={finish}
      onDoubleClick={() => commit(initial)} onKeyDown={keydown} />,
  };
}
