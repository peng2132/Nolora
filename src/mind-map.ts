import { graphEdgeId, type GraphBlock, type GraphEdge, type GraphNode, type MindLayout, type Point } from './note-blocks';

type Side = 'left' | 'right';
export type TopicAction = 'child' | 'sibling' | 'parent';
export type TopicView = { depth: number; side: Side; color: string; children: number; descendants: number };
export type LayoutNode = GraphNode & { topicView?: TopicView };

const tones = ['#4e896d', '#746db0', '#bc785a', '#478397', '#956e97', '#a18448'] as const;
const horizontalGap = 58;
const verticalGap = 19;

export function isTopic(block: GraphBlock, node: GraphNode) {
  return block.kind === 'mind' || !!node.topic;
}

export function isBranch(block: GraphBlock, edge: GraphEdge) {
  return block.kind === 'mind' || edge.branch === true;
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
  for (let i = 0; i < members.length; i++) members.push(...(children.get(members[i]) ?? []));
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
  return { next: { ...block, nodes, edges }, id: node.id };
}

export function topicMove(block: GraphBlock, id: string, relativeTo: string, mode: 'child' | 'before' | 'after') {
  const tree = topicTree(block);
  const old = tree.incoming.get(id);
  const neighbor = tree.incoming.get(relativeTo);
  const parent = mode === 'child' ? relativeTo : neighbor?.source;
  if (!old || !parent || id === relativeTo || !tree.topics.has(parent)
    || topicFamily(tree.children, id).includes(parent)) return;
  const edges = block.edges.filter(edge => graphEdgeId(edge) !== graphEdgeId(old));
  const next = { ...old, id: graphEdgeId(old), source: parent, branch: true };
  if (mode === 'child') edges.push(next);
  else {
    const at = edges.findIndex(edge => graphEdgeId(edge) === graphEdgeId(neighbor!));
    edges.splice(at + (mode === 'after' ? 1 : 0), 0, next);
  }
  const nodes = block.nodes.map(node => node.id === parent && node.topic?.collapsed
    ? { ...node, topic: { ...node.topic, collapsed: false } } : node);
  return { ...block, nodes, edges };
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

function topicDimensions(node: GraphNode, root: boolean) {
  const textWidth = Array.from(node.label || '新主题', letterWidth).reduce((total, width) => total + width, 0);
  const width = Math.min(260, Math.max(root ? 136 : 86, Math.ceil(textWidth + (root ? 40 : 30))));
  const lines = topicLines(node.label, width - (root ? 34 : 25)).length;
  return { width, height: Math.max(root ? 48 : 37, lines * 19 + 16) };
}

export function layoutGraph(block: GraphBlock): { nodes: LayoutNode[]; edges: GraphEdge[] } {
  if (block.kind !== 'mind' && !block.nodes.some(node => node.topic)) return { nodes: block.nodes, edges: block.edges };
  const tree = topicTree(block);
  const sizes = new Map([...tree.topics].map(([id, node]) => [id, topicDimensions(node, !tree.incoming.has(id))]));
  const projected = new Map<string, LayoutNode>();
  const spans = new Map<string, number>();
  const totals = new Map<string, number>();
  const spread = (children: string[], metric: (id: string) => number) =>
    children.reduce((sum, id) => sum + metric(id), 0) + Math.max(0, children.length - 1) * verticalGap;

  function descendants(id: string): number {
    const memo = totals.get(id);
    if (memo !== undefined) return memo;
    const count = (tree.children.get(id) ?? []).reduce((total, next) => total + 1 + descendants(next), 0);
    totals.set(id, count);
    return count;
  }
  function span(id: string): number {
    const memo = spans.get(id);
    if (memo !== undefined) return memo;
    const node = tree.topics.get(id)!;
    const height = Math.max(sizes.get(id)!.height, node.topic?.collapsed ? 0 : spread(tree.children.get(id) ?? [], span));
    spans.set(id, height);
    return height;
  }
  function siblings(ids: string[], parent: LayoutNode, side: Side, depth: number, color?: string) {
    const parentSize = parent.size!;
    let top = parent.y + (parentSize.height - spread(ids, span)) / 2;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i], size = sizes.get(id)!;
      const left = side === 'left' ? parent.x - size.width - horizontalGap : parent.x + parentSize.width + horizontalGap;
      place(id, left, top + (span(id) - size.height) / 2, side, depth, color ?? tones[(i + (side === 'left' ? 3 : 0)) % tones.length]);
      top += span(id) + verticalGap;
    }
  }
  function place(id: string, x: number, y: number, side: Side, depth: number, color: string) {
    const original = tree.topics.get(id)!;
    const children = tree.children.get(id) ?? [];
    const node: LayoutNode = { ...original, x, y, size: sizes.get(id), shape: 'process', rotation: undefined,
      topicView: { depth, side, color, children: children.length, descendants: descendants(id) } };
    projected.set(id, node);
    if (original.topic?.collapsed || !children.length) return;
    if (depth === 0 && original.topic?.layout === 'both') {
      siblings(children.filter((_, index) => index % 2 === 0), node, 'right', 1);
      siblings(children.filter((_, index) => index % 2 !== 0), node, 'left', 1);
    } else {
      siblings(children, node, side, depth + 1, depth ? color : undefined);
    }
  }
  for (const id of tree.roots) {
    const root = tree.topics.get(id)!;
    place(id, root.x, root.y, 'right', 0, tones[0]);
  }

  const nodes = block.nodes.flatMap(node => {
    const entry = projected.get(node.id);
    return entry ? [entry] : tree.topics.has(node.id) ? [] : [node];
  });
  const visible = new Set(nodes.map(node => node.id));
  const edges = block.edges.flatMap(edge => {
    if ((typeof edge.source === 'string' && !visible.has(edge.source)) || (typeof edge.target === 'string' && !visible.has(edge.target))) return [];
    if (!isBranch(block, edge)) return [edge];
    if (typeof edge.target !== 'string') return [];
    const end = projected.get(edge.target);
    const parent = tree.incoming.get(edge.target);
    if (!end?.topicView || !parent || graphEdgeId(parent) !== graphEdgeId(edge)) return [];
    const { side, color } = end.topicView;
    return [{ ...edge, branch: true, route: 'curve' as const, arrows: 'none' as const, sourcePort: side,
      targetPort: side === 'left' ? 'right' as const : 'left' as const, style: { ...edge.style, stroke: color, weight: 1.8 } }];
  });
  return { nodes, edges };
}

export function topicLayout(node: GraphNode): MindLayout {
  return node.topic?.layout ?? 'right';
}
