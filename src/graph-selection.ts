import { edgeGeometry, resolveEnd, type Rect } from './graph-geometry';
import { graphEdgeId, type GraphBlock, type GraphEdge, type GraphKind, type GraphNode, type Point } from './note-blocks';

type Item = GraphNode | GraphEdge;
/**
 * What the canvas keeps on nodes and edges besides the fields `note-blocks.ts` declares. The block reader passes
 * unknown keys through untouched, so both survive a save; nothing validated them, so they are read defensively.
 */
type Marks = { group?: unknown; locked?: unknown };

export function groupOf(item: Item) {
  const value = (item as Marks).group;
  return typeof value === 'string' && value ? value : undefined;
}

export function isLocked(item: Item) {
  return (item as Marks).locked === true;
}

/** A copy of `item` with its marks changed. A cleared mark removes the key, so an untouched item serialises as before. */
export function withMarks<T extends Item>(item: T, marks: { group?: string | null; locked?: boolean }): T {
  const next: T & Marks = { ...item };
  if (marks.group !== undefined) {
    if (marks.group) next.group = marks.group;
    else delete next.group;
  }
  if (marks.locked !== undefined) {
    if (marks.locked) next.locked = true;
    else delete next.locked;
  }
  return next;
}

export type Picked = { nodes: Set<string>; edges: Set<string> };
export type Groups = ReadonlyMap<string, { nodes: string[]; edges: string[] }>;
const groupCache = new WeakMap<GraphBlock, Groups>();

/** Groups by id. One with a single member left (the rest was deleted) is no group: that item behaves like any other. */
export function groupsOf(block: GraphBlock): Groups {
  let groups = groupCache.get(block);
  if (groups) return groups;
  const found = new Map<string, { nodes: string[]; edges: string[] }>();
  const members = (id: string) => {
    let entry = found.get(id);
    if (!entry) found.set(id, entry = { nodes: [], edges: [] });
    return entry;
  };
  for (const node of block.nodes) {
    const group = groupOf(node);
    if (group) members(group).nodes.push(node.id);
  }
  for (const edge of block.edges) {
    const group = groupOf(edge);
    if (group) members(group).edges.push(graphEdgeId(edge));
  }
  for (const [id, entry] of found) if (entry.nodes.length + entry.edges.length < 2) found.delete(id);
  groups = found;
  groupCache.set(block, groups);
  return groups;
}

const indexCache = new WeakMap<GraphBlock, ReadonlyMap<string, string>>();

/** The group of each grouped item, keyed `n:` + node id or `e:` + edge id. */
export function groupIndex(block: GraphBlock) {
  let index = indexCache.get(block);
  if (index) return index;
  const built = new Map<string, string>();
  for (const [group, members] of groupsOf(block)) {
    for (const id of members.nodes) built.set('n:' + id, group);
    for (const id of members.edges) built.set('e:' + id, group);
  }
  index = built;
  indexCache.set(block, index);
  return index;
}

/** `picked` plus every other member of the groups it touches, except the group being edited from inside. */
export function withGroups(block: GraphBlock, picked: Picked, entered?: string | null): Picked {
  const groups = groupsOf(block);
  if (!groups.size) return picked;
  const index = groupIndex(block);
  const touched = new Set<string>();
  for (const id of picked.nodes) { const group = index.get('n:' + id); if (group) touched.add(group); }
  for (const id of picked.edges) { const group = index.get('e:' + id); if (group) touched.add(group); }
  if (entered) touched.delete(entered);
  if (!touched.size) return picked;
  const nodes = new Set(picked.nodes), edges = new Set(picked.edges);
  for (const group of touched) {
    const members = groups.get(group)!;
    for (const id of members.nodes) nodes.add(id);
    for (const id of members.edges) edges.add(id);
  }
  return { nodes, edges };
}

/** A line drawn with the line tool: neither end is attached to a shape. */
export function isFreeLine(edge: GraphEdge) {
  return typeof edge.source !== 'string' && typeof edge.target !== 'string';
}

const round = (value: number) => Math.round(value * 100) / 100;
const shifted = (point: Point, delta: Point): Point => ({ x: round(point.x + delta.x), y: round(point.y + delta.y) });

/**
 * `edge` after a move by `delta`: an end travels when its node is in `moved`, a free end when the edge itself was
 * `picked` (and is not locked). The bend is an absolute point, so it only travels when the whole connector does.
 */
export function shiftEdge(edge: GraphEdge, delta: Point, moved: ReadonlySet<string>, picked: boolean): GraphEdge {
  const free = picked && !isLocked(edge);
  const from = typeof edge.source === 'string' ? moved.has(edge.source) : free;
  const to = typeof edge.target === 'string' ? moved.has(edge.target) : free;
  if (!from && !to) return edge;
  const source = from && typeof edge.source !== 'string' ? shifted(edge.source, delta) : edge.source;
  const target = to && typeof edge.target !== 'string' ? shifted(edge.target, delta) : edge.target;
  const bend = from && to && edge.bend ? shifted(edge.bend, delta) : edge.bend;
  if (source === edge.source && target === edge.target && bend === edge.bend) return edge;
  return { ...edge, source, target, ...(bend ? { bend } : undefined) };
}

export function shiftEdges(edges: GraphEdge[], delta: Point, moved: ReadonlySet<string>, picked: ReadonlySet<string>) {
  if (!moved.size && !picked.size) return edges;
  let changed = false;
  const next = edges.map(edge => {
    const result = shiftEdge(edge, delta, moved, picked.size > 0 && picked.has(graphEdgeId(edge)));
    if (result !== edge) changed = true;
    return result;
  });
  return changed ? next : edges;
}

/**
 * Moves the picked nodes and lines by `delta`. `fixed` nodes stay where they are (sub-topics, which the layout places)
 * and so do locked ones; `followers` names what a moved node drags along on screen without a stored position of its
 * own (a topic's descendants), so connectors between them keep their shape. Returns `block` itself when nothing moves.
 */
export function moveElements(block: GraphBlock, delta: Point, picked: { nodes: ReadonlySet<string>; edges: ReadonlySet<string> },
  fixed?: (id: string) => boolean, followers?: (id: string) => Iterable<string>): GraphBlock {
  if (!delta.x && !delta.y) return block;
  const moved = new Set<string>();
  let nodes = block.nodes;
  if (picked.nodes.size) {
    nodes = block.nodes.map(node => {
      if (!picked.nodes.has(node.id) || isLocked(node) || fixed?.(node.id)) return node;
      moved.add(node.id);
      return { ...node, x: round(node.x + delta.x), y: round(node.y + delta.y) };
    });
  }
  const travelling = new Set(moved);
  if (followers) for (const id of moved) for (const follower of followers(id)) travelling.add(follower);
  const edges = shiftEdges(block.edges, delta, travelling, picked.edges);
  if (!moved.size && edges === block.edges) return block;
  return { ...block, nodes: moved.size ? nodes : block.nodes, edges };
}

function drawn(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>, kind: GraphKind) {
  const from = resolveEnd(edge.source, edge.sourcePort ?? 'right', nodes);
  const to = resolveEnd(edge.target, edge.targetPort ?? 'left', nodes);
  return from && to ? edgeGeometry(edge, from, to, kind).polyline : undefined;
}

/** Bounds of a connector as drawn; `nodes` are the laid-out nodes its attached ends resolve against. */
export function edgeRect(edge: GraphEdge, nodes: ReadonlyMap<string, GraphNode>, kind: GraphKind): Rect | undefined {
  const points = drawn(edge, nodes, kind);
  if (!points) return undefined;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x); top = Math.min(top, point.y);
    right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Liang–Barsky: whether the segment a–b has any part inside `rect`. */
function segmentInRect(a: Point, b: Point, rect: Rect) {
  const dx = b.x - a.x, dy = b.y - a.y;
  let enter = 0, leave = 1;
  const edges: [number, number][] = [
    [-dx, a.x - rect.x], [dx, rect.x + rect.width - a.x], [-dy, a.y - rect.y], [dy, rect.y + rect.height - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) enter = Math.max(enter, t);
    else leave = Math.min(leave, t);
    if (enter > leave) return false;
  }
  return true;
}

/** Whether a connector as drawn passes through `rect` (a marquee selects what it touches). */
export function edgeCrosses(edge: GraphEdge, rect: Rect, nodes: ReadonlyMap<string, GraphNode>, kind: GraphKind) {
  const points = drawn(edge, nodes, kind);
  if (!points) return false;
  for (let i = 1; i < points.length; i++) if (segmentInRect(points[i - 1], points[i], rect)) return true;
  return false;
}
