import { nodeSize, ports, type GraphBlock, type GraphEdge, type GraphKind, type GraphNode, type Point, type Port } from './note-blocks';
import { graphShape, isGraphShape, type GraphShape } from './graph-shapes';
import { layoutDecorations, layoutGraph } from './mind-map';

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

/** Turns a shape outline (absolute M/L/H/V/Q/C/A/Z commands in a 0–100 box) into a polyline. */
function flatten(outline: string): Point[] {
  const tokens = outline.match(/[MLHVQCAZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [];
  const points: Point[] = [];
  let at: Point = { x: 0, y: 0 }, start = at, i = 0, command = '';
  const number = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[a-z]$/i.test(tokens[i])) command = tokens[i++].toUpperCase();
    if (command === 'Z') { points.push(start); at = start; command = ''; continue; }
    if (command === 'M') { at = start = { x: number(), y: number() }; points.push(at); command = 'L'; continue; }
    if (command === 'L') { at = { x: number(), y: number() }; points.push(at); continue; }
    if (command === 'H') { at = { x: number(), y: at.y }; points.push(at); continue; }
    if (command === 'V') { at = { x: at.x, y: number() }; points.push(at); continue; }
    if (command === 'Q' || command === 'C') {
      const controls = Array.from({ length: command === 'Q' ? 2 : 3 }, () => ({ x: number(), y: number() }));
      const all = [at, ...controls];
      for (let step = 1; step <= 16; step++) {
        const t = step / 16;
        let row = all;
        while (row.length > 1) row = row.slice(1).map((point, index) => ({
          x: row[index].x + (point.x - row[index].x) * t, y: row[index].y + (point.y - row[index].y) * t,
        }));
        points.push(row[0]);
      }
      at = all.at(-1)!;
      continue;
    }
    if (command === 'A') {
      let rx = Math.abs(number()), ry = Math.abs(number());
      number();
      const large = number() !== 0, sweep = number() !== 0;
      const end = { x: number(), y: number() };
      const x1 = (at.x - end.x) / 2, y1 = (at.y - end.y) / 2;
      const scale = x1 * x1 / (rx * rx) + y1 * y1 / (ry * ry);
      if (scale > 1) { rx *= Math.sqrt(scale); ry *= Math.sqrt(scale); }
      const numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
      const coefficient = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, numerator / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
      const cx = coefficient * rx * y1 / ry + (at.x + end.x) / 2;
      const cy = -coefficient * ry * x1 / rx + (at.y + end.y) / 2;
      const begin = Math.atan2((at.y - cy) / ry, (at.x - cx) / rx);
      let delta = Math.atan2((end.y - cy) / ry, (end.x - cx) / rx) - begin;
      if (sweep && delta < 0) delta += Math.PI * 2;
      if (!sweep && delta > 0) delta -= Math.PI * 2;
      for (let step = 1; step <= 24; step++) {
        const angle = begin + delta * step / 24;
        points.push({ x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      }
      at = end;
      continue;
    }
    i++;
  }
  return points;
}

const outlinePorts = new Map<GraphShape, Record<Port, Point>>();

/** Where a ray from the box centre leaves the drawn outline, so connectors touch the shape, not its bounding box. */
function shapePorts(shape: GraphShape) {
  const cached = outlinePorts.get(shape);
  if (cached) return cached;
  const outline = flatten(graphShape(shape).outline);
  const result = {} as Record<Port, Point>;
  for (const port of ports) {
    const ray = portVector[port];
    let reach = 0;
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1], b = outline[i];
      // Solve centre + ray * t = a + (b - a) * u.
      const ex = b.x - a.x, ey = b.y - a.y;
      const denominator = ray.x * ey - ray.y * ex;
      if (Math.abs(denominator) < 1e-9) continue;
      const dx = a.x - 50, dy = a.y - 50;
      const t = (dx * ey - dy * ex) / denominator;
      const u = (dx * ray.y - dy * ray.x) / denominator;
      if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) reach = Math.max(reach, t);
    }
    result[port] = { x: 50 + ray.x * (reach || 50), y: 50 + ray.y * (reach || 50) };
  }
  outlinePorts.set(shape, result);
  return result;
}

export function nodePort(node: GraphNode, port: Port) {
  const { width, height } = nodeSize(node);
  const vector = portVector[port];
  const local = isGraphShape(node.shape) ? shapePorts(node.shape)[port] : { x: 50 + vector.x * 50, y: 50 + vector.y * 50 };
  const offset = rotate({ x: (local.x / 100 - .5) * width, y: (local.y / 100 - .5) * height }, node.rotation ?? 0);
  // The side follows the port's direction (not the possibly tiny offset of a pointed shape).
  const side = direction(rotate(vector, node.rotation ?? 0));
  return { x: width / 2 + offset.x, y: height / 2 + offset.y, side };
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

function quadratic(a: Point, b: Point, c: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * a.x + 2 * u * t * b.x + t * t * c.x,
    y: u * u * a.y + 2 * u * t * b.y + t * t * c.y,
  };
}

function cubic(a: Point, b: Point, c: Point, d: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x,
    y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y,
  };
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
  let bendAxis: 'x' | 'y' | 'both' | undefined = !edge.branch && route === 'straight' ? 'both' : undefined;
  let polyline: Point[] = [from, to];

  if (route === 'straight' && !edge.branch && edge.bend) {
    const ctrl = { x: 2 * edge.bend.x - (from.x + to.x) / 2, y: 2 * edge.bend.y - (from.y + to.y) / 2 };
    startTangent = length(from, ctrl) > .5 ? ctrl : to;
    endTangent = length(to, ctrl) > .5 ? ctrl : from;
    path = 'M ' + xy(from) + ' Q ' + xy(ctrl) + ' ' + xy(to);
    center = edge.bend;
    polyline = Array.from({ length: 9 }, (_, index) => quadratic(from, ctrl, to, index / 8));
  } else if (route === 'curve') {
    if (!edge.branch) bendAxis = 'both';
    if (!edge.branch && edge.bend) {
      const ctrl = { x: 2 * edge.bend.x - (from.x + to.x) / 2, y: 2 * edge.bend.y - (from.y + to.y) / 2 };
      startTangent = length(from, ctrl) > .5 ? ctrl : to;
      endTangent = length(to, ctrl) > .5 ? ctrl : from;
      path = 'M ' + xy(from) + ' Q ' + xy(ctrl) + ' ' + xy(to);
      center = edge.bend;
      polyline = Array.from({ length: 9 }, (_, index) => quadratic(from, ctrl, to, index / 8));
    } else {
      let start: Point, end: Point;
      if (edge.branch && portVector[sourceSide].x && portVector[targetSide].x) {
        // Mind-map branches: both handles meet at the horizontal midpoint, so sibling curves fan out without crossing.
        const reach = Math.max(6, Math.abs(to.x - from.x) / 2);
        start = outward(from, sourceSide, reach);
        end = outward(to, targetSide, reach);
      } else {
        const reach = Math.max(16, Math.min(150, length(from, to) * .46));
        start = outward(from, sourceSide, reach);
        end = outward(to, targetSide, reach);
      }
      startTangent = start;
      endTangent = end;
      path = 'M ' + xy(from) + ' C ' + xy(start) + ' ' + xy(end) + ' ' + xy(to);
      center = cubic(from, start, end, to, .5);
      polyline = Array.from({ length: 9 }, (_, index) => cubic(from, start, end, to, index / 8));
    }
  } else if (route === 'elbow') {
    const sourceHorizontal = portVector[sourceSide].x !== 0;
    const targetHorizontal = portVector[targetSide].x !== 0;
    const facing = sourceSide === opposite(targetSide) && sourceSide === forward;
    const cross = sourceHorizontal ? 'y' : 'x';
    if (facing && sourceHorizontal === targetHorizontal && !edge.bend && Math.abs(from[cross] - to[cross]) < 6) {
      // Nearly aligned facing ports: a straight run reads better than a tiny two-corner step, but remain draggable.
      return {
        path, center, bendAxis: 'both' as const, weight, polyline,
        startArrow: arrows === 'start' || arrows === 'both' ? arrow(from, to, weight) : '',
        endArrow: arrows === 'end' || arrows === 'both' ? arrow(to, from, weight) : '',
      };
    }
    const lead = Math.min(22, length(from, to) / 3);
    const a = outward(from, sourceSide, lead), b = outward(to, targetSide, lead);
    const midCross = (a[cross] + b[cross]) / 2;
    if (facing && sourceHorizontal === targetHorizontal && edge.bend && Math.abs(edge.bend[cross] - midCross) > 6) {
      bendAxis = 'both';
      const rail = edge.bend[cross];
      const p1: Point = sourceHorizontal ? { x: a.x, y: rail } : { x: rail, y: a.y };
      const p2: Point = sourceHorizontal ? { x: b.x, y: rail } : { x: rail, y: b.y };
      const points = [from, a, p1, p2, b, to];
      startTangent = a;
      endTangent = b;
      center = midpoint(p1, p2);
      path = rounded(points);
      polyline = points;
    } else {
      let axis: 'x' | 'y' = sourceHorizontal ? 'x' : 'y';
      if (sourceHorizontal === targetHorizontal && (!facing || Math.abs(a[sourceHorizontal ? 'y' : 'x'] - b[sourceHorizontal ? 'y' : 'x']) < .01)) {
        axis = sourceHorizontal ? 'y' : 'x';
      }
      bendAxis = sourceHorizontal === targetHorizontal ? 'both' : axis;
      const across = axis === 'x' ? 'y' : 'x';
      const sameSide = sourceSide === targetSide;
      const value = edge.bend?.[axis] ?? (sameSide
        ? Math.min(a[axis], b[axis]) - 28
        : (a[axis] + b[axis]) / 2);
      const leg = (point: Point): Point => axis === 'x' ? { x: value, y: point.y } : { x: point.x, y: value };
      const aLeg = leg(a), bLeg = leg(b);
      const points = [from, a, aLeg, bLeg, b, to];
      startTangent = a;
      endTangent = b;
      center = midpoint(aLeg, bLeg);
      if (Math.abs(a[across] - b[across]) < .01) center = midpoint(a, b);
      path = rounded(points);
      polyline = points;
    }
  }
  return {
    path, center, bendAxis, weight, polyline,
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

export type Rect = { x: number; y: number; width: number; height: number };

/** Axis-aligned bounds of a node as drawn (rotation included). */
export function nodeRect(node: GraphNode): Rect {
  const center = nodeCenter(node), size = rotatedSize(node);
  return { x: center.x - size.width / 2, y: center.y - size.height / 2, ...size };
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

export function shapeTextColor(fill: string | undefined) {
  if (!fill || fill === 'transparent') return undefined;
  const [red, green, blue] = [1, 3, 5].map(index => Number.parseInt(fill.slice(index, index + 2), 16) / 255);
  const linear = (value: number) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  const luminance = .2126 * linear(red) + .7152 * linear(green) + .0722 * linear(blue);
  return luminance > .27 ? '#19251f' : '#ffffff';
}

export const canvasFont = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif';

/** Typography and inscribed text area of a node's label, in node pixels. */
export function labelLayout(node: Pick<GraphNode, 'shape' | 'size' | 'ink'>) {
  const { width, height } = nodeSize(node);
  if (node.shape === 'note') {
    return { box: { x: 14, y: 12, width: width - 28, height: height - 24 }, size: 14, weight: 400, line: 21, padX: 0, padY: 0 };
  }
  const [left, top, boxWidth, boxHeight] = isGraphShape(node.shape) ? graphShape(node.shape).text ?? [0, 0, 100, 100] : [0, 0, 100, 100];
  const text = node.shape === 'text';
  return {
    box: { x: left / 100 * width, y: top / 100 * height, width: boxWidth / 100 * width, height: boxHeight / 100 * height },
    size: text ? 16 : 13, weight: text ? 400 : 500, line: text ? 22 : 18, padX: text ? 4 : 8, padY: 4,
  };
}

let measure: CanvasRenderingContext2D | null | undefined;

function textWidth(text: string, font: string) {
  if (measure === undefined) measure = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!measure) return Array.from(text).reduce((total, char) => total + (/^[\x00-\x7f]$/.test(char) ? .56 : 1), 0) * 13;
  measure.font = font;
  return measure.measureText(text).width;
}

/** Greedy line breaking that matches `white-space: pre-wrap; overflow-wrap: anywhere` closely enough for layout. */
export function wrapText(text: string, maxWidth: number, size: number, weight = 500) {
  const font = weight + ' ' + size + 'px ' + canvasFont;
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    const tokens = paragraph.match(/[\x21-\x7eÀ-ɏ]+|\s+|./gu) ?? [''];
    let line = '';
    for (const token of tokens) {
      const next = line + token;
      if (!line || textWidth(next, font) <= maxWidth) { line = next; continue; }
      if (/^\s+$/.test(token)) { lines.push(line); line = ''; continue; }
      lines.push(line.trimEnd());
      line = token.trimStart();
      // A single word wider than the line breaks anywhere.
      while (line.length > 1 && textWidth(line, font) > maxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && textWidth(line.slice(0, cut), font) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

/**
 * Size a node needs so its whole label shows (Feishu-style auto-grow); undefined when it already fits.
 * Boxes and notes only grow taller; shapes with a narrow text area (diamond, circle, star) grow in both directions
 * so a long label doesn't stretch them into a thin spike.
 */
export function grownSize(node: GraphNode, label: string) {
  if (!label || !(isGraphShape(node.shape) || node.shape === 'text' || node.shape === 'note')) return undefined;
  const { width, height } = nodeSize(node);
  const needs = (scale: number) => {
    const layout = labelLayout({ ...node, size: { width: width * scale, height } });
    const lines = wrapText(label, Math.max(12, layout.box.width - layout.padX * 2), layout.size, layout.weight).length;
    const needed = lines * layout.line + layout.padY * 2;
    if (needed <= layout.box.height + .5) return height;
    return node.shape === 'note' ? needed + 24 : needed / Math.max(layout.box.height / height, .1);
  };
  const base = needs(1);
  if (base <= height) return undefined;
  const narrow = isGraphShape(node.shape) && (graphShape(node.shape).text?.[2] ?? 100) < 75;
  if (narrow) {
    // Smallest area that fits, penalising shapes that drift far from the drawn proportions.
    const aspect = width / height;
    let best = { width, height: base }, bestScore = Infinity;
    for (const scale of [1, 1.15, 1.3, 1.5, 1.75, 2, 2.5]) {
      const size = { width: width * scale, height: Math.max(height, needs(scale)) };
      const drift = size.width / size.height / aspect;
      const score = size.width * size.height * Math.sqrt(Math.max(drift, 1 / drift));
      if (score < bestScore) { best = size; bestScore = score; }
    }
    return { width: Math.round(best.width), height: Math.ceil(Math.min(best.height, 2000)) };
  }
  return { width, height: Math.ceil(Math.min(base, 2000)) };
}
