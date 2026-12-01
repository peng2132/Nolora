import { formatMessage, t } from './i18n';
import { useLocale } from './i18n/use-locale';
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type RefObject,
} from 'react';
import {
  Background, BackgroundVariant, ConnectionLineType, ConnectionMode, MiniMap, ReactFlow, ReactFlowProvider, SelectionMode,
  ViewportPortal, getViewportForBounds, useReactFlow, useStore, useStoreApi, type Connection, type FinalConnectionState,
  type NodeChange, type ReactFlowProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import * as ContextMenu from '@radix-ui/react-context-menu';
import {
  AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter,
  AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowDownToLine, ArrowLeft, ArrowUpToLine,
  BetweenHorizontalEnd, Check, ChevronDown, ChevronUp, Clipboard, Copy, CopyPlus, Download, Eraser, FileText, FoldHorizontal,
  FoldVertical, GitBranchPlus, Grid2X2, Group, Hand, ImagePlus, IndentDecrease, Link2, ListTree, Lock, LockOpen,
  Map as MapIcon, Maximize, Minus, MousePointer2, Network, Pencil, Plus, Redo2, Scissors, Search, StickyNote, Trash2, Type,
  Undo2, UnfoldHorizontal, Ungroup, Waypoints, X, Zap, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { BlockImages } from './block-workspace';
import { desktop, mac, modifier } from './desktop';
import { prefersReducedMotion, usePresence } from './motion';
import { exportFileName, renderGraphPng, type GraphPngInfo } from './graph-export';
import {
  direction, edgeGeometry, nodeCenter, nodePort, nodeRect, opposite, portVector, resolveEnd, type Rect,
} from './graph-geometry';
import { inkHit, strokeGap, strokePath, strokeSamples, thinStroke } from './graph-ink';
import {
  CanvasState, createCanvasStore, edgeTypes, freeHandle, MindDecorations, modelHandles, nodeTypes, resizeNode, sceneObstacles,
  type CanvasEdge, type CanvasNode, type LabelActions,
} from './graph-objects';
import { MindOutline, type OutlineActions } from './graph-outline';
import {
  edgeCrosses, edgeRect, groupIndex, groupOf, groupsOf, isFreeLine, isLocked, moveElements, shiftEdge, shiftEdges, withGroups,
  withMarks,
} from './graph-selection';
import { CanvasToolbar, NotePicker, PenPicker, QuickShapes, type PenStyle } from './graph-tools';
import { CanvasShortcuts, canvasKeys, shapeKeys, topicKeys } from './graph-shortcuts';
import { ShapeArt, ShapePicker } from './graph-shape-picker';
import { isGraphShape, type GraphShape } from './graph-shapes';
import {
  autoRelationBend, branch, graphBounds, isBranch, isTopic, layoutGraph, mindToMarkdown, newTopic, parseMarkdownTopics, setFoldDepth,
  topicFamily, topicInsert, topicMove, topicTree, topicVisualReorder,
  type LayoutNode, type ParsedTopicItem, type TopicAction,
} from './mind-map';
import {
  blockName, blockSource, graphEdgeId, nodeShapeName, nodeSize, ports, readBlockSource, stickyNoteColor, stickyNoteSize,
  type GraphBlock, type GraphEdge, type GraphNode, type LineStyle, type MindLayout, type MindTopic, type Point, type Port,
  type Size,
} from './note-blocks';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';

type ShapeTool = GraphShape | 'note' | 'text' | 'mindmap';
type GraphProps = BlockImages & { initial: GraphBlock; onChange(block: GraphBlock): void; onExit(): void };

const canvasTools = {
  select: { icon: MousePointer2, shortcut: canvasKeys.select, get name() { return t('common.select'); } },
  hand: { icon: Hand, shortcut: canvasKeys.hand, get name() { return t('graph.panCanvas'); } },
  connect: { icon: Waypoints, shortcut: canvasKeys.connect, get name() { return t('graph.connector'); } },
  line: { icon: Minus, shortcut: canvasKeys.line, get name() { return t('graph.straightLine'); } },
  pen: { icon: Pencil, shortcut: canvasKeys.pen, get name() { return t('graph.pen'); } },
  eraser: { icon: Eraser, shortcut: canvasKeys.eraser, get name() { return t('graph.eraser'); } },
  note: { icon: StickyNote, shortcut: canvasKeys.note, get name() { return t('graph.stickyNote'); } },
  text: { icon: Type, shortcut: canvasKeys.text, get name() { return t('graph.textLabel'); } },
  mindmap: { icon: Network, shortcut: canvasKeys.mindmap, get name() { return t('block.mindMap'); } },
};
type Tool = keyof typeof canvasTools | GraphShape;
const boardTools = ['note', 'text', 'pen', 'eraser', 'connect', 'mindmap'] as const;
const flowTools = ['connect'] as const;
const isShapeTool = (tool: Tool): tool is ShapeTool => isGraphShape(tool) || tool === 'note' || tool === 'text' || tool === 'mindmap';
const isLineTool = (tool: Tool) => tool === 'line' || tool === 'connect';

const zoomLevel = (state: { transform: [number, number, number] }) => Math.round(state.transform[2] * 100);
const viewportDuration = (fit = false) => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : fit ? 240 : 160;

const penKey = 'nolora.canvas.pen';

/** The pen last used in this session. Anything unreadable falls back to the default stroke. */
function rememberedPen(): PenStyle {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(penKey) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return {};
    const { stroke, weight } = saved as Record<string, unknown>;
    return {
      ...(typeof stroke === 'string' && /^#[\da-f]{6}$/i.test(stroke) ? { stroke } : undefined),
      ...(typeof weight === 'number' && weight > 0 && weight <= 12 ? { weight } : undefined),
    };
  } catch {
    return {};
  }
}

function minimapColor(node: CanvasNode) {
  if (node.type !== 'diagram') return 'transparent';
  const { shape, style, topicView } = node.data.node;
  if (shape === 'ink') return 'var(--canvas-minimap-ink)';
  if (topicView) return topicView.color;
  if (style?.fill && style.fill !== 'transparent') return style.fill;
  return shape === 'note' ? stickyNoteColor : 'var(--canvas-minimap-node)';
}

function CanvasZoom({ fit, zoomIn, zoomOut, reset, kind, help, onHelp, selection, minimap, onMinimap, busy, onExport, onExportMarkdown }: {
  fit(): void; zoomIn(): void; zoomOut(): void; reset(): void; kind: GraphBlock['kind'];
  help: boolean; onHelp(value: boolean): void; selection: number;
  minimap: boolean; onMinimap(): void; busy: boolean;
  onExport(mode: 'download' | 'copy', scope: 'all' | 'selection'): void;
  onExportMarkdown?(mode: 'download' | 'copy'): void;
}) {
  const zoom = useStore(zoomLevel);
  return <div className="canvas-dock canvas-zoom" role="group" aria-label={t('common.view')}>
    <IconButton label={minimap ? t('graph.hideMinimap') : t('graph.showMinimap')} shortcut={canvasKeys.minimap} aria-pressed={minimap} onClick={onMinimap}>
      <MapIcon size={16} />
    </IconButton>
    <IconButton label={t('shortcuts.fitCanvas')} shortcut={canvasKeys.fit} onClick={fit}><Maximize size={16} /></IconButton>
    <span className="canvas-separator" />
    <IconButton label={t('graph.zoomOut')} shortcut={modifier + ' −'} disabled={zoom <= 15} onClick={zoomOut}><Minus size={16} /></IconButton>
    <button type="button" className="canvas-zoom-value" aria-label={t('graph.zoomReset100', { value: zoom })} onClick={reset}>{zoom}%</button>
    <IconButton label={t('graph.zoomIn')} shortcut={modifier + ' +'} disabled={zoom >= 250} onClick={zoomIn}><Plus size={16} /></IconButton>
    <span className="canvas-separator" />
    <Menu.Root>
      <Menu.Trigger asChild>
        <IconButton label={busy ? t('graph.exportingImage') : t('graph.exportImage')} disabled={busy}><Download size={16} /></IconButton>
      </Menu.Trigger>
      <MenuContent align="end" side="top">
        <MenuItem icon={<Download size={15} />} onSelect={() => onExport('download', 'all')}>{t('graph.downloadAsImage')}</MenuItem>
        <MenuItem icon={<Copy size={15} />} onSelect={() => onExport('copy', 'all')}>{t('graph.copyImageClipboard')}</MenuItem>
        {onExportMarkdown && <>
          <Menu.Separator className="menu-separator" />
          <MenuItem icon={<FileText size={15} />} onSelect={() => onExportMarkdown('download')}>{t('graph.downloadAsMarkdown')}</MenuItem>
          <MenuItem icon={<Copy size={15} />} onSelect={() => onExportMarkdown('copy')}>{t('graph.copyAsMarkdown')}</MenuItem>
        </>}
        {selection > 0 && <>
          <Menu.Separator className="menu-separator" />
          <MenuItem icon={<Download size={15} />} onSelect={() => onExport('download', 'selection')}>{t('graph.downloadSelection')}</MenuItem>
          <MenuItem icon={<Copy size={15} />} onSelect={() => onExport('copy', 'selection')}>{t('graph.copySelection')}</MenuItem>
        </>}
      </MenuContent>
    </Menu.Root>
    <CanvasShortcuts kind={kind} open={help} onOpenChange={onHelp} />
  </div>;
}

/**
 * A surface over the whole canvas takes every wheel event, so scrolling never reaches React Flow: `moveView` pans and
 * zooms the view from here instead, except while `busy` (a stroke is being drawn).
 */
function useSurfaceWheel(layer: RefObject<Element | null>, moveView: (event: WheelEvent) => void, busy: () => boolean) {
  const latest = useRef({ moveView, busy });
  latest.current = { moveView, busy };
  useEffect(() => {
    const element = layer.current;
    if (!element) return;
    const wheel = (event: Event) => {
      event.preventDefault();
      if (!latest.current.busy()) latest.current.moveView(event as WheelEvent);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [layer]);
}

function InkLayer({ add, moveView, pen }: { add(node: GraphNode): void; moveView(event: WheelEvent): void; pen: PenStyle }) {
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  const layer = useRef<SVGSVGElement>(null);
  const livePath = useRef<SVGPathElement>(null);
  const stroke = useRef<{ id: number; rect: DOMRect; points: Point[]; origin: Point; zoom: number; gap: number; pen: PenStyle } | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useSurfaceWheel(layer, moveView, () => !!stroke.current);

  function sample(drawing: NonNullable<typeof stroke.current>, x: number, y: number, gap: number) {
    const next = { x: x - drawing.rect.left, y: y - drawing.rect.top };
    const previous = drawing.points.at(-1)!;
    if (Math.hypot(next.x - previous.x, next.y - previous.y) < gap) return;
    drawing.points.push(next);
    // A long stroke is never cut short: it is thinned and goes on at twice the spacing.
    if (drawing.points.length >= strokeSamples) {
      drawing.points = thinStroke(drawing.points);
      drawing.gap *= 2;
    }
  }

  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const drawing = stroke.current;
    if (!drawing || event.pointerId !== drawing.id) return;
    const coalesced = event.nativeEvent.getCoalescedEvents?.();
    for (const point of coalesced?.length ? coalesced : [event.nativeEvent]) sample(drawing, point.clientX, point.clientY, drawing.gap);
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      if (stroke.current === drawing) livePath.current?.setAttribute('d', strokePath(drawing.points));
    });
  }

  function finish(event: ReactPointerEvent<SVGSVGElement>, cancelled: boolean) {
    const drawing = stroke.current;
    if (!drawing || event.pointerId !== drawing.id) return;
    if (!cancelled) {
      move(event);
      // The stroke ends where the pen was lifted, even when that is closer to the last sample than the spacing.
      sample(drawing, event.clientX, event.clientY, .5);
    }
    stroke.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    livePath.current?.removeAttribute('d');
    if (cancelled) return;
    const points = drawing.points;
    if (points.length === 1) points.push({ x: points[0].x + 0.5, y: points[0].y });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const point of points) {
      minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
    }
    const left = minX - drawing.zoom * 4, top = minY - drawing.zoom * 4;
    const width = (maxX - left) / drawing.zoom + 4, height = (maxY - top) / drawing.zoom + 4;
    const { stroke: color, weight } = drawing.pen;
    add({
      id: crypto.randomUUID(), shape: 'ink', label: '笔迹',
      x: drawing.origin.x + left / drawing.zoom, y: drawing.origin.y + top / drawing.zoom,
      ink: { width, height, path: strokePath(points, left, top, 1 / drawing.zoom) },
      // The default pen stores no style, exactly like strokes drawn before the pen could be configured.
      ...(color || weight ? { style: { ...(color ? { stroke: color } : undefined), ...(weight ? { weight } : undefined) } } : undefined),
    });
  }

  return <svg ref={layer} className="canvas-ink-layer" aria-label={t('graph.drawingArea')}
    onPointerDown={event => {
      if (event.button !== 0 || stroke.current) return;
      const rect = event.currentTarget.getBoundingClientRect(), zoom = flow.getZoom();
      stroke.current = {
        id: event.pointerId, rect, points: [{ x: event.clientX - rect.left, y: event.clientY - rect.top }],
        origin: flow.screenToFlowPosition({ x: rect.left, y: rect.top }), zoom, gap: strokeGap, pen,
      };
      // The preview is drawn in screen pixels; the stroke it becomes has its width in canvas units.
      if (livePath.current) livePath.current.style.strokeWidth = String((pen.weight ?? 2.6) * zoom);
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={move} onPointerUp={event => finish(event, false)}
    onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
    <path ref={livePath} style={{ stroke: pen.stroke }} />
  </svg>;
}

/** Wipes whole pen strokes: every stroke the pointer crosses in one drag goes, as a single undo step. */
function EraserLayer({ strokes, erase, moveView }: {
  strokes(): GraphNode[]; erase(ids: string[]): void; moveView(event: WheelEvent): void;
}) {
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  const layer = useRef<HTMLDivElement>(null);
  const wipe = useRef<{ id: number; last: Point; strokes: GraphNode[]; hit: Map<string, HTMLElement | null> } | null>(null);
  useSurfaceWheel(layer, moveView, () => !!wipe.current);

  function clear(hit: Map<string, HTMLElement | null>) {
    for (const host of hit.values()) if (host) delete host.dataset.erasing;
  }
  useEffect(() => () => { if (wipe.current) clear(wipe.current.hit); }, []);

  function sweep(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = wipe.current;
    if (!drag || event.pointerId !== drag.id) return;
    const reach = 9 / flow.getZoom();
    const from = flow.screenToFlowPosition(drag.last), to = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    drag.last = { x: event.clientX, y: event.clientY };
    // A fast pointer skips pixels: test along the way it came, not only where it is now.
    const steps = Math.min(48, Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / reach)));
    for (const stroke of drag.strokes) {
      if (drag.hit.has(stroke.id)) continue;
      const near = reach + (stroke.style?.weight ?? 2.6) / 2;
      for (let step = 0; step <= steps; step++) {
        if (!inkHit(stroke, { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps }, near)) continue;
        // Faded straight on the element: the stroke is still part of the document until the pointer is released.
        const host = layer.current?.parentElement?.querySelector<HTMLElement>('.react-flow__node[data-id="' + CSS.escape(stroke.id) + '"]') ?? null;
        if (host) host.dataset.erasing = 'true';
        drag.hit.set(stroke.id, host);
        break;
      }
    }
  }

  function finish(event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) {
    const drag = wipe.current;
    if (!drag || event.pointerId !== drag.id) return;
    if (!cancelled) sweep(event);
    wipe.current = null;
    clear(drag.hit);
    if (!cancelled && drag.hit.size) erase([...drag.hit.keys()]);
  }

  return <div ref={layer} className="canvas-eraser-layer" aria-label={t('graph.eraserArea')}
    onPointerDown={event => {
      if (event.button !== 0 || wipe.current) return;
      wipe.current = { id: event.pointerId, last: { x: event.clientX, y: event.clientY }, strokes: strokes(), hit: new Map() };
      event.currentTarget.setPointerCapture(event.pointerId);
      sweep(event);
    }} onPointerMove={sweep} onPointerUp={event => finish(event, false)}
    onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)} />;
}

function placementBox(shape: ShapeTool, at: Point, from: Point | undefined, zoom: number, constrain = false) {
  const size = shape === 'mindmap' ? { width: 136, height: 48 } : shape === 'note' ? stickyNoteSize : nodeSize({ shape });
  if (!isGraphShape(shape) || !from || Math.hypot(at.x - from.x, at.y - from.y) < 5) {
    return { center: at, width: size.width * zoom, height: size.height * zoom, custom: false };
  }
  let width = Math.max(24 * zoom, Math.abs(at.x - from.x));
  let height = Math.max(24 * zoom, Math.abs(at.y - from.y));
  if (shape === 'circle' || shape === 'connector') width = height = Math.max(width, height);
  else if (constrain) {
    const scale = Math.max(width / size.width, height / size.height);
    width = size.width * scale;
    height = size.height * scale;
  }
  return { width, height, custom: true, center: {
    x: from.x + width / 2 * (at.x < from.x ? -1 : 1),
    y: from.y + height / 2 * (at.y < from.y ? -1 : 1),
  } };
}

/** `shown` is text the field holds that is not the label yet (an IME is still composing it); the node is sized for it. */
type Edit = { kind: 'node' | 'edge'; id: string; label: string; shown?: string };
/** What ends up selected after a redraw; omitted means "keep the current selection". */
type Picked = { node?: string; edge?: string; nodes?: Iterable<string>; edges?: Iterable<string> };
type Chosen = { nodes: Set<string>; edges: Set<string> };
/** Connectors that travel with a drag React Flow runs: it moves the nodes, the canvas moves these alongside. */
type Carry = {
  origin: Map<string, Point>; moved: Set<string>; picked: Set<string>; edges: Map<string, GraphEdge>;
  delta: Point; shown: boolean;
};
type QuickLink = { edge: GraphEdge; point: Point; screen: Point };
type ContextTarget = { point: Point; node?: string; edge?: string };
type DropCandidate = {
  id: string; rect: Rect; depth: number;
  side: NonNullable<LayoutNode['topicView']>['side'];
  layout: MindLayout;
};
type TopicDrag = {
  id: string; origin: Point; root: boolean; family: Set<string>; descendants: Map<string, Point>;
  buckets: Map<string, DropCandidate[]>;
};
const bucketSize = 240;
const bucketKey = (x: number, y: number) => Math.floor(x / bucketSize) + ':' + Math.floor(y / bucketSize);

function angleFrom(center: Point, point: Point) {
  return Math.atan2(point.y - center.y, point.x - center.x) * 180 / Math.PI;
}

function withLabel(block: GraphBlock, edit: Edit): GraphBlock {
  if (edit.kind === 'node') return { ...block, nodes: block.nodes.map(node =>
    node.id === edit.id && node.label !== edit.label ? { ...node, label: edit.label } : node) };
  return { ...block, edges: block.edges.map(edge =>
    graphEdgeId(edge) === edit.id && edge.label !== edit.label ? { ...edge, label: edit.label } : edge) };
}

function edgeAnchor(id: string, end: 'source' | 'target') {
  return '@nolora-edge:' + end + ':' + id;
}

function eventPoint(event: MouseEvent | TouchEvent): Point | undefined {
  const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
  return pointer && { x: pointer.clientX, y: pointer.clientY };
}

function hitPort(handle: string | null | undefined): Port | undefined {
  return ports.find(port => port === handle);
}

type Guide = { x1: number; y1: number; x2: number; y2: number };
type Line = { value: number; from: number; to: number };
type SnapIndex = { x: Line[]; y: Line[] };
type Arrange = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'spreadX' | 'spreadY';

function snapIndex(nodes: CanvasNode[], exclude: ReadonlySet<string>): SnapIndex {
  const x: Line[] = [], y: Line[] = [];
  for (const node of nodes) {
    if (node.type !== 'diagram' || exclude.has(node.id) || node.data.node.shape === 'ink') continue;
    const rect = nodeRect({ ...node.data.node, x: node.position.x, y: node.position.y });
    for (const value of [rect.x, rect.x + rect.width / 2, rect.x + rect.width]) x.push({ value, from: rect.y, to: rect.y + rect.height });
    for (const value of [rect.y, rect.y + rect.height / 2, rect.y + rect.height]) y.push({ value, from: rect.x, to: rect.x + rect.width });
  }
  x.sort((a, b) => a.value - b.value);
  y.sort((a, b) => a.value - b.value);
  return { x, y };
}

/** Binary search for the line closest to `value` within `limit`. */
function nearestLine(lines: Line[], value: number, limit: number) {
  let low = 0, high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].value < value - limit) low = middle + 1;
    else high = middle;
  }
  let best: Line | undefined;
  for (let i = low; i < lines.length && lines[i].value <= value + limit; i++) {
    if (!best || Math.abs(lines[i].value - value) < Math.abs(best.value - value)) best = lines[i];
  }
  return best;
}

function guidesAt(lines: Line[], values: number[], from: number, to: number, vertical: boolean): Guide[] {
  const guides: Guide[] = [];
  for (const value of values) {
    const hits = lines.filter(line => Math.abs(line.value - value) < .5);
    if (!hits.length) continue;
    const start = Math.min(from, ...hits.map(line => line.from)) - 8, end = Math.max(to, ...hits.map(line => line.to)) + 8;
    guides.push(vertical ? { x1: value, y1: start, x2: value, y2: end } : { x1: start, y1: value, x2: end, y2: value });
  }
  return guides;
}

/** Snaps a moving rectangle's edges and centre to other shapes (Feishu/Whimsical style) and returns guide lines. */
function snapRect(rect: Rect, index: SnapIndex, limit: number) {
  let dx = 0, dy = 0, bestX = limit + 1, bestY = limit + 1;
  for (const fraction of [0, .5, 1]) {
    const x = rect.x + rect.width * fraction, y = rect.y + rect.height * fraction;
    const hitX = nearestLine(index.x, x, limit), hitY = nearestLine(index.y, y, limit);
    if (hitX && Math.abs(hitX.value - x) < bestX) { bestX = Math.abs(hitX.value - x); dx = hitX.value - x; }
    if (hitY && Math.abs(hitY.value - y) < bestY) { bestY = Math.abs(hitY.value - y); dy = hitY.value - y; }
  }
  const snappedX = bestX <= limit, snappedY = bestY <= limit;
  const moved = { ...rect, x: rect.x + (snappedX ? dx : 0), y: rect.y + (snappedY ? dy : 0) };
  const xs = [moved.x, moved.x + moved.width / 2, moved.x + moved.width];
  const ys = [moved.y, moved.y + moved.height / 2, moved.y + moved.height];
  const guides = [
    ...(snappedX ? guidesAt(index.x, xs, moved.y, moved.y + moved.height, true) : []),
    ...(snappedY ? guidesAt(index.y, ys, moved.x, moved.x + moved.width, false) : []),
  ];
  return { dx: snappedX ? dx : 0, dy: snappedY ? dy : 0, guides };
}

const bypassSnap = (event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }) => event.metaKey || event.ctrlKey || event.altKey;

function SnapGuides({ path }: { path: RefObject<SVGPathElement | null> }) {
  return <ViewportPortal>
    <svg className="canvas-guides" aria-hidden="true"><path ref={path} /></svg>
  </ViewportPortal>;
}

/** `items` counts what can be arranged: shapes and free-standing lines. `locked` means every selected item is. */
type Frame = {
  x: number; y: number; width: number; height: number; items: number; dragging: boolean; grouped: boolean; locked: boolean;
};
const sameFrame = (a: Frame | null, b: Frame | null) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y
  && a.width === b.width && a.height === b.height && a.items === b.items && a.dragging === b.dragging
  && a.grouped === b.grouped && a.locked === b.locked);

/** One bounding box for a multi-selection, with align, distribute, group and lock actions. */
function SelectionFrame({ arrange, tools, onExport, onGroup, onUngroup, onLock }: {
  arrange(mode: Arrange): void; tools: boolean; onExport(mode: 'download' | 'copy'): void;
  onGroup(): void; onUngroup(): void; onLock(lock: boolean): void;
}) {
  const store = useStoreApi<CanvasNode, CanvasEdge>();
  const frame = useStore(state => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, items = 0, count = 0, dragging = false;
    let grouped = false, locked = true;
    const include = (rect: Rect) => {
      left = Math.min(left, rect.x); top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height);
    };
    for (const node of state.nodes) {
      if (!node.selected || node.type !== 'diagram') continue;
      const shown = (node as CanvasNode).data.node;
      const at = state.nodeLookup.get(node.id)?.internals.positionAbsolute ?? node.position;
      include(nodeRect({ ...shown, x: at.x, y: at.y }));
      items++;
      count++;
      dragging ||= !!node.dragging;
      grouped ||= !!groupOf(shown);
      locked &&= isLocked(shown);
    }
    for (const edge of state.edges) {
      if (!edge.selected) continue;
      count++;
      let free = 0;
      for (const end of [edge.source, edge.target]) {
        const internal = state.nodeLookup.get(end);
        if (internal?.type !== 'edge-anchor') continue;
        include({ ...internal.internals.positionAbsolute, width: 1, height: 1 });
        free++;
      }
      if (free === 2) items++;
      const shown = (edge as CanvasEdge).data?.edge;
      grouped ||= !!shown && !!groupOf(shown);
      locked &&= !!shown && isLocked(shown);
    }
    return count > 1 && Number.isFinite(left)
      ? { x: left, y: top, width: right - left, height: bottom - top, items, dragging, grouped, locked } : null;
  }, sameFrame);
  const [x, y, zoom] = useStore(state => state.transform);
  if (!frame) return null;
  const pad = 6;
  return <>
    <div className="canvas-selection-frame" aria-hidden="true" style={{
      left: frame.x * zoom + x - pad, top: frame.y * zoom + y - pad, width: frame.width * zoom + pad * 2, height: frame.height * zoom + pad * 2,
    }} />
    {tools && frame.items > 1 && !frame.dragging && <CanvasToolbar rect={frame} label={t('graph.alignDistributeAndGroup')} className="is-multi"
      reserve={{ top: pad + 2, bottom: pad + 2, side: pad + 2 }}
      avoid={near => {
        const state = store.getState();
        return sceneObstacles(state, new Set(state.nodes.filter(node => node.selected).map(node => node.id)), near);
      }}>
      <IconButton label={t('graph.alignLeft')} disabled={frame.locked} onClick={() => arrange('left')}><AlignStartVertical size={16} /></IconButton>
      <IconButton label={t('graph.centerHorizontally')} disabled={frame.locked} onClick={() => arrange('center')}><AlignCenterVertical size={16} /></IconButton>
      <IconButton label={t('graph.alignRight')} disabled={frame.locked} onClick={() => arrange('right')}><AlignEndVertical size={16} /></IconButton>
      <span className="canvas-separator" />
      <IconButton label={t('graph.alignTop')} disabled={frame.locked} onClick={() => arrange('top')}><AlignStartHorizontal size={16} /></IconButton>
      <IconButton label={t('graph.centerVertically')} disabled={frame.locked} onClick={() => arrange('middle')}><AlignCenterHorizontal size={16} /></IconButton>
      <IconButton label={t('graph.alignBottom')} disabled={frame.locked} onClick={() => arrange('bottom')}><AlignEndHorizontal size={16} /></IconButton>
      <span className="canvas-separator" />
      <IconButton label={t('graph.distributeHorizontally')} disabled={frame.locked || frame.items < 3} onClick={() => arrange('spreadX')}><AlignHorizontalDistributeCenter size={16} /></IconButton>
      <IconButton label={t('graph.distributeVertically')} disabled={frame.locked || frame.items < 3} onClick={() => arrange('spreadY')}><AlignVerticalDistributeCenter size={16} /></IconButton>
      <span className="canvas-separator" />
      {frame.grouped
        ? <IconButton label={t('graph.ungroup')} shortcut={canvasKeys.ungroup} onClick={onUngroup}><Ungroup size={16} /></IconButton>
        : <IconButton label={t('graph.groupLabel')} shortcut={canvasKeys.group} onClick={onGroup}><Group size={16} /></IconButton>}
      <IconButton label={frame.locked ? t('graph.unlock') : t('graph.lock')} shortcut={canvasKeys.lock} onClick={() => onLock(!frame.locked)}>
        {frame.locked ? <LockOpen size={16} /> : <Lock size={16} />}
      </IconButton>
      <span className="canvas-separator" />
      <Menu.Root>
        <Menu.Trigger asChild><IconButton label={t('graph.exportSelectionAsImage')}><Download size={16} /></IconButton></Menu.Trigger>
        <MenuContent align="end">
          <MenuItem icon={<Download size={15} />} onSelect={() => onExport('download')}>{t('graph.downloadAsImage')}</MenuItem>
          <MenuItem icon={<Copy size={15} />} onSelect={() => onExport('copy')}>{t('graph.copyImageClipboard')}</MenuItem>
        </MenuContent>
      </Menu.Root>
    </CanvasToolbar>}
  </>;
}

const sameData = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

function GraphScene({ initial, onChange, onExit, loadImage, pickImage, saveImage }: GraphProps) {
  const locale = useLocale();
  const accessibility = useMemo<ReactFlowProps['ariaLabelConfig']>(() => ({
    'node.a11yDescription.default': t('graph.nodeKeyboard'),
    'node.a11yDescription.keyboardDisabled': t('graph.nodeWithArrowsKeyboard'),
    'node.a11yDescription.ariaLiveMessage': ({ x, y }) => t('graph.nodePosition', { x, y }),
    'edge.a11yDescription.default': t('graph.edgeKeyboard'),
    'handle.ariaLabel': t('graph.connectionHandle'),
  }), [locale]);
  const mind = initial.kind === 'mind';
  const board = initial.kind === 'board';
  const tools = mind ? [] : board ? boardTools : flowTools;
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  const store = useStoreApi<CanvasNode, CanvasEdge>();
  const canvas = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const linePreview = useRef<SVGPathElement>(null);
  const gesture = useRef<{ id: number; origin: Point } | null>(null);
  const previewFrame = useRef(0);
  const adjustment = useRef<AbortController | null>(null);
  const reconnecting = useRef(false);
  const alive = useRef(true);
  const graph = useRef(initial);
  const history = useRef<{ past: GraphBlock[]; future: GraphBlock[] }>({ past: [], future: [] });
  const editing = useRef<Edit | null>(null);
  const source = useRef<string | null>(null);
  const quick = useRef<QuickLink | null>(null);
  const [quickLink, setQuickLink] = useState<QuickLink | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [selection, setSelection] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [picker, setPicker] = useState<'shapes' | 'notes' | 'pen' | null>(null);
  const [noteColor, setNoteColor] = useState(stickyNoteColor);
  const [pen, setPen] = useState(rememberedPen);
  const [minimap, setMinimap] = useState(() => localStorage.getItem('nolora.canvas.minimap') === 'on');
  const [exporting, setExporting] = useState(false);
  const exportBusy = useRef(false);
  /** The group whose members are being edited one by one after a double-click; null when groups act as a whole. */
  const entered = useRef<string | null>(null);
  const carry = useRef<Carry | null>(null);
  const draftFrame = useRef(0);
  const marquee = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [space, setSpace] = useState(false);
  const spaceHeld = useRef(false);
  const [rightPan, setRightPan] = useState(false);
  const rightPanGesture = useRef<{
    id: number; origin: Point; start: { x: number; y: number; zoom: number }; moved: boolean; target: Element | null;
  } | null>(null);
  const allowContext = useRef(false);
  const suppressContextUntil = useRef(0);
  const panning = space || rightPan;
  const activeTool = panning ? 'hand' : tool;
  const topicDrag = useRef<TopicDrag | null>(null);
  const dropHighlight = useRef<HTMLElement | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [context, setContext] = useState<ContextTarget | null>(null);
  const [grid, setGrid] = useState(() => localStorage.getItem('nolora.canvas.grid') === 'on');
  const [quickCreate, setQuickCreate] = useState(() => localStorage.getItem('nolora.canvas.quick') !== 'off');
  const [feedback, setFeedback] = useState('');
  const [feedbackText, setFeedbackText] = useState('');
  const [uploads, setUploads] = useState(0);
  const [hasTopics, setHasTopics] = useState(() => mind || initial.nodes.some(node => !!node.topic));
  const cullNodes = useStore(state => state.nodes.length > 100);
  const noteAppearance = { size: stickyNoteSize, style: { fill: noteColor } };
  const [sole, setSole] = useState<string | null>(null);
  const [summary, setSummary] = useState(() => summarize(initial));
  const [outline, setOutline] = useState(false);
  const outlinePresence = usePresence(outline && mind, 170);
  const feedbackPresence = usePresence(!!feedback || uploads > 0 || exporting, 140);
  const outlineOpen = useRef(false);
  outlineOpen.current = outline;
  const [outlineFocus, setOutlineFocus] = useState<string | null>(null);
  const [relatingFrom, setRelatingFrom] = useState<string | null>(null);
  const relatingRef = useRef<string | null>(null);
  relatingRef.current = relatingFrom;
  const [mindSearchOpen, setMindSearchOpen] = useState(false);
  // `mindQuery` is what the search field shows, pinyin still being composed included; `mindTerm` is what is searched.
  const [mindQuery, setMindQuery] = useState('');
  const [mindTerm, setMindTerm] = useState('');
  const [mindMatchIndex, setMindMatchIndex] = useState(0);
  const mindComposing = useRef(false);
  /** Set when the term changed: the next Enter goes to the current match instead of past it. */
  const mindFresh = useRef(true);
  const mindSearchInput = useRef<HTMLInputElement>(null);
  const [revision, setRevision] = useState(0);
  const guidePath = useRef<SVGPathElement>(null);
  const relatingPreview = useRef<SVGPathElement>(null);
  const relatingFrame = useRef(0);
  const dragSnap = useRef<{ index: SnapIndex; ids: Set<string>; offset: Point } | null>(null);
  const zoomTarget = useRef<{ value: number; until: number } | null>(null);
  const topicFrame = useRef(0);
  const topicPending = useRef<{ point?: Point; position: Point } | null>(null);
  const layoutAnim = useRef(0);
  const layoutTargets = useRef<Map<string, Point> | null>(null);
  const pointerAt = useRef<Point | null>(null);
  const pasteWait = useRef(0);
  const pasteIgnoreUntil = useRef(0);
  const pasteMemo = useRef<{ text: string; at: string; count: number } | null>(null);
  const exitUntil = useRef(0);
  const freshNodes = useRef<Set<string>>(new Set());
  const freshTimer = useRef<number | undefined>(undefined);
  const measureHud = useRef<HTMLDivElement>(null);
  const exportRef = useRef<(mode: 'download' | 'copy', scope: 'all' | 'selection') => void>(() => {});
  const mindMatches = useMemo(() => {
    const term = mindTerm.trim().toLowerCase();
    if (!term || !mind) return [];
    return graph.current.nodes
      .filter(node => isTopic(graph.current, node))
      .filter(node => [node.label, ...(node.topic?.tags ?? []), node.topic?.note ?? '']
        .some(field => field.toLowerCase().includes(term)))
      .map(node => node.id);
    // Re-evaluate whenever revision or graph query changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mind, mindTerm, revision, mindSearchOpen]);
  const canvasState = useMemo(() => ({
    sole,
    active: tool === 'select' && !panning,
    searchMatches: mind && mindSearchOpen && mindTerm.trim() ? new Set(mindMatches) : null,
    relatingFrom,
    onExport: (mode: 'download' | 'copy', scope: 'all' | 'selection') => exportRef.current(mode, scope),
  }), [sole, tool, panning, mind, mindSearchOpen, mindTerm, mindMatches, relatingFrom]);
  const [canvasFacts] = useState(() => createCanvasStore(canvasState));
  // Published before paint; each node and edge then re-renders only if the fact it reads changed.
  useLayoutEffect(() => canvasFacts.set(canvasState), [canvasFacts, canvasState]);

  function summarize(block: GraphBlock) {
    if (!block.nodes.length && !block.edges.length) return 'empty';
    return block.kind === 'mind' && block.nodes.length <= 1 ? 'lonely' : 'busy';
  }

  function drawGuides(guides: Guide[]) {
    const path = guidePath.current;
    if (!path) return;
    if (!guides.length) path.removeAttribute('d');
    else path.setAttribute('d', guides.map(line => 'M' + line.x1 + ' ' + line.y1 + 'L' + line.x2 + ' ' + line.y2).join(''));
  }

  function primeActions(kind: Edit['kind'], id: string): LabelActions {
    return {
      primed: true, change() {}, finish() {},
      begin(text: string) {
        startLabel({ kind, id, label: text });
        if (text) publishGraph(graph.current);
      },
    };
  }

  function labelActions(kind: Edit['kind'], id: string) {
    if (editing.current?.kind !== kind || editing.current.id !== id) return undefined;
    return {
      change(label: string) { changeLabel(kind, id, label); },
      finish(label: string | null) { finishLabel(kind, id, label); },
      size(label: string) { showDraft(kind, id, label); },
    };
  }

  function nodeView(node: LayoutNode, selected = false, linked = flow.getNode(node.id)?.data.linked ?? ''): CanvasNode {
    const size = nodeSize(node);
    const label = labelActions('node', node.id);
    const locked = isLocked(node);
    return { id: node.id, type: 'diagram', position: { x: node.x, y: node.y }, style: size, selected,
      ...(locked ? { draggable: false } : undefined),
      // A stroke is hit on its line, not on its whole bounding box (see `.diagram-ink-node`).
      className: node.shape === 'ink' ? 'diagram-ink-node' : undefined,
      width: size.width, height: size.height, initialWidth: size.width, initialHeight: size.height, handles: modelHandles(node),
      // Known up front, so React Flow never sees an unmeasured node mid-drag (warning 015).
      measured: { width: size.width, height: size.height },
      ariaLabel: node.label || (node.topicView ? t('graph.newTopic') : nodeShapeName(node.shape)),
      data: {
        node, loadImage, label: node.topicView && label ? { ...label, insert: action => addTopic(node.id, action) } : label,
        editable: !mind, controls: !mind && !node.topicView, fresh: freshNodes.current.has(node.id) || undefined,
        prime: primeActions('node', node.id), linked, locked: locked || undefined,
        ...(!mind && !node.topicView ? { lock: () => lockElements(new Set([node.id]), new Set(), !locked) } : {}),
        ...(!mind && !node.topicView && isGraphShape(node.shape) ? { quickAdd: (port: Port) => quickAdd(node.id, port) } : {}),
        ...(node.topicView ? { topic: {
          insert: (action: TopicAction) => addTopic(node.id, action),
          fold: () => toggleTopic(node.id),
          structure: (layout: MindLayout) => switchTopicLayout(node.id, layout),
          patch: (change: Partial<MindTopic>) => patchTopic(node.id, change),
          relate: () => startRelating(node.id),
        } } : {}),
        change: change => changeNode(node.id, change),
        edit: () => startText(node),
        duplicate: () => duplicateSelection(new Set([node.id]), new Set()),
        stack: front => stackNode(node.id, front),
        remove: () => removeElements(new Set([node.id]), new Set()),
        adjust: (event, corner) => adjustNode(event, node, corner),
      } };
  }

  function anchorView(point: Point, id: string): CanvasNode {
    const anchor: GraphNode = { ...point, id, shape: 'text', label: '' };
    return { ...nodeView(anchor), type: 'edge-anchor', position: { x: point.x - .5, y: point.y - .5 },
      className: 'diagram-anchor-node', width: 1, height: 1, initialWidth: 1, initialHeight: 1, measured: { width: 1, height: 1 },
      handles: [freeHandle], style: { width: 1, height: 1, pointerEvents: 'none' }, selectable: false, focusable: false, draggable: false };
  }

  function edgeView(edge: GraphEdge, selected: boolean, draft = false): CanvasEdge {
    const id = graphEdgeId(edge);
    const structural = edge.branch === true;
    const locked = isLocked(edge);
    return {
      id, type: 'connector', selected: !structural && selected, className: structural ? 'diagram-mind-link' : undefined,
      source: typeof edge.source === 'string' ? edge.source : edgeAnchor(id, 'source'),
      target: typeof edge.target === 'string' ? edge.target : edgeAnchor(id, 'target'),
      sourceHandle: typeof edge.source === 'string' ? edge.sourcePort ?? 'right' : 'anchor',
      targetHandle: typeof edge.target === 'string' ? edge.targetPort ?? 'left' : 'anchor',
      reconnectable: !mind && !draft && !structural && !locked, selectable: !draft && !structural, focusable: !draft && !structural,
      ariaLabel: edge.label || t('graph.connector'),
      data: {
        edge, kind: initial.kind, controls: !structural, draft, label: labelActions('edge', id), prime: primeActions('edge', id),
        locked: locked || undefined,
        lock: () => lockElements(new Set(), new Set([id]), !locked),
        change: change => changeEdge(id, change),
        restyle: change => restyleEdge(id, change),
        edit: () => startEdgeText(id),
        remove: () => removeElements(new Set(), new Set([id])),
        bend: (event, at, direct) => adjustBend(event, edge, at, direct),
        move: event => dragLine(event, id),
      },
    };
  }

  function scene(next: GraphBlock, nodes: Set<string>, edges: Set<string>, draft?: GraphEdge,
    previousNodes = new Map<string, CanvasNode>(), previousEdges = new Map<string, CanvasEdge>()) {
    const projected = layoutGraph(draftView(next));
    const links = draft ? [...projected.edges, draft] : projected.edges;
    // Ports that already carry a connector don't offer a quick-add arrow.
    const linked = new Map<string, string>();
    const use = (end: GraphEdge['source'], port: Port) => {
      if (typeof end === 'string') linked.set(end, (linked.get(end) ?? '') + port + ' ');
    };
    for (const edge of links) {
      use(edge.source, edge.sourcePort ?? 'right');
      use(edge.target, edge.targetPort ?? 'left');
    }
    const items = projected.nodes.map(node => {
      const previous = previousNodes.get(node.id);
      const selected = nodes.has(node.id);
      const label = editing.current?.kind === 'node' && editing.current.id === node.id;
      const ports = linked.get(node.id) ?? '';
      if (previous?.type === 'diagram' && sameData(previous.data.node, node) && !!previous.data.label === label
        && previous.data.linked === ports) {
        // Equal data is not enough: a drag, an undone move or a half-run animation leaves the old position on screen.
        const placed = previous.position.x === node.x && previous.position.y === node.y;
        if (placed && !!previous.selected === selected) return previous;
        return placed ? { ...previous, selected } : { ...previous, selected, position: { x: node.x, y: node.y } };
      }
      return nodeView(node, selected, ports);
    });
    function anchor(point: Point, id: string) {
      const before = previousNodes.get(id);
      return before?.data.node.x === point.x && before.data.node.y === point.y ? before : anchorView(point, id);
    }
    for (const edge of links) {
      const id = graphEdgeId(edge);
      if (typeof edge.source !== 'string') items.push(anchor(edge.source, edgeAnchor(id, 'source')));
      if (typeof edge.target !== 'string') items.push(anchor(edge.target, edgeAnchor(id, 'target')));
    }
    return { nodes: items, edges: links.map(edge => {
      const id = graphEdgeId(edge), previous = previousEdges.get(id), selected = edges.has(id);
      const label = editing.current?.kind === 'edge' && editing.current.id === id;
      if (previous?.data && sameData(previous.data.edge, edge) && !!previous.data.label === label && previous.data.draft === (edge === draft)) {
        return !!previous.selected === selected ? previous : { ...previous, selected };
      }
      return edgeView(edge, selected, edge === draft);
    }) };
  }

  const [initialScene] = useState(() => scene(initial, new Set(mind ? topicTree(initial).roots.slice(0, 1) : []), new Set()));

  /**
   * The block as the canvas draws it while a topic title is being typed: sized to the text in the field, so the topic
   * grows with every character instead of only when the label is committed. The stored block is not changed.
   */
  function draftView(block: GraphBlock) {
    const edit = editing.current;
    if (edit?.kind !== 'node') return block;
    const node = block.nodes.find(entry => entry.id === edit.id);
    const text = edit.shown ?? edit.label;
    if (!node || !isTopic(block, node) || node.label === text) return block;
    return withLabel(block, { ...edit, label: text });
  }

  /** Redraws the edited topic at the size of its draft, at most once a frame. */
  function redrawDraft() {
    const edit = editing.current;
    if (edit?.kind !== 'node' || draftFrame.current) return;
    const node = graph.current.nodes.find(entry => entry.id === edit.id);
    if (!node || !isTopic(graph.current, node)) return;
    draftFrame.current = requestAnimationFrame(() => {
      draftFrame.current = 0;
      if (alive.current && editing.current) replaceScene(graph.current);
    });
  }

  function showDraft(kind: Edit['kind'], id: string, text: string) {
    const edit = editing.current;
    if (edit?.kind !== kind || edit.id !== id || edit.shown === text) return;
    edit.shown = text;
    redrawDraft();
  }

  function selectionIds(): Chosen {
    const live = store.getState();
    return {
      nodes: new Set(live.nodes.filter(node => node.selected).map(node => node.id)),
      edges: new Set(live.edges.filter(edge => edge.selected).map(edge => edge.id)),
    };
  }

  function setSelected({ nodes, edges }: Chosen) {
    flow.setNodes(all => all.map(node => !!node.selected === nodes.has(node.id) ? node : { ...node, selected: nodes.has(node.id) }));
    flow.setEdges(all => all.map(edge => !!edge.selected === edges.has(edge.id) ? edge : { ...edge, selected: edges.has(edge.id) }));
  }

  /** Adds the rest of every group the selection touches (except the group entered for editing). */
  function selectGroups() {
    const chosen = selectionIds(), full = withGroups(graph.current, chosen, entered.current);
    if (full !== chosen) setSelected(full);
  }

  /**
   * A press on a grouped shape selects its whole group before React Flow starts the drag, so the group moves as one.
   * With a multi-select key held, the pressed shape is left for React Flow to toggle.
   */
  function pressGroup(id: string, multi: boolean) {
    const current = graph.current, group = groupIndex(current).get('n:' + id);
    if (group !== entered.current) entered.current = null;
    if (!group || group === entered.current) return;
    const members = groupsOf(current).get(group)!;
    const live = selectionIds(), already = live.nodes.has(id);
    const keep = already || multi;
    const nodes = keep ? new Set(live.nodes) : new Set<string>(), edges = keep ? new Set(live.edges) : new Set<string>();
    for (const member of members.nodes) if (member !== id || !multi || already) nodes.add(member);
    for (const member of members.edges) edges.add(member);
    setSelected({ nodes, edges });
  }

  /** Double-click on a grouped shape opens the group: its members are then selected and edited one at a time. */
  function enterGroup(id: string) {
    const group = groupIndex(graph.current).get('n:' + id);
    if (!group || group === entered.current) return false;
    entered.current = group;
    selectOnly({ node: id });
    setFeedback(t('graph.editingShapesInGroupPressEscOr'));
    return true;
  }

  function picked(selected?: Picked) {
    if (!selected) return selectionIds();
    return {
      nodes: new Set(selected.nodes ?? (selected.node ? [selected.node] : [])),
      edges: new Set(selected.edges ?? (selected.edge ? [selected.edge] : [])),
    };
  }

  /** The store's own node and edge objects. `flow.getNodes()` copies them, which would make every redraw look like a full change. */
  function liveScene() {
    const live = store.getState();
    return { nodes: new Map(live.nodes.map(node => [node.id, node])), edges: new Map(live.edges.map(edge => [edge.id, edge])) };
  }

  /** Stops a running layout animation. Unless a redraw follows at once, `settle` puts every node on its target. */
  function cancelLayoutAnim(settle = true) {
    cancelAnimationFrame(layoutAnim.current);
    layoutAnim.current = 0;
    const targets = layoutTargets.current;
    layoutTargets.current = null;
    if (settle && targets) flow.setNodes(nodes => nodes.map(node => {
      const at = targets.get(node.id);
      return at && (node.position.x !== at.x || node.position.y !== at.y) ? { ...node, position: at } : node;
    }));
  }

  function markFresh(ids: string[]) {
    window.clearTimeout(freshTimer.current);
    freshNodes.current = new Set(ids);
    if (!ids.length) return;
    freshTimer.current = window.setTimeout(() => { freshNodes.current.clear(); }, 220);
  }

  function replaceScene(next: GraphBlock, selected?: Picked, draft?: GraphEdge) {
    cancelLayoutAnim(false);
    const before = picked(selected), live = liveScene();
    const current = scene(next, before.nodes, before.edges, draft, live.nodes, live.edges);
    flow.setNodes(current.nodes);
    flow.setEdges(current.edges);
  }

  function animateScene(next: GraphBlock, selected?: Picked, duration = 200) {
    cancelLayoutAnim(false);
    const before = picked(selected), live = liveScene();
    const fromPos = new Map([...live.nodes].map(([id, node]) => [id, node.position]));
    const target = scene(next, before.nodes, before.edges, undefined, live.nodes, live.edges);
    if (prefersReducedMotion() || duration <= 0 || target.nodes.length > 80 || fromPos.size === 0) {
      flow.setNodes(target.nodes);
      flow.setEdges(target.edges);
      return;
    }
    const parentOf = new Map<string, string>();
    for (const [id, edge] of topicTree(next).incoming) parentOf.set(id, edge.source);
    const starts = new Map<string, Point>();
    let hasMovement = false;
    for (const node of target.nodes) {
      let start = fromPos.get(node.id);
      if (!start) {
        let ancestor = parentOf.get(node.id);
        while (ancestor && !fromPos.has(ancestor)) ancestor = parentOf.get(ancestor);
        if (ancestor) start = fromPos.get(ancestor);
        else if (parentOf.has(node.id)) {
          const parentNode = target.nodes.find(entry => entry.id === parentOf.get(node.id));
          if (parentNode) start = parentNode.position;
        }
      }
      if (start && (Math.abs(start.x - node.position.x) > 0.5 || Math.abs(start.y - node.position.y) > 0.5)) {
        starts.set(node.id, start);
        hasMovement = true;
      }
    }
    if (!hasMovement) {
      flow.setNodes(target.nodes);
      flow.setEdges(target.edges);
      return;
    }
    flow.setEdges(target.edges);
    const targets = new Map<string, Point>();
    for (const node of target.nodes) if (starts.has(node.id)) targets.set(node.id, node.position);
    layoutTargets.current = targets;
    // Data and selection are final from the first frame; only positions travel, so a click during the move is kept.
    flow.setNodes(target.nodes.map(node => {
      const from = starts.get(node.id);
      return from ? { ...node, position: from } : node;
    }));
    const startedAt = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - startedAt) / duration);
      if (t >= 1) {
        cancelLayoutAnim();
        return;
      }
      const eased = 1 - Math.pow(1 - t, 3);
      flow.setNodes(nodes => nodes.map(node => {
        const from = starts.get(node.id), to = targets.get(node.id);
        return from && to ? { ...node, position: { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased } } : node;
      }));
      layoutAnim.current = requestAnimationFrame(step);
    };
    layoutAnim.current = requestAnimationFrame(step);
  }

  function publishGraph(next: GraphBlock) {
    onChange(editing.current ? withLabel(next, editing.current) : next);
  }

  function remember(next: GraphBlock) {
    const { past, future } = history.current;
    past.push(graph.current);
    if (past.length > 80) past.shift();
    future.length = 0;
    setCanUndo(true);
    setCanRedo(false);
    graph.current = next;
    noteGraph(next);
  }

  function noteGraph(next: GraphBlock) {
    setSummary(summarize(next));
    // A board holding a mind map draws the same outer boxes, summaries and fishbone spines, so it follows the block too.
    const topics = mind || next.nodes.some(node => !!node.topic);
    setHasTopics(topics);
    if (outlineOpen.current || topics) setRevision(value => value + 1);
  }

  function commit(next: GraphBlock, redraw = true, selected?: Picked, animate = false) {
    remember(next);
    if (redraw) {
      if (animate) animateScene(next, selected);
      else replaceScene(next, selected);
    }
    publishGraph(next);
  }

  function stepHistory(redo: boolean) {
    const { past, future } = history.current;
    const next = (redo ? future : past).pop();
    if (!next) return;
    (redo ? past : future).push(graph.current);
    setCanUndo(past.length > 0);
    setCanRedo(future.length > 0);
    editing.current = null;
    source.current = null;
    graph.current = next;
    noteGraph(next);
    if (mind || next.nodes.length <= 80) animateScene(next, undefined, 180);
    else replaceScene(next);
    onChange(next);
  }

  function changeLabel(kind: Edit['kind'], id: string, label: string) {
    const edit = editing.current;
    if (edit?.kind !== kind || edit.id !== id || (edit.label === label && edit.shown === undefined)) return;
    const resized = edit.shown !== undefined || edit.label !== label;
    edit.label = label;
    edit.shown = undefined;
    publishGraph(graph.current);
    if (resized) redrawDraft();
  }

  /** Removes a text box left without text. One that was only just created disappears from undo history as well. */
  function dropEmptyText(id: string) {
    const current = graph.current, { past } = history.current, before = past.at(-1);
    if (before && before.edges === current.edges && before.nodes.length === current.nodes.length - 1
      && current.nodes.at(-1)?.id === id && before.nodes.every((node, index) => node === current.nodes[index])) {
      past.pop();
      setCanUndo(past.length > 0);
      graph.current = before;
      noteGraph(before);
      replaceScene(before, {});
      onChange(before);
      return;
    }
    removeElements(new Set([id]), new Set());
  }

  function finishLabel(kind: Edit['kind'], id: string, label: string | null) {
    const edit = editing.current;
    if (!alive.current || edit?.kind !== kind || edit.id !== id) return;
    editing.current = null;
    const current = graph.current;
    const node = kind === 'node' ? current.nodes.find(entry => entry.id === id) : undefined;
    const original = kind === 'node' ? node?.label
      : current.edges.find(edge => graphEdgeId(edge) === id)?.label ?? '';
    const selected = kind === 'node' ? { node: id } : { edge: id };
    if (node?.shape === 'text' && !isTopic(current, node) && !(label ?? original ?? '').trim()) {
      dropEmptyText(id);
      return;
    }
    if (label === null || label === original) {
      replaceScene(current, selected);
      if (edit.label !== original) onChange(current);
      return;
    }
    const next = withLabel(current, { ...edit, label });
    remember(next);
    replaceScene(next, selected);
    if (label !== edit.label) onChange(next);
  }

  function hidePlacement() {
    cancelAnimationFrame(previewFrame.current);
    if (ghost.current) ghost.current.hidden = true;
    linePreview.current?.removeAttribute('d');
  }

  function cancelPlacement() {
    const id = gesture.current?.id;
    gesture.current = null;
    if (id !== undefined && canvas.current?.hasPointerCapture(id)) canvas.current.releasePointerCapture(id);
    hidePlacement();
  }

  function choose(next: Tool) {
    releaseSpace();
    endRightPan();
    cancelLayoutAnim();
    cancelPlacement();
    setPicker(null);
    source.current = null;
    if (isLineTool(tool)) flow.setNodes(nodes => nodes.map(node => ({ ...node, selected: false })));
    setTool(next);
  }

  function togglePicker(kind: NonNullable<typeof picker>, open: boolean) {
    if (open) {
      // The pen's settings open with the pen in hand; the other pickers pick a tool from inside.
      choose(kind === 'pen' ? 'pen' : 'select');
      setPicker(kind);
    } else {
      setPicker(current => current === kind ? null : current);
    }
  }

  function startText(node: GraphNode) {
    if (node.shape !== 'image' && node.shape !== 'ink' && !isLocked(node)) startLabel({ kind: 'node', id: node.id, label: node.label });
  }

  function startEdgeText(id: string) {
    const edge = graph.current.edges.find(edge => graphEdgeId(edge) === id);
    if (edge && !isLocked(edge)) startLabel({ kind: 'edge', id, label: edge.label ?? '' });
  }

  function startLabel(next: Edit) {
    const active = editing.current;
    if (active?.kind === next.kind && active.id === next.id) return;
    if (active) finishLabel(active.kind, active.id, active.label);
    editing.current = next;
    replaceScene(graph.current, next.kind === 'node' ? { node: next.id } : { edge: next.id });
  }

  /**
   * Adds a shape at `position` (its centre), switches back to the select tool and selects it. `quiet` is for results
   * that arrive on their own time (an upload finishing): they join the board without touching the tool, the
   * selection or a label being typed.
   */
  function place(shape: ShapeTool | 'image', position: Point, options?: { image?: string; size?: Size }, quiet = false) {
    if (shape === 'mindmap') {
      addTopic(undefined, 'child', { x: position.x - 68, y: position.y - 24 });
      return;
    }
    const current = graph.current;
    const node: GraphNode = { id: crypto.randomUUID(), x: position.x, y: position.y, shape,
      label: shape === 'image' ? '图片' : '', ...(shape === 'note' ? noteAppearance : undefined), ...options };
    const { width, height } = nodeSize(node);
    node.x -= width / 2;
    node.y -= height / 2;
    markFresh([node.id]);
    if (quiet) {
      commit({ ...current, nodes: [...current.nodes, node] });
      return;
    }
    choose('select');
    if (shape !== 'image') editing.current = { kind: 'node', id: node.id, label: node.label };
    commit({ ...current, nodes: [...current.nodes, node] }, true, { node: node.id });
  }

  function isCanvasTarget(target: EventTarget) {
    // The pen and eraser surfaces lie over the canvas and count as it (right-drag panning, the paste position).
    return target instanceof Element && !!target.closest('.react-flow,.canvas-ink-layer,.canvas-eraser-layer');
  }

  /** Whether something is being dragged or drawn right now; a redraw then would yank it back. */
  function handsBusy() {
    return !!adjustment.current || !!carry.current || !!topicDrag.current || !!gesture.current || !!dragSnap.current
      || store.getState().nodes.some(node => node.dragging);
  }

  function movePlacement(event: ReactPointerEvent<HTMLDivElement>) {
    if (spaceHeld.current || rightPanGesture.current) return;
    if (!isShapeTool(tool) && !isLineTool(tool)) return;
    if (gesture.current ? gesture.current.id !== event.pointerId : !isCanvasTarget(event.target)) {
      if (!gesture.current) hidePlacement();
      return;
    }
    const at = { x: event.clientX, y: event.clientY };
    const shape = tool;
    const constrain = event.shiftKey;
    cancelAnimationFrame(previewFrame.current);
    previewFrame.current = requestAnimationFrame(() => {
      if (!canvas.current) return;
      const { left, top } = canvas.current.getBoundingClientRect();
      if (isLineTool(shape)) {
        const start = gesture.current?.origin;
        if (!start || !linePreview.current) return;
        const a = { x: start.x - left, y: start.y - top };
        const b = { x: at.x - left, y: at.y - top };
        const edge = { source: a, target: b, route: shape === 'line' ? 'straight' as const : 'elbow' as const };
        linePreview.current.setAttribute('d', edgeGeometry(edge, a, b, initial.kind).path);
        return;
      }
      if (!ghost.current || !isShapeTool(shape)) return;
      const { center, width, height } = placementBox(shape, at, gesture.current?.origin, flow.getZoom(), constrain);
      const x = center.x - left - width / 2, y = center.y - top - height / 2;
      ghost.current.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      ghost.current.style.width = width + 'px';
      ghost.current.style.height = height + 'px';
      ghost.current.hidden = false;
    });
  }

  function moveRightPan(event: ReactPointerEvent<HTMLDivElement>) {
    // Remembered for paste, which lands under the pointer.
    pointerAt.current = isCanvasTarget(event.target) ? { x: event.clientX, y: event.clientY } : null;
    const pan = rightPanGesture.current;
    if (!pan || pan.id !== event.pointerId) return;
    // Releasing the right button can leave the pointer down if another button is still held.
    if (!(event.buttons & 2)) {
      endRightPan(event);
      return;
    }
    const dx = event.clientX - pan.origin.x, dy = event.clientY - pan.origin.y;
    if (!pan.moved && Math.hypot(dx, dy) >= 4) {
      pan.moved = true;
      // Only a real drag switches the canvas to panning; a plain right-click must not re-render the scene twice.
      setRightPan(true);
    }
    if (pan.moved) {
      void flow.setViewport({ x: pan.start.x + dx, y: pan.start.y + dy, zoom: pan.start.zoom }, { duration: 0 });
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function endRightPan(event?: ReactPointerEvent<HTMLDivElement>, allowMenu = false) {
    const pan = rightPanGesture.current;
    if (!pan || (event && event.pointerId !== pan.id)) return;
    rightPanGesture.current = null;
    setRightPan(false);
    if (canvas.current?.hasPointerCapture(pan.id)) canvas.current.releasePointerCapture(pan.id);
    suppressContextUntil.current = performance.now() + 80;
    if (allowMenu && !pan.moved && event && pan.target && canvas.current?.contains(pan.target)) {
      allowContext.current = true;
      try {
        pan.target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, view: window,
          clientX: event.clientX, clientY: event.clientY, button: 2,
        }));
      } finally {
        allowContext.current = false;
      }
    }
  }

  function startPlacement(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button === 2 && event.isPrimary && isCanvasTarget(event.target)
      && !(event.target instanceof Element && event.target.closest('input,textarea,.canvas-dock,.canvas-object-tools,.canvas-outline'))) {
      event.preventDefault();
      event.stopPropagation();
      cancelLayoutAnim();
      hidePlacement();
      rightPanGesture.current = {
        id: event.pointerId,
        origin: { x: event.clientX, y: event.clientY },
        start: flow.getViewport(),
        moved: false,
        target: event.target instanceof Element ? event.target : null,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) return;
    const focused = document.activeElement;
    if ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
      && canvas.current?.contains(focused) && focused !== event.target) focused.blur();
    if (spaceHeld.current || rightPanGesture.current || !event.isPrimary || !isCanvasTarget(event.target)) return;
    if (tool === 'select' && event.target instanceof Element) {
      const hit = event.target.closest<HTMLElement>('.react-flow__node:not(.diagram-anchor-node)');
      if (hit?.dataset.id && !event.target.closest('.nodrag')) pressGroup(hit.dataset.id, event.shiftKey || event.metaKey || event.ctrlKey);
      else if (event.target.closest('.react-flow__pane')) entered.current = null;
    }
    const drawLine = isLineTool(tool) && event.target instanceof Element && !!event.target.closest('.react-flow__pane');
    if (!isShapeTool(tool) && !drawLine) return;
    event.preventDefault();
    event.stopPropagation();
    canvas.current?.focus({ preventScroll: true });
    gesture.current = { id: event.pointerId, origin: { x: event.clientX, y: event.clientY } };
    event.currentTarget.setPointerCapture(event.pointerId);
    movePlacement(event);
  }

  function finishPlacement(event: ReactPointerEvent<HTMLDivElement>) {
    if (rightPanGesture.current?.id === event.pointerId) {
      endRightPan(event, true);
      return;
    }
    const drawing = gesture.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    const at = { x: event.clientX, y: event.clientY };
    if (isLineTool(tool)) {
      cancelPlacement();
      if (Math.hypot(at.x - drawing.origin.x, at.y - drawing.origin.y) < 5) return;
      const current = graph.current;
      const edge: GraphEdge = { id: crypto.randomUUID(), source: flow.screenToFlowPosition(drawing.origin),
        target: flow.screenToFlowPosition(at), route: tool === 'line' ? 'straight' : 'elbow' };
      choose('select');
      commit({ ...current, edges: [...current.edges, edge] }, true, { edge: edge.id });
      return;
    }
    if (!isShapeTool(tool)) return;
    const zoom = flow.getZoom();
    const box = placementBox(tool, at, drawing.origin, zoom, event.shiftKey);
    place(tool, flow.screenToFlowPosition(box.center), box.custom
      ? { size: { width: box.width / zoom, height: box.height / zoom } } : undefined);
  }

  function centerOfCanvas() {
    const rect = canvas.current?.getBoundingClientRect();
    return rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
  }

  function keepTopicInView(id: string, next: GraphBlock) {
    const position = layoutGraph(next).nodes.find(node => node.id === id);
    if (!position || !canvas.current) return;
    const rect = canvas.current.getBoundingClientRect(), center = nodeCenter(position);
    const at = flow.flowToScreenPosition(center);
    if (at.x < rect.left + 100 || at.x > rect.right - 100 || at.y < rect.top + 72 || at.y > rect.bottom - 72) {
      void flow.setCenter(center.x, center.y, { duration: viewportDuration(), zoom: flow.getZoom() });
    }
  }

  function addTopic(id?: string, action: TopicAction = 'child', at?: Point, label?: string) {
    const current = graph.current;
    const root = id ? null : newTopic(at ?? centerOfCanvas(), label);
    const result = root ? { next: { ...current, nodes: [...current.nodes, root] }, id: root.id }
      : topicInsert(current, id!, action, label);
    if (!result) return;
    choose('select');
    if (label === undefined) editing.current = { kind: 'node', id: result.id, label: root?.label ?? '' };
    commit(result.next, true, { node: result.id }, true);
    keepTopicInView(result.id, result.next);
  }

  function toggleTopic(id: string) {
    const current = graph.current, tree = topicTree(current);
    const node = tree.topics.get(id);
    if (!node || !tree.children.get(id)?.length) return;
    commit({ ...current, nodes: current.nodes.map(entry => entry.id === id
      ? { ...entry, topic: { ...entry.topic, collapsed: !entry.topic?.collapsed } } : entry) }, true, { node: id }, true);
  }

  function switchTopicLayout(id: string, layout: MindLayout | undefined) {
    const current = graph.current;
    const node = current.nodes.find(entry => entry.id === id);
    if (!node || node.topic?.layout === layout) return;
    const nextTopic = { ...node.topic, layout } as Record<string, unknown>;
    if (layout === undefined) delete nextTopic.layout;
    const next = {
      ...current,
      nodes: current.nodes.map(entry => entry.id === id ? { ...entry, topic: nextTopic as MindTopic } : entry),
    };
    commit(next, true, { node: id }, true);
    requestAnimationFrame(() => keepTopicInView(id, next));
  }

  function patchTopic(id: string, change: Partial<MindTopic>) {
    const current = graph.current;
    const before = current.nodes.find(entry => entry.id === id);
    if (!before) return;
    const merged = { ...before.topic, ...change } as Record<string, unknown>;
    for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
    // A field blurred without a change (or Enter followed by blur) must not add an undo step.
    if (sameData(before.topic ?? {}, merged)) return;
    const next = { ...current, nodes: current.nodes.map(entry => entry.id === id ? { ...entry, topic: merged as MindTopic } : entry) };
    commit(next, true, { node: id }, true);
  }

  function clearRelating() {
    cancelAnimationFrame(relatingFrame.current);
    relatingPreview.current?.removeAttribute('d');
    setRelatingFrom(null);
  }

  function startRelating(id: string) {
    choose('select');
    setRelatingFrom(id);
    setFeedback(t('graph.clickTopicLinkPressEscCancel'));
  }

  function moveRelatingPreview(event: ReactPointerEvent<HTMLDivElement>) {
    const fromId = relatingRef.current;
    if (!fromId || !canvas.current) return;
    const client = { x: event.clientX, y: event.clientY };
    cancelAnimationFrame(relatingFrame.current);
    relatingFrame.current = requestAnimationFrame(() => {
      const pathEl = relatingPreview.current;
      const src = flow.getNode(fromId);
      if (!pathEl || !src) return;
      const a = nodeCenter({ ...src.data.node, x: src.position.x, y: src.position.y });
      const b = flow.screenToFlowPosition(client);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2 - Math.min(72, Math.hypot(b.x - a.x, b.y - a.y) * 0.22);
      pathEl.setAttribute('d', `M ${a.x} ${a.y} Q ${midX} ${midY} ${b.x} ${b.y}`);
    });
  }

  function completeRelating(targetId: string) {
    const fromId = relatingRef.current;
    clearRelating();
    if (!fromId || fromId === targetId) return;
    const current = graph.current;
    const bend = autoRelationBend(current, fromId, targetId);
    const edge: GraphEdge = {
      id: crypto.randomUUID(),
      source: fromId,
      target: targetId,
      branch: false,
      route: 'curve',
      arrows: 'end',
      ...(bend ? { bend } : undefined),
      style: { dashed: true, weight: 1.65 },
      label: '关联',
    };
    const next = { ...current, edges: [...current.edges, edge] };
    commit(next, true, { edge: edge.id });
    setFeedback(t('graph.topicLinkCreated'));
  }

  function reorderTopic(id: string, direction: 'up' | 'down' | 'left' | 'right') {
    const next = topicVisualReorder(graph.current, id, direction);
    if (!next) return;
    commit(next, true, { node: id }, true);
  }

  function applyFoldDepth(maxDepth: number | null) {
    const next = setFoldDepth(graph.current, maxDepth);
    if (next === graph.current) return;
    commit(next, true, undefined, true);
  }

  function openMindSearch() {
    setMindSearchOpen(true);
    requestAnimationFrame(() => {
      mindSearchInput.current?.focus();
      mindSearchInput.current?.select();
    });
  }

  /**
   * Goes to a match on an explicit step (Enter, the arrows). A match inside a folded branch is revealed by unfolding
   * its ancestors: that changes the document, so it is an ordinary undoable edit.
   */
  function focusSearchMatch(id: string) {
    const current = graph.current;
    const tree = topicTree(current);
    const toExpand = new Set<string>();
    let parent = tree.incoming.get(id)?.source;
    while (parent) {
      if (tree.topics.get(parent)?.topic?.collapsed) toExpand.add(parent);
      parent = tree.incoming.get(parent)?.source;
    }
    let targetGraph = current;
    if (toExpand.size) {
      targetGraph = {
        ...current,
        nodes: current.nodes.map(node => toExpand.has(node.id) ? { ...node, topic: { ...node.topic, collapsed: false } } : node),
      };
      commit(targetGraph, true, { node: id }, true);
    } else {
      selectOnly({ node: id });
    }
    keepTopicInView(id, targetGraph);
  }

  /**
   * Applies what was typed in the search field once it is real text, not pinyin being composed. Only the view follows:
   * the first match that is already visible is selected and scrolled to; nothing in the document changes.
   */
  function searchFor(value: string) {
    setMindTerm(value);
    setMindMatchIndex(0);
    mindFresh.current = true;
    const term = value.trim().toLowerCase();
    if (!term) return;
    const current = graph.current;
    const first = current.nodes.find(node => isTopic(current, node)
      && [node.label, ...(node.topic?.tags ?? []), node.topic?.note ?? ''].some(field => field.toLowerCase().includes(term)));
    if (first && flow.getNode(first.id)) {
      selectOnly({ node: first.id });
      keepTopicInView(first.id, current);
    }
  }

  function stepSearchMatch(delta: number) {
    if (!mindMatches.length) return;
    // The first step after typing goes to the match the count already shows.
    const step = mindFresh.current ? 0 : delta;
    mindFresh.current = false;
    const nextIndex = ((mindMatchIndex + step) % mindMatches.length + mindMatches.length) % mindMatches.length;
    setMindMatchIndex(nextIndex);
    focusSearchMatch(mindMatches[nextIndex]);
  }

  function closeMindSearch() {
    setMindSearchOpen(false);
    focusCanvas();
  }

  /** Gives the keyboard back to the canvas, and from there to the type-to-edit field of the selected item. */
  function focusCanvas() {
    canvas.current?.focus({ preventScroll: true });
    refocusPrimed();
  }

  function removeElements(removed: Set<string>, edges: Set<string>) {
    const current = graph.current;
    if (!removed.size && !edges.size) return;
    // A locked connector also protects its attached nodes from deletion.
    const protectedNodes = new Set(current.nodes.filter(isLocked).map(node => node.id));
    let kept = false;
    for (const edge of current.edges) if (isLocked(edge)) {
      if (typeof edge.source === 'string') protectedNodes.add(edge.source);
      if (typeof edge.target === 'string') protectedNodes.add(edge.target);
      if (edges.delete(graphEdgeId(edge))) kept = true;
    }
    const requested = [...removed];
    removed.clear();
    const tree = topicTree(current);
    let hasTopic = mind;
    for (const id of requested) {
      const topic = tree.topics.has(id);
      const family = topic ? topicFamily(tree.children, id) : [id];
      if (family.some(member => protectedNodes.has(member))) { kept = true; continue; }
      hasTopic ||= topic;
      for (const member of family) removed.add(member);
    }
    if (kept) setFeedback(t('graph.lockedItemsWereKept'));
    if (!removed.size && !edges.size) return;
    const parent = requested.length === 1 ? tree.incoming.get(requested[0])?.source : undefined;
    source.current = null;
    commit({ ...current, nodes: current.nodes.filter(node => !removed.has(node.id)),
      edges: current.edges.filter(edge => !(typeof edge.source === 'string' && removed.has(edge.source))
        && !(typeof edge.target === 'string' && removed.has(edge.target)) && !edges.has(graphEdgeId(edge))) },
      true, parent && !removed.has(parent) ? { node: parent } : undefined, hasTopic);
  }

  function deleteSelected() {
    const { nodes, edges } = selectionIds();
    removeElements(nodes, edges);
  }

  function changeNode(id: string, change: Partial<GraphNode>) {
    const current = graph.current;
    const node = current.nodes.find(item => item.id === id);
    if (!node) return;
    const next = { ...node, ...change };
    if (change.shape && change.shape !== node.shape) next.size = nodeSize(node);
    commit({ ...current, nodes: current.nodes.map(item => item.id === id ? next : item) });
  }

  function changeEdge(id: string, change: Partial<GraphEdge>) {
    const current = graph.current;
    if (!current.edges.some(edge => graphEdgeId(edge) === id)) return;
    commit({ ...current, edges: current.edges.map(edge => graphEdgeId(edge) === id ? { ...edge, ...change, id } : edge) });
  }

  /**
   * Merges single style properties into the stored style. The toolbar sees the edge as drawn, and a mind-map relation
   * is drawn with projected defaults (dashed, its weight) that must not be written into the note with the change.
   */
  function restyleEdge(id: string, change: LineStyle) {
    const stored = graph.current.edges.find(edge => graphEdgeId(edge) === id);
    if (!stored) return;
    const style = { ...stored.style, ...change };
    if (sameData(stored.style ?? {}, style)) return;
    changeEdge(id, { style });
  }

  /** Locks or unlocks items (shapes and connectors; mind-map topics follow their tree and are not locked). */
  function lockElements(nodes: Set<string>, edges: Set<string>, lock: boolean) {
    const current = graph.current, tree = topicTree(current);
    let changed = false;
    const next = {
      ...current,
      nodes: current.nodes.map(node => {
        if (!nodes.has(node.id) || tree.topics.has(node.id) || isLocked(node) === lock) return node;
        changed = true;
        return withMarks(node, { locked: lock });
      }),
      edges: current.edges.map(edge => {
        if (!edges.has(graphEdgeId(edge)) || edge.branch === true || isLocked(edge) === lock) return edge;
        changed = true;
        return withMarks(edge, { locked: lock });
      }),
    };
    if (!changed) return;
    if (lock && editing.current) finishLabel(editing.current.kind, editing.current.id, editing.current.label);
    commit(next);
    setFeedback(lock ? t('graph.lockedRightClickUnlock') : t('graph.unlocked'));
  }

  function lockSelected() {
    const { nodes, edges } = selectionIds();
    const current = graph.current;
    const items = [...current.nodes.filter(node => nodes.has(node.id)), ...current.edges.filter(edge => edges.has(graphEdgeId(edge)))];
    if (!items.length) return;
    // Mixed selections lock; one that is all locked unlocks.
    lockElements(nodes, edges, !items.every(isLocked));
  }

  /** Groups the selected shapes and lines; a member of another group moves into the new one. */
  function groupSelected() {
    const { nodes, edges } = selectionIds();
    const current = graph.current, tree = topicTree(current);
    const memberNodes = current.nodes.filter(node => nodes.has(node.id) && !tree.topics.has(node.id));
    const memberEdges = current.edges.filter(edge => edges.has(graphEdgeId(edge)) && edge.branch !== true);
    if (memberNodes.length + memberEdges.length < 2) {
      setFeedback(t('graph.selectAtLeastTwoItemsGroupThem'));
      return;
    }
    const group = crypto.randomUUID();
    const chosenNodes = new Set(memberNodes.map(node => node.id)), chosenEdges = new Set(memberEdges.map(graphEdgeId));
    entered.current = null;
    commit({
      ...current,
      nodes: current.nodes.map(node => chosenNodes.has(node.id) ? withMarks(node, { group }) : node),
      edges: current.edges.map(edge => chosenEdges.has(graphEdgeId(edge)) ? withMarks(edge, { group }) : edge),
    }, true, { nodes: chosenNodes, edges: chosenEdges });
    setFeedback(t('graph.grouped'));
  }

  function ungroupSelected() {
    const { nodes, edges } = selectionIds();
    const current = graph.current;
    if (!current.nodes.some(node => nodes.has(node.id) && groupOf(node))
      && !current.edges.some(edge => edges.has(graphEdgeId(edge)) && groupOf(edge))) return;
    entered.current = null;
    commit({
      ...current,
      nodes: current.nodes.map(node => nodes.has(node.id) && groupOf(node) ? withMarks(node, { group: null }) : node),
      edges: current.edges.map(edge => edges.has(graphEdgeId(edge)) && groupOf(edge) ? withMarks(edge, { group: null }) : edge),
    });
    setFeedback(t('graph.ungroupedLabel'));
  }

  function stackNode(id: string, front: boolean) {
    const current = graph.current, index = current.nodes.findIndex(item => item.id === id);
    if (index < 0 || index === (front ? current.nodes.length - 1 : 0)) return;
    const nodes = current.nodes.slice();
    const [node] = nodes.splice(index, 1);
    if (front) nodes.push(node);
    else nodes.unshift(node);
    commit({ ...current, nodes });
  }

  function adjust<T>(event: ReactPointerEvent<Element>, make: (at: Point, event: PointerEvent) => T,
    preview: (next: T) => void, finish: (next: T | null) => void,
    options?: { threshold?: number; onTap?: () => void }) {
    if (event.button !== 0 || adjustment.current) return;
    cancelLayoutAnim();
    event.preventDefault();
    event.stopPropagation();
    const control: Element = event.currentTarget;
    const id = event.pointerId;
    const origin = { x: event.clientX, y: event.clientY };
    const threshold = options?.threshold ?? 2;
    const abort = new AbortController();
    adjustment.current = abort;
    let frame = 0;
    let dragged = false;
    setAdjusting(true);
    control.setPointerCapture(id);
    const value = (next: PointerEvent) => make({ x: next.clientX - origin.x, y: next.clientY - origin.y }, next);
    const ended = (next: T | null) => {
      abort.abort();
      adjustment.current = null;
      if (control.hasPointerCapture(id)) control.releasePointerCapture(id);
      if (measureHud.current) measureHud.current.hidden = true;
      setAdjusting(false);
      finish(next);
    };
    control.addEventListener('pointermove', next => {
      if (!(next instanceof PointerEvent) || next.pointerId !== id) return;
      if (!dragged) {
        if (Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < threshold) return;
        dragged = true;
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => preview(value(next)));
    }, { signal: abort.signal });
    control.addEventListener('pointerup', next => {
      if (!(next instanceof PointerEvent) || next.pointerId !== id) return;
      const accept = dragged || Math.hypot(next.clientX - origin.x, next.clientY - origin.y) >= threshold;
      if (!accept && options?.onTap) options.onTap();
      ended(accept ? value(next) : null);
    }, { signal: abort.signal });
    control.addEventListener('lostpointercapture', () => ended(null), { signal: abort.signal });
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      ended(null);
    }, { capture: true, signal: abort.signal });
    abort.signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
  }

  function adjustNode(event: ReactPointerEvent<HTMLButtonElement>, entry: GraphNode, corner: Point | 'rotate') {
    const stored = graph.current.nodes.find(node => node.id === entry.id);
    if (!stored) return;
    // Start from what is on screen (a label may have grown the shape) so the handles don't jump.
    const node: GraphNode = { ...stored, x: entry.x, y: entry.y, ...(entry.size ? { size: entry.size } : {}) };
    const zoom = flow.getZoom(), center = flow.flowToScreenPosition(nodeCenter(node));
    const start = { x: event.clientX, y: event.clientY };
    const angle = angleFrom(center, start);
    const ratioLocked = node.shape === 'circle' || node.shape === 'connector';
    const index = corner !== 'rotate' && !node.rotation && !ratioLocked ? snapIndex(flow.getNodes(), new Set([node.id])) : null;
    adjust(event, (delta, pointer) => {
      if (corner !== 'rotate') {
        const resized = resizeNode(node, corner, { x: delta.x / zoom, y: delta.y / zoom }, pointer.shiftKey);
        if (!index || pointer.shiftKey || bypassSnap(pointer) || !resized.size) { drawGuides([]); return resized; }
        // Snap the dragged edges to other shapes' edges and centres.
        const limit = 6 / zoom;
        let { x, y } = resized, { width, height } = resized.size;
        const edgeX = corner.x > 0 ? x + width : x, edgeY = corner.y > 0 ? y + height : y;
        const hitX = nearestLine(index.x, edgeX, limit), hitY = nearestLine(index.y, edgeY, limit);
        const guides: Guide[] = [];
        if (hitX) {
          const d = hitX.value - edgeX;
          if (corner.x > 0) width += d; else { x += d; width -= d; }
          guides.push({ x1: hitX.value, y1: Math.min(hitX.from, y) - 8, x2: hitX.value, y2: Math.max(hitX.to, y + height) + 8 });
        }
        if (hitY) {
          const d = hitY.value - edgeY;
          if (corner.y > 0) height += d; else { y += d; height -= d; }
          guides.push({ x1: Math.min(hitY.from, x) - 8, y1: hitY.value, x2: Math.max(hitY.to, x + width) + 8, y2: hitY.value });
        }
        drawGuides(guides);
        return width >= 24 && height >= 24 ? { ...resized, x, y, size: { width, height } } : resized;
      }
      const next = (node.rotation ?? 0) + angleFrom(center, { x: start.x + delta.x, y: start.y + delta.y }) - angle;
      const snapped = pointer.shiftKey ? Math.round(next / 15) * 15 : Math.round(next);
      return { ...node, rotation: (snapped % 360 + 360) % 360 };
    }, next => {
      flow.updateNode(node.id, nodeView(next, true));
      const hud = measureHud.current, surface = canvas.current;
      if (hud && surface) {
        const size = nodeSize(next);
        const text = corner === 'rotate' ? (next.rotation ?? 0) + '°' : Math.round(size.width) + ' × ' + Math.round(size.height);
        const anchor = flow.flowToScreenPosition({ x: next.x + size.width / 2, y: next.y + size.height });
        const box = surface.getBoundingClientRect();
        const left = Math.max(48, Math.min(box.width - 48, anchor.x - box.left));
        const top = Math.max(16, Math.min(box.height - 34, anchor.y - box.top + 12));
        hud.textContent = text;
        hud.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0) translateX(-50%)`;
        hud.hidden = false;
      }
    }, next => {
      drawGuides([]);
      if (next) changeNode(node.id, next);
      else flow.updateNode(node.id, nodeView(node, true));
    });
  }

  function adjustBend(event: ReactPointerEvent<Element>, edge: GraphEdge, at: Point, direct = false) {
    const zoom = flow.getZoom(), id = graphEdgeId(edge);
    const latest = graph.current.edges.find(item => graphEdgeId(item) === id) ?? edge;
    const base = { x: Math.round(at.x), y: Math.round(at.y) };
    if (direct && !selectionIds().edges.has(id)) selectOnly({ edge: id });
    adjust(event, delta => ({ x: Math.round(base.x + delta.x / zoom), y: Math.round(base.y + delta.y / zoom) }),
      bend => flow.updateEdge(id, edgeView({ ...latest, bend }, true)),
      bend => {
        if (bend) changeEdge(id, { bend });
        else flow.updateEdge(id, edgeView(latest, selectionIds().edges.has(id)));
      },
      direct ? { threshold: 4, onTap: () => selectOnly({ edge: id }) } : undefined);
  }

  /**
   * The nodes that move when `ids` are moved: sub-topics keep their slot in the layout and locked items stay, while a
   * root topic takes its whole tree along.
   */
  function travellers(ids: Iterable<string>) {
    const current = graph.current, tree = topicTree(current);
    const byId = new Map(current.nodes.map(node => [node.id, node]));
    const result = new Set<string>();
    for (const id of ids) {
      const node = byId.get(id);
      if (!node || isLocked(node) || tree.incoming.has(id)) continue;
      for (const member of tree.topics.has(id) ? topicFamily(tree.children, id) : [id]) result.add(member);
    }
    return result;
  }

  const topicFollowers = (block: GraphBlock) => {
    const tree = topicTree(block);
    return {
      fixed: (id: string) => tree.incoming.has(id),
      followers: (id: string) => tree.topics.has(id) ? topicFamily(tree.children, id).slice(1) : [],
    };
  };

  /**
   * Starts carrying connectors along with a move of `nodes`: free ends of the `picked` lines and the bends of
   * connectors whose both ends travel. React Flow redraws attached ends by itself; these it cannot know about.
   */
  function startCarry(nodes: Iterable<string>, picked: Set<string>): Carry {
    const moved = travellers(nodes);
    const origin = new Map<string, Point>();
    for (const node of store.getState().nodes) if (moved.has(node.id)) origin.set(node.id, node.position);
    const edges = new Map<string, GraphEdge>();
    for (const entry of store.getState().edges) {
      const edge = entry.data?.edge;
      if (!edge || (typeof edge.source === 'string' && typeof edge.target === 'string' && !edge.bend)) continue;
      if (shiftEdge(edge, { x: 1, y: 1 }, moved, picked.has(entry.id)) !== edge) edges.set(entry.id, edge);
    }
    const next: Carry = { origin, moved, picked, edges, delta: { x: 0, y: 0 }, shown: false };
    carry.current = next;
    return next;
  }

  /** Draws the carried connectors (and the anchors of their free ends) moved by `delta`. */
  function showCarry(moving: Carry, delta: Point) {
    moving.delta = delta;
    if (!moving.edges.size) return;
    moving.shown = true;
    const selected = selectionIds().edges;
    const anchors = new Map<string, Point>();
    flow.setEdges(all => all.map(entry => {
      const base = moving.edges.get(entry.id);
      if (!base) return entry;
      const edge = shiftEdge(base, delta, moving.moved, moving.picked.has(entry.id));
      if (typeof edge.source !== 'string') anchors.set(edgeAnchor(entry.id, 'source'), edge.source);
      if (typeof edge.target !== 'string') anchors.set(edgeAnchor(entry.id, 'target'), edge.target);
      return edgeView(edge, selected.has(entry.id));
    }));
    if (anchors.size) flow.setNodes(all => all.map(node => {
      const at = anchors.get(node.id);
      return at ? { ...node, position: { x: at.x - .5, y: at.y - .5 }, data: { ...node.data, node: { ...node.data.node, ...at } } } : node;
    }));
  }

  /** The click that ends a drag would select only what was under the pointer; the dragged selection stays instead. */
  function swallowClick() {
    const stop = (event: Event) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener('click', stop, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
  }

  /** Drags a free-standing line, and with it the rest of the selection (or of its group) it belongs to. */
  function dragLine(event: ReactPointerEvent<Element>, id: string) {
    const current = graph.current, live = selectionIds();
    const base = live.edges.has(id) ? live : { nodes: new Set<string>(), edges: new Set([id]) };
    const chosen = withGroups(current, base, entered.current);
    const zoom = flow.getZoom();
    let moving: Carry | null = null;
    adjust(event, delta => ({ x: delta.x / zoom, y: delta.y / zoom }), delta => {
      if (!moving) {
        if (chosen !== live) setSelected(chosen);
        moving = startCarry(chosen.nodes, chosen.edges);
      }
      const active = moving;
      flow.setNodes(all => all.map(node => {
        const from = active.origin.get(node.id);
        return from ? { ...node, position: { x: from.x + delta.x, y: from.y + delta.y } } : node;
      }));
      showCarry(active, delta);
    }, delta => {
      carry.current = null;
      if (!delta || !moving) {
        if (moving) replaceScene(graph.current);
        return;
      }
      swallowClick();
      const { fixed, followers } = topicFollowers(graph.current);
      const next = moveElements(graph.current, delta, chosen, fixed, followers);
      if (next === graph.current) replaceScene(next, chosen);
      else commit(next, true, chosen);
    }, { threshold: 3 });
  }

  /** Creates the next shape on one side of `id`, connected to it, and starts editing its label. */
  function quickAdd(id: string, port: Port) {
    const current = graph.current;
    const from = current.nodes.find(node => node.id === id);
    if (!from || !isGraphShape(from.shape)) return;
    const shape = !board && (from.shape === 'terminal' || from.shape === 'decision') ? 'process' : from.shape;
    const node: GraphNode = { id: crypto.randomUUID(), shape, label: '', x: 0, y: 0,
      ...(shape === from.shape && from.size ? { size: { ...from.size } } : {}), ...(from.style ? { style: { ...from.style } } : {}) };
    const size = nodeSize(from), next = nodeSize(node), vector = portVector[port], gap = board ? 64 : 52;
    let x = from.x + size.width / 2 - next.width / 2 + vector.x * (size.width / 2 + gap + next.width / 2);
    let y = from.y + size.height / 2 - next.height / 2 + vector.y * (size.height / 2 + gap + next.height / 2);
    const rects = layoutGraph(current).nodes.map(nodeRect);
    const occupied = () => rects.some(rect => x < rect.x + rect.width + 12 && x + next.width + 12 > rect.x
      && y < rect.y + rect.height + 12 && y + next.height + 12 > rect.y);
    for (let step = 0; step < 10 && occupied(); step++) {
      if (vector.x) y += next.height + 28; else x += next.width + 36;
    }
    node.x = Math.round(x);
    node.y = Math.round(y);
    const edge: GraphEdge = { id: crypto.randomUUID(), source: id, target: node.id, sourcePort: port, targetPort: opposite(port) };
    choose('select');
    editing.current = { kind: 'node', id: node.id, label: '' };
    markFresh([node.id]);
    commit({ ...current, nodes: [...current.nodes, node], edges: [...current.edges, edge] }, true, { node: node.id });
  }

  function arrange(mode: Arrange) {
    const current = graph.current, tree = topicTree(current), selected = selectionIds();
    const projected = layoutGraph(current);
    const placed = new Map(projected.nodes.map(node => [node.id, node]));
    // Shapes are keyed `n:` + id and free-standing lines `e:` + id: a line is arranged by its own bounds, like a shape.
    const items = [
      ...current.nodes.filter(node => selected.nodes.has(node.id) && !tree.incoming.has(node.id) && !isLocked(node) && placed.has(node.id))
        .map(node => ({ id: 'n:' + node.id, rect: nodeRect(placed.get(node.id)!) })),
      ...projected.edges.flatMap(edge => {
        const id = graphEdgeId(edge);
        const rect = selected.edges.has(id) && isFreeLine(edge) && !isLocked(edge) ? edgeRect(edge, placed, current.kind) : undefined;
        return rect ? [{ id: 'e:' + id, rect }] : [];
      }),
    ];
    if (items.length < 2 || ((mode === 'spreadX' || mode === 'spreadY') && items.length < 3)) return;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const { rect } of items) {
      left = Math.min(left, rect.x); top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height);
    }
    const moves = new Map<string, Point>();
    for (const { id, rect } of items) {
      const dx = mode === 'left' ? left - rect.x : mode === 'right' ? right - rect.x - rect.width
        : mode === 'center' ? (left + right) / 2 - rect.x - rect.width / 2 : 0;
      const dy = mode === 'top' ? top - rect.y : mode === 'bottom' ? bottom - rect.y - rect.height
        : mode === 'middle' ? (top + bottom) / 2 - rect.y - rect.height / 2 : 0;
      moves.set(id, { x: dx, y: dy });
    }
    if (mode === 'spreadX' || mode === 'spreadY') {
      const horizontal = mode === 'spreadX';
      const sorted = items.slice().sort((a, b) => horizontal ? a.rect.x - b.rect.x : a.rect.y - b.rect.y);
      const total = sorted.reduce((sum, item) => sum + (horizontal ? item.rect.width : item.rect.height), 0);
      const space = ((horizontal ? right - left : bottom - top) - total) / (sorted.length - 1);
      let cursor = horizontal ? left : top;
      for (const { id, rect } of sorted) {
        moves.set(id, horizontal ? { x: cursor - rect.x, y: 0 } : { x: 0, y: cursor - rect.y });
        cursor += (horizontal ? rect.width : rect.height) + space;
      }
    }
    if ([...moves.values()].every(move => Math.abs(move.x) < .01 && Math.abs(move.y) < .01)) return;
    const nodes = current.nodes.map(node => {
      const move = moves.get('n:' + node.id);
      return move ? { ...node, x: Math.round((node.x + move.x) * 100) / 100, y: Math.round((node.y + move.y) * 100) / 100 } : node;
    });
    const still = new Set<string>();
    const edges = current.edges.map(edge => {
      const move = moves.get('e:' + graphEdgeId(edge));
      return move ? shiftEdge(edge, move, still, true) : edge;
    });
    commit({ ...current, nodes, edges }, true, undefined, true);
  }

  function connect({ source, target, sourceHandle, targetHandle }: Connection) {
    const current = graph.current;
    const sourcePort = hitPort(sourceHandle) ?? 'right', targetPort = hitPort(targetHandle) ?? 'left';
    if (source === target || current.edges.some(edge => edge.source === source && edge.target === target
      && (edge.sourcePort ?? 'right') === sourcePort && (edge.targetPort ?? 'left') === targetPort)) return;
    const edge: GraphEdge = { id: crypto.randomUUID(), source, target, sourcePort, targetPort,
      route: tool === 'line' ? 'straight' : undefined };
    commit({ ...current, edges: [...current.edges, edge] }, true, { edge: edge.id });
  }

  function closeQuick(keepLine: boolean, shape?: GraphNode['shape']) {
    const draft = quick.current;
    if (!draft) return;
    quick.current = null;
    setQuickLink(null);
    const current = graph.current;
    if (shape) {
      const source = current.nodes.find(node => node.id === draft.edge.source);
      if (!source) { replaceScene(current); return; }
      const start = nodePort(source, draft.edge.sourcePort ?? 'right');
      const side = opposite(direction({ x: draft.point.x - source.x - start.x, y: draft.point.y - source.y - start.y }));
      const node: GraphNode = { id: crypto.randomUUID(), ...draft.point, shape, label: '',
        ...(shape === 'note' ? noteAppearance : undefined) };
      const port = nodePort(node, side);
      node.x -= port.x;
      node.y -= port.y;
      const edge = { ...draft.edge, target: node.id, targetPort: side };
      editing.current = { kind: 'node', id: node.id, label: node.label };
      markFresh([node.id]);
      commit({ ...current, nodes: [...current.nodes, node], edges: [...current.edges, edge] }, true, { node: node.id });
    } else if (keepLine) {
      commit({ ...current, edges: [...current.edges, draft.edge] }, true, { edge: graphEdgeId(draft.edge) });
    } else {
      replaceScene(current);
    }
  }

  function dropPoint(event: MouseEvent | TouchEvent) {
    const screen = eventPoint(event), bounds = canvas.current?.getBoundingClientRect();
    if (!screen || !bounds || screen.x < bounds.left || screen.x > bounds.right || screen.y < bounds.top || screen.y > bounds.bottom) return;
    return { point: flow.screenToFlowPosition(screen), screen: { x: screen.x - bounds.left, y: screen.y - bounds.top } };
  }

  function endConnection(event: MouseEvent | TouchEvent, state: FinalConnectionState) {
    if (mind || reconnecting.current || state.isValid || state.toHandle || !state.fromHandle || !state.pointer
      || state.fromNode?.type === 'edge-anchor') return;
    const at = dropPoint(event);
    if (!at) return;
    const edge: GraphEdge = { id: crypto.randomUUID(), source: state.fromHandle.nodeId,
      sourcePort: hitPort(state.fromHandle.id), target: at.point, route: tool === 'line' ? 'straight' : undefined };
    const current = graph.current;
    if (!quickCreate) {
      commit({ ...current, edges: [...current.edges, edge] }, true, { edge: edge.id });
      return;
    }
    const draft = { edge, ...at };
    quick.current = draft;
    replaceScene(current, {}, edge);
    setQuickLink(draft);
  }

  function reconnect(edge: CanvasEdge, next: Connection) {
    const saved = edge.data?.edge;
    if (!saved) return;
    const source = next.source === edgeAnchor(edge.id, 'source') ? saved.source : next.source;
    const target = next.target === edgeAnchor(edge.id, 'target') ? saved.target : next.target;
    if (source === target) return;
    changeEdge(edge.id, { source, target, sourcePort: hitPort(next.sourceHandle), targetPort: hitPort(next.targetHandle), bend: undefined });
  }

  function endReconnect(event: MouseEvent | TouchEvent, edge: CanvasEdge, keep: 'source' | 'target', state: FinalConnectionState) {
    reconnecting.current = false;
    setAdjusting(false);
    if (state.isValid || state.toHandle || !state.pointer) return;
    const at = dropPoint(event);
    if (!at) return;
    changeEdge(edge.id, keep === 'source'
      ? { target: at.point, targetPort: undefined, bend: undefined }
      : { source: at.point, sourcePort: undefined, bend: undefined });
  }

  function selectOnly(target: { node?: string; edge?: string }) {
    flow.setNodes(nodes => nodes.map(node => node.selected === (node.id === target.node) ? node : { ...node, selected: node.id === target.node }));
    flow.setEdges(edges => edges.map(edge => edge.selected === (edge.id === target.edge) ? edge : { ...edge, selected: edge.id === target.edge }));
  }

  /**
   * React Flow's marquee picks nodes and the connectors attached to them. A line with a free end has nothing to be
   * picked through (its ends are hidden anchors), so the lines the marquee crosses are added here, then whole groups.
   */
  function finishMarquee() {
    const box = marquee.current;
    marquee.current = null;
    if (box && box.width + box.height > 2) {
      const [tx, ty, zoom] = store.getState().transform;
      const rect = { x: (box.x - tx) / zoom, y: (box.y - ty) / zoom, width: box.width / zoom, height: box.height / zoom };
      const current = graph.current, { nodes, edges } = layoutGraph(current);
      const placed = new Map(nodes.map(node => [node.id, node]));
      const chosen = selectionIds();
      let added = false;
      for (const edge of edges) {
        const id = graphEdgeId(edge);
        if (edge.branch === true || chosen.edges.has(id) || (typeof edge.source === 'string' && typeof edge.target === 'string')) continue;
        if (edgeCrosses(edge, rect, placed, current.kind)) { chosen.edges.add(id); added = true; }
      }
      if (added) setSelected(chosen);
    }
    selectGroups();
  }

  function selectedTopic() {
    const selected = flow.getNodes().filter(node => node.selected);
    return selected.length === 1 && selected[0].data.node.topicView ? selected[0].data.node : undefined;
  }

  function selectAll() {
    flow.setNodes(nodes => nodes.map(node =>
      node.selectable !== false && !node.selected ? { ...node, selected: true } : node));
    flow.setEdges(edges => edges.map(edge =>
      edge.selectable !== false && !edge.selected ? { ...edge, selected: true } : edge));
  }

  function canvasContext(event: React.MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest('input,textarea,.canvas-dock,.canvas-object-tools,.canvas-outline')) { event.stopPropagation(); return; }
    if (!allowContext.current && (rightPanGesture.current || performance.now() < suppressContextUntil.current)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const node = event.target.closest<HTMLElement>('.react-flow__node:not(.diagram-anchor-node)')?.dataset.id;
    const edge = event.target.closest<SVGGElement>('.react-flow__edge')?.dataset.id;
    const selected = selectionIds();
    if (!(node && selected.nodes.has(node)) && !(edge && selected.edges.has(edge))) selectOnly({ node, edge });
    setContext({ point: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }), node, edge });
  }

  function readSelection(nodes: Set<string>, edges: Set<string>) {
    const current = graph.current;
    const tree = topicTree(current);
    for (const id of [...nodes]) if (tree.topics.has(id)) {
      for (const child of topicFamily(tree.children, id)) nodes.add(child);
    }
    const byId = new Map(layoutGraph(current).nodes.map(node => [node.id, node]));
    const chosen = current.nodes.filter(node => nodes.has(node.id)).map(node => {
      const parent = tree.incoming.get(node.id)?.source;
      const located = byId.get(node.id);
      return parent && !nodes.has(parent) && located ? { ...node, x: located.x, y: located.y } : node;
    });
    return { ...current, nodes: chosen, edges: current.edges.flatMap(edge => {
      const from = typeof edge.source === 'string' && nodes.has(edge.source);
      const to = typeof edge.target === 'string' && nodes.has(edge.target);
      if (!edges.has(graphEdgeId(edge)) && !(from && to)) return [];
      const source = from ? edge.source : resolveEnd(edge.source, edge.sourcePort ?? 'right', byId);
      const target = to ? edge.target : resolveEnd(edge.target, edge.targetPort ?? 'left', byId);
      return source && target ? [{ ...edge, id: graphEdgeId(edge), source, target }] : [];
    }) };
  }

  /**
   * Adds a copied fragment. `at` is where its centre lands (otherwise it is offset from the original), `parent` makes its
   * top topics children of a topic, and `homes` (original id → parent id) keeps duplicated sub-topics in their tree,
   * right after the topic they were copied from.
   */
  function insertFragment(fragment: GraphBlock, at?: Point, parent?: string, homes?: ReadonlyMap<string, string>) {
    if (!fragment.nodes.length && !fragment.edges.length) return;
    const current = graph.current;
    const fromTree = topicTree(fragment);
    let delta = { x: 24, y: 24 };
    if (at) {
      // Sub-topics are placed by the layout; only what the fragment positions itself counts towards its centre.
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      const include = (x: number, y: number) => {
        left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
      };
      for (const node of fragment.nodes) if (!fromTree.incoming.has(node.id)) {
        const size = nodeSize(node);
        include(node.x, node.y);
        include(node.x + size.width, node.y + size.height);
      }
      for (const edge of fragment.edges) for (const end of [edge.source, edge.target]) {
        if (typeof end !== 'string') include(end.x, end.y);
      }
      if (Number.isFinite(left)) delta = { x: Math.round(at.x - (left + right) / 2), y: Math.round(at.y - (top + bottom) / 2) };
    }
    const ids = new Map(fragment.nodes.map(node => [node.id, crypto.randomUUID()]));
    // A copy forms groups of its own: it must not join the group its original belongs to.
    const groups = new Map<string, string>();
    const regroup = <T extends GraphNode | GraphEdge>(item: T): T => {
      const group = groupOf(item);
      if (!group) return item;
      if (!groups.has(group)) groups.set(group, crypto.randomUUID());
      return withMarks(item, { group: groups.get(group)! });
    };
    const shift = (point: Point) => ({ x: point.x + delta.x, y: point.y + delta.y });
    const nodes = fragment.nodes.map(node => regroup({ ...node, ...shift(node), id: ids.get(node.id)!,
      topic: mind || fragment.kind === 'mind' || parent ? node.topic ?? {} : node.topic }));
    const tree = mind || !!parent;
    // In a tree the copy keeps its branches and the relations (关联) between copied topics; in a mind map an edge
    // without `branch: false` would be read as a branch, so the relations say so explicitly.
    const relations = tree ? fragment.edges.filter(edge => !isBranch(fragment, edge)
      && typeof edge.source === 'string' && typeof edge.target === 'string' && ids.has(edge.source) && ids.has(edge.target)) : [];
    const baseEdges = tree ? [...fromTree.incoming.values(), ...relations] : fragment.edges;
    const edges = baseEdges.map(edge => regroup({ ...edge, id: crypto.randomUUID(),
      branch: isBranch(fragment, edge) || (tree ? false : undefined),
      source: typeof edge.source === 'string' ? ids.get(edge.source)! : shift(edge.source),
      target: typeof edge.target === 'string' ? ids.get(edge.target)! : shift(edge.target),
      bend: edge.bend ? shift(edge.bend) : undefined }));
    const roots = parent ? fragment.nodes.filter(node => !fromTree.incoming.has(node.id)).map(node => ids.get(node.id)!) : [];
    const existing = parent ? current.nodes.map(node => node.id === parent && node.topic?.collapsed
      ? { ...node, topic: { ...node.topic, collapsed: false } } : node) : current.nodes;
    const links = [...current.edges, ...edges, ...roots.map(id => branch(parent!, id))];
    if (homes?.size) {
      const tree = topicTree(current);
      for (const [original, home] of homes) {
        const copy = ids.get(original), from = tree.incoming.get(original);
        if (!copy) continue;
        const index = from ? links.findIndex(edge => graphEdgeId(edge) === graphEdgeId(from)) : -1;
        if (index < 0) links.push(branch(home, copy));
        else links.splice(index + 1, 0, branch(home, copy));
      }
    }
    // Everything that was inserted stays selected, so it can be moved, deleted or duplicated again as one group.
    const tops = fragment.nodes.filter(node => !fromTree.incoming.has(node.id)).map(node => ids.get(node.id)!);
    commit({ ...current, nodes: [...existing, ...nodes], edges: links }, true,
      tops.length ? { nodes: tops } : { edges: edges.map(edge => edge.id) }, mind || !!parent || !!homes?.size);
  }

  function duplicateSelection(nodes: Set<string>, edges: Set<string>) {
    const tree = topicTree(graph.current);
    const fragment = readSelection(nodes, edges);
    // `readSelection` pulled every descendant into `nodes`, so a topic whose parent is missing from it is a copied branch root.
    const homes = new Map<string, string>();
    for (const node of fragment.nodes) {
      const parent = tree.incoming.get(node.id)?.source;
      if (parent && !nodes.has(parent)) homes.set(node.id, parent);
    }
    insertFragment(fragment, undefined, undefined, homes);
  }

  async function copySelection(cut = false) {
    const { nodes, edges } = selectionIds();
    const fragment = readSelection(nodes, edges);
    if (!fragment.nodes.length && !fragment.edges.length) return;
    try {
      await desktop.copyText(blockSource(fragment));
      if (cut && alive.current) removeElements(nodes, edges);
    } catch {
      if (alive.current) setFeedback(t('graph.couldNotWriteClipboard'));
    }
  }

  async function exportImage(mode: 'download' | 'copy', scope: 'all' | 'selection') {
    if (!canvas.current) return;
    // One export at a time: a second click while a large board renders would only double the memory it needs.
    if (exportBusy.current) {
      setFeedback(t('graph.exportingImageWait'));
      return;
    }
    let target: GraphBlock;
    if (scope === 'selection') {
      const selected = selectionIds();
      target = readSelection(selected.nodes, selected.edges);
    } else {
      target = graph.current;
    }
    if (!target.nodes.length && !target.edges.length) {
      setFeedback(scope === 'selection' ? t('graph.selectItemsExportFirst') : t('graph.thereNothingOnCanvasExport'));
      return;
    }
    exportBusy.current = true;
    setExporting(true);
    try {
      let info: GraphPngInfo | undefined;
      let blob: Blob | null;
      try {
        blob = await renderGraphPng(target, canvas.current, loadImage, result => { info = result; });
      } finally {
        if (alive.current) setExporting(false);
      }
      if (!blob) {
        if (alive.current) setFeedback(t('graph.couldNotExportImage'));
        return;
      }
      // A board too large for full sharpness is still exported whole, just at a lower resolution; say so.
      const reduced = info?.reduced ? t('graph.largeCanvasScaled', { value: Math.max(1, Math.round(info.scale * 50)) }) : '';
      if (mode === 'download') {
        // The webview cancels `<a download>`; the native save dialog is the only path that writes a file.
        try {
          const saved = await desktop.saveExportFile(exportFileName(target, scope === 'selection'), 'png', t('graph.pngImage'), blob);
          if (saved && alive.current) setFeedback((scope === 'selection' ? t('graph.selectionImageSaved') : t('graph.imageSaved')) + reduced);
        } catch {
          if (alive.current) setFeedback(t('graph.couldNotSaveImage'));
        }
      } else {
        try {
          await desktop.copyImage(blob);
          if (alive.current) setFeedback((scope === 'selection' ? t('graph.selectionImageCopiedClipboard') : t('graph.imageCopiedClipboard')) + reduced);
        } catch {
          if (alive.current) setFeedback(t('graph.couldNotWriteClipboardUseDownloadAs'));
        }
      }
    } catch {
      if (alive.current) setFeedback(t('graph.couldNotExportImage'));
    } finally {
      exportBusy.current = false;
    }
  }
  exportRef.current = (mode, scope) => { void exportImage(mode, scope); };

  async function exportMarkdown(mode: 'download' | 'copy') {
    const md = mindToMarkdown(graph.current);
    if (!md.trim()) { setFeedback(t('graph.thereNoTopicsExport')); return; }
    if (mode === 'copy') {
      try {
        await desktop.copyText(md);
        if (alive.current) setFeedback(t('graph.markdownOutlineCopiedClipboard'));
      } catch {
        if (alive.current) setFeedback(t('graph.couldNotWriteClipboardLabel'));
      }
      return;
    }
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    try {
      const saved = await desktop.saveExportFile(`${blockName(graph.current)}.md`, 'md', 'Markdown', blob);
      if (saved && alive.current) setFeedback(t('graph.markdownOutlineSaved'));
    } catch {
      if (alive.current) setFeedback(t('graph.couldNotSaveMarkdown'));
    }
  }

  function pasteAnchor() {
    return pointerAt.current ? flow.screenToFlowPosition(pointerAt.current) : undefined;
  }

  /** Where a paste lands: under the pointer or in the middle of the view, stepping aside when the same thing is pasted again. */
  function pastePoint(text: string, at = pasteAnchor() ?? centerOfCanvas()) {
    const key = Math.round(at.x) + ':' + Math.round(at.y), memo = pasteMemo.current;
    const count = memo && memo.text === text && memo.at === key ? memo.count + 1 : 0;
    pasteMemo.current = { text, at: key, count };
    return { x: at.x + count * 24, y: at.y + count * 24 };
  }

  function pasteAt(text: string, at: Point) {
    const topic = selectedTopic();
    const fragment = readBlockSource(text);
    if (fragment && fragment.kind !== 'data') {
      if ((mind || topic) && !fragment.nodes.length) return;
      insertFragment(fragment, at, topic?.id);
      return;
    }
    const parsed = (topic || mind) ? parseMarkdownTopics(text) : null;
    if (parsed?.length) {
      const current = graph.current;
      const tree = topicTree(current);
      const anchorId = topic?.id ?? tree.roots[0];
      if (anchorId) {
        const addedNodes: GraphNode[] = [];
        const addedEdges: GraphEdge[] = [];
        const pending: { item: ParsedTopicItem; parentId: string }[] = parsed.map(item => ({ item, parentId: anchorId })).reverse();
        while (pending.length) {
          const { item, parentId } = pending.pop()!;
          const id = crypto.randomUUID();
          addedNodes.push({
            id, x: 0, y: 0, shape: 'process', label: item.label,
            topic: item.topic ?? (item.todo ? { todo: item.todo } : {}),
          });
          addedEdges.push(branch(parentId, id));
          for (let i = item.children.length - 1; i >= 0; i--) pending.push({ item: item.children[i], parentId: id });
        }
        const nodes = current.nodes.map(n => n.id === anchorId && n.topic?.collapsed ? { ...n, topic: { ...n.topic, collapsed: false } } : n);
        commit({ ...current, nodes: [...nodes, ...addedNodes], edges: [...current.edges, ...addedEdges] }, true, { node: addedNodes[0]?.id }, true);
        return;
      }
    }
    if (!canvas.current) return;
    if (topic || mind) {
      // Topic titles are one line.
      const title = text.trim().replace(/\s+/g, ' ').slice(0, 160);
      if (title) addTopic(topic?.id, 'child', at, title);
      return;
    }
    const label = text.replace(/\r\n?/g, '\n').trim().slice(0, 4000);
    if (!label) return;
    const node: GraphNode = { ...at, id: crypto.randomUUID(), shape: 'text', label };
    const size = nodeSize(node);
    node.x = Math.round(at.x - size.width / 2);
    node.y = Math.round(at.y - size.height / 2);
    const current = graph.current;
    commit({ ...current, nodes: [...current.nodes, node] }, true, { node: node.id });
  }

  async function pasteFromMenu(point?: Point) {
    try {
      const text = await desktop.pasteText();
      if (alive.current) pasteAt(text, pastePoint(text, point));
    } catch {
      if (alive.current) setFeedback(t('graph.couldNotReadClipboard'));
    }
  }

  /** Whether a clipboard event belongs to the canvas: real text fields and open menus keep their own. */
  function ownsClipboard(target: EventTarget | null) {
    const surface = canvas.current;
    if (!surface) return false;
    if (!(target instanceof Element)) return true;
    if (target.closest('input,textarea,select,[contenteditable=true]') && !target.matches('[data-primed]')) return false;
    return surface.contains(target) || target.contains(surface);
  }

  /** ⌘V leaves the native paste event alone (it carries images); the clipboard plugin steps in if none arrives. */
  function armPaste() {
    window.clearTimeout(pasteWait.current);
    pasteWait.current = window.setTimeout(() => {
      pasteWait.current = 0;
      pasteIgnoreUntil.current = performance.now() + 600;
      void pasteFromMenu();
    }, 160);
  }

  async function insertImages(files: File[], origin: Point) {
    if (!saveImage) return;
    setUploads(count => count + 1);
    let added = 0;
    try {
      for (const file of files) {
        const image = await saveImage(file, file.name);
        if (!alive.current) return;
        if (!image) continue;
        // The upload took its time; whatever is being dragged or drawn meanwhile is not interrupted by the picture.
        while (handsBusy()) {
          await new Promise(resolve => window.setTimeout(resolve, 120));
          if (!alive.current) return;
        }
        place('image', { x: origin.x + added * 24, y: origin.y + added * 24 }, { image }, true);
        added++;
      }
    } finally {
      if (alive.current) {
        setUploads(count => count - 1);
        if (added < files.length) {
          const failed = t('graph.imagesNotInserted', { count: files.length - added });
          setFeedback(added ? t('graph.imagesInserted', { count: added }) + ' ' + failed : failed);
        }
      }
    }
  }

  const paster = useRef<(event: ClipboardEvent) => void>(() => {});
  paster.current = event => {
    window.clearTimeout(pasteWait.current);
    pasteWait.current = 0;
    if (event.defaultPrevented || !ownsClipboard(event.target)) return;
    if (performance.now() < pasteIgnoreUntil.current) { event.preventDefault(); return; }
    const data = event.clipboardData;
    if (!data || adjustment.current || adjusting || quick.current || contextOpen || shortcutsOpen || picker) return;
    const text = data.getData('text/plain');
    // Office apps add a picture of the copied text or cells next to the text itself; the text is what was meant.
    const rich = !!text.trim() && (data.types.includes('text/html') || data.types.includes('text/rtf'));
    if (board && saveImage && !rich) {
      let files = Array.from(data.files).filter(file => file.type.startsWith('image/'));
      if (!files.length) files = Array.from(data.items).flatMap(item => {
        const file = item.kind === 'file' && item.type.startsWith('image/') ? item.getAsFile() : null;
        return file ? [file] : [];
      });
      if (files.length) {
        event.preventDefault();
        void insertImages(files, pasteAnchor() ?? centerOfCanvas());
        return;
      }
    }
    if (!text) return;
    event.preventDefault();
    pasteAt(text, pastePoint(text));
  };

  function dragOverCanvas(event: ReactDragEvent<HTMLDivElement>) {
    if (!board || !saveImage) return;
    if (Array.from(event.dataTransfer?.items ?? []).some(item => item.kind === 'file' && item.type.startsWith('image/'))) {
      event.preventDefault();
    }
  }

  function dropOnCanvas(event: ReactDragEvent<HTMLDivElement>) {
    if (!board || !saveImage) return;
    const files = Array.from(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    void insertImages(files, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
  }

  function toggleGrid() {
    setGrid(value => {
      localStorage.setItem('nolora.canvas.grid', value ? 'off' : 'on');
      return !value;
    });
  }

  function toggleMinimap() {
    setMinimap(value => {
      localStorage.setItem('nolora.canvas.minimap', value ? 'off' : 'on');
      return !value;
    });
  }

  function choosePen(next: PenStyle) {
    setPen(next);
    try { sessionStorage.setItem(penKey, JSON.stringify(next)); } catch { /* Kept for this canvas only. */ }
  }

  function toggleQuick() {
    setQuickCreate(value => {
      localStorage.setItem('nolora.canvas.quick', value ? 'off' : 'on');
      return !value;
    });
  }

  function beginTopicDrag(node: CanvasNode) {
    if (!node.data.node.topicView) return;
    const tree = topicTree(graph.current);
    const family = new Set(topicFamily(tree.children, node.id));
    const nodes = flow.getNodes();
    const descendants = new Map(nodes.filter(entry => entry.id !== node.id && family.has(entry.id))
      .map(entry => [entry.id, entry.position]));
    // A coarse grid of drop targets so each pointer move checks a handful of topics, not the whole map.
    const buckets = new Map<string, DropCandidate[]>();
    const pad = 10;
    for (const entry of nodes) {
      const view = entry.data.node.topicView;
      if (!view || family.has(entry.id)) continue;
      const size = nodeSize(entry.data.node), rect = { ...entry.position, ...size };
      for (let bx = Math.floor((rect.x - pad) / bucketSize); bx <= Math.floor((rect.x + rect.width + pad) / bucketSize); bx++) {
        for (let by = Math.floor((rect.y - pad) / bucketSize); by <= Math.floor((rect.y + rect.height + pad) / bucketSize); by++) {
          const key = bx + ':' + by, list = buckets.get(key);
          const candidate: DropCandidate = { id: entry.id, rect, depth: view.depth, side: view.side, layout: view.layout };
          if (list) list.push(candidate); else buckets.set(key, [candidate]);
        }
      }
    }
    topicDrag.current = { id: node.id, root: !tree.incoming.has(node.id), origin: node.position, family, descendants, buckets };
  }

  function branchDrop(screen: Point | undefined, moving: TopicDrag) {
    if (!screen) return;
    const point = flow.screenToFlowPosition(screen);
    const pad = 10;
    for (const { id, rect, depth, side, layout } of moving.buckets.get(bucketKey(point.x, point.y)) ?? []) {
      if (point.x < rect.x - pad || point.x > rect.x + rect.width + pad || point.y < rect.y - pad || point.y > rect.y + rect.height + pad) continue;
      const axis = side === 'down' ? 'x' : 'y';
      const fraction = axis === 'x'
        ? Math.max(0, Math.min(1, (point.x - rect.x) / Math.max(1, rect.width)))
        : Math.max(0, Math.min(1, (point.y - rect.y) / Math.max(1, rect.height)));
      const mode = depth && fraction < .25 ? 'before' : depth && fraction > .75 ? 'after' : 'child';
      const preferredSide = mode === 'child' && layout === 'both'
        ? (point.x < rect.x + rect.width / 2 ? 'left' : 'right')
        : undefined;
      return { id, mode, axis, preferredSide } as const;
    }
  }

  function showBranchDrop(target?: ReturnType<typeof branchDrop>) {
    const next = target && canvas.current?.querySelector<HTMLElement>('.react-flow__node[data-id="' + CSS.escape(target.id) + '"]');
    if (dropHighlight.current && dropHighlight.current !== next) {
      delete dropHighlight.current.dataset.topicDrop;
      delete dropHighlight.current.dataset.topicDropAxis;
    }
    if (next && target) {
      next.dataset.topicDrop = target.mode;
      next.dataset.topicDropAxis = target.axis;
    }
    dropHighlight.current = next ?? null;
  }

  function previewTopicDrag(event: MouseEvent | TouchEvent, node: CanvasNode) {
    const moving = topicDrag.current;
    if (!moving || moving.id !== node.id) return;
    // Coalesce pointer moves into one scene update per frame.
    topicPending.current = { point: eventPoint(event), position: node.position };
    if (topicFrame.current) return;
    topicFrame.current = requestAnimationFrame(() => {
      topicFrame.current = 0;
      const pending = topicPending.current, active = topicDrag.current;
      if (!pending || active !== moving) return;
      const dx = pending.position.x - moving.origin.x, dy = pending.position.y - moving.origin.y;
      if (moving.descendants.size) flow.setNodes(nodes => nodes.map(entry => {
        const start = moving.descendants.get(entry.id);
        return start ? { ...entry, position: { x: start.x + dx, y: start.y + dy } } : entry;
      }));
      if (!moving.root) showBranchDrop(branchDrop(pending.point, moving));
    });
  }

  function finishTopicDrag(event: MouseEvent | TouchEvent, node: CanvasNode) {
    const moving = topicDrag.current;
    topicDrag.current = null;
    cancelAnimationFrame(topicFrame.current);
    topicFrame.current = 0;
    topicPending.current = null;
    showBranchDrop();
    if (!moving || moving.id !== node.id || moving.root) return;
    const screen = eventPoint(event);
    const target = branchDrop(screen, moving);
    let next = target && topicMove(graph.current, node.id, target.id, target.mode, target.preferredSide);
    if (!next && !target && screen) {
      const point = flow.screenToFlowPosition(screen);
      const tree = topicTree(graph.current);
      const parentId = tree.incoming.get(node.id)?.source;
      const parentFlow = parentId ? flow.getNode(parentId) : undefined;
      if (parentFlow?.data.node.topicView?.layout === 'both') {
        const parentCenterX = parentFlow.position.x + nodeSize(parentFlow.data.node).width / 2;
        const nextSide = point.x < parentCenterX ? 'left' : 'right';
        if (node.data.node.topicView?.side !== nextSide) {
          next = {
            ...graph.current,
            nodes: graph.current.nodes.map(entry => entry.id === node.id ? { ...entry, topic: { ...entry.topic, side: nextSide } } : entry),
          };
        }
      }
    }
    if (next) commit(next, true, { node: node.id }, true);
    else replaceScene(graph.current);
  }

  function beginDrag(node: CanvasNode | undefined, nodes: CanvasNode[]) {
    cancelLayoutAnim();
    if (node) beginTopicDrag(node);
    startCarry(nodes.map(entry => entry.id), selectionIds().edges);
    const moving = nodes.filter(entry => entry.type === 'diagram' && !entry.data.node.topicView);
    if (!moving.length || moving.length !== nodes.length) { dragSnap.current = null; return; }
    const ids = new Set(moving.map(entry => entry.id));
    dragSnap.current = { index: snapIndex(flow.getNodes(), ids), ids, offset: { x: 0, y: 0 } };
  }

  function snapDrag(event: { metaKey: boolean; ctrlKey: boolean; altKey: boolean }, nodes: CanvasNode[]) {
    const snap = dragSnap.current;
    if (!snap) return;
    if (bypassSnap(event)) {
      snap.offset = { x: 0, y: 0 };
      drawGuides([]);
      return;
    }
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const node of nodes) {
      const rect = nodeRect({ ...node.data.node, x: node.position.x, y: node.position.y });
      left = Math.min(left, rect.x); top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.width); bottom = Math.max(bottom, rect.y + rect.height);
    }
    const result = snapRect({ x: left, y: top, width: right - left, height: bottom - top }, snap.index, 6 / flow.getZoom());
    snap.offset = { x: result.dx, y: result.dy };
    drawGuides(result.guides);
    if (result.dx || result.dy) flow.setNodes(all => all.map(entry => snap.ids.has(entry.id)
      ? { ...entry, position: { x: entry.position.x + result.dx, y: entry.position.y + result.dy } } : entry));
  }

  /** Moves the carried lines with a React Flow drag, measured on a dragged node (snapping included). */
  function carryDrag(nodes: CanvasNode[]) {
    const moving = carry.current;
    if (!moving?.edges.size) return;
    const reference = nodes.find(entry => moving.origin.has(entry.id));
    if (!reference) return;
    const from = moving.origin.get(reference.id)!, snap = dragSnap.current;
    const offset = snap?.ids.has(reference.id) ? snap.offset : { x: 0, y: 0 };
    showCarry(moving, { x: reference.position.x + offset.x - from.x, y: reference.position.y + offset.y - from.y });
  }

  function endDrag() {
    dragSnap.current = null;
    carry.current = null;
    drawGuides([]);
  }

  function recordMoves(changes: NodeChange<CanvasNode>[]) {
    const moved = new Map<string, Point>();
    const snap = dragSnap.current;
    for (const change of changes) {
      if (change.type !== 'position' || !change.position || change.dragging) continue;
      if (snap?.ids.has(change.id) && (snap.offset.x || snap.offset.y)) {
        moved.set(change.id, { x: change.position.x + snap.offset.x, y: change.position.y + snap.offset.y });
      } else moved.set(change.id, change.position);
    }
    if (!moved.size) return;
    const current = graph.current;
    const tree = topicTree(current);
    let changed = false, delta: Point | undefined;
    const round = (value: number) => Math.round(value * 100) / 100;
    const nodes = current.nodes.map(node => {
      const position = moved.get(node.id);
      // Positions on screen are projected (topic layout, label auto-fit); store the movement, not the projection.
      const shown = flow.getNode(node.id)?.data.node ?? node;
      if (!position || tree.incoming.has(node.id) || isLocked(node) || (shown.x === position.x && shown.y === position.y)) return node;
      changed = true;
      delta ??= { x: position.x - shown.x, y: position.y - shown.y };
      return { ...node, x: round(node.x + position.x - shown.x), y: round(node.y + position.y - shown.y) };
    });
    // Everything in one drag moves by the same amount, so the selected lines and the bends between moved shapes
    // follow by that amount too.
    const edges = delta ? shiftEdges(current.edges, delta, travellers(moved.keys()), carry.current?.picked ?? new Set()) : current.edges;
    // Always redraw: it refreshes the projected `data.node` of what moved, which the next drag is measured against.
    if (changed) commit({ ...current, nodes, edges });
    // Sub-topics are placed by the layout; dragged along in a selection, they return to their slot.
    else if (carry.current?.shown || [...moved.keys()].some(id => tree.incoming.has(id))) replaceScene(current);
  }

  function fitGraph(duration: number, selected = false) {
    const surface = canvas.current;
    if (!surface?.clientWidth || !surface.clientHeight) return;
    const ids = selectionIds();
    for (const edge of flow.getEdges()) if (ids.edges.has(edge.id)) {
      ids.nodes.add(edge.source);
      ids.nodes.add(edge.target);
    }
    const bounds = selected ? (ids.nodes.size ? flow.getNodesBounds([...ids.nodes]) : null) : graphBounds(graph.current);
    if (selected && !bounds) return;
    // Fit inside the area the floating docks leave free (tool dock on the left, view docks at the bottom).
    const inset = { left: 78, right: 24 + (outlineOpen.current ? 336 : 0), top: 52, bottom: 70 };
    let width = surface.clientWidth - inset.left - inset.right, height = surface.clientHeight - inset.top - inset.bottom;
    if (width < 200 || height < 160) {
      width = surface.clientWidth;
      height = surface.clientHeight;
      inset.left = inset.top = 0;
    }
    const next = bounds ? getViewportForBounds(bounds, width, height, .15, 1.1, .08) : { x: 0, y: 0, zoom: 1 };
    zoomTarget.current = null;
    void flow.setViewport({ x: next.x + inset.left, y: next.y + inset.top, zoom: next.zoom }, { duration });
  }
  const fit = () => fitGraph(viewportDuration(true));

  /** Steps from the zoom the previous press is heading to, so rapid presses compound instead of restarting mid-animation. */
  function zoomStep(factor: number) {
    const now = performance.now(), target = zoomTarget.current;
    const base = target && now < target.until ? target.value : flow.getZoom();
    const value = Math.max(.15, Math.min(2.5, base * factor));
    const duration = viewportDuration();
    zoomTarget.current = { value, until: now + duration + 60 };
    void flow.zoomTo(value, { duration });
  }
  const zoomIn = () => zoomStep(1.2);
  const zoomOut = () => zoomStep(1 / 1.2);

  /** Zooms by `factor`, keeping the flow point under `client` where it is. */
  function zoomAround(factor: number, client: Point) {
    const rect = store.getState().domNode?.getBoundingClientRect(), view = flow.getViewport();
    const zoom = Math.max(.15, Math.min(2.5, view.zoom * factor));
    if (!rect || zoom === view.zoom) return;
    const px = client.x - rect.left, py = client.y - rect.top;
    zoomTarget.current = null;
    void flow.setViewport({ x: px - (px - view.x) * zoom / view.zoom, y: py - (py - view.y) * zoom / view.zoom, zoom });
  }

  /** Scroll and ctrl/⌘-scroll over a surface React Flow cannot see (the pen layer), matching its own speeds. */
  function wheelView(event: WheelEvent) {
    const lines = event.deltaMode === 1;
    if (event.ctrlKey || event.metaKey) {
      zoomAround(2 ** (-event.deltaY * (lines ? .05 : .002) * (event.ctrlKey && mac ? 10 : 1)), { x: event.clientX, y: event.clientY });
      return;
    }
    const unit = (lines ? 20 : 1) * .5, view = flow.getViewport();
    const sideways = !mac && event.shiftKey && !event.deltaX;
    void flow.setViewport({ x: view.x - (sideways ? event.deltaY : event.deltaX) * unit, y: view.y - (sideways ? 0 : event.deltaY) * unit, zoom: view.zoom });
  }

  /**
   * Keeps keyboard focus on the hidden type-to-edit field after a click on a dock or toolbar button, and whenever the
   * canvas itself (or the workspace around it, as right after opening) gets focus back. With focus anywhere else an
   * IME is not engaged, so the first key of a Chinese word would arrive as a bare letter.
   */
  function refocusPrimed() {
    requestAnimationFrame(() => {
      const surface = canvas.current, active = document.activeElement;
      if (!surface || !alive.current) return;
      if (active && active !== document.body && !active.contains(surface)) {
        if (!surface.contains(active) || active.matches('input,textarea,select,[contenteditable=true]')
          || active.getAttribute('aria-expanded') === 'true'
          || active.closest('.canvas-outline,.canvas-search-bar,.canvas-style-panel,.canvas-shape-picker,.canvas-shortcuts,[role="menu"]')) return;
      }
      // Moving focus out of an open panel or menu would close it.
      if (document.querySelector('.canvas-style-panel[data-state="open"],.canvas-shape-picker[data-state="open"],'
        + '.canvas-shortcuts[data-state="open"],.menu[data-state="open"]')) return;
      surface.querySelector<HTMLElement>('[data-primed]')?.focus({ preventScroll: true });
    });
  }
  const resetZoom = () => {
    zoomTarget.current = { value: 1, until: performance.now() + viewportDuration() + 60 };
    void flow.zoomTo(1, { duration: viewportDuration() });
  };

  function navigateTopic(node: LayoutNode, key: string) {
    const current = graph.current, tree = topicTree(current);
    const parent = tree.incoming.get(node.id)?.source;
    const view = node.topicView!;
    const visible = new Map(flow.getNodes().map(entry => [entry.id, entry.data.node]));
    let target: string | undefined;
    if (view.layout === 'fishbone' && view.depth === 0) {
      if (key === 'arrowleft') target = tree.children.get(node.id)?.find(id => visible.has(id));
      else if (key === 'arrowup' || key === 'arrowdown') {
        const kids = (tree.children.get(node.id) ?? []).filter(id => visible.has(id))
          .sort((a, b) => visible.get(a)!.y - visible.get(b)!.y);
        target = key === 'arrowup' ? kids[0] : kids[kids.length - 1];
      }
    } else if (view.side === 'down') {
      if (key === 'arrowup') target = parent;
      else if (key === 'arrowdown') target = tree.children.get(node.id)?.find(id => visible.has(id));
      else if (parent) {
        const siblings = (tree.children.get(parent) ?? []).filter(id => visible.has(id))
          .sort((a, b) => visible.get(a)!.x - visible.get(b)!.x);
        const index = siblings.indexOf(node.id);
        target = siblings[index + (key === 'arrowleft' ? -1 : 1)];
      }
    } else if (key === 'arrowleft' || key === 'arrowright') {
      const side = key === 'arrowleft' ? 'left' : 'right';
      target = parent && view.side !== side && !(view.side === 'tree' && side === 'right') ? parent
        : tree.children.get(node.id)?.find(id => visible.has(id) && (view.side === 'tree' || visible.get(id)?.topicView?.side === side));
    } else if (parent) {
      const parentView = visible.get(parent)?.topicView;
      const filterSameSide = parentView?.layout !== 'fishbone';
      const siblings = (tree.children.get(parent) ?? [])
        .filter(id => visible.has(id) && (!filterSameSide || visible.get(id)?.topicView?.side === view.side))
        .sort((a, b) => visible.get(a)!.y - visible.get(b)!.y);
      const index = siblings.indexOf(node.id);
      target = siblings[index + (key === 'arrowup' ? -1 : 1)];
    }
    if (target) {
      selectOnly({ node: target });
      keepTopicInView(target, current);
    }
  }

  function nudge(key: string, shift: boolean, repeat: boolean) {
    const current = graph.current, selected = withGroups(current, selectionIds(), entered.current);
    const step = shift ? 10 : 1;
    const x = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
    const y = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
    const { fixed, followers } = topicFollowers(current);
    // Shapes and the selected lines move together; sub-topics keep their slot and locked items stay.
    const next = moveElements(current, { x, y }, selected, fixed, followers);
    if (next === current) return;
    if (!repeat) commit(next);
    else {
      graph.current = next;
      replaceScene(next);
      publishGraph(next);
    }
  }

  function soleEditable(selected: { nodes: Set<string>; edges: Set<string> }) {
    if (tool !== 'select' || spaceHeld.current || selected.nodes.size + selected.edges.size !== 1) return false;
    if (selected.nodes.size) {
      const node = flow.getNode([...selected.nodes][0])?.data.node;
      return !!node && node.shape !== 'ink' && !(node.shape === 'image' && node.image) && !isLocked(node);
    }
    const edge = flow.getEdge([...selected.edges][0]);
    return !!edge?.data?.controls && !edge.data.locked;
  }

  const keyboard = useRef<(event: KeyboardEvent) => void>(() => {});
  keyboard.current = event => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    // The hidden type-to-edit field counts as the canvas until the first character arrives.
    const primedTarget = !!target?.matches('[data-primed]');
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229
      || (!primedTarget && target?.closest('input,textarea,select,[contenteditable=true]'))) return;
    // The workspace is closing; an edit made now would not be written back.
    if (performance.now() < exitUntil.current) return;
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    const run = (action: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    // With one editable item selected, every printable key starts its label, `?`, `-` and `+` included; the bare-key
    // shortcuts below apply only otherwise.
    const printable = event.key.length === 1 && key !== ' ' && !mod && !event.altKey;
    const typing = printable && soleEditable(selectionIds());
    const helpKey = key === '?' || (event.shiftKey && (key === '/' || event.code === 'Slash'));
    if (helpKey && !typing && !mod && !event.altKey && !quick.current && !contextOpen) {
      run(() => { setPicker(null); setShortcutsOpen(value => !value); });
      return;
    }
    if (key === 'escape' && shortcutsOpen) { run(() => setShortcutsOpen(false)); return; }
    if (key === 'escape' && mindSearchOpen) { run(closeMindSearch); return; }
    if (key === 'escape' && relatingRef.current) { run(() => { clearRelating(); setFeedback(''); }); return; }
    if (key === 'escape' && picker) { run(() => setPicker(null)); return; }
    if (key === 'escape' && quick.current) { run(() => closeQuick(false)); return; }
    if (adjustment.current || adjusting || quick.current || contextOpen || shortcutsOpen || picker
      || target?.closest('[role="menu"],.canvas-style-panel,.canvas-shape-picker')
      || document.querySelector('.canvas-style-panel[data-state="open"],.canvas-shape-picker[data-state="open"],.menu[data-state="open"]')) return;
    const selected = selectionIds();
    const hasSelection = selected.nodes.size > 0 || selected.edges.size > 0;
    const topic = selectedTopic();
    if (key === 'escape') {
      // Esc never leaves the editor: it cancels the tool, then clears the selection, then does nothing.
      run(() => {
        if (gesture.current || panning || tool !== 'select') choose('select');
        else if (entered.current) {
          // Leaving an opened group selects it whole again.
          entered.current = null;
          selectGroups();
        } else if (hasSelection) selectOnly({});
      });
      return;
    }
    if (topic && ((mod && (key === '.' || key === '/')) || (!mac && event.altKey && key === '.'))) {
      run(() => toggleTopic(topic.id));
      return;
    }
    if (event.altKey) {
      if (topic && (key === 'arrowup' || key === 'arrowdown' || key === 'arrowleft' || key === 'arrowright')) {
        const dir = key.slice(5) as 'up' | 'down' | 'left' | 'right';
        run(() => reorderTopic(topic.id, dir));
      }
      return;
    }
    if (mod) {
      if (key === '=' || key === '+') run(zoomIn);
      else if (key === '-') run(zoomOut);
      else if (key === 'g' && !mind && hasSelection) run(event.shiftKey ? ungroupSelected : groupSelected);
      else if (key === 'l' && event.shiftKey && !mind && hasSelection) run(lockSelected);
      else if (key === 'a') run(selectAll);
      else if (key === 'f' && mind) run(openMindSearch);
      else if (key === '0') run(resetZoom);
      else if ((key === 'c' || key === 'x') && hasSelection) run(() => void copySelection(key === 'x'));
      else if (key === 'v') armPaste();
      else if (key === 'd' && hasSelection) run(() => duplicateSelection(selected.nodes, selected.edges));
      else if (key === 'z' || key === 'y') run(() => stepHistory(key === 'y' || event.shiftKey));
      return;
    }
    if (event.code === 'Space' && !target?.matches('button:focus-visible') && !gesture.current) {
      run(() => {
        if (spaceHeld.current || event.repeat) return;
        spaceHeld.current = true;
        hidePlacement();
        setSpace(true);
      });
      return;
    }
    if (typing) {
      // Type-to-edit: the character lands in the item's (focused, invisible) label field, which IME also composes into.
      if (primedTarget) return;
      canvas.current?.querySelector<HTMLElement>('[data-primed]')?.focus({ preventScroll: true });
      return;
    }
    if (!event.altKey && (key === '=' || key === '+')) { run(zoomIn); return; }
    if (!event.altKey && key === '-') { run(zoomOut); return; }
    if (event.shiftKey && (event.code === 'Digit1' || key === '!')) { run(fit); return; }
    if (event.shiftKey && (event.code === 'Digit2' || key === '@')) { run(() => fitGraph(viewportDuration(true), true)); return; }
    if (event.shiftKey && key === 'o') { run(toggleMinimap); return; }
    if (event.shiftKey && !hasSelection) {
      if (key === 'g') { run(toggleGrid); return; }
      if (key === 'q' && !mind) { run(toggleQuick); return; }
      if (key === 'm' && board) { run(() => choose('mindmap')); return; }
    }
    if (key === 'm' && !mind && !event.repeat && !hasSelection) { run(() => togglePicker('shapes', true)); return; }
    if (key === 'delete' || key === 'backspace') { if (hasSelection) run(deleteSelected); return; }
    if (key === 'tab' && topic && !target?.closest('button,[role="button"]') && !event.repeat) {
      run(() => addTopic(topic.id, event.shiftKey ? 'parent' : 'child'));
      return;
    }
    if (key.startsWith('arrow') && hasSelection) {
      run(() => { if (topic && !event.shiftKey) navigateTopic(topic, key); else nudge(key, event.shiftKey, event.repeat); });
      return;
    }
    if ((key === 'enter' || key === 'f2') && !event.repeat && (key === 'f2' || !target?.closest('button,[role="button"]'))) {
      if (topic && key === 'enter') run(() => addTopic(topic.id, 'sibling'));
      else {
        const node = flow.getNodes().find(entry => entry.selected);
        const edge = flow.getEdges().find(entry => entry.selected);
        if (node && selected.nodes.size === 1) run(() => startText(node.data.node));
        else if (edge && selected.edges.size === 1) run(() => startEdgeText(edge.id));
      }
      return;
    }
    // Single editable selections never get here with a printable key (it starts the label), so tools stay reachable
    // with several items or a stroke selected.
    if (key === '0') { run(fit); return; }
    const toolKey = (['select', 'hand', ...tools, ...(!mind ? ['line'] as const : [])] as const)
      .find(candidate => canvasTools[candidate].shortcut.toLowerCase() === key);
    const shape = !mind && (key === 'r' || key === 's' || key === 'o' || key === 'd') ? shapeKeys[key][0] : undefined;
    const next = toolKey ?? shape ?? (!mind && key === 'c' ? 'connect' : undefined);
    if (next && !event.shiftKey) run(() => choose(next));
  };

  function releaseSpace() {
    if (!spaceHeld.current) return;
    spaceHeld.current = false;
    setSpace(false);
  }

  useEffect(() => {
    alive.current = true;
    const listener = (event: KeyboardEvent) => keyboard.current(event);
    const releasePanning = () => {
      releaseSpace();
      endRightPan();
    };
    const releaseKey = (event: KeyboardEvent) => { if (event.code === 'Space') releaseSpace(); };
    const paste = (event: ClipboardEvent) => paster.current(event);
    // WebKit only enables Paste outside text fields when `beforepaste` is cancelled.
    const allowPaste = (event: Event) => { if (ownsClipboard(event.target)) event.preventDefault(); };
    // Trackpad pinch arrives as gesture events in WebKit (other engines send ctrl+wheel, which React Flow handles).
    const surface = canvas.current;
    let pinch = 1;
    const overControls = (event: Event) => event.target instanceof Element && !!event.target.closest('.canvas-outline,.canvas-dock,.canvas-object-tools');
    const pinchStart = (event: Event) => { event.preventDefault(); pinch = 1; };
    const pinchMove = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (!(scale > 0) || overControls(event)) return;
      zoomAround(scale / pinch, { x: clientX, y: clientY });
      pinch = scale;
    };
    window.addEventListener('keydown', listener, true);
    window.addEventListener('keyup', releaseKey, true);
    window.addEventListener('blur', releasePanning);
    window.addEventListener('paste', paste);
    window.addEventListener('beforepaste', allowPaste);
    surface?.addEventListener('gesturestart', pinchStart, { passive: false });
    surface?.addEventListener('gesturechange', pinchMove, { passive: false });
    return () => {
      alive.current = false;
      adjustment.current?.abort();
      window.removeEventListener('keydown', listener, true);
      window.removeEventListener('keyup', releaseKey, true);
      window.removeEventListener('blur', releasePanning);
      window.removeEventListener('paste', paste);
      window.removeEventListener('beforepaste', allowPaste);
      surface?.removeEventListener('gesturestart', pinchStart);
      surface?.removeEventListener('gesturechange', pinchMove);
      cancelAnimationFrame(previewFrame.current);
      cancelAnimationFrame(relatingFrame.current);
      cancelAnimationFrame(topicFrame.current);
      cancelAnimationFrame(draftFrame.current);
      cancelLayoutAnim(false);
      window.clearTimeout(freshTimer.current);
      window.clearTimeout(pasteWait.current);
    };
    // Everything used here reads refs or stable handles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Opening the outline covers the right of the canvas. Keep the user's zoom and place; only slide the view left
    // when the selection (or, with none, the map) would end up under the panel. Closing uncovers and needs nothing.
    const surface = canvas.current;
    if (!outline || !surface) return;
    const chosen = store.getState().nodes.filter(node => node.selected && node.type === 'diagram').map(node => node.id);
    const bounds = chosen.length ? flow.getNodesBounds(chosen) : graphBounds(graph.current);
    if (!bounds) return;
    const rect = surface.getBoundingClientRect(), limit = rect.right - 336 - 16;
    const left = flow.flowToScreenPosition({ x: bounds.x, y: bounds.y }).x;
    const right = flow.flowToScreenPosition({ x: bounds.x + bounds.width, y: bounds.y }).x;
    const overlap = right - limit, room = Math.max(0, left - rect.left - 78);
    // A selection is always brought out from under the panel; the whole map only moves into free space on its left.
    const shift = chosen.length ? overlap : Math.min(overlap, room);
    if (shift <= 0) return;
    const view = flow.getViewport();
    zoomTarget.current = null;
    void flow.setViewport({ x: view.x - shift, y: view.y, zoom: view.zoom }, { duration: viewportDuration() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outline]);

  // React Flow clears its marquee before reporting the end of a selection, so the last one is kept as it is drawn.
  useEffect(() => store.subscribe(state => {
    if (state.userSelectionActive && state.userSelectionRect) {
      const { x, y, width, height } = state.userSelectionRect;
      marquee.current = { x, y, width, height };
    }
  }), [store]);

  useEffect(() => {
    if (!feedback) return;
    setFeedbackText(feedback);
    const timer = window.setTimeout(() => setFeedback(''), 2900);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const changedSelection = useCallback(({ nodes, edges }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
    setSelection(nodes.length + edges.length);
    setSole(nodes.length + edges.length === 1 ? nodes[0]?.id ?? edges[0].id : null);
  }, []);
  const outlineFocused = useCallback(() => setOutlineFocus(null), []);

  const outlineActions = {
    rename(id: string, label: string) {
      const current = graph.current;
      if (!current.nodes.some(node => node.id === id && node.label !== label)) return;
      commit({ ...current, nodes: current.nodes.map(node => node.id === id ? { ...node, label } : node) }, true, { node: id });
    },
    insert(id: string) {
      const tree = topicTree(graph.current);
      const result = topicInsert(graph.current, id, tree.incoming.has(id) ? 'sibling' : 'child');
      if (!result) return;
      commit(result.next, true, { node: result.id }, true);
      setOutlineFocus(result.id);
    },
    indent(id: string) {
      const tree = topicTree(graph.current), parent = tree.incoming.get(id)?.source;
      const siblings = parent ? tree.children.get(parent) ?? [] : [];
      const before = siblings[siblings.indexOf(id) - 1];
      const next = before && topicMove(graph.current, id, before, 'child');
      if (!next) return;
      commit(next, true, { node: id }, true);
      setOutlineFocus(id);
    },
    outdent(id: string) {
      const tree = topicTree(graph.current), parent = tree.incoming.get(id)?.source;
      const next = parent && tree.incoming.has(parent) && topicMove(graph.current, id, parent, 'after');
      if (!next) return;
      commit(next, true, { node: id }, true);
      setOutlineFocus(id);
    },
    toggle(id: string) {
      toggleTopic(id);
    },
    patch(id: string, change: Partial<MindTopic>) {
      patchTopic(id, change);
    },
    remove(id: string) {
      const tree = topicTree(graph.current);
      if (!tree.incoming.has(id) || tree.children.get(id)?.length) return;
      removeElements(new Set([id]), new Set());
    },
    select(id: string) {
      selectOnly({ node: id });
      keepTopicInView(id, graph.current);
    },
    close() {
      setOutline(false);
      focusCanvas();
    },
  };

  // The outline and the decoration layer are memoised; they get one stable set of callbacks that forwards to the latest.
  const outlineLatest = useRef(outlineActions);
  outlineLatest.current = outlineActions;
  const outlineHandlers = useMemo<OutlineActions>(() => ({
    rename: (id, label) => outlineLatest.current.rename(id, label),
    insert: id => outlineLatest.current.insert(id),
    indent: id => outlineLatest.current.indent(id),
    outdent: id => outlineLatest.current.outdent(id),
    toggle: id => outlineLatest.current.toggle(id),
    patch: (id, change) => outlineLatest.current.patch(id, change),
    remove: id => outlineLatest.current.remove(id),
    select: id => outlineLatest.current.select(id),
    close: () => outlineLatest.current.close(),
  }), []);
  const decoration = useRef({ select: (id: string) => selectOnly({ node: id }), patch: patchTopic });
  decoration.current = { select: id => selectOnly({ node: id }), patch: patchTopic };
  const selectDecorated = useCallback((id: string) => decoration.current.select(id), []);
  const patchDecorated = useCallback((id: string, change: Partial<MindTopic>) => decoration.current.patch(id, change), []);

  function toggleOutline() {
    setOutline(value => !value);
    setRevision(value => value + 1);
  }

  function leave() {
    exitUntil.current = performance.now() + 400;
    onExit();
  }

  function toolButton(value: keyof typeof canvasTools) {
    const { icon: Icon, shortcut, name } = canvasTools[value];
    return <IconButton key={value} label={name} shortcut={shortcut} aria-pressed={activeTool === value || (value === 'connect' && activeTool === 'line')}
      onMouseDown={event => event.preventDefault()} onClick={() => choose(value)}>
      <Icon size={18} />
    </IconButton>;
  }

  const shapeSelected = graph.current.nodes.find(node => node.id === context?.node);
  const topicSelected = shapeSelected && isTopic(graph.current, shapeSelected) ? shapeSelected : undefined;
  const topicHasChildren = topicSelected && !!topicTree(graph.current).children.get(topicSelected.id)?.length;
  const contextEdge = context?.edge;
  const canvasContent = <div ref={canvas} tabIndex={-1} className="block-canvas" data-kind={initial.kind}
    data-tool={activeTool} data-right-pan={rightPan || undefined} data-relating={relatingFrom ? 'true' : undefined}
    data-placement={!panning && isShapeTool(tool)} data-adjusting={adjusting} data-multiple={selection > 1}
    onContextMenuCapture={canvasContext}
    onDragOver={dragOverCanvas} onDrop={dropOnCanvas}
    onPointerDownCapture={startPlacement} onPointerMoveCapture={moveRightPan}
    onPointerMove={relatingFrom ? moveRelatingPreview : isShapeTool(tool) || isLineTool(tool) ? movePlacement : undefined}
    onPointerUpCapture={finishPlacement} onPointerUp={refocusPrimed} onPointerCancelCapture={event => endRightPan(event, false)}
    onPointerLeave={() => { pointerAt.current = null; if (!gesture.current) hidePlacement(); }}
    onFocus={event => { if (event.target === event.currentTarget) refocusPrimed(); }}
    onDoubleClick={event => {
      // Double-click on empty canvas creates a floating topic (mind) or text box (board/flow).
      if (tool !== 'select' || panning || !(event.target instanceof Element) || !event.target.classList.contains('react-flow__pane')) return;
      const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (mind) addTopic(undefined, 'child', { x: at.x - 68, y: at.y - 24 });
      else place('text', at);
    }}
    onLostPointerCapture={event => {
      endRightPan(event, false);
      if (gesture.current?.id === event.pointerId) cancelPlacement();
    }}>
    <ReactFlow<CanvasNode, CanvasEdge> defaultNodes={initialScene.nodes} defaultEdges={initialScene.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      ariaLabelConfig={accessibility}
      onNodesChange={recordMoves} onSelectionChange={changedSelection}
      onNodeDragStart={(_, node, nodes) => beginDrag(node, nodes)}
      onNodeDrag={(event, node, nodes) => { previewTopicDrag(event, node); snapDrag(event, nodes); carryDrag(nodes); }}
      onNodeDragStop={(event, node) => { endDrag(); finishTopicDrag(event, node); }}
      onSelectionDragStart={(_, nodes) => beginDrag(undefined, nodes)}
      onSelectionDrag={(event, nodes) => { snapDrag(event, nodes); carryDrag(nodes); }} onSelectionDragStop={endDrag}
      onSelectionStart={() => { marquee.current = null; }} onSelectionEnd={finishMarquee}
      onNodeDoubleClick={(_, node) => { if (activeTool === 'select' && !enterGroup(node.id)) startText(node.data.node); }}
      onNodeClick={(event, node) => {
        if (relatingRef.current && node.data.node.topicView) {
          completeRelating(node.id);
          return;
        }
        // A multi-select click that took a grouped shape out of the selection takes its whole group out.
        const group = groupIndex(graph.current).get('n:' + node.id);
        if (group && group !== entered.current && (event.shiftKey || event.metaKey || event.ctrlKey) && !flow.getNode(node.id)?.selected) {
          const chosen = selectionIds(), members = groupsOf(graph.current).get(group)!;
          for (const id of members.nodes) chosen.nodes.delete(id);
          for (const id of members.edges) chosen.edges.delete(id);
          setSelected(chosen);
        }
        if (!isLineTool(tool) || panning || node.data.node.shape === 'ink') return;
        if (source.current && source.current !== node.id) {
          connect({ source: source.current, target: node.id, sourceHandle: null, targetHandle: null });
          source.current = null;
        } else {
          source.current = node.id;
          selectOnly({ node: node.id });
        }
      }}
      onPaneClick={() => {
        source.current = null;
        entered.current = null;
        if (relatingRef.current) clearRelating();
      }}
      onEdgeClick={(_, edge) => {
        const group = groupIndex(graph.current).get('e:' + edge.id);
        if (group !== entered.current) entered.current = null;
        selectGroups();
      }}
      onEdgeDoubleClick={(_, edge) => {
        if (activeTool !== 'select' || edge.data?.edge.branch) return;
        const group = groupIndex(graph.current).get('e:' + edge.id);
        if (group && group !== entered.current) {
          entered.current = group;
          selectOnly({ edge: edge.id });
          setFeedback(t('graph.editingShapesInGroupPressEscOr'));
          return;
        }
        startEdgeText(edge.id);
      }}
      onConnect={edge => { connect(edge); source.current = null; }}
      onConnectEnd={endConnection} onReconnect={reconnect}
      onReconnectStart={() => { reconnecting.current = true; setAdjusting(true); }} onReconnectEnd={endReconnect}
      connectionMode={ConnectionMode.Loose} connectionLineType={tool === 'line' ? ConnectionLineType.Straight : ConnectionLineType.SmoothStep} connectionRadius={24}
      isValidConnection={edge => edge.source !== edge.target}
      nodesDraggable={!panning && tool === 'select'} nodesConnectable={!panning && !mind && (tool === 'select' || isLineTool(tool))}
      elementsSelectable={!panning && (tool === 'select' || isLineTool(tool))}
      edgesReconnectable={!mind && !panning && tool === 'select'} reconnectRadius={6} deleteKeyCode={null}
      panOnDrag={panning || tool === 'hand' ? true : [1]} panActivationKeyCode={null}
      panOnScroll zoomOnScroll={false} zoomActivationKeyCode={['Meta', 'Control']}
      zoomOnDoubleClick={false} zoomOnPinch selectionOnDrag={!panning && tool === 'select'} selectionMode={SelectionMode.Partial}
      multiSelectionKeyCode={['Shift', 'Meta', 'Control']} selectionKeyCode={null}
      minZoom={0.15} maxZoom={2.5} onInit={() => { fitGraph(0); refocusPrimed(); }}
      onlyRenderVisibleElements={cullNodes} proOptions={{ hideAttribution: true }}>
      {grid && <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--canvas-grid)" />}
      {minimap && <MiniMap<CanvasNode> className="canvas-minimap" position="bottom-right" pannable zoomable ariaLabel={t('graph.minimap')}
        nodeColor={minimapColor} nodeStrokeWidth={0} nodeBorderRadius={3} />}
      {hasTopics && <ViewportPortal>
        <MindDecorations block={graph.current} onSelectTopic={selectDecorated} onPatchTopic={patchDecorated} />
        {relatingFrom && <svg className="canvas-relating-preview" aria-hidden="true"><path ref={relatingPreview} /></svg>}
      </ViewportPortal>}
      <SnapGuides path={guidePath} />
      <SelectionFrame arrange={arrange} tools={!mind && tool === 'select' && !panning && !adjusting}
        onExport={mode => void exportImage(mode, 'selection')}
        onGroup={groupSelected} onUngroup={ungroupSelected} onLock={lock => {
          const { nodes, edges } = selectionIds();
          lockElements(nodes, edges, lock);
        }} />
    </ReactFlow>
    {mind && mindSearchOpen && <div className="canvas-search-bar" role="search" aria-label={t('shortcuts.searchTopics')}>
      <Search size={14} />
      <input ref={mindSearchInput} type="text" value={mindQuery} placeholder={t('graph.searchTopicsTagsOrNotes')}
        onChange={event => {
          const value = event.target.value;
          setMindQuery(value);
          // Pinyin being composed is not a search term yet; composition end applies the result.
          if (!mindComposing.current && !(event.nativeEvent as InputEvent).isComposing) searchFor(value);
        }}
        onCompositionStart={() => { mindComposing.current = true; }}
        onCompositionEnd={event => {
          mindComposing.current = false;
          searchFor(event.currentTarget.value);
        }}
        onKeyDown={event => {
          event.stopPropagation();
          // Enter and Esc belong to the IME while it is composing.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') closeMindSearch();
          else if (event.key === 'Enter') { event.preventDefault(); stepSearchMatch(event.shiftKey ? -1 : 1); }
        }} />
      {mindTerm.trim() && <span className="canvas-search-count">
        {mindMatches.length ? `${(mindMatchIndex % mindMatches.length) + 1} / ${mindMatches.length}` : '0 / 0'}
      </span>}
      <IconButton label={t('graph.previousMatch')} disabled={!mindMatches.length} onClick={() => stepSearchMatch(-1)}><ChevronUp size={15} /></IconButton>
      <IconButton label={t('graph.nextMatch')} disabled={!mindMatches.length} onClick={() => stepSearchMatch(1)}><ChevronDown size={15} /></IconButton>
      <IconButton label={t('search.close')} onClick={closeMindSearch}><X size={15} /></IconButton>
    </div>}
    {summary === 'empty' && !mind && <div className="canvas-empty" role="note">
      <strong>{board ? t('graph.blankWhiteboard') : t('graph.blankFlowchart')}</strong>
      <ul>
        <li>{t(board ? 'graph.placeBoardItem' : 'graph.placeShape')}</li>
        <li>{t('graph.doubleClickEmptyAreaAddText')}</li>
        <li>{t(board ? 'graph.boardPasteHint' : 'graph.pasteHint')}</li>
        <li>{formatMessage('graph.shortcutsHint', { shortcut: <kbd key="shortcut">?</kbd> })}</li>
      </ul>
    </div>}
    {summary === 'empty' && mind && <div className="canvas-empty" role="note">
      <strong>{t('graph.blankMindMap')}</strong>
      <ul>
        <li>{t('graph.doubleClickEmptyAreaAddCentralTopic')}</li>
        <li>{formatMessage('graph.shortcutsHint', { shortcut: <kbd key="shortcut">?</kbd> })}</li>
      </ul>
      <button type="button" className="button canvas-empty-action" onClick={() => addTopic()}>{t('graph.addCentralTopic')}</button>
    </div>}
    {summary === 'lonely' && mind && <div className="canvas-hint" role="note">
      {formatMessage('graph.topicKeysHint', { child: <kbd key="child">Tab</kbd>, sibling: <kbd key="sibling">Enter</kbd> })}
    </div>}
    {outlinePresence.mounted && mind && <MindOutline block={graph.current} focus={outlineFocus} selectedId={sole} onFocused={outlineFocused} actions={outlineHandlers} state={outlinePresence.state} />}
    <div ref={measureHud} className="canvas-measure-hud" hidden aria-hidden="true" />
    {isShapeTool(tool) && <div ref={ghost} className={'canvas-placement is-' + tool} hidden aria-hidden="true">
      {isGraphShape(tool) ? <ShapeArt shape={tool} className="diagram-shape-art" /> : <span className="diagram-shape"
        style={tool === 'note' ? { backgroundColor: noteColor } : undefined} />}
    </div>}
    {isLineTool(tool) && <svg className="canvas-line-preview" aria-hidden="true"><path ref={linePreview} /></svg>}
    {tool === 'pen' && !space && <InkLayer moveView={wheelView} pen={pen}
      add={node => commit({ ...graph.current, nodes: [...graph.current.nodes, node] })} />}
    {tool === 'eraser' && !space && <EraserLayer moveView={wheelView}
      strokes={() => graph.current.nodes.filter(node => node.shape === 'ink' && !isLocked(node))}
      erase={ids => removeElements(new Set(ids), new Set())} />}
    <div className="canvas-dock canvas-tools" role="group" aria-label={t('graph.canvasTools')}>
      <IconButton label={t('block.backNote')} onClick={leave}><ArrowLeft size={18} /></IconButton>
      <span className="canvas-separator" />
      {toolButton('select')}{toolButton('hand')}
      <span className="canvas-separator" />
      {mind ? <>
        <IconButton label={t('graph.addChildTopicLabel')} shortcut={topicKeys.child} onClick={() => addTopic(selectedTopic()?.id)}>
          <GitBranchPlus size={18} />
        </IconButton>
        <IconButton label={outline ? t('editor.closeOutline') : t('editor.outline')} aria-pressed={outline} onClick={toggleOutline}><ListTree size={18} /></IconButton>
        <Menu.Root>
          <Menu.Trigger asChild><IconButton label={t('graph.expandOrCollapseLevels')}><FoldVertical size={18} /></IconButton></Menu.Trigger>
          <MenuContent side="bottom" align="start">
            <MenuItem onSelect={() => applyFoldDepth(null)}>{t('graph.expandAllTopics')}</MenuItem>
            <MenuItem onSelect={() => applyFoldDepth(1)}>{t('graph.collapseLevel1')}</MenuItem>
            <MenuItem onSelect={() => applyFoldDepth(2)}>{t('graph.collapseLevel2')}</MenuItem>
          </MenuContent>
        </Menu.Root>
        <IconButton label={t('shortcuts.searchTopics')} shortcut={modifier + ' F'} aria-pressed={mindSearchOpen} onClick={() => mindSearchOpen ? setMindSearchOpen(false) : openMindSearch()}>
          <Search size={18} />
        </IconButton>
      </> : <>
        <ShapePicker open={picker === 'shapes'} active={isGraphShape(activeTool)} defaultCategory={board ? '基础图形' : '流程图'}
          onOpenChange={open => togglePicker('shapes', open)} onPick={choose} />
        {tools.map(value => value === 'note'
          ? <NotePicker key={value} open={picker === 'notes'} active={activeTool === 'note'} shortcut={canvasKeys.note} value={noteColor}
              onOpenChange={open => togglePicker('notes', open)} onPick={color => { setNoteColor(color); choose('note'); }} />
          : value === 'pen'
            ? <PenPicker key={value} open={picker === 'pen'} active={activeTool === 'pen'} shortcut={canvasKeys.pen} value={pen}
                onOpenChange={open => togglePicker('pen', open)} onChange={choosePen} />
            : toolButton(value))}
      </>}
      {board && <IconButton label={t('editor.insertImage')} onClick={() => void pickImage().then(image => {
        if (!image || !canvas.current) return;
        const rect = canvas.current.getBoundingClientRect();
        place('image', flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }), { image });
      })}><ImagePlus size={18} /></IconButton>}
    </div>
    <div className="canvas-dock canvas-history" role="group" aria-label={t('graph.editHistory')}>
      <IconButton label={t('common.undo')} shortcut={modifier + ' Z'} disabled={!canUndo} onClick={() => stepHistory(false)}><Undo2 size={17} /></IconButton>
      <IconButton label={t('common.redo')} shortcut={modifier + ' ⇧ Z'} disabled={!canRedo} onClick={() => stepHistory(true)}><Redo2 size={17} /></IconButton>
      {selection > 0 && (mind || selection > 1) && <><span className="canvas-separator" />
        <IconButton label={t('shortcuts.deleteSelection')} shortcut="Delete" onClick={deleteSelected}><Trash2 size={16} /></IconButton></>}
    </div>
    <CanvasZoom fit={fit} zoomIn={zoomIn} zoomOut={zoomOut} reset={resetZoom} kind={initial.kind}
      help={shortcutsOpen} onHelp={setShortcutsOpen} selection={selection}
      minimap={minimap} onMinimap={toggleMinimap} busy={exporting}
      onExport={(mode, scope) => void exportImage(mode, scope)}
      onExportMarkdown={mind ? mode => void exportMarkdown(mode) : undefined} />
    {quickLink && <QuickShapes at={quickLink.screen} onPick={shape => closeQuick(false, shape)} onClose={closeQuick} />}
    {feedbackPresence.mounted && <div className="canvas-feedback" data-state={feedbackPresence.state} role="status">
      {uploads > 0 ? t('graph.insertingImages') : exporting ? t('graph.exportingImage') : feedback || feedbackText}
    </div>}
  </div>;

  const item = (label: string, icon: React.ReactNode, action: () => void, shortcut?: string, danger = false) =>
    <ContextMenu.Item className={'menu-item' + (danger ? ' danger' : '')} onSelect={action}>
      {icon}<span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}
    </ContextMenu.Item>;
  const contextStored = shapeSelected ?? (contextEdge ? graph.current.edges.find(edge => graphEdgeId(edge) === contextEdge) : undefined);
  const contextLocked = !!contextStored && isLocked(contextStored);
  // Lock and group belong to shapes and connectors on boards and flowcharts; topics follow their tree.
  const groupItems = !mind && !topicSelected && contextStored && <>
    <ContextMenu.Separator className="menu-separator" />
    {item(contextLocked ? t('graph.unlock') : t('graph.lock'), contextLocked ? <LockOpen size={15} /> : <Lock size={15} />, lockSelected, canvasKeys.lock)}
    {!!groupOf(contextStored) && item(t('graph.ungroup'), <Ungroup size={15} />, ungroupSelected, canvasKeys.ungroup)}
    {selection > 1 && item(t('graph.groupLabel'), <Group size={15} />, groupSelected, canvasKeys.group)}
    <ContextMenu.Separator className="menu-separator" />
  </>;
  return <CanvasState.Provider value={canvasFacts}><ContextMenu.Root onOpenChange={setContextOpen}>
    <ContextMenu.Trigger asChild>{canvasContent}</ContextMenu.Trigger>
    <ContextMenu.Content className="menu canvas-context" aria-label={t('graph.boardMenu')} collisionPadding={12}>
      {(shapeSelected || contextEdge) && <>
        {item(t('common.cut'), <Scissors size={15} />, () => void copySelection(true), modifier + ' X')}
        {item(t('code.copy'), <Copy size={15} />, () => void copySelection(), modifier + ' C')}
        {shapeSelected && item(t('note.duplicate'), <CopyPlus size={15} />, () => duplicateSelection(new Set([shapeSelected.id]), new Set()), modifier + ' D')}
        <ContextMenu.Separator className="menu-separator" />
        {item(t('graph.downloadAsImage'), <Download size={15} />, () => void exportImage('download', 'selection'))}
        {item(t('graph.copyImageClipboard'), <Copy size={15} />, () => void exportImage('copy', 'selection'))}
        <ContextMenu.Separator className="menu-separator" />
      </>}
      {item(t('graph.pasteHere'), <Clipboard size={15} />, () => void pasteFromMenu(context?.point), modifier + ' V')}
      <ContextMenu.Separator className="menu-separator" />
      {topicSelected ? <>
        {item(t('graph.addChildTopic'), <GitBranchPlus size={15} />, () => addTopic(topicSelected.id, 'child'), topicKeys.child)}
        {item(t('graph.addSiblingTopic'), <BetweenHorizontalEnd size={15} />, () => addTopic(topicSelected.id, 'sibling'), topicKeys.sibling)}
        {item(t('shortcuts.insertParentTopic'), <IndentDecrease size={15} />, () => addTopic(topicSelected.id, 'parent'), topicKeys.parent)}
        {item(t('graph.linkAnotherTopic'), <Link2 size={15} />, () => startRelating(topicSelected.id))}
        {item(topicSelected.topic?.boundary ? t('graph.removeBoundary') : t('graph.addBoundary'), <CopyPlus size={15} />,
          () => patchTopic(topicSelected.id, { boundary: topicSelected.topic?.boundary ? undefined : { label: '重点区域' } }))}
        {topicHasChildren && item(topicSelected.topic?.summary ? t('graph.removeSummary') : t('graph.addSummary'), <FileText size={15} />,
          () => patchTopic(topicSelected.id, { summary: topicSelected.topic?.summary ? undefined : '阶段小结' }))}
        {topicHasChildren && item(topicSelected.topic?.collapsed ? t('graph.expandChildTopicsLabel') : t('graph.collapseChildTopics'),
          topicSelected.topic?.collapsed ? <UnfoldHorizontal size={15} /> : <FoldHorizontal size={15} />,
          () => toggleTopic(topicSelected.id), topicKeys.fold)}
        <ContextMenu.Separator className="menu-separator" />
        {item(t('graph.editTopic'), <Type size={15} />, () => startText(topicSelected), 'F2')}
        {item(t('graph.deleteTopic'), <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : shapeSelected ? <>
        {!contextLocked && item(t('graph.bringFront'), <ArrowUpToLine size={15} />, () => stackNode(shapeSelected.id, true))}
        {!contextLocked && item(t('graph.sendBack'), <ArrowDownToLine size={15} />, () => stackNode(shapeSelected.id, false))}
        {groupItems}
        {!contextLocked && item(t('graph.deleteShape'), <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : contextEdge ? <>
        {!contextLocked && item(t('graph.editConnectorText'), <Type size={15} />, () => startEdgeText(contextEdge))}
        {groupItems}
        {!contextLocked && item(t('graph.deleteConnector'), <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : <>
        {(mind || board) && item(mind ? t('graph.addCentralTopic') : t('shortcuts.insertMindMap'), <Network size={15} />,
          () => addTopic(undefined, 'child', context?.point), board ? canvasKeys.mindmap : undefined)}
        {mind && <>
          {item(t('shortcuts.searchTopics'), <Search size={15} />, openMindSearch, modifier + ' F')}
          {item(t('graph.expandAllTopics'), <UnfoldHorizontal size={15} />, () => applyFoldDepth(null))}
          {item(t('graph.collapseLevel1'), <FoldHorizontal size={15} />, () => applyFoldDepth(1))}
        </>}
        {item(grid ? t('graph.hideGrid') : t('graph.showGrid'), <Grid2X2 size={15} />, toggleGrid, '⇧ G')}
        {item(minimap ? t('graph.hideMinimap') : t('graph.showMinimap'), <MapIcon size={15} />, toggleMinimap, canvasKeys.minimap)}
        {!mind && <ContextMenu.CheckboxItem className="menu-item canvas-menu-check" checked={quickCreate} onSelect={toggleQuick}>
          <Zap size={15} /><span>{t('graph.createItemByDraggingOutConnector')}</span>
          <ContextMenu.ItemIndicator className="canvas-menu-indicator"><Check size={14} /></ContextMenu.ItemIndicator><kbd>⇧ Q</kbd>
        </ContextMenu.CheckboxItem>}
        <ContextMenu.Separator className="menu-separator" />
        {item(t('graph.zoomIn'), <ZoomIn size={15} />, zoomIn, modifier + ' +')}
        {item(t('graph.zoomOut'), <ZoomOut size={15} />, zoomOut, modifier + ' −')}
        {item(t('shortcuts.reset100'), <span className="canvas-menu-glyph" aria-hidden="true">1:1</span>, resetZoom, modifier + ' 0')}
        {item(t('shortcuts.fitCanvas'), <Maximize size={15} />, fit, canvasKeys.fit)}
        <ContextMenu.Separator className="menu-separator" />
        {item(t('graph.downloadAsImage'), <Download size={15} />, () => void exportImage('download', 'all'))}
        {item(t('graph.copyImageClipboard'), <Copy size={15} />, () => void exportImage('copy', 'all'))}
      </>}
    </ContextMenu.Content>
  </ContextMenu.Root></CanvasState.Provider>;
}

export const GraphEditor = memo(function GraphEditor(props: GraphProps) {
  return <ReactFlowProvider><GraphScene {...props} /></ReactFlowProvider>;
});
