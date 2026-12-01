import { t } from './i18n';
import { createDataBlock, readDataBlock, stripFormulas, viewTypes, type DataBlock, type ViewType } from './data-model';
import { graphShape, isGraphShape, type GraphShape } from './graph-shapes';

export type { DataBlock };

export const blockLanguage = 'nolora-block';
const fence = '\x60\x60\x60';
/** Large enough for a table with tens of thousands of records; graphs stay far below it. */
export const maxBlockSource = 8 * 1024 * 1024;

export const graphNames = { get board() { return t('block.board'); }, get mind() { return t('block.mindMap'); }, get flow() { return t('block.flowchart'); } } as const;
export const dataViews = viewTypes;
const otherShapes = {
  get note() { return t('graph.stickyNote'); }, get image() { return t('common.image'); }, get text() { return t('graph.textLabel'); }, get ink() { return t('graph.ink'); },
} as const;

export type GraphKind = keyof typeof graphNames;
export type DataView = ViewType;
export type NodeShape = GraphShape | keyof typeof otherShapes;
export type Point = { x: number; y: number };
export type Ink = { width: number; height: number; path: string };
export type Size = { width: number; height: number };
export const ports = ['top', 'right', 'bottom', 'left'] as const;
export const edgeRoutes = ['elbow', 'straight', 'curve'] as const;
export const edgeArrows = ['none', 'start', 'end', 'both'] as const;
export type Port = typeof ports[number];
export type LineStyle = { stroke?: string; weight?: number; dashed?: boolean };
export type ShapeStyle = LineStyle & { fill?: string };
export type MindLayout = 'both' | 'right' | 'left' | 'down' | 'tree' | 'fishbone';
export const mindLayouts = ['both', 'right', 'left', 'down', 'tree', 'fishbone'] as const;
export const topicMarkers = ['p1', 'p2', 'p3', 'star', 'flag', 'warn', 'idea', 'question'] as const;
export type TopicMarker = typeof topicMarkers[number];
export type MindBoundary = { label?: string; color?: string };
/** `color` pins a first-level branch colour so it survives inserts and layout switches. */
export type MindTopic = {
  collapsed?: boolean;
  layout?: MindLayout;
  side?: 'left' | 'right';
  color?: string;
  marker?: TopicMarker;
  todo?: 'open' | 'done';
  tags?: string[];
  note?: string;
  link?: string;
  boundary?: MindBoundary;
  summary?: string;
};
export type GraphNode = Point & {
  id: string; label: string; shape: NodeShape; size?: Size; image?: string; ink?: Ink;
  rotation?: number; style?: ShapeStyle; topic?: MindTopic;
  /** Board items sharing a group id select, move, copy and delete together. */
  group?: string; locked?: boolean;
};
export type GraphEdge = {
  id?: string;
  source: string | Point; target: string | Point;
  sourcePort?: Port; targetPort?: Port;
  route?: typeof edgeRoutes[number]; arrows?: typeof edgeArrows[number];
  style?: LineStyle; label?: string; bend?: Point;
  branch?: boolean;
  group?: string; locked?: boolean;
};
export type GraphBlock = { version: 1; kind: GraphKind; nodes: GraphNode[]; edges: GraphEdge[] };

export type NoteBlock = GraphBlock | DataBlock;

export function blockName(block: NoteBlock) {
  return block.kind === 'data' ? t('block.multiViewTable') : graphNames[block.kind];
}

export function createBlock(kind: GraphKind | DataView): NoteBlock {
  if (Object.hasOwn(dataViews, kind)) return createDataBlock(kind as DataView);
  const graph = kind as GraphKind;
  if (graph === 'board') return { version: 1, kind: graph, nodes: [], edges: [] };
  if (graph === 'mind') return {
    version: 1, kind: graph, nodes: [{ id: 'start', label: '中心主题', shape: 'process', x: 0, y: 0, topic: {} }], edges: [],
  };
  const root: GraphNode = {
    id: 'start', label: '开始', shape: 'terminal', x: 0, y: 0,
  };
  const next: GraphNode = {
    id: 'next', label: '下一步', shape: 'process', x: 194, y: 0,
  };
  return { version: 1, kind: graph, nodes: [root, next], edges: [{ source: root.id, target: next.id }] };
}

export function blockSource(block: NoteBlock) {
  const wrap = (json: string) => fence + blockLanguage + '\n' + json + '\n' + fence;
  const stored = block.kind === 'data' ? stripFormulas(block) : block;
  const compactIfNeeded = (json: string) => {
    const source = wrap(json);
    return source.length <= maxBlockSource ? source : wrap(JSON.stringify(stored));
  };
  if (stored.kind !== 'data') return compactIfNeeded(JSON.stringify(stored, null, 2));
  // Tables keep one record per line: compact for big tables, and a change shows up as a one-line diff.
  const { records, ...rest } = stored;
  const head = JSON.stringify({ ...rest, records: [] }, null, 2);
  if (!records.length) return compactIfNeeded(head);
  const rows = records.map(record => '    ' + JSON.stringify(record)).join(',\n');
  // `records` is the last key, so its empty list closes the head. Splice by position: String.replace would read
  // "$&" or "$$" inside a cell as replacement patterns and corrupt the table.
  const empty = '"records": []';
  const at = head.lastIndexOf(empty);
  return compactIfNeeded(head.slice(0, at) + '"records": [\n' + rows + '\n  ]' + head.slice(at + empty.length));
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function key(value: unknown, keys: object): value is string {
  return typeof value === 'string' && Object.hasOwn(keys, value);
}

function identifiers(items: unknown[]): items is (Record<string, unknown> & { id: string })[] {
  return items.every(item => object(item) && typeof item.id === 'string' && item.id.length > 0)
    && new Set(items.map(item => (item as { id: string }).id)).size === items.length;
}

export function graphEdgeId(edge: GraphEdge) {
  return edge.id ?? JSON.stringify([edge.source, edge.target]);
}

// Keep coordinates and lengths in the domain where differences and squared distances are finite.
const geometryExtent = Math.sqrt(Number.MAX_VALUE) / 64;
const geometryNumber = (value: unknown): value is number => typeof value === 'number' && Math.abs(value) <= geometryExtent;
function point(value: unknown): value is Point {
  return object(value) && geometryNumber(value.x) && geometryNumber(value.y);
}

function color(value: unknown) {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function validStyle(value: unknown) {
  return object(value) && (value.stroke === undefined || color(value.stroke))
    && (value.fill === undefined || value.fill === 'transparent' || color(value.fill))
    && (value.dashed === undefined || typeof value.dashed === 'boolean')
    && (value.weight === undefined || (typeof value.weight === 'number' && Number.isFinite(value.weight) && value.weight >= 0 && value.weight <= 12));
}

function validBoundary(value: unknown) {
  return object(value) && (value.label === undefined || typeof value.label === 'string')
    && (value.color === undefined || color(value.color));
}

function validTopic(value: unknown) {
  return object(value) && (value.collapsed === undefined || typeof value.collapsed === 'boolean')
    && (value.layout === undefined || mindLayouts.includes(value.layout as MindLayout))
    && (value.side === undefined || value.side === 'left' || value.side === 'right')
    && (value.color === undefined || color(value.color))
    && (value.marker === undefined || topicMarkers.includes(value.marker as TopicMarker))
    && (value.todo === undefined || value.todo === 'open' || value.todo === 'done')
    && (value.tags === undefined || (Array.isArray(value.tags) && value.tags.every(item => typeof item === 'string')))
    && (value.note === undefined || typeof value.note === 'string')
    && (value.link === undefined || typeof value.link === 'string')
    && (value.boundary === undefined || validBoundary(value.boundary))
    && (value.summary === undefined || typeof value.summary === 'string');
}

function validMarks(item: Record<string, unknown>) {
  return (item.group === undefined || (typeof item.group === 'string' && item.group.length > 0))
    && (item.locked === undefined || typeof item.locked === 'boolean');
}

function validEdge(edge: unknown, ids: Set<string>, mind: boolean): edge is GraphEdge {
  if (!object(edge)) return false;
  const attached = (end: unknown) => typeof end === 'string' && ids.has(end);
  if (mind || edge.branch || edge.id === undefined) {
    if (!attached(edge.source) || !attached(edge.target)) return false;
  }
  if (edge.id !== undefined && (typeof edge.id !== 'string' || !edge.id)) return false;
  return (attached(edge.source) || point(edge.source)) && (attached(edge.target) || point(edge.target))
    && edge.source !== edge.target
    && (edge.branch === undefined || typeof edge.branch === 'boolean')
    && (edge.sourcePort === undefined || ports.some(port => port === edge.sourcePort))
    && (edge.targetPort === undefined || ports.some(port => port === edge.targetPort))
    && (edge.route === undefined || edgeRoutes.some(route => route === edge.route))
    && (edge.arrows === undefined || edgeArrows.some(arrows => arrows === edge.arrows))
    && (edge.label === undefined || typeof edge.label === 'string')
    && (edge.bend === undefined || point(edge.bend))
    && (edge.style === undefined || validStyle(edge.style))
    && validMarks(edge);
}

export function readBlock(json: string): NoteBlock | null {
  if (json.length > maxBlockSource) return null;
  let value: unknown;
  try { value = JSON.parse(json); } catch { return null; }
  if (!object(value)) return null;
  if (value.kind === 'data') return readDataBlock(value);
  if (value.version !== 1) return null;
  const { nodes, edges } = value;
  if (!key(value.kind, graphNames) || !Array.isArray(nodes) || !identifiers(nodes) || !Array.isArray(edges)) return null;
  if (!nodes.every(node => typeof node.label === 'string' && typeof node.shape === 'string'
    && (isGraphShape(node.shape) || key(node.shape, otherShapes))
    && point(node)
    && (node.size === undefined || ((isGraphShape(node.shape) || node.shape === 'note' || node.shape === 'text') && validSize(node.size)))
    && (node.shape !== 'ink' || validInk(node.ink))
    && (node.image === undefined || typeof node.image === 'string')
    && (node.rotation === undefined || Number.isFinite(node.rotation))
    && (node.style === undefined || validStyle(node.style))
    && (node.topic === undefined || validTopic(node.topic))
    && validMarks(node))) return null;
  const ids = new Set(nodes.map(node => node.id));
  if (!edges.every(edge => validEdge(edge, ids, value.kind === 'mind'))) return null;
  if (new Set(edges.map(graphEdgeId)).size !== edges.length) return null;
  return value as GraphBlock;
}

export function readBlockSource(text: string) {
  const open = /^ {0,3}(`{3,}|~{3,})[ \t]*nolora-block[ \t]*\r?\n/.exec(text);
  if (!open) return null;
  const close = /\r?\n {0,3}(`{3,}|~{3,})[ \t]*(?:\r?\n)?$/.exec(text);
  if (!close || close[1][0] !== open[1][0] || close[1].length < open[1].length) return null;
  return readBlock(text.slice(open[0].length, close.index));
}

export const graphNodeWidth = 146;
export const graphNodeHeight = 54;
export const stickyNoteSize: Size = { width: 168, height: 168 };
export const stickyNoteColor = '#f8e9b4';

function validSize(value: unknown): value is Size & Record<string, unknown> {
  return object(value) && geometryNumber(value.width) && value.width > 0 && geometryNumber(value.height) && value.height > 0;
}

function validInk(value: unknown): value is Ink {
  return validSize(value) && typeof value.path === 'string' && value.path.startsWith('M') && /^[MLQ\d.,\s-]+$/.test(value.path);
}

export function nodeShapeName(shape: NodeShape) {
  return isGraphShape(shape) ? graphShape(shape).name : otherShapes[shape];
}

export function nodeSize(node: Pick<GraphNode, 'shape' | 'size' | 'ink'>): Size {
  if (node.shape === 'ink' && node.ink) return { width: node.ink.width, height: node.ink.height };
  if ((node.shape === 'note' || node.shape === 'text') && node.size) return node.size;
  if (isGraphShape(node.shape)) {
    const { width, height } = node.size ?? graphShape(node.shape);
    return { width, height };
  }
  return { width: graphNodeWidth, height: node.shape === 'image' ? 96 : graphNodeHeight };
}

