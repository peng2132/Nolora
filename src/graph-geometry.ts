import { nodeSize, ports, type GraphBlock, type GraphEdge, type GraphKind, type GraphNode, type Point, type Port } from './note-blocks';
import { layoutGraph } from './mind-map';

export const portVector: Record<Port, Point> = {
  top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 },
};

export function rotate(point: Point, degrees: number): Point {
  if (!degrees) return point;
  const angle = degrees * Math.PI / 180;
  const sin = Math.sin(angle), cos = Math.cos(angle);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

export function nodeCenter(node: GraphNode): Point {
  const { width, height } = nodeSize(node);
  return { x: node.x + width / 2, y: node.y + height / 2 };
}

export function nodePort(node: GraphNode, port: Port) {
  const { width, height } = nodeSize(node);
  const vector = portVector[port];
  const offset = rotate({ x: vector.x * width / 2, y: vector.y * height / 2 }, node.rotation ?? 0);
  return { x: width / 2 + offset.x, y: height / 2 + offset.y, side: direction(offset) };
}

export function direction(delta: Point): Port {
  if (Math.abs(delta.x) >= Math.abs(delta.y)) return delta.x >= 0 ? 'right' : 'left';
  return delta.y >= 0 ? 'bottom' : 'top';
}

export function opposite(port: Port): Port {
  return ports[(ports.indexOf(port) + 2) % ports.length];
}

export type EdgeEnd = Point & { side?: Port };

export function resolveEnd(end: GraphEdge['source'], port: Port, nodes: ReadonlyMap<string, GraphNode>): EdgeEnd | undefined {
  if (typeof end !== 'string') return end;
  const node = nodes.get(end);
  if (!node) return undefined;
  const at = nodePort(node, port);
  return { x: node.x + at.x, y: node.y + at.y, side: at.side };
}

function outward(at: Point, side: Port, distance: number): Point {
  const vector = portVector[side];
  return { x: at.x + vector.x * distance, y: at.y + vector.y * distance };
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function xy(point: Point) { return point.x + ' ' + point.y; }
function length(a: Point, b: Point) { return Math.hypot(b.x - a.x, b.y - a.y); }

function rounded(points: Point[]) {
  const distinct = points.filter((point, i) => i === 0 || length(point, points[i - 1]) > 0.01);
  let path = 'M ' + xy(distinct[0]);
  for (let i = 1; i < distinct.length - 1; i++) {
    const before = distinct[i - 1], corner = distinct[i], after = distinct[i + 1];
    const enter = length(before, corner), leave = length(corner, after);
    const r = Math.min(8, enter / 2, leave / 2);
    const near = (next: Point, distance: number) => ({
      x: corner.x + (next.x - corner.x) * r / distance,
      y: corner.y + (next.y - corner.y) * r / distance,
    });
    path += ' L ' + xy(near(before, enter)) + ' Q ' + xy(corner) + ' ' + xy(near(after, leave));
  }
  return path + ' L ' + xy(distinct.at(-1)!);
}

function arrow(tip: Point, tail: Point, weight: number) {
  const distance = length(tip, tail);
  if (!distance) return '';
  const x = (tip.x - tail.x) / distance, y = (tip.y - tail.y) / distance;
  const size = Math.min(distance, 7 + weight), width = size * .46;
  return [xy(tip),
    xy({ x: tip.x - x * size - y * width, y: tip.y - y * size + x * width }),
    xy({ x: tip.x - x * size + y * width, y: tip.y - y * size - x * width }),
  ].join(' ');
}

export function edgeGeometry(edge: GraphEdge, from: EdgeEnd, to: EdgeEnd, kind: GraphKind) {
  const route = edge.route ?? (kind === 'mind' ? 'curve' : 'elbow');
  const arrows = edge.arrows ?? (kind === 'mind' ? 'none' : 'end');
  const weight = edge.style?.weight ?? 1.65;
  const forward = direction({ x: to.x - from.x, y: to.y - from.y });
  const sourceSide = from.side ?? forward, targetSide = to.side ?? opposite(forward);
  let path = 'M ' + xy(from) + ' L ' + xy(to);
  let center = midpoint(from, to);
  let startTangent: Point = to, endTangent: Point = from;
  let bendAxis: 'x' | 'y' | undefined;

  if (route === 'curve') {
    const reach = Math.max(16, Math.min(150, length(from, to) * .46));
    startTangent = outward(from, sourceSide, reach);
    endTangent = outward(to, targetSide, reach);
    path = 'M ' + xy(from) + ' C ' + xy(startTangent) + ' ' + xy(endTangent) + ' ' + xy(to);
    const mid = midpoint(startTangent, endTangent);
    center = { x: center.x * .25 + mid.x * .75, y: center.y * .25 + mid.y * .75 };
  } else if (route === 'elbow') {
    const lead = Math.min(22, length(from, to) / 3);
    const a = outward(from, sourceSide, lead), b = outward(to, targetSide, lead);
    const sourceHorizontal = portVector[sourceSide].x !== 0;
    const targetHorizontal = portVector[targetSide].x !== 0;
    const facing = sourceSide === opposite(targetSide) && sourceSide === forward;
    bendAxis = sourceHorizontal ? 'x' : 'y';
    if (sourceHorizontal === targetHorizontal && (!facing || Math.abs(a[sourceHorizontal ? 'y' : 'x'] - b[sourceHorizontal ? 'y' : 'x']) < .01)) {
      bendAxis = sourceHorizontal ? 'y' : 'x';
    }
    const cross = bendAxis === 'x' ? 'y' : 'x';
    const sameSide = sourceSide === targetSide;
    const value = edge.bend?.[bendAxis] ?? (sameSide
      ? Math.min(a[bendAxis], b[bendAxis]) - 28
      : (a[bendAxis] + b[bendAxis]) / 2);
    const leg = (point: Point): Point => bendAxis === 'x' ? { x: value, y: point.y } : { x: point.x, y: value };
    const aLeg = leg(a), bLeg = leg(b);
    const points = [from, a, aLeg, bLeg, b, to];
    startTangent = a;
    endTangent = b;
    center = midpoint(aLeg, bLeg);
    if (Math.abs(a[cross] - b[cross]) < .01) center = midpoint(a, b);
    path = rounded(points);
  }
  return {
    path, center, bendAxis, weight,
    startArrow: arrows === 'start' || arrows === 'both' ? arrow(from, startTangent, weight) : '',
    endArrow: arrows === 'end' || arrows === 'both' ? arrow(to, endTangent, weight) : '',
  };
}

export function rotatedSize(node: GraphNode) {
  const { width, height } = nodeSize(node);
  const horizontal = rotate({ x: width, y: 0 }, node.rotation ?? 0);
  const vertical = rotate({ x: 0, y: height }, node.rotation ?? 0);
  return { width: Math.abs(horizontal.x) + Math.abs(vertical.x), height: Math.abs(horizontal.y) + Math.abs(vertical.y) };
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
    const at = nodeCenter(node), size = rotatedSize(node);
    include({ x: at.x - size.width / 2, y: at.y - size.height / 2 });
    include({ x: at.x + size.width / 2, y: at.y + size.height / 2 });
  }
  for (const edge of edges) {
    const from = resolveEnd(edge.source, edge.sourcePort ?? 'right', lookup);
    const to = resolveEnd(edge.target, edge.targetPort ?? 'left', lookup);
    if (!from || !to) continue;
    include(from);
    include(to);
    include(edgeGeometry(edge, from, to, block.kind).center);
    if (edge.bend) include(edge.bend);
  }
  return Number.isFinite(left) ? { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) } : null;
}

export function shapeTextColor(fill: string | undefined) {
  if (!fill || fill === 'transparent') return undefined;
  const [red, green, blue] = [1, 3, 5].map(index => Number.parseInt(fill.slice(index, index + 2), 16) / 255);
  const linear = (value: number) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  const luminance = .2126 * linear(red) + .7152 * linear(green) + .0722 * linear(blue);
  return luminance > .27 ? '#19251f' : '#ffffff';
}
