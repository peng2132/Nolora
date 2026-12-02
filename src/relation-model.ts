import { folderName, noteName, type Relations } from './types';

export const relationDefaults = {
  arrows: true,
  textFadeThreshold: 0.00,
  nodeSize: 1.00,
  linkThickness: 1.00,
  centerForce: 0.52,
  repelForce: 10.00,
  linkForce: 0.52,
  linkDistance: 250,
};

export interface RelationLayout {
  radii: number[];
  groups: number[];
  edges: Relations['edges'];
  center: number;
}

export function neighborLists(data: Relations) {
  const adjacent = data.nodes.map(() => new Set<number>());
  const outgoing = data.nodes.map(() => [] as number[]);
  data.edges.forEach(([source, target], index) => {
    adjacent[source].add(target);
    adjacent[target].add(source);
    outgoing[source].push(index);
  });
  const byPath = new Map<string, number>();
  const roots = data.nodes.map((note, i) => {
    if (!byPath.has(note.path)) byPath.set(note.path, i);
    return folderName(note.path).split('/')[0];
  });
  const groups = new Map([...new Set(roots.filter(Boolean))].sort().map((folder, i) => [folder, i + 1]));
  return { adjacent, outgoing, byPath, groupIds: roots.map(root => groups.get(root) ?? 0) };
}

export function sameRelations(before: Relations | null, after: Relations) {
  return before !== null && before.nodes.length === after.nodes.length && before.edges.length === after.edges.length
    && before.nodes.every((node, i) => node.path === after.nodes[i].path && node.title === after.nodes[i].title)
    && before.edges.every(([source, target], i) => source === after.edges[i][0] && target === after.edges[i][1]);
}

export type RelationPlot = ReturnType<typeof relationPlot>;

export function relationPlot(data: Relations, neighbors: ReturnType<typeof neighborLists>, centerPath: string | null, depth: number, isolated: boolean) {
  const center = centerPath === null ? -1 : neighbors.byPath.get(centerPath) ?? -1;
  const included = new Set<number>();
  if (center !== -1) {
    included.add(center);
    let frontier = [center];
    for (let level = 0; level < depth && frontier.length; level++) {
      const next: number[] = [];
      for (const node of frontier) for (const neighbor of neighbors.adjacent[node]) {
        if (!included.has(neighbor)) {
          included.add(neighbor);
          next.push(neighbor);
        }
      }
      frontier = next;
    }
  }
  const remap = new Map<number, number>();
  const local = centerPath === null ? null : [...included].sort((a, b) => a - b);
  const nodes = [];
  for (const i of local ?? data.nodes.keys()) {
    if (local === null && !isolated && !neighbors.adjacent[i].size) continue;
    const note = data.nodes[i];
    const title = note.title || noteName(note.path);
    const chars = Array.from(title);
    remap.set(i, nodes.length);
    const group = neighbors.groupIds[i];
    nodes.push({ ...note, title, label: chars.length > 23 ? chars.slice(0, 23).join('') + '…' : title,
      search: (title + '\n' + note.path).normalize('NFC').toLowerCase(),
      group, color: group ? 1 + (group - 1) % 5 : 0 });
  }
  const edges: Relations['edges'] = [];
  const incoming = new Uint32Array(nodes.length);
  const connected = nodes.map(() => new Set<number>());
  // Keep host edge order, including incoming links and duplicate edges.
  const edgeIndices = local === null ? data.edges.keys() : local.flatMap(i => neighbors.outgoing[i]).sort((a, b) => a - b);
  for (const index of edgeIndices) {
    const [from, to] = data.edges[index];
    const source = remap.get(from);
    const target = remap.get(to);
    if (source === undefined || target === undefined) continue;
    edges.push([source, target]);
    incoming[target]++;
    connected[source].add(target);
    connected[target].add(source);
  }
  const radii = connected.map((links, i) => (3.2 + Math.min(6, Math.sqrt(links.size + incoming[i]) * 1.1)) * relationDefaults.nodeSize);
  const labels = nodes.map((_, i) => i).sort((a, b) => radii[b] - radii[a]);
  const layout: RelationLayout = { edges, radii, groups: nodes.map(node => node.group), center: remap.get(center) ?? -1 };
  return { nodes, edges, incoming, connected, labels, layout };
}

/** A wheel event as both graph canvases read it: zoom by `zoom` around the pointer, or pan the view by `x`, `y` pixels. */
export type WheelMove = { zoom: number } | { x: number; y: number };

/** WebKit on macOS sends a slow mouse-wheel notch as a tenth of a 40 px line. Trackpad deltas are plain pixels. */
const notch = 4.000244140625;

/** Whether the first event of a gesture comes from a physical mouse wheel rather than a two-finger trackpad scroll. */
function mouseWheel(event: WheelEvent) {
  if (event.deltaMode !== 0) return true;
  // Mouse wheels move on one axis; a trackpad scroll practically never starts perfectly straight.
  if (event.deltaX !== 0 || event.deltaY === 0) return false;
  const legacy = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  // Chromium and WebView2 report a mouse notch as 120.
  if (legacy && legacy % 120 === 0) return true;
  const size = Math.abs(event.deltaY);
  if (!Number.isInteger(size)) {
    const lines = size / notch;
    return lines >= .9 && Math.abs(lines - Math.round(lines)) < 1e-3;
  }
  // A trackpad gesture opens with small steps; a whole notch of an accelerated wheel is large at once.
  return size >= 40;
}

/**
 * The wheel rule shared by the classic and the star view: a pinch (a wheel event with ctrlKey) and ⌘/Ctrl + wheel
 * zoom, a mouse wheel zooms, a two-finger trackpad scroll pans. A gesture keeps the meaning its first event gave it,
 * so a swipe that speeds up does not turn into a zoom half way. `page` is the height a page-mode delta stands for.
 */
export function wheelReader() {
  let zooming = false, last = -Infinity;
  return (event: WheelEvent, page: number): WheelMove => {
    if (event.timeStamp - last > 160) zooming = mouseWheel(event);
    last = event.timeStamp;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? page : 1;
    if (zooming || event.ctrlKey || event.metaKey) {
      let delta = Math.max(-160, Math.min(160, event.deltaY * unit));
      // A slow notch on macOS is a tenth of a line; each one should still visibly zoom, by about 5 %.
      if (zooming && !event.ctrlKey && !event.metaKey && delta) delta = Math.sign(delta) * Math.max(20, Math.abs(delta));
      return { zoom: Math.exp(-delta * (event.ctrlKey ? .009 : .0025)) };
    }
    return { x: event.deltaX * unit, y: event.deltaY * unit };
  };
}

export function initialPositions(count: number) {
  const positions = new Float32Array(count * 2);
  for (let i = 1; i < count; i++) {
    const radius = 24 * Math.sqrt(i);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    positions[i * 2] = Math.cos(angle) * radius;
    positions[i * 2 + 1] = Math.sin(angle) * radius;
  }
  return positions;
}
