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
  const neighbors = data.nodes.map(() => new Set<number>());
  for (const [source, target] of data.edges) {
    neighbors[source].add(target);
    neighbors[target].add(source);
  }
  return neighbors;
}

export function sameRelations(before: Relations | null, after: Relations) {
  return before !== null && before.nodes.length === after.nodes.length && before.edges.length === after.edges.length
    && before.nodes.every((node, i) => node.path === after.nodes[i].path && node.title === after.nodes[i].title)
    && before.edges.every(([source, target], i) => source === after.edges[i][0] && target === after.edges[i][1]);
}

export type RelationPlot = ReturnType<typeof relationPlot>;

export function relationPlot(data: Relations, neighbors: ReturnType<typeof neighborLists>, centerPath: string | null, depth: number, isolated: boolean) {
  const roots = data.nodes.map(note => folderName(note.path).split('/')[0]);
  const groups = new Map([...new Set(roots.filter(Boolean))].sort().map((folder, index) => [folder, index + 1]));
  const center = centerPath === null ? -1 : data.nodes.findIndex(node => node.path === centerPath);
  const included = new Set<number>();
  if (center !== -1) {
    included.add(center);
    let frontier = [center];
    for (let level = 0; level < depth && frontier.length; level++) {
      const next: number[] = [];
      for (const node of frontier) for (const neighbor of neighbors[node]) {
        if (!included.has(neighbor)) {
          included.add(neighbor);
          next.push(neighbor);
        }
      }
      frontier = next;
    }
  }
  const remap = new Map<number, number>();
  const nodes = data.nodes.flatMap((note, i) => {
    if (centerPath !== null ? !included.has(i) : !isolated && !neighbors[i].size) return [];
    const title = note.title || noteName(note.path);
    const chars = Array.from(title);
    remap.set(i, remap.size);
    const group = groups.get(roots[i]) ?? 0;
    return [{ ...note, title, label: chars.length > 23 ? chars.slice(0, 23).join('') + '…' : title,
      search: (title + '\n' + note.path).normalize('NFC').toLowerCase(),
      group, color: group ? 1 + (group - 1) % 5 : 0 }];
  });
  const edges: Relations['edges'] = [];
  const incoming = new Uint32Array(nodes.length);
  const connected = nodes.map(() => new Set<number>());
  for (const [from, to] of data.edges) {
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
