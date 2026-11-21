import { memo, useCallback, useEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Background, BackgroundVariant, ConnectionLineType, ConnectionMode, ReactFlow, ReactFlowProvider, SelectionMode,
  getViewportForBounds, useReactFlow, useStore, type Connection, type FinalConnectionState, type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import * as ContextMenu from '@radix-ui/react-context-menu';
import {
  ArrowDownToLine, ArrowLeft, ArrowUpToLine, Check, Clipboard, Copy, Frame, GitFork, Grid2X2, Hand, ImagePlus, Minus, MousePointer2,
  Pencil, Plus, Redo2, Scissors, StickyNote, Trash2, Type, Undo2, Waypoints, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { BlockImages } from './block-workspace';
import { desktop, mac, modifier } from './desktop';
import { direction, edgeGeometry, graphBounds, nodeCenter, nodePort, opposite, resolveEnd } from './graph-geometry';
import { edgeTypes, freeHandle, modelHandles, nodeTypes, resizeNode, type CanvasEdge, type CanvasNode } from './graph-objects';
import { NotePicker, QuickShapes } from './graph-tools';
import { CanvasShortcuts, canvasKeys, shapeKeys, topicKeys } from './graph-shortcuts';
import { ShapeArt, ShapePicker } from './graph-shape-picker';
import { isGraphShape, type GraphShape } from './graph-shapes';
import {
  branch, isBranch, isTopic, layoutGraph, newTopic, topicFamily, topicInsert, topicLayout, topicMove, topicTree,
  type LayoutNode, type TopicAction,
} from './mind-map';
import {
  blockSource, graphEdgeId, nodeShapeName, nodeSize, ports, readBlockSource, stickyNoteColor, stickyNoteSize,
  type GraphBlock, type GraphEdge, type GraphNode, type Point, type Port, type Size,
} from './note-blocks';
import { IconButton } from './ui';

type ShapeTool = GraphShape | 'note' | 'text' | 'mindmap';
type GraphProps = BlockImages & { initial: GraphBlock; onChange(block: GraphBlock): void; onExit(): void };

const canvasTools = {
  select: { icon: MousePointer2, shortcut: canvasKeys.select, name: '选择' },
  hand: { icon: Hand, shortcut: canvasKeys.hand, name: '平移画布' },
  connect: { icon: Waypoints, shortcut: canvasKeys.connect, name: '连线' },
  line: { icon: Minus, shortcut: canvasKeys.line, name: '直线' },
  pen: { icon: Pencil, shortcut: canvasKeys.pen, name: '画笔' },
  note: { icon: StickyNote, shortcut: canvasKeys.note, name: '便签' },
  text: { icon: Type, shortcut: canvasKeys.text, name: '文字' },
  mindmap: { icon: GitFork, shortcut: canvasKeys.mindmap, name: '思维导图' },
};
type Tool = keyof typeof canvasTools | GraphShape;
const boardTools = ['note', 'text', 'pen', 'connect', 'mindmap'] as const;
const flowTools = ['connect'] as const;
const isShapeTool = (tool: Tool): tool is ShapeTool => isGraphShape(tool) || tool === 'note' || tool === 'text' || tool === 'mindmap';
const isLineTool = (tool: Tool) => tool === 'line' || tool === 'connect';

const zoomLevel = (state: { transform: [number, number, number] }) => Math.round(state.transform[2] * 100);
const viewportDuration = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 150;

function CanvasZoom({ fit, kind, help, onHelp }: {
  fit(): void; kind: GraphBlock['kind']; help: boolean; onHelp(value: boolean): void;
}) {
  const zoom = useStore(zoomLevel);
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  return <div className="canvas-dock canvas-zoom" role="group" aria-label="视图">
    <IconButton label="画布全览" shortcut={canvasKeys.fit} onClick={fit}><Frame size={17} /></IconButton>
    <span className="canvas-separator" />
    <IconButton label="缩小" shortcut="−" disabled={zoom <= 15} onClick={() => void flow.zoomOut({ duration: viewportDuration() })}><Minus size={16} /></IconButton>
    <button type="button" className="canvas-zoom-value" aria-label={'缩放 ' + zoom + '%，恢复 100%'}
      onClick={() => void flow.zoomTo(1, { duration: viewportDuration() })}>{zoom}%</button>
    <IconButton label="放大" shortcut="+" disabled={zoom >= 250} onClick={() => void flow.zoomIn({ duration: viewportDuration() })}><Plus size={16} /></IconButton>
    <span className="canvas-separator" />
    <CanvasShortcuts kind={kind} open={help} onOpenChange={onHelp} />
  </div>;
}

function InkLayer({ add }: { add(node: GraphNode): void }) {
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
  const livePath = useRef<SVGPathElement>(null);
  const stroke = useRef<{ id: number; rect: DOMRect; points: Point[]; origin: Point; zoom: number } | null>(null);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function path(points: Point[], left = 0, top = 0, scale = 1) {
    const at = (x: number, y: number) =>
      Math.round((x - left) * scale * 10) / 10 + ' ' + Math.round((y - top) * scale * 10) / 10;
    let drawing = 'M' + at(points[0].x, points[0].y);
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      drawing += ' Q' + at(a.x, a.y) + ' ' + at((a.x + b.x) / 2, (a.y + b.y) / 2);
    }
    const last = points.at(-1)!;
    return drawing + ' L' + at(last.x, last.y);
  }

  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const drawing = stroke.current;
    if (!drawing || event.pointerId !== drawing.id) return;
    const sample = event.nativeEvent.getCoalescedEvents?.();
    for (const point of sample?.length ? sample : [event.nativeEvent]) {
      const next = { x: point.clientX - drawing.rect.left, y: point.clientY - drawing.rect.top };
      const previous = drawing.points.at(-1)!;
      if (drawing.points.length < 1600 && Math.hypot(next.x - previous.x, next.y - previous.y) >= 1.6) drawing.points.push(next);
    }
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      livePath.current?.setAttribute('d', path(drawing.points));
    });
  }

  function finish(event: ReactPointerEvent<SVGSVGElement>, cancelled: boolean) {
    const drawing = stroke.current;
    if (!drawing || event.pointerId !== drawing.id) return;
    if (!cancelled) move(event);
    stroke.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    livePath.current?.removeAttribute('d');
    if (cancelled) return;
    const points = drawing.points;
    if (points.length === 1) points.push({ x: points[0].x + 0.5, y: points[0].y });
    const left = Math.min(...points.map(point => point.x)) - drawing.zoom * 4;
    const top = Math.min(...points.map(point => point.y)) - drawing.zoom * 4;
    const width = (Math.max(...points.map(point => point.x)) - left) / drawing.zoom + 4;
    const height = (Math.max(...points.map(point => point.y)) - top) / drawing.zoom + 4;
    add({
      id: crypto.randomUUID(), shape: 'ink', label: '笔迹',
      x: drawing.origin.x + left / drawing.zoom, y: drawing.origin.y + top / drawing.zoom,
      ink: { width, height, path: path(points, left, top, 1 / drawing.zoom) },
    });
  }

  return <svg className="canvas-ink-layer" aria-label="画笔区域"
    onPointerDown={event => {
      if (event.button !== 0 || stroke.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      stroke.current = {
        id: event.pointerId, rect, points: [{ x: event.clientX - rect.left, y: event.clientY - rect.top }],
        origin: flow.screenToFlowPosition({ x: rect.left, y: rect.top }), zoom: flow.getZoom(),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={move} onPointerUp={event => finish(event, false)}
    onPointerCancel={event => finish(event, true)} onLostPointerCapture={event => finish(event, true)}>
    <path ref={livePath} />
  </svg>;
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

type Edit = { kind: 'node' | 'edge'; id: string; label: string };
type QuickLink = { edge: GraphEdge; point: Point; screen: Point };
type ContextTarget = { point: Point; node?: string; edge?: string };
type TopicDrag = {
  id: string; origin: Point; root: boolean; family: Set<string>; descendants: Map<string, Point>;
};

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

function GraphScene({ initial, onChange, onExit, loadImage, pickImage }: GraphProps) {
  const mind = initial.kind === 'mind';
  const board = initial.kind === 'board';
  const tools = mind ? [] : board ? boardTools : flowTools;
  const flow = useReactFlow<CanvasNode, CanvasEdge>();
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
  const [picker, setPicker] = useState<'shapes' | 'notes' | null>(null);
  const [noteColor, setNoteColor] = useState(stickyNoteColor);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [space, setSpace] = useState(false);
  const spaceHeld = useRef(false);
  const topicDrag = useRef<TopicDrag | null>(null);
  const dropHighlight = useRef<HTMLElement | null>(null);
  const [adjusting, setAdjusting] = useState(false);
  const [context, setContext] = useState<ContextTarget | null>(null);
  const [grid, setGrid] = useState(() => localStorage.getItem('nolora.canvas.grid') === 'on');
  const [quickCreate, setQuickCreate] = useState(() => localStorage.getItem('nolora.canvas.quick') !== 'off');
  const [feedback, setFeedback] = useState('');
  const cullNodes = useStore(state => state.nodes.length > 100);
  const noteAppearance = { size: stickyNoteSize, style: { fill: noteColor } };

  function labelActions(kind: Edit['kind'], id: string) {
    if (editing.current?.kind !== kind || editing.current.id !== id) return undefined;
    return {
      change(label: string) { changeLabel(kind, id, label); },
      finish(label: string | null) { finishLabel(kind, id, label); },
    };
  }

  function nodeView(node: LayoutNode, selected = false): CanvasNode {
    const size = nodeSize(node);
    const label = labelActions('node', node.id);
    return { id: node.id, type: 'diagram', position: { x: node.x, y: node.y }, style: size, selected,
      width: size.width, height: size.height, initialWidth: size.width, initialHeight: size.height, handles: modelHandles(node),
      ariaLabel: node.label || (node.topicView ? '新主题' : nodeShapeName(node.shape)),
      data: {
        node, loadImage, label: node.topicView && label ? { ...label, insert: action => addTopic(node.id, action) } : label,
        editable: !mind, controls: !mind && !node.topicView,
        ...(node.topicView ? { topic: {
          insert: (action: TopicAction) => addTopic(node.id, action),
          fold: () => toggleTopic(node.id),
          layout: () => switchTopicLayout(node.id),
        } } : {}),
        change: change => changeNode(node.id, change),
        edit: () => startText(node),
        duplicate: () => duplicateNodes([node.id]),
        stack: front => stackNode(node.id, front),
        remove: () => removeElements(new Set([node.id]), new Set()),
        adjust: (event, corner) => adjustNode(event, node, corner),
      } };
  }

  function anchorView(point: Point, id: string): CanvasNode {
    const anchor: GraphNode = { ...point, id, shape: 'text', label: '' };
    return { ...nodeView(anchor), type: 'edge-anchor', position: { x: point.x - .5, y: point.y - .5 },
      className: 'diagram-anchor-node', width: 1, height: 1, initialWidth: 1, initialHeight: 1,
      handles: [freeHandle], style: { width: 1, height: 1, pointerEvents: 'none' }, selectable: false, focusable: false, draggable: false };
  }

  function edgeView(edge: GraphEdge, selected: boolean, draft = false): CanvasEdge {
    const id = graphEdgeId(edge);
    const structural = edge.branch === true;
    return {
      id, type: 'connector', selected: !structural && selected, className: structural ? 'diagram-mind-link' : undefined,
      source: typeof edge.source === 'string' ? edge.source : edgeAnchor(id, 'source'),
      target: typeof edge.target === 'string' ? edge.target : edgeAnchor(id, 'target'),
      sourceHandle: typeof edge.source === 'string' ? edge.sourcePort ?? 'right' : 'anchor',
      targetHandle: typeof edge.target === 'string' ? edge.targetPort ?? 'left' : 'anchor',
      reconnectable: !mind && !draft && !structural, selectable: !draft && !structural, focusable: !draft && !structural,
      ariaLabel: edge.label || '连线',
      data: {
        edge, kind: initial.kind, controls: !mind && !structural, draft, label: labelActions('edge', id),
        change: change => changeEdge(id, change),
        edit: () => startEdgeText(id),
        remove: () => removeElements(new Set(), new Set([id])),
        bend: (event, at) => adjustBend(event, edge, at),
      },
    };
  }

  function scene(next: GraphBlock, nodes: Set<string>, edges: Set<string>, draft?: GraphEdge,
    previousNodes = new Map<string, CanvasNode>(), previousEdges = new Map<string, CanvasEdge>()) {
    const projected = layoutGraph(next);
    const items = projected.nodes.map(node => {
      const previous = previousNodes.get(node.id);
      const selected = nodes.has(node.id);
      const label = editing.current?.kind === 'node' && editing.current.id === node.id;
      if (previous?.data.node === node && !!previous.data.label === label) {
        return !!previous.selected === selected ? previous : { ...previous, selected };
      }
      return nodeView(node, selected);
    });
    const links = draft ? [...projected.edges, draft] : projected.edges;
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
      if (previous?.data?.edge === edge && !!previous.data.label === label && previous.data.draft === (edge === draft)) {
        return !!previous.selected === selected ? previous : { ...previous, selected };
      }
      return edgeView(edge, selected, edge === draft);
    }) };
  }

  const [initialScene] = useState(() => scene(initial, new Set(mind ? topicTree(initial).roots.slice(0, 1) : []), new Set()));

  function selectionIds() {
    return {
      nodes: new Set(flow.getNodes().filter(node => node.selected).map(node => node.id)),
      edges: new Set(flow.getEdges().filter(edge => edge.selected).map(edge => edge.id)),
    };
  }

  function replaceScene(next: GraphBlock, selected?: { node?: string; edge?: string }, draft?: GraphEdge) {
    const before = selected ? { nodes: new Set(selected.node ? [selected.node] : []), edges: new Set(selected.edge ? [selected.edge] : []) } : selectionIds();
    const current = scene(next, before.nodes, before.edges, draft,
      new Map(flow.getNodes().map(node => [node.id, node])), new Map(flow.getEdges().map(edge => [edge.id, edge])));
    flow.setNodes(current.nodes);
    flow.setEdges(current.edges);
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
  }

  function commit(next: GraphBlock, redraw = true, selected?: { node?: string; edge?: string }) {
    remember(next);
    if (redraw) replaceScene(next, selected);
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
    replaceScene(next);
    onChange(next);
  }

  function changeLabel(kind: Edit['kind'], id: string, label: string) {
    const edit = editing.current;
    if (edit?.kind !== kind || edit.id !== id || edit.label === label) return;
    edit.label = label;
    publishGraph(graph.current);
  }

  function finishLabel(kind: Edit['kind'], id: string, label: string | null) {
    const edit = editing.current;
    if (edit?.kind !== kind || edit.id !== id) return;
    editing.current = null;
    const current = graph.current;
    const original = kind === 'node' ? current.nodes.find(node => node.id === id)?.label
      : current.edges.find(edge => graphEdgeId(edge) === id)?.label ?? '';
    const selected = kind === 'node' ? { node: id } : { edge: id };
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
    cancelPlacement();
    setPicker(null);
    source.current = null;
    if (isLineTool(tool)) flow.setNodes(nodes => nodes.map(node => ({ ...node, selected: false })));
    setTool(next);
  }

  function togglePicker(kind: NonNullable<typeof picker>, open: boolean) {
    if (open) {
      choose('select');
      setPicker(kind);
    } else {
      setPicker(current => current === kind ? null : current);
    }
  }

  function startText(node: GraphNode) {
    if (node.shape !== 'image' && node.shape !== 'ink') startLabel({ kind: 'node', id: node.id, label: node.label });
  }

  function startEdgeText(id: string) {
    const edge = graph.current.edges.find(edge => graphEdgeId(edge) === id);
    if (edge) startLabel({ kind: 'edge', id, label: edge.label ?? '' });
  }

  function startLabel(next: Edit) {
    const active = editing.current;
    if (active?.kind === next.kind && active.id === next.id) return;
    if (active) finishLabel(active.kind, active.id, active.label);
    editing.current = next;
    replaceScene(graph.current, next.kind === 'node' ? { node: next.id } : { edge: next.id });
  }

  function place(shape: ShapeTool | 'image', position: Point, options?: { image?: string; size?: Size }) {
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
    choose('select');
    if (shape === 'text' || shape === 'note') editing.current = { kind: 'node', id: node.id, label: node.label };
    commit({ ...current, nodes: [...current.nodes, node] }, true, { node: node.id });
  }

  function isCanvasTarget(target: EventTarget) {
    return target instanceof Element && !!target.closest('.react-flow');
  }

  function movePlacement(event: ReactPointerEvent<HTMLDivElement>) {
    if (spaceHeld.current) return;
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

  function startPlacement(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const focused = document.activeElement;
    if ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)
      && canvas.current?.contains(focused) && focused !== event.target) focused.blur();
    if (spaceHeld.current || !event.isPrimary || !isCanvasTarget(event.target)) return;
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
    commit(result.next, true, { node: result.id });
    keepTopicInView(result.id, result.next);
  }

  function toggleTopic(id: string) {
    const current = graph.current, tree = topicTree(current);
    const node = tree.topics.get(id);
    if (!node || !tree.children.get(id)?.length) return;
    commit({ ...current, nodes: current.nodes.map(entry => entry.id === id
      ? { ...entry, topic: { ...entry.topic, collapsed: !entry.topic?.collapsed } } : entry) }, true, { node: id });
  }

  function switchTopicLayout(id: string) {
    const current = graph.current;
    const node = current.nodes.find(entry => entry.id === id);
    if (!node || topicTree(current).incoming.has(id)) return;
    changeNode(id, { topic: { ...node.topic, layout: topicLayout(node) === 'right' ? 'both' : 'right' } });
  }

  function removeElements(removed: Set<string>, edges: Set<string>) {
    const current = graph.current;
    if (!removed.size && !edges.size) return;
    const requested = [...removed];
    const tree = topicTree(current);
    for (const id of requested) if (tree.topics.has(id)) {
      for (const descendant of topicFamily(tree.children, id)) removed.add(descendant);
    }
    const parent = requested.length === 1 ? tree.incoming.get(requested[0])?.source : undefined;
    source.current = null;
    commit({ ...current, nodes: current.nodes.filter(node => !removed.has(node.id)),
      edges: current.edges.filter(edge => !(typeof edge.source === 'string' && removed.has(edge.source))
        && !(typeof edge.target === 'string' && removed.has(edge.target)) && !edges.has(graphEdgeId(edge))) },
      true, parent && !removed.has(parent) ? { node: parent } : undefined);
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

  function stackNode(id: string, front: boolean) {
    const current = graph.current, index = current.nodes.findIndex(item => item.id === id);
    if (index < 0 || index === (front ? current.nodes.length - 1 : 0)) return;
    const nodes = current.nodes.slice();
    const [node] = nodes.splice(index, 1);
    if (front) nodes.push(node);
    else nodes.unshift(node);
    commit({ ...current, nodes });
  }

  function adjust<T>(event: ReactPointerEvent<HTMLButtonElement>, make: (at: Point, shift: boolean) => T,
    preview: (next: T) => void, finish: (next: T | null) => void) {
    if (event.button !== 0 || adjustment.current) return;
    event.preventDefault();
    event.stopPropagation();
    const control: HTMLButtonElement = event.currentTarget;
    const id = event.pointerId;
    const origin = { x: event.clientX, y: event.clientY };
    const abort = new AbortController();
    adjustment.current = abort;
    let frame = 0;
    setAdjusting(true);
    control.setPointerCapture(id);
    const value = (next: PointerEvent) => make({ x: next.clientX - origin.x, y: next.clientY - origin.y }, next.shiftKey);
    const ended = (next: T | null) => {
      abort.abort();
      adjustment.current = null;
      if (control.hasPointerCapture(id)) control.releasePointerCapture(id);
      setAdjusting(false);
      finish(next);
    };
    control.addEventListener('pointermove', next => {
      if (next.pointerId !== id) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => preview(value(next)));
    }, { signal: abort.signal });
    control.addEventListener('pointerup', next => {
      if (next.pointerId !== id) return;
      ended(Math.hypot(next.clientX - origin.x, next.clientY - origin.y) >= 2 ? value(next) : null);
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
    const node = graph.current.nodes.find(node => node.id === entry.id);
    if (!node) return;
    const zoom = flow.getZoom(), center = flow.flowToScreenPosition(nodeCenter(node));
    const start = { x: event.clientX, y: event.clientY };
    const angle = angleFrom(center, start);
    adjust(event, (delta, shift) => {
      if (corner !== 'rotate') return resizeNode(node, corner, { x: delta.x / zoom, y: delta.y / zoom }, shift);
      const next = (node.rotation ?? 0) + angleFrom(center, { x: start.x + delta.x, y: start.y + delta.y }) - angle;
      const snapped = shift ? Math.round(next / 15) * 15 : Math.round(next);
      return { ...node, rotation: (snapped % 360 + 360) % 360 };
    }, next => flow.updateNode(node.id, nodeView(next, true)), next => {
      if (next) changeNode(node.id, next);
      else flow.updateNode(node.id, nodeView(node, true));
    });
  }

  function adjustBend(event: ReactPointerEvent<HTMLButtonElement>, edge: GraphEdge, at: Point) {
    const zoom = flow.getZoom(), id = graphEdgeId(edge);
    adjust(event, delta => ({ x: at.x + delta.x / zoom, y: at.y + delta.y / zoom }),
      bend => flow.updateEdge(id, edgeView({ ...edge, bend }, true)),
      bend => {
        if (bend) changeEdge(id, { bend });
        else flow.updateEdge(id, edgeView(edge, true));
      });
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
    if (event.target.closest('input,textarea,.canvas-dock,.canvas-object-tools')) { event.stopPropagation(); return; }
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

  function insertFragment(fragment: GraphBlock, at?: Point, parent?: string) {
    if (!fragment.nodes.length && !fragment.edges.length) return;
    const current = graph.current;
    const fromTree = topicTree(fragment);
    const start = fromTree.topics.get(fromTree.roots[0]) ?? fragment.nodes[0]
      ?? (typeof fragment.edges[0]?.source === 'object' ? fragment.edges[0].source : { x: 0, y: 0 });
    const delta = at ? { x: at.x - start.x, y: at.y - start.y } : { x: 24, y: 24 };
    const ids = new Map(fragment.nodes.map(node => [node.id, crypto.randomUUID()]));
    const shift = (point: Point) => ({ x: point.x + delta.x, y: point.y + delta.y });
    const nodes = fragment.nodes.map(node => ({ ...node, ...shift(node), id: ids.get(node.id)!,
      topic: mind || fragment.kind === 'mind' || parent ? node.topic ?? {} : node.topic }));
    const baseEdges = mind || parent ? [...fromTree.incoming.values()] : fragment.edges;
    const edges = baseEdges.map(edge => ({ ...edge, id: crypto.randomUUID(), branch: isBranch(fragment, edge) || undefined,
      source: typeof edge.source === 'string' ? ids.get(edge.source)! : shift(edge.source),
      target: typeof edge.target === 'string' ? ids.get(edge.target)! : shift(edge.target),
      bend: edge.bend ? shift(edge.bend) : undefined }));
    const roots = parent ? fragment.nodes.filter(node => !fromTree.incoming.has(node.id)).map(node => ids.get(node.id)!) : [];
    const existing = parent ? current.nodes.map(node => node.id === parent && node.topic?.collapsed
      ? { ...node, topic: { ...node.topic, collapsed: false } } : node) : current.nodes;
    commit({ ...current, nodes: [...existing, ...nodes], edges: [...current.edges, ...edges, ...roots.map(id => branch(parent!, id))] },
      true, { node: nodes[0]?.id, edge: nodes.length ? undefined : edges[0]?.id });
  }

  function duplicateNodes(ids: string[]) {
    insertFragment(readSelection(new Set(ids), new Set()));
  }

  async function copySelection(cut = false) {
    const { nodes, edges } = selectionIds();
    const fragment = readSelection(nodes, edges);
    if (!fragment.nodes.length && !fragment.edges.length) return;
    try {
      await desktop.copyText(blockSource(fragment));
      if (cut && alive.current) removeElements(nodes, edges);
    } catch {
      if (alive.current) setFeedback('剪贴板写入失败');
    }
  }

  function pasteAt(text: string, at?: Point) {
    const topic = selectedTopic();
    const fragment = readBlockSource(text);
    if (fragment && fragment.kind !== 'data') {
      if ((mind || topic) && !fragment.nodes.length) return;
      insertFragment(fragment, at, topic?.id);
      return;
    }
    const label = text.trim().replace(/\s+/g, ' ').slice(0, 160);
    if (!label || !canvas.current) return;
    if (topic || mind) { addTopic(topic?.id, 'child', at, label); return; }
    const point = at ?? centerOfCanvas();
    const node: GraphNode = { ...point, id: crypto.randomUUID(), shape: 'text', label };
    const current = graph.current;
    commit({ ...current, nodes: [...current.nodes, node] }, true, { node: node.id });
  }

  async function pasteFromMenu(point?: Point) {
    try {
      const text = await desktop.pasteText();
      if (alive.current) pasteAt(text, point);
    } catch {
      if (alive.current) setFeedback('剪贴板读取失败');
    }
  }

  function pasteEvent(event: ReactClipboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable=true]')) return;
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    event.preventDefault();
    pasteAt(text);
  }

  function toggleGrid() {
    setGrid(value => {
      localStorage.setItem('nolora.canvas.grid', value ? 'off' : 'on');
      return !value;
    });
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
    const descendants = new Map(flow.getNodes().filter(entry => entry.id !== node.id && family.has(entry.id))
      .map(entry => [entry.id, entry.position]));
    topicDrag.current = { id: node.id, root: !tree.incoming.has(node.id), origin: node.position, family, descendants };
  }

  function branchDrop(event: MouseEvent | TouchEvent, moving: TopicDrag) {
    const screen = eventPoint(event);
    if (!screen) return;
    const point = flow.screenToFlowPosition(screen);
    for (const candidate of flow.getNodes()) {
      if (!candidate.data.node.topicView || moving.family.has(candidate.id)) continue;
      const { x, y } = candidate.position, size = nodeSize(candidate.data.node);
      if (point.x < x || point.x > x + size.width || point.y < y || point.y > y + size.height) continue;
      const fraction = (point.y - y) / size.height;
      const mode = candidate.data.node.topicView.depth && fraction < .25 ? 'before'
        : candidate.data.node.topicView.depth && fraction > .75 ? 'after' : 'child';
      return { id: candidate.id, mode } as const;
    }
  }

  function showBranchDrop(target?: ReturnType<typeof branchDrop>) {
    const next = target && canvas.current?.querySelector<HTMLElement>('.react-flow__node[data-id="' + CSS.escape(target.id) + '"]');
    if (dropHighlight.current && dropHighlight.current !== next) delete dropHighlight.current.dataset.topicDrop;
    if (next && target) next.dataset.topicDrop = target.mode;
    dropHighlight.current = next ?? null;
  }

  function previewTopicDrag(event: MouseEvent | TouchEvent, node: CanvasNode) {
    const moving = topicDrag.current;
    if (!moving || moving.id !== node.id) return;
    const dx = node.position.x - moving.origin.x, dy = node.position.y - moving.origin.y;
    if (moving.descendants.size) flow.setNodes(nodes => nodes.map(entry => {
      const start = moving.descendants.get(entry.id);
      return start ? { ...entry, position: { x: start.x + dx, y: start.y + dy } } : entry;
    }));
    if (!moving.root) showBranchDrop(branchDrop(event, moving));
  }

  function finishTopicDrag(event: MouseEvent | TouchEvent, node: CanvasNode) {
    const moving = topicDrag.current;
    topicDrag.current = null;
    showBranchDrop();
    if (!moving || moving.id !== node.id || moving.root) return;
    const target = branchDrop(event, moving);
    const next = target && topicMove(graph.current, node.id, target.id, target.mode);
    if (next) commit(next, true, { node: node.id });
    else replaceScene(graph.current);
  }

  function recordMoves(changes: NodeChange<CanvasNode>[]) {
    const moved = new Map<string, Point>();
    for (const change of changes) {
      if (change.type === 'position' && change.position && !change.dragging) moved.set(change.id, change.position);
    }
    if (!moved.size) return;
    const current = graph.current;
    const tree = topicTree(current);
    let changed = false;
    let layoutChanged = false;
    const nodes = current.nodes.map(node => {
      const position = moved.get(node.id);
      if (!position || tree.incoming.has(node.id) || (node.x === position.x && node.y === position.y)) return node;
      changed = true;
      layoutChanged ||= tree.topics.has(node.id);
      return { ...node, ...position };
    });
    if (changed) commit({ ...current, nodes }, layoutChanged);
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
    const next = bounds ? getViewportForBounds(bounds, surface.clientWidth, surface.clientHeight, .15, 1.1, .25)
      : { x: 0, y: 0, zoom: 1 };
    void flow.setViewport(next, { duration });
  }
  const fit = () => fitGraph(viewportDuration());

  const zoomIn = () => void flow.zoomIn({ duration: viewportDuration() });
  const zoomOut = () => void flow.zoomOut({ duration: viewportDuration() });
  const resetZoom = () => void flow.zoomTo(1, { duration: viewportDuration() });

  function navigateTopic(node: LayoutNode, key: string) {
    const current = graph.current, tree = topicTree(current);
    const parent = tree.incoming.get(node.id)?.source;
    const view = node.topicView!;
    const visible = new Map(flow.getNodes().map(entry => [entry.id, entry.data.node]));
    let target: string | undefined;
    if (key === 'arrowleft' || key === 'arrowright') {
      const side = key === 'arrowleft' ? 'left' : 'right';
      target = parent && view.side !== side ? parent
        : tree.children.get(node.id)?.find(id => visible.get(id)?.topicView?.side === side);
    } else if (parent) {
      const siblings = (tree.children.get(parent) ?? []).filter(id => visible.get(id)?.topicView?.side === view.side);
      const index = siblings.indexOf(node.id);
      target = siblings[index + (key === 'arrowup' ? -1 : 1)];
    }
    if (target) {
      selectOnly({ node: target });
      keepTopicInView(target, current);
    }
  }

  function nudge(key: string, shift: boolean, repeat: boolean) {
    const current = graph.current, selected = selectionIds().nodes, tree = topicTree(current);
    const step = shift ? 10 : 1;
    const x = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
    const y = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
    let changed = false;
    const nodes = current.nodes.map(node => {
      if (!selected.has(node.id) || tree.incoming.has(node.id)) return node;
      changed = true;
      return { ...node, x: node.x + x, y: node.y + y };
    });
    if (!changed) return;
    const next = { ...current, nodes };
    if (!repeat) commit(next);
    else {
      graph.current = next;
      replaceScene(next);
      publishGraph(next);
    }
  }

  const keyboard = useRef<(event: KeyboardEvent) => void>(() => {});
  keyboard.current = event => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229
      || target?.closest('input,textarea,select,[contenteditable=true]')) return;
    const key = event.key.toLowerCase();
    const mod = event.metaKey || event.ctrlKey;
    const run = (action: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    const helpKey = key === '?' || (event.shiftKey && (key === '/' || event.code === 'Slash'));
    if (helpKey && !mod && !event.altKey && !quick.current && !contextOpen) {
      run(() => { setPicker(null); setShortcutsOpen(value => !value); });
      return;
    }
    if (key === 'escape' && shortcutsOpen) { run(() => setShortcutsOpen(false)); return; }
    if (key === 'escape' && picker) { run(() => setPicker(null)); return; }
    if (key === 'escape' && quick.current) { run(() => closeQuick(false)); return; }
    if (adjustment.current || adjusting || quick.current || contextOpen || shortcutsOpen || picker
      || target?.closest('[role="menu"],.canvas-style-panel,.canvas-shape-picker')
      || document.querySelector('.canvas-style-panel[data-state="open"],.canvas-shape-picker[data-state="open"],.menu[data-state="open"]')) return;
    const selected = selectionIds();
    const hasSelection = selected.nodes.size > 0 || selected.edges.size > 0;
    const topic = selectedTopic();
    if (key === 'escape') {
      run(() => {
        if (gesture.current || tool !== 'select') choose('select');
        else if (hasSelection) selectOnly({});
        else onExit();
      });
      return;
    }
    if (topic && ((mod && (key === '.' || key === '/')) || (!mac && event.altKey && key === '.'))) {
      run(() => toggleTopic(topic.id));
      return;
    }
    if (event.altKey) return;
    if (key === '=' || key === '+') { run(zoomIn); return; }
    if (key === '-') { run(zoomOut); return; }
    if (mod) {
      if (key === 'a') run(selectAll);
      else if (key === '0') run(resetZoom);
      else if ((key === 'c' || key === 'x') && hasSelection) run(() => void copySelection(key === 'x'));
      else if (key === 'v') run(() => void pasteFromMenu());
      else if (key === 'd' && hasSelection) run(() => insertFragment(readSelection(selected.nodes, selected.edges)));
      else if (key === 'z' || key === 'y') run(() => stepHistory(key === 'y' || event.shiftKey));
      return;
    }
    if (event.code === 'Space' && !target?.matches('button:focus-visible') && !gesture.current) {
      run(() => {
        if (spaceHeld.current) return;
        spaceHeld.current = true;
        hidePlacement();
        setSpace(true);
      });
      return;
    }
    if (event.shiftKey) {
      if (key === 'g') { run(toggleGrid); return; }
      if (key === 'q' && !mind) { run(toggleQuick); return; }
      if (key === 'm' && board) { run(() => choose('mindmap')); return; }
      if (event.code === 'Digit1' || key === '!') { run(fit); return; }
      if (event.code === 'Digit2' || key === '@') { run(() => fitGraph(viewportDuration(), true)); return; }
    }
    if (key === 'm' && !mind && !event.repeat) { run(() => togglePicker('shapes', true)); return; }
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
    if (key === '0') { run(fit); return; }
    const toolKey = (['select', 'hand', ...tools, ...(!mind ? ['line'] as const : [])] as const)
      .find(candidate => canvasTools[candidate].shortcut.toLowerCase() === key);
    const shape = !mind && (key === 'r' || key === 's' || key === 'o' || key === 'd') ? shapeKeys[key][0] : undefined;
    const next = toolKey ?? shape ?? (!mind && key === 'c' ? 'connect' : undefined);
    if (next && !event.shiftKey) run(() => choose(next));
  };
  useEffect(() => {
    alive.current = true;
    const listener = (event: KeyboardEvent) => keyboard.current(event);
    const releaseSpace = () => {
      if (!spaceHeld.current) return;
      spaceHeld.current = false;
      setSpace(false);
    };
    const releaseKey = (event: KeyboardEvent) => { if (event.code === 'Space') releaseSpace(); };
    window.addEventListener('keydown', listener, true);
    window.addEventListener('keyup', releaseKey, true);
    window.addEventListener('blur', releaseSpace);
    return () => {
      alive.current = false;
      adjustment.current?.abort();
      window.removeEventListener('keydown', listener, true);
      window.removeEventListener('keyup', releaseKey, true);
      window.removeEventListener('blur', releaseSpace);
      cancelAnimationFrame(previewFrame.current);
    };
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2900);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const changedSelection = useCallback(({ nodes, edges }: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
    setSelection(nodes.length + edges.length);
  }, []);

  function toolButton(value: keyof typeof canvasTools) {
    const { icon: Icon, shortcut, name } = canvasTools[value];
    return <IconButton key={value} label={name} shortcut={shortcut} aria-pressed={tool === value || (value === 'connect' && tool === 'line')}
      onMouseDown={event => event.preventDefault()} onClick={() => choose(value)}>
      <Icon size={18} />
    </IconButton>;
  }

  const shapeSelected = graph.current.nodes.find(node => node.id === context?.node);
  const topicSelected = shapeSelected && isTopic(graph.current, shapeSelected) ? shapeSelected : undefined;
  const topicHasChildren = topicSelected && !!topicTree(graph.current).children.get(topicSelected.id)?.length;
  const contextEdge = context?.edge;
  const canvasContent = <div ref={canvas} tabIndex={-1} className="block-canvas" data-kind={initial.kind}
    data-tool={space ? 'hand' : tool} data-placement={!space && isShapeTool(tool)} data-adjusting={adjusting} data-multiple={selection > 1}
    onContextMenuCapture={canvasContext} onPaste={pasteEvent}
    onPointerDownCapture={startPlacement} onPointerMove={isShapeTool(tool) || isLineTool(tool) ? movePlacement : undefined} onPointerUpCapture={finishPlacement}
    onPointerLeave={() => { if (!gesture.current) hidePlacement(); }}
    onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) cancelPlacement(); }}>
    <ReactFlow<CanvasNode, CanvasEdge> defaultNodes={initialScene.nodes} defaultEdges={initialScene.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      onNodesChange={recordMoves} onSelectionChange={changedSelection}
      onNodeDragStart={(_, node) => beginTopicDrag(node)}
      onNodeDrag={previewTopicDrag} onNodeDragStop={finishTopicDrag}
      onNodeDoubleClick={(_, node) => { if (tool === 'select') startText(node.data.node); }}
      onNodeClick={(_, node) => {
        if (!isLineTool(tool) || space || node.data.node.shape === 'ink') return;
        if (source.current && source.current !== node.id) {
          connect({ source: source.current, target: node.id, sourceHandle: null, targetHandle: null });
          source.current = null;
        } else {
          source.current = node.id;
          selectOnly({ node: node.id });
        }
      }}
      onPaneClick={() => { source.current = null; }}
      onEdgeDoubleClick={(_, edge) => { if (!mind && tool === 'select') startEdgeText(edge.id); }}
      onConnect={edge => { connect(edge); source.current = null; }}
      onConnectEnd={endConnection} onReconnect={reconnect}
      onReconnectStart={() => { reconnecting.current = true; setAdjusting(true); }} onReconnectEnd={endReconnect}
      connectionMode={ConnectionMode.Loose} connectionLineType={tool === 'line' ? ConnectionLineType.Straight : ConnectionLineType.SmoothStep} connectionRadius={24}
      isValidConnection={edge => edge.source !== edge.target}
      nodesDraggable={!space && tool === 'select'} nodesConnectable={!space && !mind && (tool === 'select' || isLineTool(tool))}
      elementsSelectable={!space && (tool === 'select' || isLineTool(tool))}
      edgesReconnectable={!mind && !space && tool === 'select'} reconnectRadius={6} deleteKeyCode={null}
      panOnDrag={space || tool === 'hand' ? true : [1]} panActivationKeyCode={null}
      panOnScroll={tool !== 'pen' || space} zoomOnScroll={false} zoomActivationKeyCode={['Meta', 'Control']}
      zoomOnDoubleClick={false} zoomOnPinch={tool !== 'pen'} selectionOnDrag={!space && tool === 'select'} selectionMode={SelectionMode.Partial}
      minZoom={0.15} maxZoom={2.5} onInit={() => fitGraph(0)}
      onlyRenderVisibleElements={cullNodes} proOptions={{ hideAttribution: true }}>
      {grid && <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--canvas-grid)" />}
    </ReactFlow>
    {isShapeTool(tool) && <div ref={ghost} className={'canvas-placement is-' + tool} hidden aria-hidden="true">
      {isGraphShape(tool) ? <ShapeArt shape={tool} className="diagram-shape-art" /> : <span className="diagram-shape"
        style={tool === 'note' ? { backgroundColor: noteColor } : undefined} />}
    </div>}
    {isLineTool(tool) && <svg className="canvas-line-preview" aria-hidden="true"><path ref={linePreview} /></svg>}
    {tool === 'pen' && !space && <InkLayer add={node => commit({ ...graph.current, nodes: [...graph.current.nodes, node] })} />}
    <div className="canvas-dock canvas-tools" role="group" aria-label="画布工具">
      <IconButton label="返回文档" onClick={onExit}><ArrowLeft size={18} /></IconButton>
      <span className="canvas-separator" />
      {toolButton('select')}{toolButton('hand')}
      <span className="canvas-separator" />
      {mind ? <IconButton label="添加主题" shortcut={topicKeys.child} onClick={() => addTopic(selectedTopic()?.id)}>
        <Plus size={18} />
      </IconButton> : <>
        <ShapePicker open={picker === 'shapes'} active={isGraphShape(tool)} defaultCategory={board ? '基础图形' : '流程图'}
          onOpenChange={open => togglePicker('shapes', open)} onPick={choose} />
        {tools.map(value => value === 'note'
          ? <NotePicker key={value} open={picker === 'notes'} active={tool === 'note'} shortcut={canvasKeys.note} value={noteColor}
              onOpenChange={open => togglePicker('notes', open)} onPick={color => { setNoteColor(color); choose('note'); }} />
          : toolButton(value))}
      </>}
      {board && <IconButton label="插入图片" onClick={() => void pickImage().then(image => {
        if (!image || !canvas.current) return;
        const rect = canvas.current.getBoundingClientRect();
        place('image', flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }), { image });
      })}><ImagePlus size={18} /></IconButton>}
    </div>
    <div className="canvas-dock canvas-history" role="group" aria-label="编辑记录">
      <IconButton label="撤销" shortcut={modifier + ' Z'} disabled={!canUndo} onClick={() => stepHistory(false)}><Undo2 size={17} /></IconButton>
      <IconButton label="重做" shortcut={modifier + ' ⇧ Z'} disabled={!canRedo} onClick={() => stepHistory(true)}><Redo2 size={17} /></IconButton>
      {selection > 0 && (mind || selection > 1) && <><span className="canvas-separator" />
        <IconButton label="删除选中项" shortcut="Delete" onClick={deleteSelected}><Trash2 size={16} /></IconButton></>}
    </div>
    <CanvasZoom fit={fit} kind={initial.kind} help={shortcutsOpen} onHelp={setShortcutsOpen} />
    {quickLink && <QuickShapes at={quickLink.screen} onPick={shape => closeQuick(false, shape)} onClose={closeQuick} />}
    {feedback && <div className="canvas-feedback" role="status">{feedback}</div>}
  </div>;

  const item = (label: string, icon: React.ReactNode, action: () => void, shortcut?: string, danger = false) =>
    <ContextMenu.Item className={'menu-item' + (danger ? ' danger' : '')} onSelect={action}>
      {icon}<span>{label}</span>{shortcut && <kbd>{shortcut}</kbd>}
    </ContextMenu.Item>;
  return <ContextMenu.Root onOpenChange={setContextOpen}>
    <ContextMenu.Trigger asChild>{canvasContent}</ContextMenu.Trigger>
    <ContextMenu.Content className="menu canvas-context" aria-label="画板菜单" collisionPadding={12}>
      {(shapeSelected || contextEdge) && <>
        {item('剪切', <Scissors size={15} />, () => void copySelection(true), modifier + ' X')}
        {item('复制', <Copy size={15} />, () => void copySelection(), modifier + ' C')}
        {shapeSelected && item('创建副本', <Copy size={15} />, () => duplicateNodes([shapeSelected.id]), modifier + ' D')}
        <ContextMenu.Separator className="menu-separator" />
      </>}
      {item('粘贴到此处', <Clipboard size={15} />, () => void pasteFromMenu(context?.point), modifier + ' V')}
      <ContextMenu.Separator className="menu-separator" />
      {topicSelected ? <>
        {item('添加子级', <GitFork size={15} />, () => addTopic(topicSelected.id, 'child'), topicKeys.child)}
        {item('添加同级', <Plus size={15} />, () => addTopic(topicSelected.id, 'sibling'), topicKeys.sibling)}
        {item('插入父级', <ArrowUpToLine size={15} />, () => addTopic(topicSelected.id, 'parent'), topicKeys.parent)}
        {topicHasChildren && item(topicSelected.topic?.collapsed ? '展开子级' : '折叠子级', <GitFork size={15} />,
          () => toggleTopic(topicSelected.id), topicKeys.fold)}
        <ContextMenu.Separator className="menu-separator" />
        {item('编辑主题', <Type size={15} />, () => startText(topicSelected), 'F2')}
        {item('删除主题', <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : shapeSelected ? <>
        {item('移到顶层', <ArrowUpToLine size={15} />, () => stackNode(shapeSelected.id, true))}
        {item('移到底层', <ArrowDownToLine size={15} />, () => stackNode(shapeSelected.id, false))}
        {item('删除图形', <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : contextEdge ? <>
        {item('编辑连线文字', <Type size={15} />, () => startEdgeText(contextEdge))}
        {item('删除连线', <Trash2 size={15} />, deleteSelected, 'Delete', true)}
      </> : <>
        {(mind || board) && item(mind ? '添加中心主题' : '插入思维导图', <GitFork size={15} />,
          () => addTopic(undefined, 'child', context?.point), board ? canvasKeys.mindmap : undefined)}
        {item(grid ? '隐藏网格' : '显示网格', <Grid2X2 size={15} />, toggleGrid, '⇧ G')}
        {!mind && item(quickCreate ? '关闭快速创建' : '开启快速创建', quickCreate ? <Check size={15} /> : <Waypoints size={15} />, toggleQuick, '⇧ Q')}
        <ContextMenu.Separator className="menu-separator" />
        {item('放大', <ZoomIn size={15} />, zoomIn, '+')}
        {item('缩小', <ZoomOut size={15} />, zoomOut, '−')}
        {item('恢复 100%', <Frame size={15} />, resetZoom, modifier + ' 0')}
        {item('画布全览', <Frame size={15} />, fit, canvasKeys.fit)}
      </>}
    </ContextMenu.Content>
  </ContextMenu.Root>;
}

export const GraphEditor = memo(function GraphEditor(props: GraphProps) {
  return <ReactFlowProvider><GraphScene {...props} /></ReactFlowProvider>;
});
