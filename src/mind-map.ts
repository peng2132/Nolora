import { t } from './i18n';
import { edgeGeometry, grownSize, nodeCenter, nodeRect, resolveEnd, type Rect } from './graph-geometry';
import {
  graphEdgeId, nodeSize, readBlock, type GraphBlock, type GraphEdge, type GraphNode, type MindLayout, type MindTopic, type Point, type Port, type Size,
} from './note-blocks';

export type Side = 'left' | 'right';
export type TopicAction = 'child' | 'sibling' | 'parent';
export type TopicView = {
  depth: number;
  side: Side | 'down' | 'tree';
  color: string;
  children: number;
  descendants: number;
  layout: MindLayout;
  progress?: { done: number; total: number };
};
export type LayoutNode = GraphNode & { topicView?: TopicView };
export type LayoutBoundary = { id: string; rect: Rect; label?: string; color: string };
export type LayoutSummary = {
  id: string;
  label: string;
  color: string;
  side: 'left' | 'right' | 'bottom';
  /** Start/end/peak coordinates of the curly brace in flow space. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  tipX: number;
  tipY: number;
  labelRect: Rect;
};
export type LayoutSpine = {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  ribs: { x1: number; y1: number; x2: number; y2: number; color: string }[];
};

export const mindLayoutMeta: Record<MindLayout, { label: string; short: string }> = {
  both: { get label() { return t('graph.twoSidedMindMap'); }, get short() { return t('graph.bothSides'); } },
  right: { get label() { return t('graph.rightFacingLogicMap'); }, get short() { return t('graph.right'); } },
  left: { get label() { return t('graph.leftFacingLogicMap'); }, get short() { return t('graph.left'); } },
  down: { get label() { return t('graph.orgChart'); }, get short() { return t('graph.orgChartLabel'); } },
  tree: { get label() { return t('graph.indentedTree'); }, get short() { return t('graph.tree'); } },
  fishbone: { get label() { return t('graph.fishboneDiagram'); }, get short() { return t('graph.fishboneDiagram'); } },
};

const tones = ['#4e896d', '#746db0', '#bc785a', '#478397', '#956e97', '#a18448'] as const;
const horizontalGap = 58;
const verticalGap = 19;

/** Root-to-branch gap widens with the number of branches on that side so the fan of curves stays readable. */
function branchGap(count: number) {
  return Math.min(140, horizontalGap + Math.max(0, count - 1) * 14);
}

function hash(text: string) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

/**
 * First-level branch colours: a pinned `topic.color` wins; otherwise each branch starts from a hash of its id and
 * probes for a tone its siblings don't use yet. Colours therefore don't move when branches are inserted or re-laid out.
 */
function branchTones(tree: ReturnType<typeof topicTree>, preset?: ReadonlyMap<string, string>) {
  const result = new Map<string, string>();
  for (const root of tree.roots) {
    const children = tree.children.get(root) ?? [];
    const used = new Set<string>();
    for (const id of children) {
      const color = tree.topics.get(id)?.topic?.color ?? preset?.get(id);
      if (color) { result.set(id, color); used.add(color); }
    }
    for (const id of children) {
      if (result.has(id)) continue;
      const start = hash(id) % tones.length;
      let color: string = tones[start];
      for (let step = 0; step < tones.length; step++) {
        const candidate = tones[(start + step) % tones.length];
        if (!used.has(candidate)) { color = candidate; break; }
      }
      used.add(color);
      result.set(id, color);
    }
  }
  return result;
}

/** Freezes the colours branches were shown with before a structural change, so the change can't repaint them. */
function pinTones(previous: GraphBlock, next: GraphBlock): GraphBlock {
  const before = branchTones(topicTree(previous));
  const tree = topicTree(next);
  const colors = branchTones(tree, before);
  let changed = false;
  const nodes = next.nodes.map(node => {
    const color = colors.get(node.id);
    if (!color || node.topic?.color) return node;
    changed = true;
    return { ...node, topic: { ...node.topic, color } };
  });
  return changed ? { ...next, nodes } : next;
}

export function isTopic(block: GraphBlock, node: GraphNode) {
  return block.kind === 'mind' || !!node.topic;
}

export function isBranch(block: GraphBlock, edge: GraphEdge) {
  return edge.branch === true || (block.kind === 'mind' && edge.branch !== false);
}

export function topicTree(block: GraphBlock) {
  const topics = new Map(block.nodes.filter(node => isTopic(block, node)).map(node => [node.id, node]));
  const incoming = new Map<string, GraphEdge & { source: string; target: string }>();
  if (topics.size) for (const edge of block.edges) {
    if (isBranch(block, edge) && typeof edge.source === 'string' && typeof edge.target === 'string'
      && topics.has(edge.source) && topics.has(edge.target) && !incoming.has(edge.target)) {
      incoming.set(edge.target, { ...edge, source: edge.source, target: edge.target });
    }
  }

  // Older mind maps used ordinary edges. Break cycles in their layout without changing the saved block.
  const visited = new Set<string>();
  for (const id of topics.keys()) {
    const chain = new Set<string>();
    let next: string | undefined = id;
    while (next && !visited.has(next)) {
      if (chain.has(next)) { incoming.delete(next); break; }
      chain.add(next);
      next = incoming.get(next)?.source;
    }
    for (const member of chain) visited.add(member);
  }

  const children = new Map<string, string[]>();
  for (const [id, edge] of incoming) {
    const siblings = children.get(edge.source);
    if (siblings) siblings.push(id);
    else children.set(edge.source, [id]);
  }
  const roots = [...topics.keys()].filter(id => !incoming.has(id));
  return { topics, incoming, children, roots };
}

export function topicFamily(children: ReadonlyMap<string, string[]>, id: string) {
  const members = [id];
  for (let i = 0; i < members.length; i++) for (const child of children.get(members[i]) ?? []) members.push(child);
  return members;
}

export function newTopic({ x, y }: Point, label = '中心主题'): GraphNode {
  return { x, y, id: crypto.randomUUID(), shape: 'process', label, topic: {} };
}

export function branch(source: string, target: string): GraphEdge {
  return { id: crypto.randomUUID(), source, target, branch: true };
}

export function topicInsert(block: GraphBlock, id: string, action: TopicAction, label = '') {
  const tree = topicTree(block);
  const selected = tree.topics.get(id);
  if (!selected) return;
  const before = tree.incoming.get(id);
  const node = newTopic(selected, label);
  const edges = block.edges.slice();
  const index = before ? edges.findIndex(edge => graphEdgeId(edge) === graphEdgeId(before)) : -1;
  let nodes = [...block.nodes, node];
  if (action === 'parent') {
    if (before) edges[index] = { ...before, id: graphEdgeId(before), target: node.id, branch: true };
    else if (selected.topic?.layout) node.topic = { layout: selected.topic.layout };
    edges.push(branch(node.id, id));
  } else if (action === 'sibling' && before) {
    edges.splice(index + 1, 0, branch(before.source, node.id));
  } else {
    if (selected.topic?.collapsed) {
      nodes = nodes.map(entry => entry.id === id ? { ...entry, topic: { ...entry.topic, collapsed: false } } : entry);
    }
    edges.push(branch(id, node.id));
  }
  return { next: pinTones(block, { ...block, nodes, edges }), id: node.id };
}

export function topicMove(block: GraphBlock, id: string, relativeTo: string, mode: 'child' | 'before' | 'after', preferredSide?: 'left' | 'right') {
  const tree = topicTree(block);
  const old = tree.incoming.get(id);
  const neighbor = tree.incoming.get(relativeTo);
  const parent = mode === 'child' ? relativeTo : neighbor?.source;
  if (!old || !parent || id === relativeTo || !tree.topics.has(parent)
    || topicFamily(tree.children, id).includes(parent)) return;
  const parentNode = tree.topics.get(parent)!;
  const parentIsBoth = (parentNode.topic?.layout ?? (tree.incoming.has(parent) ? undefined : 'right')) === 'both';
  const nextSide = mode === 'child'
    ? (parentIsBoth ? preferredSide : undefined)
    : tree.topics.get(relativeTo)?.topic?.side;
  const edges = block.edges.filter(edge => graphEdgeId(edge) !== graphEdgeId(old));
  const next = { ...old, id: graphEdgeId(old), source: parent, branch: true };
  if (mode === 'child') edges.push(next);
  else {
    const at = edges.findIndex(edge => graphEdgeId(edge) === graphEdgeId(neighbor!));
    edges.splice(at + (mode === 'after' ? 1 : 0), 0, next);
  }
  const nodes = block.nodes.map(node => {
    if (node.id === parent && node.topic?.collapsed) {
      return { ...node, topic: { ...node.topic, collapsed: false } };
    }
    if (node.id === id) {
      const merged = { ...node.topic, ...(nextSide ? { side: nextSide } : undefined) };
      if (!nextSide && merged.side) delete merged.side;
      return { ...node, topic: merged };
    }
    return node;
  });
  return pinTones(block, { ...block, nodes, edges });
}

export function topicReorder(block: GraphBlock, id: string, delta: -1 | 1): GraphBlock | undefined {
  const tree = topicTree(block);
  const edge = tree.incoming.get(id);
  if (!edge) return;
  const siblings = tree.children.get(edge.source) ?? [];
  const index = siblings.indexOf(id);
  const swapWith = siblings[index + delta];
  if (!swapWith) return;
  const swapEdge = tree.incoming.get(swapWith);
  if (!swapEdge) return;
  const edges = block.edges.slice();
  const a = edges.findIndex(item => graphEdgeId(item) === graphEdgeId(edge));
  const b = edges.findIndex(item => graphEdgeId(item) === graphEdgeId(swapEdge));
  if (a < 0 || b < 0) return;
  [edges[a], edges[b]] = [edges[b], edges[a]];
  return { ...block, edges };
}

/** Reorders a topic visibly along the active structure (respecting reversed left branches, down columns, and fishbones). */
export function topicVisualReorder(
  block: GraphBlock,
  id: string,
  direction: 'up' | 'down' | 'left' | 'right',
): GraphBlock | undefined {
  const projected = layoutGraph(block);
  const byId = new Map(projected.nodes.map(node => [node.id, node]));
  const current = byId.get(id);
  const view = current?.topicView;
  if (!current || !view) return;
  const tree = topicTree(block);
  const edge = tree.incoming.get(id);
  if (!edge) return;
  const parentView = byId.get(edge.source)?.topicView;
  const fishbonePrimary = view.depth === 1 && parentView?.layout === 'fishbone';

  let siblings = (tree.children.get(edge.source) ?? []).filter(cid => byId.has(cid));
  if (parentView?.layout === 'both' && !fishbonePrimary) {
    siblings = siblings.filter(cid => byId.get(cid)?.topicView?.side === view.side);
  }

  let axis: 'x' | 'y';
  let step: -1 | 1;
  if (view.side === 'down') {
    if (direction !== 'left' && direction !== 'right') return;
    axis = 'x';
    step = direction === 'left' ? -1 : 1;
  } else if (fishbonePrimary) {
    axis = direction === 'left' || direction === 'right' ? 'x' : 'y';
    step = direction === 'left' || direction === 'up' ? -1 : 1;
  } else {
    if (direction !== 'up' && direction !== 'down') return;
    axis = 'y';
    step = direction === 'up' ? -1 : 1;
  }

  siblings.sort((a, b) => byId.get(a)![axis] - byId.get(b)![axis]);
  const index = siblings.indexOf(id);
  const swapWith = siblings[index + step];
  if (!swapWith) return;
  const swapEdge = tree.incoming.get(swapWith);
  if (!swapEdge) return;
  const edges = block.edges.slice();
  const a = edges.findIndex(item => graphEdgeId(item) === graphEdgeId(edge));
  const b = edges.findIndex(item => graphEdgeId(item) === graphEdgeId(swapEdge));
  if (a < 0 || b < 0) return;
  [edges[a], edges[b]] = [edges[b], edges[a]];
  return { ...block, edges };
}

export function setFoldDepth(block: GraphBlock, maxDepth: number | null): GraphBlock {
  const tree = topicTree(block);
  const depthOf = new Map(tree.roots.map(id => [id, 0]));
  for (const [id, depth] of depthOf) for (const child of tree.children.get(id) ?? []) depthOf.set(child, depth + 1);
  let changed = false;
  const nodes = block.nodes.map(node => {
    if (!tree.topics.has(node.id) || !(tree.children.get(node.id)?.length)) return node;
    const depth = depthOf.get(node.id) ?? 0;
    const collapsed = maxDepth !== null && depth >= maxDepth;
    if (!!node.topic?.collapsed === collapsed) return node;
    changed = true;
    return { ...node, topic: { ...node.topic, collapsed } };
  });
  return changed ? { ...block, nodes } : block;
}

function letterWidth(char: string) {
  return /^[\x00-\x7f]$/.test(char) ? 7.5 : 14;
}

export function topicLines(label: string, width: number) {
  const lines: string[] = [];
  let line = '', length = 0;
  for (const char of label) {
    const size = letterWidth(char);
    if (line && length + size > width) { lines.push(line); line = ''; length = 0; }
    if (lines.length === 4) break;
    line += char;
    length += size;
  }
  if (line) lines.push(line);
  if (lines.length === 4 && lines.join('').length < label.length) lines[3] = lines[3].slice(0, -1) + '…';
  return lines;
}

export function topicExtraSpace(node: GraphNode, root: boolean, hasProgress = false) {
  const topic = node.topic;
  let extraW = 0;
  if (topic?.todo) extraW += 22;
  if (topic?.marker) extraW += topic.marker.startsWith('p') ? 26 : 19;
  if (hasProgress) extraW += 21;
  if (topic?.note) extraW += 18;
  if (topic?.link) extraW += 18;
  const tagTextWidth = topic?.tags?.length
    ? topic.tags.reduce((sum, tag) => sum + Array.from('#' + tag, letterWidth).reduce((a, b) => a + b, 0) + 14, 0) + 18
    : 0;
  const extraH = topic?.tags?.length ? 22 : 0;
  return { extraW, tagTextWidth: tagTextWidth + (root ? 12 : 6), extraH };
}

export function topicTextWidth(node: LayoutNode) {
  const { width } = nodeSize(node);
  const root = node.topicView?.depth === 0;
  const hasProgress = !!node.topicView?.progress?.total;
  const { extraW } = topicExtraSpace(node, root, hasProgress);
  return Math.max(48, width - (root ? 36 : 26) - extraW);
}

function topicDimensions(node: GraphNode, root: boolean, hasProgress = false): Size {
  const textWidth = Array.from(node.label || '新主题', letterWidth).reduce((total, width) => total + width, 0);
  const { extraW, tagTextWidth, extraH } = topicExtraSpace(node, root, hasProgress);
  const textBoxMax = Math.min(260, Math.max(root ? 136 : 86, Math.ceil(textWidth + (root ? 40 : 30))));
  const lines = topicLines(node.label, textBoxMax - (root ? 34 : 25)).length;
  const width = Math.min(360, Math.max(textBoxMax + extraW, tagTextWidth));
  const height = Math.max(root ? 48 : 37, lines * 19 + 16) + extraH;
  return { width, height };
}

const fits = new Map<string, { width: number; height: number } | null>();

/**
 * Shapes grow (around their centre) until the whole label shows, like Feishu's auto-height boxes. This is a projection:
 * the stored size stays what the user drew, so editing the label shorter shrinks the shape back.
 */
export function fitLabel(node: GraphNode): GraphNode {
  if (!node.label || node.shape === 'image' || node.shape === 'ink') return node;
  const { width, height } = nodeSize(node);
  const key = node.shape + '|' + width + '|' + height + '|' + node.label;
  let grown = fits.get(key);
  if (grown === undefined) {
    grown = grownSize(node, node.label) ?? null;
    if (fits.size > 4000) fits.clear();
    fits.set(key, grown);
  }
  return grown ? { ...node, x: node.x - (grown.width - width) / 2, y: node.y - (grown.height - height) / 2, size: grown } : node;
}

function relationPorts(source: GraphNode, target: GraphNode): { sourcePort: Port; targetPort: Port } {
  const a = nodeCenter(source), b = nodeCenter(target);
  const dx = b.x - a.x, dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? { sourcePort: 'right', targetPort: 'left' } : { sourcePort: 'left', targetPort: 'right' };
  }
  return dy >= 0 ? { sourcePort: 'bottom', targetPort: 'top' } : { sourcePort: 'top', targetPort: 'bottom' };
}

function summaryBoxWidth(label: string) {
  return Math.min(220, Math.max(72, Array.from(label, letterWidth).reduce((a, b) => a + b, 0) + 28));
}

function segmentIntersectsRect(a: Point, b: Point, rect: Rect, pad: number) {
  const r = { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 };
  for (let i = 1; i < 12; i++) {
    const t = i / 12;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) return true;
  }
  return false;
}

/** Suggests a clean arched midpoint for new cross-branch relationships so they curve around intermediate topics. */
export function autoRelationBend(block: GraphBlock, fromId: string, toId: string): Point | undefined {
  const projected = layoutGraph(block);
  const byId = new Map(projected.nodes.map(node => [node.id, node]));
  const fromNode = byId.get(fromId);
  const toNode = byId.get(toId);
  if (!fromNode || !toNode) return undefined;
  const a = nodeCenter(fromNode);
  const b = nodeCenter(toNode);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 40) return undefined;
  const hitsObstacle = projected.nodes.some(node => {
    if (node.id === fromId || node.id === toId) return false;
    const { width, height } = nodeSize(node);
    return segmentIntersectsRect(a, b, { x: node.x, y: node.y, width, height }, 14);
  });
  if (!hitsObstacle && dist < 240) return undefined;
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const roots = projected.nodes.filter(node => node.topicView?.depth === 0);
  const anchor = roots.length ? nodeCenter(roots[0]) : mid;
  const n1 = { x: -dy / dist, y: dx / dist };
  const n2 = { x: dy / dist, y: -dx / dist };
  const offset = Math.max(68, Math.min(138, dist * 0.24));
  const c1 = { x: Math.round(mid.x + n1.x * offset), y: Math.round(mid.y + n1.y * offset) };
  const c2 = { x: Math.round(mid.x + n2.x * offset), y: Math.round(mid.y + n2.y * offset) };
  const d1 = Math.hypot(c1.x - anchor.x, c1.y - anchor.y) + (c1.y < mid.y ? 12 : 0);
  const d2 = Math.hypot(c2.x - anchor.x, c2.y - anchor.y) + (c2.y < mid.y ? 12 : 0);
  return d1 >= d2 ? c1 : c2;
}

type Projection = { nodes: LayoutNode[]; edges: GraphEdge[] };
const projections = new WeakMap<GraphBlock, Projection>();

/**
 * Blocks are immutable once committed, so the projection is cached per block: the canvas, outline, decorations
 * and export all ask for the same layout many times between two edits. Callers must not mutate the result.
 */
export function layoutGraph(block: GraphBlock): Projection {
  let projection = projections.get(block);
  if (!projection) {
    projection = projectGraph(block);
    projections.set(block, projection);
  }
  return projection;
}

function projectGraph(block: GraphBlock): Projection {
  if (block.kind !== 'mind' && !block.nodes.some(node => node.topic)) {
    const nodes = block.nodes.map(fitLabel);
    return { nodes: nodes.every((node, index) => node === block.nodes[index]) ? block.nodes : nodes, edges: block.edges };
  }
  const tree = topicTree(block);
  const projected = new Map<string, LayoutNode>();
  const totals = new Map<string, number>();
  const progressMap = new Map<string, { done: number; total: number }>();
  const sizeCache = new Map<string, Size>();
  const branchColors = branchTones(tree);
  const edgeMeta = new Map<string, { sourcePort: Port; targetPort: Port; route: 'curve' | 'elbow' | 'straight'; color: string; hidden?: boolean }>();
  const topics = [...tree.roots];
  for (const id of topics) for (const child of tree.children.get(id) ?? []) topics.push(child);
  for (let i = topics.length - 1; i >= 0; i--) {
    const id = topics[i];
    let count = 0;
    let done = 0;
    let total = 0;
    for (const childId of tree.children.get(id) ?? []) {
      const child = tree.topics.get(childId);
      if (child?.topic?.todo) {
        total += 1;
        if (child.topic.todo === 'done') done += 1;
      }
      const sub = progressMap.get(childId)!;
      done += sub.done;
      total += sub.total;
      count += 1 + totals.get(childId)!;
    }
    progressMap.set(id, { done, total });
    totals.set(id, count);
  }

  const sizes = new Map([...tree.topics].map(([id, node]) => [
    id, topicDimensions(node, !tree.incoming.has(id), progressMap.get(id)!.total > 0),
  ]));

  function effectiveLayout(id: string, depth: number, inherited: MindLayout, dirSide: Side): MindLayout {
    const own = tree.topics.get(id)?.topic?.layout;
    if (own && (depth === 0 || own !== 'fishbone')) return own;
    if (depth === 0) return 'right';
    if (inherited === 'both' || inherited === 'fishbone') return dirSide;
    return inherited;
  }

  function partitionBoth(kids: string[]) {
    const targetRight = Math.ceil(kids.length / 2);
    const rightKids: string[] = [];
    const leftKids: string[] = [];
    const unpinned: string[] = [];
    for (const cid of kids) {
      const side = tree.topics.get(cid)?.topic?.side;
      if (side === 'right') rightKids.push(cid);
      else if (side === 'left') leftKids.push(cid);
      else unpinned.push(cid);
    }
    for (const cid of unpinned) {
      if (rightKids.length < targetRight) rightKids.push(cid);
      else leftKids.push(cid);
    }
    return { rightKids, leftKids: leftKids.reverse() };
  }

  const sizeKey = (id: string, depth: number, inherited: MindLayout, side: Side) => `${id}:${depth}:${inherited}:${side}`;
  const measured = (id: string, depth: number, inherited: MindLayout, side: Side) => sizeCache.get(sizeKey(id, depth, inherited, side))!;
  function measure(id: string, depth: number, inherited: MindLayout, dirSide: Side): Size {
    const node = tree.topics.get(id)!;
    const own = sizes.get(id)!;
    const kids = node.topic?.collapsed ? [] : (tree.children.get(id) ?? []);
    const eff = effectiveLayout(id, depth, inherited, dirSide);
    const bPadX = node.topic?.boundary ? 32 : 0;
    const bPadY = node.topic?.boundary ? (node.topic.boundary.label ? 50 : 32) : 0;
    const hasSum = !!(node.topic?.summary && !node.topic.collapsed && kids.length);
    const sumW = hasSum ? summaryBoxWidth(node.topic!.summary!) + 38 : 0;
    const sumY = hasSum ? (eff === 'down' ? 62 : 12) : 0;

    let result: Size;
    if (!kids.length) {
      result = { width: own.width + bPadX, height: own.height + bPadY };
    } else if (eff === 'down') {
      const childSizes = kids.map(k => measured(k, depth + 1, 'down', dirSide));
      const kidsW = childSizes.reduce((s, c) => s + c.width, 0) + Math.max(0, kids.length - 1) * 26;
      const kidsH = childSizes.reduce((h, c) => Math.max(h, c.height), 0);
      const gapY = depth === 0 ? 56 : 44;
      result = {
        width: Math.max(own.width, kidsW) + bPadX,
        height: own.height + gapY + kidsH + sumY + bPadY,
      };
    } else if (eff === 'tree') {
      const childSizes = kids.map(k => measured(k, depth + 1, 'tree', 'right'));
      const indent = 38;
      const kidsW = childSizes.reduce((w, c) => Math.max(w, c.width), 0);
      const kidsH = childSizes.reduce((s, c) => s + c.height, 0) + Math.max(0, kids.length - 1) * 14;
      result = {
        width: Math.max(own.width, indent + kidsW) + sumW + bPadX,
        height: own.height + (depth === 0 ? 32 : 18) + kidsH + bPadY + sumY,
      };
    } else if (eff === 'both') {
      const { rightKids, leftKids } = partitionBoth(kids);
      const rSizes = rightKids.map(k => measured(k, depth + 1, 'both', 'right'));
      const lSizes = leftKids.map(k => measured(k, depth + 1, 'both', 'left'));
      const rGap = branchGap(rightKids.length);
      const lGap = branchGap(leftKids.length);
      const rW = rSizes.length ? rGap + rSizes.reduce((w, c) => Math.max(w, c.width), 0) : 0;
      const lW = lSizes.length ? lGap + lSizes.reduce((w, c) => Math.max(w, c.width), 0) : 0;
      const rH = rSizes.reduce((s, c) => s + c.height, 0) + Math.max(0, rSizes.length - 1) * verticalGap;
      const lH = lSizes.reduce((s, c) => s + c.height, 0) + Math.max(0, lSizes.length - 1) * verticalGap;
      result = {
        width: lW + own.width + rW + sumW + bPadX,
        height: Math.max(own.height, rH, lH) + bPadY + sumY,
      };
    } else {
      const side: Side = eff === 'left' ? 'left' : 'right';
      const childSizes = kids.map(k => measured(k, depth + 1, side, side));
      const gap = depth === 0 ? branchGap(kids.length) : horizontalGap;
      const kidsW = childSizes.reduce((w, c) => Math.max(w, c.width), 0);
      const kidsH = childSizes.reduce((s, c) => s + c.height, 0) + Math.max(0, kids.length - 1) * verticalGap;
      result = {
        width: own.width + gap + kidsW + sumW + bPadX,
        height: Math.max(own.height, kidsH) + bPadY + sumY,
      };
    }
    return result;
  }

  function subSize(id: string, depth: number, inherited: MindLayout, side: Side) {
    type Job = { id: string; depth: number; inherited: MindLayout; side: Side; childrenReady?: boolean };
    const pending: Job[] = [{ id, depth, inherited, side }];
    while (pending.length) {
      const job = pending.pop()!;
      const key = sizeKey(job.id, job.depth, job.inherited, job.side);
      if (sizeCache.has(key)) continue;
      const children = tree.topics.get(job.id)?.topic?.collapsed ? [] : tree.children.get(job.id) ?? [];
      if (job.childrenReady || !children.length) {
        sizeCache.set(key, measure(job.id, job.depth, job.inherited, job.side));
        continue;
      }
      pending.push({ ...job, childrenReady: true });
      const layout = effectiveLayout(job.id, job.depth, job.inherited, job.side);
      const schedule = (ids: string[], inherited: MindLayout, side: Side) => {
        for (const id of ids) pending.push({ id, depth: job.depth + 1, inherited, side });
      };
      if (layout === 'both') {
        const { rightKids, leftKids } = partitionBoth(children);
        schedule(rightKids, 'both', 'right');
        schedule(leftKids, 'both', 'left');
      } else if (layout === 'down') schedule(children, 'down', job.side);
      else if (layout === 'tree') schedule(children, 'tree', 'right');
      else {
        const dir = layout === 'left' ? 'left' : 'right';
        schedule(children, dir, dir);
      }
    }
    return measured(id, depth, inherited, side);
  }

  const placements: Array<LayoutNode & { topicView: TopicView }> = [];
  function placeNode(
    id: string, x: number, y: number, side: TopicView['side'], depth: number, color: string,
    inherited: MindLayout, fromPort?: Port, toPort?: Port, route: 'curve' | 'elbow' | 'straight' = 'curve',
    hiddenEdge = false,
  ) {
    const original = tree.topics.get(id)!;
    const children = tree.children.get(id) ?? [];
    const dirSide: Side = side === 'left' ? 'left' : 'right';
    const childLayout = effectiveLayout(id, depth, inherited, dirSide);
    const prog = progressMap.get(id)!;
    const node = {
      ...original, x, y, size: sizes.get(id), shape: 'process', rotation: undefined,
      topicView: {
        depth, side, color, children: children.length, descendants: totals.get(id)!,
        layout: childLayout, ...(prog.total > 0 ? { progress: prog } : undefined),
      },
    } satisfies LayoutNode;
    projected.set(id, node);
    const parentEdge = tree.incoming.get(id);
    if (parentEdge && fromPort && toPort) {
      edgeMeta.set(graphEdgeId(parentEdge), { sourcePort: fromPort, targetPort: toPort, route, color, hidden: hiddenEdge });
    }
    if (children.length && !original.topic?.collapsed) placements.push(node);
  }

  function placeChildren(node: LayoutNode & { topicView: TopicView }) {
    const { depth, color, layout: childLayout } = node.topicView;
    const children = tree.children.get(node.id)!;
    if (childLayout === 'both') {
      const { rightKids, leftKids } = partitionBoth(children);
      const branchColor = depth ? color : undefined;
      siblingsHorizontal(rightKids, node, 'right', depth + 1, 'both', branchColor);
      siblingsHorizontal(leftKids, node, 'left', depth + 1, 'both', branchColor);
    } else if (childLayout === 'down') {
      siblingsDown(children, node, depth + 1, 'down', depth ? color : undefined);
    } else if (childLayout === 'tree') {
      siblingsTree(children, node, depth + 1, 'tree', depth ? color : undefined);
    } else if (childLayout === 'fishbone' && depth === 0) {
      siblingsFishbone(children, node);
    } else {
      const nextSide: Side = childLayout === 'left' ? 'left' : 'right';
      siblingsHorizontal(children, node, nextSide, depth + 1, childLayout, depth ? color : undefined);
    }
  }

  function siblingsHorizontal(
    ids: string[], parent: LayoutNode, side: Side, depth: number, inherited: MindLayout, color?: string,
  ) {
    if (!ids.length) return;
    const parentSize = parent.size!;
    const childSizes = ids.map(id => subSize(id, depth, inherited, side));
    let top = parent.y + (parentSize.height - childSizes.reduce((a, b) => a + b.height, 0) - Math.max(0, ids.length - 1) * verticalGap) / 2;
    const gap = depth === 1 ? branchGap(ids.length) : horizontalGap;
    ids.forEach((id, index) => {
      const original = tree.topics.get(id)!;
      const size = sizes.get(id)!;
      const { width: spanW, height: spanH } = childSizes[index];
      const childLayout = effectiveLayout(id, depth, inherited, side);
      const tone = color ?? branchColors.get(id) ?? tones[0];
      const towardParent = childLayout === 'down' || childLayout === 'both'
        ? Math.max(0, (spanW - size.width) / 2)
        : childLayout === 'tree' && side === 'left'
          ? Math.max(0, spanW - size.width)
          : 0;
      const left = side === 'left'
        ? parent.x - size.width - gap - towardParent
        : parent.x + parentSize.width + gap + towardParent;
      const bTop = original.topic?.boundary ? (original.topic.boundary.label ? 34 : 16) : 0;
      const nodeY = childLayout === 'down' || childLayout === 'tree'
        ? top + bTop
        : top + (spanH - size.height) / 2;
      placeNode(id, left, nodeY, side, depth, tone, inherited, side, side === 'left' ? 'right' : 'left', 'curve');
      top += spanH + verticalGap;
    });
  }

  function siblingsDown(ids: string[], parent: LayoutNode, depth: number, inherited: MindLayout, color?: string) {
    if (!ids.length) return;
    const parentSize = parent.size!;
    const widths = ids.map(id => subSize(id, depth, inherited, 'right').width);
    const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, ids.length - 1) * 26;
    let left = parent.x + (parentSize.width - totalW) / 2;
    const gapY = depth === 1 ? 56 : 44;
    ids.forEach((id, index) => {
      const size = sizes.get(id)!;
      const spanW = widths[index];
      const tone = color ?? branchColors.get(id) ?? tones[0];
      const x = left + (spanW - size.width) / 2;
      const y = parent.y + parentSize.height + gapY;
      placeNode(id, x, y, 'down', depth, tone, inherited, 'bottom', 'top', 'curve');
      left += spanW + 26;
    });
  }

  function siblingsTree(ids: string[], parent: LayoutNode, depth: number, inherited: MindLayout, color?: string) {
    if (!ids.length) return;
    const parentSize = parent.size!;
    const indent = 38;
    let top = parent.y + parentSize.height + (depth === 1 ? 32 : 18);
    for (const id of ids) {
      const original = tree.topics.get(id)!;
      const boundaryTop = original.topic?.boundary ? (original.topic.boundary.label ? 30 : 16) : 0;
      top += boundaryTop;
      const tone = color ?? branchColors.get(id) ?? tones[0];
      const x = parent.x + indent;
      const spanH = subSize(id, depth, inherited, 'right').height;
      placeNode(id, x, top, 'tree', depth, tone, inherited, 'bottom', 'left', 'elbow');
      top += spanH - boundaryTop + 14;
    }
  }

  function siblingsFishbone(ids: string[], root: LayoutNode) {
    const rootSize = root.size!;
    const spineY = root.y + rootSize.height / 2;
    let upperX = root.x - 86;
    let lowerX = root.x - 148;
    ids.forEach((id, index) => {
      const upper = index % 2 === 0;
      const tone = branchColors.get(id) ?? tones[0];
      const size = sizes.get(id)!;
      const sub = subSize(id, 1, 'fishbone', 'left');
      const childLayout = effectiveLayout(id, 1, 'fishbone', 'left');
      const extraRight = childLayout === 'down' || childLayout === 'both'
        ? Math.max(0, (sub.width - size.width) / 2)
        : childLayout === 'tree'
          ? Math.max(0, sub.width - size.width)
          : 0;
      const curX = upper ? upperX : lowerX;
      const x = curX - size.width - extraRight;
      const topDown = childLayout === 'down' || childLayout === 'tree';
      const y = upper
        ? spineY - 48 - sub.height + (topDown ? 0 : (sub.height - size.height) / 2)
        : spineY + 48 + (topDown ? 0 : (sub.height - size.height) / 2);
      placeNode(id, x, y, 'left', 1, tone, 'fishbone', 'left', upper ? 'bottom' : 'top', 'straight', true);
      const advance = Math.max(size.width + 54, sub.width + 44);
      if (upper) upperX -= advance;
      else lowerX -= advance;
    });
  }

  for (const id of tree.roots) {
    const root = tree.topics.get(id)!;
    const layout = topicLayout(root);
    placeNode(id, root.x, root.y, layout === 'left' ? 'left' : 'right', 0, tones[0], layout);
  }
  for (const node of placements) placeChildren(node);

  const nodes = block.nodes.flatMap(node => {
    const entry = projected.get(node.id);
    return entry ? [entry] : tree.topics.has(node.id) ? [] : [fitLabel(node)];
  });
  const visible = new Set(nodes.map(node => node.id));
  const edges: GraphEdge[] = block.edges.flatMap((edge): GraphEdge[] => {
    if ((typeof edge.source === 'string' && !visible.has(edge.source)) || (typeof edge.target === 'string' && !visible.has(edge.target))) return [];
    if (!isBranch(block, edge)) {
      const fromNode = typeof edge.source === 'string' ? projected.get(edge.source) : undefined;
      const toNode = typeof edge.target === 'string' ? projected.get(edge.target) : undefined;
      // Only a link between two topics is a mind-map relation and gets its dashed curve. An ordinary connector that
      // shares the board with a mind map keeps the look it was given.
      if (!fromNode || !toNode) return [edge];
      const inferred = relationPorts(fromNode, toNode);
      return [{
        ...edge,
        branch: false,
        route: edge.route ?? 'curve',
        arrows: edge.arrows ?? 'end',
        sourcePort: edge.sourcePort ?? inferred.sourcePort,
        targetPort: edge.targetPort ?? inferred.targetPort,
        style: { dashed: true, weight: 1.65, ...edge.style },
      }];
    }
    if (typeof edge.target !== 'string') return [];
    const end = projected.get(edge.target);
    const parent = tree.incoming.get(edge.target);
    if (!end?.topicView || !parent || graphEdgeId(parent) !== graphEdgeId(edge)) return [];
    const meta = edgeMeta.get(graphEdgeId(edge));
    return [{
      ...edge,
      branch: true,
      route: meta?.route ?? 'curve',
      arrows: 'none' as const,
      sourcePort: meta?.sourcePort ?? (end.topicView.side === 'left' ? 'left' : 'right'),
      targetPort: meta?.targetPort ?? (end.topicView.side === 'left' ? 'right' : 'left'),
      style: meta?.hidden
        ? { ...edge.style, stroke: 'transparent', weight: 0 }
        : { ...edge.style, stroke: meta?.color ?? end.topicView.color, weight: 1.8 },
    }];
  });
  return { nodes, edges };
}

export function graphBounds(block: GraphBlock) {
  const { nodes, edges } = layoutGraph(block);
  const lookup = new Map(nodes.map(node => [node.id, node]));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  function include({ x, y }: Point) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  for (const node of nodes) {
    const rect = nodeRect(node);
    include(rect);
    include({ x: rect.x + rect.width, y: rect.y + rect.height });
  }
  for (const edge of edges) {
    const from = resolveEnd(edge.source, edge.sourcePort ?? 'right', lookup);
    const to = resolveEnd(edge.target, edge.targetPort ?? 'left', lookup);
    if (!from || !to) continue;
    const geometry = edgeGeometry(edge, from, to, block.kind);
    include(from);
    include(to);
    include(geometry.center);
    for (const point of geometry.polyline) include(point);
    if (edge.bend) include(edge.bend);
  }
  const { boundaries, summaries, spines } = layoutDecorations(block, nodes);
  for (const boundary of boundaries) {
    include(boundary.rect);
    include({ x: boundary.rect.x + boundary.rect.width, y: boundary.rect.y + boundary.rect.height });
  }
  for (const spine of spines) {
    include({ x: spine.x1 - 16, y: spine.y1 - 8 });
    include({ x: spine.x2, y: spine.y2 + 8 });
    for (const rib of spine.ribs) {
      include({ x: rib.x1, y: rib.y1 });
      include({ x: rib.x2, y: rib.y2 });
    }
  }
  for (const summary of summaries) {
    include({ x: summary.x1, y: summary.y1 });
    include({ x: summary.x2, y: summary.y2 });
    include({ x: summary.tipX, y: summary.tipY });
    include(summary.labelRect);
    include({ x: summary.labelRect.x + summary.labelRect.width, y: summary.labelRect.y + summary.labelRect.height });
  }
  return Number.isFinite(left) ? { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) } : null;
}

export function layoutDecorations(block: GraphBlock, projected: LayoutNode[]): {
  boundaries: LayoutBoundary[];
  summaries: LayoutSummary[];
  spines: LayoutSpine[];
} {
  const boundaries: LayoutBoundary[] = [];
  const summaries: LayoutSummary[] = [];
  const spines: LayoutSpine[] = [];
  const byId = new Map(projected.map(node => [node.id, node]));
  const tree = topicTree(block);

  const visibleSubtree = (rootId: string) => {
    const result: LayoutNode[] = [];
    const pending = [rootId];
    for (const id of pending) {
      const node = byId.get(id);
      if (!node) continue;
      result.push(node);
      if (!node.topic?.collapsed) {
        for (const child of tree.children.get(id) ?? []) pending.push(child);
      }
    }
    return result;
  };

  for (const node of projected) {
    if (node.topic?.boundary) {
      const members = visibleSubtree(node.id);
      if (members.length) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const member of members) {
          const { width, height } = nodeSize(member);
          minX = Math.min(minX, member.x);
          minY = Math.min(minY, member.y);
          maxX = Math.max(maxX, member.x + width);
          maxY = Math.max(maxY, member.y + height);
        }
        const pad = 16;
        const topPad = node.topic.boundary.label ? 34 : pad;
        boundaries.push({
          id: node.id,
          label: node.topic.boundary.label,
          color: node.topic.boundary.color ?? node.topicView?.color ?? tones[0],
          rect: { x: minX - pad, y: minY - topPad, width: maxX - minX + pad * 2, height: maxY - minY + topPad + pad },
        });
      }
    }

    const childrenIds = tree.children.get(node.id) ?? [];
    if (node.topicView?.depth === 0 && node.topicView.layout === 'fishbone' && !node.topic?.collapsed && childrenIds.length) {
      const rootSize = nodeSize(node);
      const spineY = node.y + rootSize.height / 2;
      const ribs: LayoutSpine['ribs'] = [];
      let minSpineX = node.x - 90;
      for (const childId of childrenIds) {
        const child = byId.get(childId);
        if (!child) continue;
        const childSize = nodeSize(child);
        const childCenterX = child.x + childSize.width / 2;
        const upper = child.y + childSize.height / 2 < spineY;
        const anchorY = upper ? child.y + childSize.height : child.y;
        const spineAnchorX = Math.min(node.x - 24, child.x + childSize.width + 40);
        minSpineX = Math.min(minSpineX, spineAnchorX - 40);
        ribs.push({
          x1: spineAnchorX,
          y1: spineY,
          x2: childCenterX,
          y2: anchorY,
          color: child.topicView?.color ?? tones[0],
        });
      }
      if (ribs.length) {
        spines.push({
          id: node.id,
          x1: minSpineX,
          y1: spineY,
          x2: node.x,
          y2: spineY,
          color: node.topicView.color ?? tones[0],
          ribs,
        });
      }
    }

    if (node.topic?.summary && !node.topic.collapsed && childrenIds.length) {
      const members = childrenIds.flatMap(visibleSubtree);
      if (members.length) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const member of members) {
          const { width, height } = nodeSize(member);
          minX = Math.min(minX, member.x);
          minY = Math.min(minY, member.y);
          maxX = Math.max(maxX, member.x + width);
          maxY = Math.max(maxY, member.y + height);
        }
        const color = node.topicView?.color ?? tones[0];
        const layout = node.topicView?.layout ?? 'right';
        const label = node.topic.summary;
        const labelWidth = summaryBoxWidth(label);
        const labelHeight = 30;
        const nodeCenterX = node.x + nodeSize(node).width / 2;
        if (layout === 'down') {
          const y1 = maxY + 14;
          const tipY = y1 + 14;
          const midX = (minX + maxX) / 2;
          summaries.push({
            id: node.id, label, color, side: 'bottom',
            x1: minX + 6, y1, x2: maxX - 6, y2: y1, tipX: midX, tipY,
            labelRect: { x: midX - labelWidth / 2, y: tipY + 6, width: labelWidth, height: labelHeight },
          });
        } else if ((minX + maxX) / 2 < nodeCenterX || layout === 'left' || layout === 'fishbone') {
          const x1 = minX - 16;
          const tipX = x1 - 14;
          const midY = (minY + maxY) / 2;
          summaries.push({
            id: node.id, label, color, side: 'left',
            x1, y1: minY + 4, x2: x1, y2: maxY - 4, tipX, tipY: midY,
            labelRect: { x: tipX - labelWidth - 8, y: midY - labelHeight / 2, width: labelWidth, height: labelHeight },
          });
        } else {
          const x1 = maxX + 16;
          const tipX = x1 + 14;
          const midY = (minY + maxY) / 2;
          summaries.push({
            id: node.id, label, color, side: 'right',
            x1, y1: minY + 4, x2: x1, y2: maxY - 4, tipX, tipY: midY,
            labelRect: { x: tipX + 8, y: midY - labelHeight / 2, width: labelWidth, height: labelHeight },
          });
        }
      }
    }
  }

  return { boundaries, summaries, spines };
}

export function topicLayout(node: GraphNode): MindLayout {
  return node.topic?.layout ?? 'right';
}

export type ParsedTopicItem = {
  label: string;
  todo?: 'open' | 'done';
  topic?: MindTopic;
  children: ParsedTopicItem[];
};

/** Parses multi-line indented Markdown / bulleted text into nested mind-map topics; returns null for single-line text. */
export function parseMarkdownTopics(text: string): ParsedTopicItem[] | null {
  const exported = /(?:^|\n)<!-- nolora-topics ([^\r\n]+) -->\s*$/.exec(text);
  if (exported) {
    const outline = text.slice(0, exported.index);
    let block;
    try { block = readBlock(decodeURIComponent(exported[1])); } catch { /* Use the outline if the annotation was damaged. */ }
    if (block?.kind === 'mind') {
      const tree = topicTree(block);
      if (outline.replace(/\r\n?/g, '\n').trimEnd() === markdownOutline(tree).trimEnd()) {
        const items = new Map<string, ParsedTopicItem>([...tree.topics].map(([id, node]) => [id, {
          label: node.label, todo: node.topic?.todo, topic: node.topic, children: [],
        }]));
        for (const [id, children] of tree.children) items.get(id)!.children = children.map(child => items.get(child)!);
        return tree.roots.map(id => items.get(id)!);
      }
    }
    text = outline;
  }
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim().length > 0);
  if (rawLines.length < 2) return null;

  const entries = rawLines.map(raw => {
    const expanded = raw.replace(/\t/g, '  ');
    const indent = expanded.match(/^(\s*)/)?.[1].length ?? 0;
    let body = expanded.trim();
    let headingLevel = 0;
    const headingMatch = body.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      headingLevel = headingMatch[1].length;
      body = headingMatch[2].trim();
    } else {
      body = body.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    }
    let todo: 'open' | 'done' | undefined;
    const taskMatch = body.match(/^\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      todo = taskMatch[1].toLowerCase() === 'x' ? 'done' : 'open';
      body = taskMatch[2].trim();
    }
    return { headingLevel, indent, label: body.slice(0, 160), todo };
  }).filter(item => item.label);

  if (entries.length < 2) return null;

  // A loop, not `Math.min(...indents)`: a long paste has more lines than a call can take as arguments.
  let minIndent = Infinity;
  for (const entry of entries) if (!entry.headingLevel) minIndent = Math.min(minIndent, entry.indent);
  // Headings rank by level and every list line ranks below all of them, by its indent: lines with the same indent
  // are siblings, a deeper one nests under the line above, and a list under a heading nests under that heading.
  const listRank = 1000;
  const stack: { rank: number; node: ParsedTopicItem }[] = [];
  const roots: ParsedTopicItem[] = [];

  for (const entry of entries) {
    const rank = entry.headingLevel ? entry.headingLevel - 1 : listRank + entry.indent - minIndent;
    const node: ParsedTopicItem = { label: entry.label, ...(entry.todo ? { todo: entry.todo } : undefined), children: [] };
    while (stack.length && stack[stack.length - 1].rank >= rank) stack.pop();
    if (stack.length) stack[stack.length - 1].node.children.push(node);
    else roots.push(node);
    stack.push({ rank, node });
  }
  return roots;
}

function markdownOutline(tree: ReturnType<typeof topicTree>) {
  const lines: string[] = [];
  const pending = tree.roots.map(id => ({ id, depth: 0, summary: false })).reverse();
  while (pending.length) {
    const { id, depth, summary } = pending.pop()!;
    const node = tree.topics.get(id)!;
    const indent = '  '.repeat(depth);
    if (summary) { lines.push(`${indent}  - **概要**：${node.topic!.summary}`); continue; }
    const todoPrefix = node.topic?.todo === 'done' ? '[x] ' : node.topic?.todo === 'open' ? '[ ] ' : '';
    const tags = node.topic?.tags?.length ? ' ' + node.topic.tags.map(tag => '#' + tag).join(' ') : '';
    const link = node.topic?.link ? ` ([链接](${node.topic.link}))` : '';
    const heading = depth === 0 ? `# ${todoPrefix}${node.label || '中心主题'}` : `${indent}- ${todoPrefix}${node.label || '新主题'}${tags}${link}`;
    lines.push(heading);
    if (depth === 0 && (tags || link)) {
      lines.push(`${tags.trim()} ${link.trim()}`.trim());
    }
    if (node.topic?.note) {
      for (const noteLine of node.topic.note.split('\n')) lines.push(`${indent}  > ${noteLine}`);
    }
    if (node.topic?.boundary?.label) {
      lines.push(`${indent}  <!-- 外框：${node.topic.boundary.label} -->`);
    }
    if (node.topic?.summary) pending.push({ id, depth, summary: true });
    const children = tree.children.get(id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) pending.push({ id: children[i], depth: depth + 1, summary: false });
  }
  return lines.join('\n') + '\n';
}

/** Exports a readable outline and retains its topic metadata for an unmodified paste back into Nolora. */
export function mindToMarkdown(block: GraphBlock): string {
  const tree = topicTree(block);
  const outline = markdownOutline(tree);
  if (!tree.roots.length) return outline;
  const topics: GraphBlock = {
    version: 1, kind: 'mind',
    nodes: [...tree.topics.values()].map(({ id, label, topic }) => ({ id, label, topic, shape: 'process', x: 0, y: 0 })),
    edges: [...tree.incoming.values()].map(({ source, target }) => ({ source, target })),
  };
  return outline + `\n<!-- nolora-topics ${encodeURIComponent(JSON.stringify(topics))} -->\n`;
}
