import { t } from './i18n';
import { useLocale } from './i18n/use-locale';
import {
  createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  BaseEdge, EdgeLabelRenderer, Handle, Position, useStore, useStoreApi, useUpdateNodeInternals,
  type Edge, type EdgeProps, type InternalNode, type Node, type NodeHandle, type NodeProps,
} from '@xyflow/react';
import {
  BetweenHorizontalEnd, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, Ellipsis,
  ExternalLink, FileText, GitBranchPlus, Link2, LockOpen, Plus, RotateCw, Trash2, Type,
} from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import { BlockImage } from './block-image';
import type { BlockImages } from './block-workspace';
import { desktop } from './desktop';
import {
  edgeGeometry, labelLayout, nodePort, nodeRect, rotate, shapeTextColor, type Rect,
} from './graph-geometry';
import { isFreeLine } from './graph-selection';
import { ShapeArt } from './graph-shape-picker';
import { isGraphShape } from './graph-shapes';
import { layoutDecorations, layoutGraph, topicLayout, topicLines, topicTextWidth, type LayoutNode, type TopicAction } from './mind-map';
import { canvasKeys, topicKeys } from './graph-shortcuts';
import { CanvasToolbar, EdgeActions, MindStructurePicker, NodeActions, TopicMarkerGlyph, TopicMetaPanel, type Obstacles } from './graph-tools';
import {
  nodeSize, ports, stickyNoteColor,
  type GraphBlock, type GraphEdge, type GraphKind, type GraphNode, type LineStyle, type MindLayout, type MindTopic, type Point,
  type Port,
} from './note-blocks';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';

/**
 * `primed` actions belong to an invisible, focused field on the single selected item: the first typed character
 * (or IME composition) calls `begin` and turns that same field into the editor, so composition never changes element.
 * `finish(null)` abandons the edit. `size` reports text that is still being composed, so the item can make room for
 * it without that text becoming the label.
 */
export type LabelActions = {
  change(label: string): void; finish(label: string | null): void; insert?(action: TopicAction): void;
  primed?: boolean; begin?(label: string): void; size?(label: string): void;
};
type PointerStart = ReactPointerEvent<HTMLButtonElement>;

export type CanvasNode = Node<{
  node: LayoutNode;
  loadImage: BlockImages['loadImage'];
  label?: LabelActions;
  prime?: LabelActions;
  editable: boolean;
  controls?: boolean;
  fresh?: boolean;
  locked?: boolean;
  /** Locks the item, or unlocks it when it is locked. */
  lock?(): void;
  /** Ports already used by connectors, space separated. */
  linked?: string;
  quickAdd?(port: Port): void;
  change(change: Partial<GraphNode>): void;
  edit(): void;
  duplicate(): void;
  stack(front: boolean): void;
  remove(): void;
  adjust(event: PointerStart, corner: Point | 'rotate'): void;
  topic?: {
    insert(action: TopicAction): void;
    fold(): void;
    structure(layout: MindLayout | undefined): void;
    patch(change: Partial<MindTopic>): void;
    relate(): void;
  };
}, 'diagram' | 'edge-anchor'>;

export type CanvasEdge = Edge<{
  edge: GraphEdge;
  kind: GraphKind;
  controls: boolean;
  draft: boolean;
  label?: LabelActions;
  prime?: LabelActions;
  locked?: boolean;
  /** Locks the connector, or unlocks it when it is locked. */
  lock(): void;
  change(change: Partial<GraphEdge>): void;
  /** Changes single style properties: unlike `change`, what is given is merged into the stored style. */
  restyle(change: LineStyle): void;
  edit(): void;
  remove(): void;
  bend(event: ReactPointerEvent<Element>, at: Point, direct?: boolean): void;
  /** Drags a free-standing line, and the selection it is part of, across the canvas. */
  move(event: ReactPointerEvent<Element>): void;
}, 'connector'>;

/** The one selected item (if exactly one) and whether the select tool is active; drives the type-to-edit field. */
export type CanvasFacts = {
  sole: string | null;
  active: boolean;
  searchMatches?: ReadonlySet<string> | null;
  relatingFrom?: string | null;
  onExport?(mode: 'download' | 'copy', scope: 'all' | 'selection'): void;
};
export type CanvasFactStore = { get(): CanvasFacts; set(next: CanvasFacts): void; subscribe(listener: () => void): () => void };

/**
 * Nodes and edges subscribe to the single fact they render from. A plain context value would re-render every
 * item on each selection change, Space press or right-click.
 */
export function createCanvasStore(initial: CanvasFacts): CanvasFactStore {
  let facts = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => facts,
    set(next) {
      if (next === facts) return;
      facts = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const CanvasState = createContext<CanvasFactStore>(createCanvasStore({ sole: null, active: false }));

/** `select` must return a primitive so an unchanged fact keeps the item from re-rendering. */
function useCanvasFact<T extends string | boolean | undefined>(select: (facts: CanvasFacts) => T): T {
  const store = useContext(CanvasState);
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}

const composingKey = (event: ReactKeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

function DiagramLabel({ value, actions, name, className, placeholder, area, note, limit = 160 }: {
  value: string; actions: LabelActions; name: string; className: string; placeholder?: string; area?: boolean; note?: boolean;
  limit?: number;
}) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const latest = useRef(actions);
  latest.current = actions;
  const composing = useRef(false);
  const typed = useRef(false);
  const finished = useRef(false);
  // True while the editor is open only because a composition began in the primed field and nothing was entered yet.
  const composed = useRef(false);
  const beforeComposition = useRef('');
  const primed = !!actions.primed;
  const fit = () => {
    const element = input.current;
    if (!area || note || !element || latest.current.primed) return;
    element.style.height = 'auto';
    element.style.height = element.scrollHeight + 'px';
  };
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    if (primed) {
      element.value = '';
      element.style.height = '';
      typed.current = false;
      finished.current = false;
      composed.current = false;
      // Defer focusing the primed field by a frame so Enter/blur completion doesn't immediately steal focus mid-keystroke.
      const raf = requestAnimationFrame(() => {
        if (!latest.current.primed || !input.current) return;
        const active = document.activeElement, surface = input.current.closest('.block-canvas');
        // Focus resting nowhere, on the canvas or on a container around it (the workspace dialog right after opening)
        // is the canvas's own keyboard focus. The field must hold it before the first key: otherwise no IME is
        // engaged and the first key of a Chinese word arrives as a bare letter.
        if (!active || active === document.body || (surface && active.contains(surface))
          || (active.closest('.block-canvas') && !active.closest('.canvas-outline')
            && !active.matches('input,textarea,select,[contenteditable=true]'))) input.current.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(raf);
    }
    finished.current = false;
    if (!typed.current) {
      element.value = value;
      element.focus({ preventScroll: true });
      element.select();
    }
    fit();
    // Only the primed → editing transition matters here; `value` is read once when editing starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [primed]);
  useEffect(() => {
    const element = input.current;
    // A field removed while editing (the node scrolled out of a culled canvas) gets no blur; keep what was typed.
    // Still being in the document means this is not a removal (a development-mode effect replay, for one).
    return () => {
      if (!element || element.isConnected || latest.current.primed || finished.current) return;
      finished.current = true;
      latest.current.finish(element.value);
    };
  }, []);
  function begin(text: string) {
    typed.current = true;
    latest.current.begin?.(text);
  }
  const Field = area ? 'textarea' : 'input';
  return <Field ref={(element: HTMLInputElement | HTMLTextAreaElement | null) => { input.current = element; }}
    className={className + ' nodrag nopan' + (area ? ' nowheel' : '') + (primed ? ' is-primed' : '')}
    data-primed={primed ? '' : undefined} rows={area && !note ? 1 : undefined}
    aria-label={primed ? t('graph.typeEdit', { name }) : name} placeholder={primed ? undefined : placeholder} maxLength={limit} defaultValue={primed ? '' : value}
    onChange={event => {
      if (latest.current.primed) {
        const text = event.currentTarget.value;
        if (!composing.current && (!text || /^[\r\n]+$/.test(text))) {
          event.currentTarget.value = '';
          return;
        }
        if (!composing.current) begin(text);
        return;
      }
      // Text still being composed is not the label yet, but the item already makes room for it.
      if (composing.current) latest.current.size?.(event.currentTarget.value);
      else latest.current.change(event.currentTarget.value);
      fit();
    }}
    onCompositionStart={event => {
      composing.current = true;
      beforeComposition.current = event.currentTarget.value;
      if (latest.current.primed) {
        composed.current = true;
        begin('');
      }
    }}
    onCompositionEnd={event => {
      composing.current = false;
      const opened = composed.current, element = event.currentTarget;
      composed.current = false;
      if (latest.current.primed) return;
      // The IME was dismissed before anything was entered. An editor it opened closes and the label stays as it was,
      // instead of being emptied; in an editor already open, text the composition replaced comes back.
      if (opened && !element.value && !finished.current) {
        finished.current = true;
        latest.current.finish(null);
        return;
      }
      if (!event.data && element.value !== beforeComposition.current) element.value = beforeComposition.current;
      latest.current.change(element.value);
      fit();
    }}
    onBlur={event => {
      if (!latest.current.primed && !finished.current) {
        finished.current = true;
        latest.current.finish(event.currentTarget.value);
      }
    }}
    onKeyDown={event => {
      if (latest.current.primed) return;
      event.stopPropagation();
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab' && latest.current.insert) {
        event.preventDefault();
        const insert = latest.current.insert;
        finished.current = true;
        latest.current.finish(event.currentTarget.value);
        event.currentTarget.blur();
        insert(event.shiftKey ? 'parent' : 'child');
        return;
      }
      const commit = event.key === 'Enter' && (note ? event.metaKey || event.ctrlKey : !event.shiftKey);
      // Enter (and blur) keep what was typed. Esc abandons it: the label goes back to what it was when editing began,
      // so a stray key on a selected item never costs its label.
      if (commit || event.key === 'Escape') {
        event.preventDefault();
        finished.current = true;
        latest.current.finish(commit ? event.currentTarget.value : null);
        event.currentTarget.blur();
      }
    }} />;
}

const corners = [
  { x: -1, y: -1, get name() { return t('graph.upperLeft'); } }, { x: 1, y: -1, get name() { return t('graph.upperRight'); } },
  { x: 1, y: 1, get name() { return t('graph.lowerRight'); } }, { x: -1, y: 1, get name() { return t('graph.lowerLeft'); } },
];

const position = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/**
 * React Flow starts a connector at the outer edge of a handle's box. Each 9px box therefore sits just inside the
 * outline with its outer edge on the port, and the visible dot is shifted back out to sit centred on the outline.
 */
const handleBox: Record<Port, { x: number; y: number; transform: string; dot: string }> = {
  right: { x: -9, y: -4.5, transform: 'translate(-100%, -50%)', dot: '4.5px 0' },
  left: { x: 0, y: -4.5, transform: 'translate(0, -50%)', dot: '-4.5px 0' },
  top: { x: -4.5, y: 0, transform: 'translate(-50%, 0)', dot: '0 -4.5px' },
  bottom: { x: -4.5, y: -9, transform: 'translate(-50%, -100%)', dot: '0 4.5px' },
};

export function modelHandles(node: GraphNode): NodeHandle[] {
  if (node.shape === 'ink') return [];
  return ports.map(port => {
    const at = nodePort(node, port), box = handleBox[at.side];
    return { id: port, type: 'source', x: at.x + box.x, y: at.y + box.y, width: 9, height: 9, position: position[at.side] };
  });
}

export const freeHandle: NodeHandle = { id: 'anchor', type: 'source', position: Position.Right, x: 0, y: 0, width: 1, height: 1 };

function TransformControls({ node, adjust }: Pick<CanvasNode['data'], 'node' | 'adjust'>) {
  const zoom = useStore(state => state.transform[2]);
  const { width, height } = nodeSize(node);
  return <div className="diagram-transform" style={{ '--handle-scale': 1 / zoom } as CSSProperties}>
    {corners.map(corner => <button key={corner.x + ':' + corner.y} type="button" className="diagram-resize nodrag nopan"
      aria-label={t('graph.resizeFrom', { name: corner.name })} tabIndex={-1} onPointerDown={event => adjust(event, corner)}
      style={{ left: (corner.x + 1) * width / 2, top: (corner.y + 1) * height / 2,
        cursor: corner.x === corner.y ? 'nwse-resize' : 'nesw-resize' }} />)}
    <span className="diagram-rotate-stem" style={{ left: width / 2, height: 16 / zoom, top: -16 / zoom }} />
    <button type="button" className="diagram-rotate nodrag nopan" aria-label={t('graph.rotateShape')} tabIndex={-1}
      onPointerDown={event => adjust(event, 'rotate')}
      style={{ left: width / 2, top: -26 / zoom }}><RotateCw size={12} /></button>
  </div>;
}

const quickNames: Record<Port, string> = { get top() { return t('graph.addAndConnectAbove'); }, get right() { return t('graph.addAndConnectRight'); }, get bottom() { return t('graph.addAndConnectBelow'); }, get left() { return t('graph.addAndConnectLeft'); } };

/** Whimsical-style "+" arrows on the sides of a shape that create the next connected shape. */
function QuickAdd({ node, add, selected, linked }: { node: GraphNode; add(port: Port): void; selected: boolean; linked: string }) {
  const zoom = useStore(state => state.transform[2]);
  const { width, height } = nodeSize(node);
  // The rotate handle owns the top centre of a selected shape.
  const sides = ports.filter(port => !(selected && port === 'top') && !linked.includes(port));
  return <>
    {sides.map(port => {
      const at = nodePort(node, port);
      return <button key={port} type="button" tabIndex={-1} className="diagram-quick-add nodrag nopan" data-side={port}
        aria-label={quickNames[port]} title={quickNames[port]}
        style={{ left: at.x, top: at.y, '--handle-scale': 1 / zoom, '--node-w': width + 'px', '--node-h': height + 'px' } as CSSProperties}
        onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); add(port); }}>
        <span><Plus size={11} strokeWidth={2.4} /></span>
      </button>;
    })}
  </>;
}

function TopicControls({ node, actions, selected }: {
  node: LayoutNode; actions: NonNullable<CanvasNode['data']['topic']>; selected: boolean;
}) {
  const zoom = useStore(state => state.transform[2]);
  const { side, children, descendants } = node.topicView!;
  const collapsed = !!node.topic?.collapsed;
  const Chevron = side === 'down' ? ChevronDown : side === 'left' ? ChevronRight : ChevronLeft;
  const controlSide = side === 'down' ? 'down' : side === 'left' ? 'left' : 'right';
  return <div className="topic-controls" data-side={controlSide} style={{ '--topic-zoom': 1 / zoom } as CSSProperties}>
    {selected && <IconButton label={t('graph.addChildTopic')} shortcut={topicKeys.child} onClick={event => {
      event.stopPropagation();
      actions.insert('child');
    }}><Plus size={14} /></IconButton>}
    {children > 0 && (selected || collapsed) && <IconButton label={collapsed ? t('graph.expandChildTopics', { value: descendants }) : t('graph.collapseChildTopics')}
      shortcut={topicKeys.fold} className={collapsed ? 'topic-fold-count' : undefined} onClick={event => {
        event.stopPropagation();
        actions.fold();
      }}>{collapsed ? descendants : <Chevron size={13} />}</IconButton>}
  </div>;
}

function summaryBracePath(s: ReturnType<typeof layoutDecorations>['summaries'][number]) {
  if (s.side === 'bottom') {
    const midX = s.tipX;
    const midY = (s.y1 + s.tipY) / 2;
    return `M ${s.x1} ${s.y1} Q ${s.x1} ${midY} ${(s.x1 + midX) / 2} ${midY} T ${s.tipX} ${s.tipY} Q ${s.tipX} ${midY} ${(s.x2 + midX) / 2} ${midY} T ${s.x2} ${s.y2}`;
  }
  const midY = s.tipY;
  const midX = (s.x1 + s.tipX) / 2;
  return `M ${s.x1} ${s.y1} Q ${midX} ${s.y1} ${midX} ${(s.y1 + midY) / 2} T ${s.tipX} ${s.tipY} Q ${midX} ${s.tipY} ${midX} ${(s.y2 + midY) / 2} T ${s.x2} ${s.y2}`;
}

function TopicProgressRing({ done, total }: { done: number; total: number }) {
  const ratio = total > 0 ? Math.min(1, done / total) : 0;
  const r = 5.5;
  const c = 2 * Math.PI * r;
  return <span className="topic-progress-ring" data-complete={done === total || undefined} title={t('graph.subtaskProgress', { current: done, count: total })} aria-label={t('graph.completedTasks', { current: done, count: total })}>
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle className="topic-progress-track" cx="8" cy="8" r={r} />
      <circle className="topic-progress-arc" cx="8" cy="8" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - ratio)} />
    </svg>
  </span>;
}

type DecorationProps = {
  block: GraphBlock; onSelectTopic(id: string): void; onPatchTopic(id: string, change: Partial<MindTopic>): void;
};

/** Renders animated mind-map subtree boundaries, interactive curly-brace summaries, and fishbone spines in flow space. */
export const MindDecorations = memo(function MindDecorations(props: DecorationProps) {
  const { block } = props;
  // Most maps have none of these; then nothing here follows node positions frame by frame.
  const decorated = useMemo(() => block.nodes.some(node => node.topic
    && (node.topic.boundary || node.topic.summary || node.topic.layout === 'fishbone')), [block]);
  return decorated ? <MindDecorationLayer {...props} /> : null;
});

/** Decorations only follow where topics are: a selection change or a shape moving elsewhere on the board is no news. */
function sameTopicPlaces(before: CanvasNode[], after: CanvasNode[]) {
  if (before === after) return true;
  if (before.length !== after.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i], b = after[i];
    if (a === b) continue;
    if (a.id !== b.id) return false;
    if (!a.data.node.topicView && !b.data.node.topicView) continue;
    if (a.position.x !== b.position.x || a.position.y !== b.position.y) return false;
  }
  return true;
}

function MindDecorationLayer({ block, onSelectTopic, onPatchTopic }: DecorationProps) {
  const flowNodes = useStore(state => state.nodes as CanvasNode[], sameTopicPlaces);
  const [editing, setEditing] = useState<{ kind: 'boundary' | 'summary'; id: string; value: string; rect: Rect } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    if (!editing || !inputRef.current) return;
    inputRef.current.focus();
    inputRef.current.select();
  }, [editing?.id, editing?.kind]);

  const { boundaries, summaries, spines } = useMemo(() => {
    // Live positions, so the decorations travel with a drag or a layout animation.
    const livePos = new Map(flowNodes.map(entry => [entry.id, entry.position]));
    return layoutDecorations(block, layoutGraph(block).nodes.map(node => {
      const pos = livePos.get(node.id);
      return pos && (pos.x !== node.x || pos.y !== node.y) ? { ...node, x: pos.x, y: pos.y } : node;
    }));
  }, [block, flowNodes]);
  if (!boundaries.length && !summaries.length && !spines.length && !editing) return null;

  const startEdit = (kind: 'boundary' | 'summary', id: string, value: string, rect: Rect) => {
    setEditing({ kind, id, value, rect });
  };

  const commitEdit = (save: boolean) => {
    if (!editing) return;
    const current = editing;
    setEditing(null);
    if (!save) return;
    const text = current.value.trim();
    const target = block.nodes.find(entry => entry.id === current.id);
    if (!target) return;
    if (current.kind === 'boundary') {
      onPatchTopic(current.id, { boundary: { ...target.topic?.boundary, label: text || undefined } });
    } else if (text) {
      onPatchTopic(current.id, { summary: text });
    }
  };

  return <>
    <svg className="mind-decorations" aria-hidden="true">
      {spines.map(spine => <g key={'sp:' + spine.id} style={{ '--topic-tone': spine.color } as CSSProperties}>
        <line className="mind-fishbone-spine" x1={spine.x1} y1={spine.y1} x2={spine.x2} y2={spine.y2} />
        <polygon className="mind-fishbone-tail" points={`${spine.x1 - 14},${spine.y1 - 8} ${spine.x1},${spine.y1} ${spine.x1 - 14},${spine.y1 + 8}`} />
        {spine.ribs.map((rib, idx) => <line key={idx} className="mind-fishbone-rib"
          x1={rib.x1} y1={rib.y1} x2={rib.x2} y2={rib.y2} stroke={rib.color} />)}
      </g>)}
      {boundaries.map(item => <g key={'b:' + item.id} style={{ '--topic-tone': item.color } as CSSProperties}>
        <rect className="mind-boundary-box" x={item.rect.x} y={item.rect.y} width={item.rect.width} height={item.rect.height} rx={14} />
        {item.label && <g className="mind-deco-hit nodrag nopan"
          onPointerDown={event => { if (event.button === 0) event.stopPropagation(); }}
          onClick={event => { event.stopPropagation(); onSelectTopic(item.id); }}
          onDoubleClick={event => {
            event.stopPropagation();
            startEdit('boundary', item.id, item.label ?? '', { x: item.rect.x + 8, y: item.rect.y + 4, width: Math.max(96, item.label!.length * 14 + 24), height: 22 });
          }}>
          <rect x={item.rect.x + 8} y={item.rect.y + 4} width={Math.max(88, item.label.length * 14 + 20)} height={22} rx={6} fill="transparent" />
          <text className="mind-boundary-label" x={item.rect.x + 12} y={item.rect.y + 18}>{item.label}</text>
        </g>}
      </g>)}
      {summaries.map(item => <g key={'s:' + item.id} style={{ '--topic-tone': item.color } as CSSProperties}>
        <path className="mind-summary-brace" d={summaryBracePath(item)} />
        <g className="mind-deco-hit nodrag nopan"
          onPointerDown={event => { if (event.button === 0) event.stopPropagation(); }}
          onClick={event => { event.stopPropagation(); onSelectTopic(item.id); }}
          onDoubleClick={event => { event.stopPropagation(); startEdit('summary', item.id, item.label, item.labelRect); }}>
          <rect className="mind-summary-box" x={item.labelRect.x} y={item.labelRect.y} width={item.labelRect.width} height={item.labelRect.height} rx={8} />
          <text className="mind-summary-text" x={item.labelRect.x + item.labelRect.width / 2} y={item.labelRect.y + item.labelRect.height / 2}
            textAnchor="middle" dominantBaseline="central">{item.label}</text>
        </g>
      </g>)}
    </svg>
    {editing && <input ref={inputRef} type="text" className="mind-deco-input nodrag nopan"
      value={editing.value} maxLength={60}
      aria-label={editing.kind === 'boundary' ? t('graph.editBoundaryName') : t('graph.editSummaryText')}
      style={{ left: editing.rect.x, top: editing.rect.y, width: editing.rect.width, height: editing.rect.height }}
      onChange={event => setEditing(prev => prev ? { ...prev, value: event.target.value } : null)}
      onPointerDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
      onBlur={() => commitEdit(true)}
      onKeyDown={event => {
        event.stopPropagation();
        if (composingKey(event)) return;
        if (event.key === 'Enter') { event.preventDefault(); commitEdit(true); }
        else if (event.key === 'Escape') { event.preventDefault(); commitEdit(false); }
      }} />}
  </>;
}

/** Rects and connector samples near `near` (flow coordinates) that a floating toolbar should not cover. */
export function sceneObstacles(state: { nodeLookup: Map<string, InternalNode<CanvasNode>>; edges: CanvasEdge[] },
  exclude: ReadonlySet<string>, near: Rect): Obstacles {
  const margin = 360;
  const inside = (point: Point) => point.x > near.x - margin && point.x < near.x + near.width + margin
    && point.y > near.y - margin && point.y < near.y + near.height + margin;
  const rects: Rect[] = [], points: Point[] = [];
  const located = new Map<string, GraphNode>();
  for (const [id, internal] of state.nodeLookup) {
    if (internal.type !== 'diagram') continue;
    const node = { ...internal.data.node, x: internal.internals.positionAbsolute.x, y: internal.internals.positionAbsolute.y };
    located.set(id, node);
    if (exclude.has(id)) continue;
    const rect = nodeRect(node);
    if (inside(rect) || inside({ x: rect.x + rect.width, y: rect.y + rect.height })) rects.push(rect);
  }
  for (const entry of state.edges) {
    const edge = entry.data?.edge;
    if (!edge) continue;
    const end = (value: GraphEdge['source'], port: Port) => {
      if (typeof value !== 'string') return value;
      const node = located.get(value);
      if (!node) return undefined;
      const at = nodePort(node, port);
      return { x: node.x + at.x, y: node.y + at.y, side: at.side };
    };
    const from = end(edge.source, (entry.sourceHandle as Port | undefined) ?? edge.sourcePort ?? 'right');
    const to = end(edge.target, (entry.targetHandle as Port | undefined) ?? edge.targetPort ?? 'left');
    if (!from || !to || (!inside(from) && !inside(to))) continue;
    const geometry = edgeGeometry(edge, from, to, entry.data!.kind);
    for (let i = 1; i < geometry.polyline.length; i++) {
      const a = geometry.polyline[i - 1], b = geometry.polyline[i];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 12));
      for (let step = 0; step <= steps; step++) points.push({ x: a.x + (b.x - a.x) * step / steps, y: a.y + (b.y - a.y) * step / steps });
    }
    if (edge.label) {
      const width = Math.min(240, Array.from(edge.label).length * 12 + 14);
      rects.push({ x: geometry.center.x - width / 2, y: geometry.center.y - 12, width, height: 24 });
    }
  }
  return { rects, points };
}

const DiagramNode = memo(function DiagramNode({ data, id, selected, dragging, positionAbsoluteX, positionAbsoluteY }: NodeProps<CanvasNode>) {
  useLocale();
  const { node, label, editable, loadImage } = data;
  const canvas = useContext(CanvasState);
  const soleActive = useCanvasFact(facts => facts.active && facts.sole === id);
  const searched = useCanvasFact(facts => !facts.searchMatches ? undefined : facts.searchMatches.has(id) ? 'match' : 'dim');
  const relatingSource = useCanvasFact(facts => facts.relatingFrom === id);
  const exportable = useCanvasFact(facts => !!facts.onExport);
  const exportSelection = (mode: 'download' | 'copy') => canvas.get().onExport?.(mode, 'selection');
  const store = useStoreApi<CanvasNode, CanvasEdge>();
  const shell = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const quickAddable = !!data.quickAdd;
  useEffect(() => {
    // The side arrows only exist while the pointer is on the shape (or it is selected), not on every shape of the board.
    const host = quickAddable ? shell.current?.closest('.react-flow__node') : null;
    if (!host) return;
    const enter = () => setHovered(true), leave = () => setHovered(false);
    host.addEventListener('pointerenter', enter);
    host.addEventListener('pointerleave', leave);
    return () => {
      host.removeEventListener('pointerenter', enter);
      host.removeEventListener('pointerleave', leave);
    };
  }, [quickAddable]);
  const avoid = (near: Rect) => sceneObstacles(store.getState(), new Set([id]), near);
  const updateInternals = useUpdateNodeInternals();
  const { width, height } = nodeSize(node);
  useLayoutEffect(() => {
    updateInternals(id);
  }, [id, width, height, node.rotation, updateInternals]);
  const topic = node.topicView;
  const root = topic?.depth === 0;
  const note = node.shape === 'note' && !topic;
  const textual = node.shape !== 'ink' && !(node.shape === 'image' && node.image);
  const fill = note ? node.style?.fill ?? stickyNoteColor : node.style?.fill;
  const style = {
    '--diagram-fill': fill,
    '--diagram-stroke': node.style?.stroke,
    '--diagram-weight': node.style?.weight,
    '--diagram-dash': node.style?.dashed ? '5 4' : undefined,
    '--diagram-text': shapeTextColor(fill),
    '--note-shadow': fill === 'transparent' ? 'none' : undefined,
    '--topic-tone': topic?.color,
    transform: node.rotation ? 'rotate(' + node.rotation + 'deg)' : undefined,
  } as CSSProperties;
  const locked = !!data.locked;
  const primed = !label && textual && soleActive && !dragging && !locked ? data.prime : undefined;
  const actions = label ?? primed;
  const layout = labelLayout(node);
  const lines = Math.max(1, Math.floor((layout.box.height - layout.padY * 2 + 2) / layout.line));
  const name = topic ? t('graph.topicName') : note ? t('graph.stickyNoteText') : node.shape === 'text' ? t('graph.textLabel') : t('graph.nodeName');
  const located = { ...node, x: positionAbsoluteX, y: positionAbsoluteY };
  const frame = nodeRect(located);
  const shapeTools = editable && data.controls && selected && !dragging && !label && !locked;
  const quick = data.quickAdd && (hovered || selected) && isGraphShape(node.shape) && !node.rotation && !dragging && !label && !locked;
  const searchState = topic ? searched : undefined;
  // Long text belongs in notes and text boxes; shape and topic labels stay short.
  const labelLimit = note || node.shape === 'text' ? 4000 : 400;
  return <>
    <div ref={shell} className={'diagram-node is-' + node.shape + (topic ? ' diagram-topic' + (root ? ' is-root' : '') : '')}
      data-depth={topic ? Math.min(topic.depth, 3) : undefined}
      data-search={searchState}
      data-relating-source={topic && relatingSource ? 'true' : undefined}
      data-locked={locked || undefined}
      data-fresh={data.fresh || undefined} style={style}>
      {node.shape === 'ink' && node.ink
        ? <svg className="diagram-ink" viewBox={'0 0 ' + node.ink.width + ' ' + node.ink.height} aria-hidden="true">
          <path className="diagram-ink-hit" d={node.ink.path} />
          <path d={node.ink.path} style={{ stroke: node.style?.stroke, strokeWidth: node.style?.weight,
            strokeDasharray: node.style?.dashed ? '7 6' : undefined }} />
        </svg>
        : <>
          {topic ? <span className="diagram-topic-paper" /> : isGraphShape(node.shape)
            ? <ShapeArt shape={node.shape} className="diagram-shape-art" /> : <span className="diagram-shape" />}
          {node.shape === 'image' && node.image ? <BlockImage target={node.image} alt={node.label} load={loadImage} />
            : topic ? <div className="diagram-topic-content" data-editing={label ? 'true' : undefined}>
              <div className="diagram-topic-row">
                {node.topic?.todo && <button type="button" className="topic-todo nodrag nopan"
                  data-done={node.topic.todo === 'done' || undefined}
                  aria-label={node.topic.todo === 'done' ? t('graph.markAsIncomplete') : t('graph.markAsComplete')}
                  onPointerDown={event => event.stopPropagation()}
                  onClick={event => {
                    event.stopPropagation();
                    data.topic?.patch({ todo: node.topic?.todo === 'done' ? 'open' : 'done' });
                  }}>
                  {node.topic.todo === 'done' && <Check size={11} strokeWidth={2.8} />}
                </button>}
                {node.topic?.marker && <TopicMarkerGlyph marker={node.topic.marker} />}
                <div className="diagram-topic-title">
                  {!label && <span className="diagram-topic-text" data-done={node.topic?.todo === 'done' || undefined}>
                    {topicLines(node.label, topicTextWidth(node)).join('\n')}
                  </span>}
                  {actions && <DiagramLabel value={node.label} actions={actions} name={name} placeholder={t('graph.newTopic')} className="diagram-label-input" />}
                </div>
                {topic.progress && topic.progress.total > 0 && !label && <TopicProgressRing done={topic.progress.done} total={topic.progress.total} />}
                {(node.topic?.note || node.topic?.link) && !label && <div className="topic-meta-icons">
                  {node.topic?.note && <Popover.Root>
                    <Popover.Trigger asChild>
                      <button type="button" className="topic-meta-btn nodrag nopan" aria-label={t('graph.showNote')} title={node.topic.note}
                        onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
                        <FileText size={12} />
                      </button>
                    </Popover.Trigger>
                    <Popover.Portal>
                      <Popover.Content className="canvas-style-panel topic-note-popover nodrag nopan" side="bottom" align="center" sideOffset={8}
                        collisionPadding={12} onPointerDown={event => event.stopPropagation()}>
                        <div className="topic-note-popover-head">{t('graph.topicNotes')}</div>
                        <p className="topic-note-popover-body">{node.topic.note}</p>
                      </Popover.Content>
                    </Popover.Portal>
                  </Popover.Root>}
                  {node.topic?.link && <button type="button" className="topic-meta-btn nodrag nopan" aria-label={t('graph.openExternalLink')} title={node.topic.link}
                    onPointerDown={event => event.stopPropagation()}
                    onClick={event => {
                      event.stopPropagation();
                      void desktop.openExternal(node.topic!.link!).catch(() => {});
                    }}>
                    <ExternalLink size={12} />
                  </button>}
                </div>}
              </div>
              {!!node.topic?.tags?.length && <div className="topic-tags">
                {node.topic.tags.map(tag => <span key={tag} className="topic-tag">#{tag}</span>)}
              </div>}
            </div> : <span className="diagram-label-box" style={{ left: layout.box.x, top: layout.box.y, width: layout.box.width,
              height: layout.box.height, padding: layout.padY + 'px ' + layout.padX + 'px' }}>
              {!label && node.label && <span className="diagram-label" style={{ WebkitLineClamp: lines }}>{node.label}</span>}
              {actions && <DiagramLabel value={node.label} actions={actions} name={name} area note={note} limit={labelLimit}
                placeholder={note ? t('graph.writeSomething') : node.shape === 'text' ? t('graph.enterText') : undefined} className="diagram-label-input" />}
            </span>}
        </>}
      {data.controls && selected && !label && !locked && (isGraphShape(node.shape) || note) && <TransformControls node={node} adjust={data.adjust} />}
      {topic && data.topic && !dragging && !label && (selected || node.topic?.collapsed) &&
        <TopicControls actions={data.topic} node={node} selected={!!selected} />}
    </div>
    {node.shape !== 'ink' && ports.map(port => {
      const at = nodePort(node, port), box = handleBox[at.side];
      return <Handle key={port} className={'diagram-port' + (topic ? ' topic-port' : '')} type="source" id={port} position={position[at.side]} isConnectable={editable}
        aria-label={{ top: t('graph.topConnectorPort'), right: t('graph.rightConnectorPort'), bottom: t('graph.bottomConnectorPort'), left: t('graph.leftConnectorPort') }[port]}
        style={{ left: at.x, top: at.y, right: 'auto', bottom: 'auto', transform: box.transform, '--port-dot': box.dot } as CSSProperties} />;
    })}
    {quick && <QuickAdd node={node} add={data.quickAdd!} selected={!!selected} linked={data.linked ?? ''} />}
    {shapeTools && <CanvasToolbar rect={frame} avoid={avoid} label={note ? t('graph.stickyNoteTools') : t('graph.shapeTools')}
      reserve={{ top: isGraphShape(node.shape) || note ? 30 : 6, side: data.quickAdd ? 30 : 6, bottom: data.quickAdd ? 30 : 6 }}>
      <NodeActions node={node} change={data.change} edit={data.edit} duplicate={data.duplicate} stack={data.stack} remove={data.remove}
        lock={data.lock} onExport={exportable ? exportSelection : undefined} />
    </CanvasToolbar>}
    {locked && data.lock && selected && !dragging && <CanvasToolbar rect={frame} avoid={avoid} label={t('graph.locked')}>
      <IconButton label={t('graph.unlock')} shortcut={canvasKeys.lock} onClick={data.lock}><LockOpen size={16} /></IconButton>
    </CanvasToolbar>}
    {topic && data.topic && selected && !dragging && !label && <CanvasToolbar rect={frame} avoid={avoid} label={t('graph.topicTools')}
      reserve={{ side: 34, top: 6, bottom: topic.side === 'down' ? 34 : 6 }}>
      <IconButton label={t('graph.editTopic')} shortcut="F2" onClick={data.edit}><Type size={16} /></IconButton>
      <IconButton label={t('graph.addChildTopic')} shortcut={topicKeys.child} onClick={() => data.topic?.insert('child')}><GitBranchPlus size={16} /></IconButton>
      <IconButton label={t('graph.addSiblingTopic')} shortcut={topicKeys.sibling} onClick={() => data.topic?.insert('sibling')}><BetweenHorizontalEnd size={16} /></IconButton>
      <span className="canvas-separator" />
      {(root || topic.children > 0) && <MindStructurePicker
        value={root ? topicLayout(node) : node.topic?.layout}
        inherited={topic.layout}
        isRoot={root}
        onChange={data.topic.structure} />}
      <TopicMetaPanel topic={node.topic} canSummarize={topic.children > 0} onPatch={data.topic.patch} />
      <IconButton label={t('graph.linkAnotherTopic')} onClick={data.topic.relate}><Link2 size={15} /></IconButton>
      <Menu.Root>
        <Menu.Trigger asChild><IconButton label={t('graph.moreTopicActions')}><Ellipsis size={16} /></IconButton></Menu.Trigger>
        <MenuContent align="end">
          <MenuItem onSelect={() => data.topic?.patch({ boundary: node.topic?.boundary ? undefined : { label: '重点区域' } })}>
            {node.topic?.boundary ? t('graph.removeBoundary') : t('graph.addBoundary')}
          </MenuItem>
          {topic.children > 0 && <MenuItem onSelect={() => data.topic?.patch({ summary: node.topic?.summary ? undefined : '阶段小结' })}>
            {node.topic?.summary ? t('graph.removeSummary') : t('graph.addSummary')}
          </MenuItem>}
          {exportable && <>
            <Menu.Separator className="menu-separator" />
            <MenuItem icon={<Download size={15} />} onSelect={() => exportSelection('download')}>{t('graph.downloadAsImage')}</MenuItem>
            <MenuItem icon={<Copy size={15} />} onSelect={() => exportSelection('copy')}>{t('graph.copyImageClipboard')}</MenuItem>
          </>}
          <Menu.Separator className="menu-separator" />
          <MenuItem icon={<Trash2 size={15} />} danger onSelect={data.remove}>{t('graph.deleteTopic')}</MenuItem>
        </MenuContent>
      </Menu.Root>
    </CanvasToolbar>}
  </>;
});

function FreeAnchor() {
  return <Handle type="source" id="anchor" className="diagram-free-anchor" position={Position.Right} isConnectable={false} />;
}

export const nodeTypes = { diagram: DiagramNode, 'edge-anchor': FreeAnchor };

function DiagramEdge({ data, id, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps<CanvasEdge>) {
  const canvas = useContext(CanvasState);
  const soleActive = useCanvasFact(facts => facts.active && facts.sole === id);
  const store = useStoreApi<CanvasNode, CanvasEdge>();
  if (!data) return null;
  const { edge, kind, draft, controls, label } = data;
  const from = typeof edge.source === 'string' ? { x: sourceX, y: sourceY, side: sourcePosition } : edge.source;
  const to = typeof edge.target === 'string' ? { x: targetX, y: targetY, side: targetPosition } : edge.target;
  const geometry = edgeGeometry(edge, from, to, kind);
  if (geometry.weight <= 0) return null;
  const color = edge.style?.stroke ?? 'var(--canvas-line)';
  const center = geometry.center;
  const locked = !!data.locked;
  const primed = !label && controls && !draft && soleActive && !locked ? data.prime : undefined;
  const actions = label ?? primed;
  const grabbable = !edge.branch && controls && !draft && !locked && !!geometry.bendAxis;
  // Dragging a connector bends it. A free-standing line has no shape holding it in place, so dragging moves it.
  const grab = (event: ReactPointerEvent<Element>) => isFreeLine(edge) ? data.move(event) : data.bend(event, center, true);
  return <>
    {selected && <path className="diagram-edge-halo" d={geometry.path} fill="none" strokeWidth={geometry.weight + 4.5} />}
    <BaseEdge id={id} path={geometry.path} interactionWidth={edge.branch || grabbable ? 0 : 18}
      style={{ stroke: color, strokeWidth: geometry.weight, strokeDasharray: draft || edge.style?.dashed ? '6 4' : undefined }} />
    {grabbable && (
      <path d={geometry.path} className="diagram-edge-drag nodrag nopan" data-free={isFreeLine(edge) || undefined}
        onPointerDown={event => {
          if (event.button !== 0 || !canvas.get().active) return;
          grab(event);
        }}
        onDoubleClick={event => { event.stopPropagation(); data.edit(); }} />
    )}
    {geometry.startArrow && <polygon points={geometry.startArrow} fill={color} className="diagram-arrow" />}
    {geometry.endArrow && <polygon points={geometry.endArrow} fill={color} className="diagram-arrow" />}
    {selected && controls && !label && !locked && geometry.bendAxis && <EdgeLabelRenderer>
      <button type="button" tabIndex={-1} aria-label={t('graph.dragAdjustConnectorBend')} className="diagram-bend nodrag nopan"
        style={{
          left: center.x, top: center.y,
          cursor: geometry.bendAxis === 'both' ? 'grab' : geometry.bendAxis === 'x' ? 'ew-resize' : 'ns-resize',
        }}
        onPointerDown={event => data.bend(event, center)}
        onDoubleClick={event => {
          event.stopPropagation();
          if (edge.bend) data.change({ bend: undefined });
        }} />
    </EdgeLabelRenderer>}
    {(edge.label || actions) && <EdgeLabelRenderer>
      <div className={'diagram-edge-label nodrag nopan' + (selected && !label ? ' is-selected' : '')
        + (!edge.label && !label ? ' is-empty' : '')
        + (grabbable && !label ? ' is-draggable' : '')}
        style={{ left: center.x, top: center.y }}
        onPointerDown={event => {
          if (event.button !== 0 || !canvas.get().active || label || !grabbable) return;
          grab(event);
        }}
        onDoubleClick={event => { event.stopPropagation(); data.edit(); }}>
        {!label && edge.label}
        {actions && <DiagramLabel value={edge.label ?? ''} actions={actions} name={t('graph.connectorText')} className="diagram-edge-input" />}
      </div>
    </EdgeLabelRenderer>}
    {selected && controls && !label && <CanvasToolbar rect={{ x: center.x - 14, y: center.y - 14, width: 28, height: 28 }}
      avoid={near => sceneObstacles(store.getState(), new Set(), near)} label={locked ? t('graph.locked') : t('graph.connectorTools')}>
      {locked ? <IconButton label={t('graph.unlock')} shortcut={canvasKeys.lock} onClick={data.lock}><LockOpen size={16} /></IconButton>
        : <EdgeActions edge={edge} change={data.change} restyle={data.restyle} edit={data.edit} remove={data.remove} />}
    </CanvasToolbar>}
  </>;
}

export const edgeTypes = { connector: DiagramEdge };

export function resizeNode(node: GraphNode, corner: Point, delta: Point, keepRatio: boolean): GraphNode {
  const { width, height } = nodeSize(node);
  const angle = node.rotation ?? 0;
  const local = rotate(delta, -angle);
  const minimum = node.shape === 'note' ? 48 : 24;
  let nextWidth = Math.max(minimum, width + corner.x * local.x);
  let nextHeight = Math.max(minimum, height + corner.y * local.y);
  if (keepRatio || node.shape === 'circle' || node.shape === 'connector') {
    const dW = nextWidth / width - 1, dH = nextHeight / height - 1;
    const ratio = Math.max(minimum / Math.min(width, height), 1 + (Math.abs(dW) > Math.abs(dH) ? dW : dH));
    nextWidth = width * ratio;
    nextHeight = height * ratio;
  }
  const shift = rotate({ x: corner.x * (nextWidth - width) / 2, y: corner.y * (nextHeight - height) / 2 }, angle);
  const center = { x: node.x + width / 2, y: node.y + height / 2 };
  return { ...node, x: center.x + shift.x - nextWidth / 2, y: center.y + shift.y - nextHeight / 2,
    size: { width: nextWidth, height: nextHeight } };
}
