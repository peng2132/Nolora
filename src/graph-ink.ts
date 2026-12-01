import type { GraphNode, Point } from './note-blocks';

/**
 * Samples one stroke keeps at most while it is drawn. Reaching it thins the stroke instead of ending it, so a stroke
 * holds between half this and this many, about 70 KB of path at most.
 */
export const strokeSamples = 2400;
/** The closest two samples may be, in screen pixels, until a stroke has been thinned. */
export const strokeGap = 1.6;

/**
 * Makes room in a stroke that reached `strokeSamples`: every second sample goes, and the caller takes new ones twice
 * as far apart. The whole stroke stays at one density, so the smoothing treats old and new ink alike, and the stored
 * path stays bounded however long the pen is held down.
 */
export function thinStroke(points: Point[]) {
  return points.filter((_, index) => index % 2 === 0);
}

/** A stroke as an SVG path through its samples, smoothed with the midpoints between them. */
export function strokePath(points: Point[], left = 0, top = 0, scale = 1) {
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

type Segment = { from: Point; to: Point; control?: Point };
const outlines = new WeakMap<object, Segment[]>();

function outline(path: string) {
  const segments: Segment[] = [];
  let from: Point | undefined;
  for (const [, command, source] of path.matchAll(/([MLQ])([^MLQ]*)/g)) {
    const coordinates = (source.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    if (coordinates.some(value => !Number.isFinite(value))) break;
    const stride = command === 'Q' ? 4 : 2;
    for (let index = 0; index + stride <= coordinates.length; index += stride) {
      const to = { x: coordinates[index + stride - 2], y: coordinates[index + stride - 1] };
      if (from && (command !== 'M' || index > 0)) {
        const control = command === 'Q' ? { x: coordinates[index], y: coordinates[index + 1] } : undefined;
        segments.push({ from, to, control });
      }
      from = to;
    }
  }
  if (from && !segments.length) segments.push({ from, to: from });
  return segments;
}

function segmentDistance(at: Point, from: Point, to: Point) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((at.x - from.x) * dx + (at.y - from.y) * dy) / length)) : 0;
  return Math.hypot(at.x - from.x - dx * t, at.y - from.y - dy * t);
}

const midpoint = (a: Point, b: Point): Point => ({ x: a.x / 2 + b.x / 2, y: a.y / 2 + b.y / 2 });

function quadraticHit(at: Point, from: Point, control: Point, to: Point, reach: number, depth = 0): boolean {
  const line = midpoint(from, to);
  // At parameter t, the curve differs from its chord by 2t(1−t)(control − line).
  const error = Math.hypot(control.x - line.x, control.y - line.y) / 2;
  const distance = segmentDistance(at, from, to);
  if (distance + error <= reach) return true;
  if (distance > reach + error) return false;
  const left = midpoint(from, control), right = midpoint(control, to), atHalf = midpoint(left, right);
  if (Math.hypot(at.x - atHalf.x, at.y - atHalf.y) <= reach) return true;
  // Exact boundary matches at endpoints are useful even when a chord is inconclusive.
  if (Math.min(Math.hypot(at.x - from.x, at.y - from.y), Math.hypot(at.x - to.x, at.y - to.y)) <= reach) return true;
  return depth < 16 && (quadraticHit(at, from, left, atHalf, reach, depth + 1)
    || quadraticHit(at, atHalf, right, to, reach, depth + 1));
}

/**
 * Whether `at` (flow coordinates) lies within `reach` of a visible line or quadratic curve.
 */
export function inkHit(node: GraphNode, at: Point, reach: number) {
  const ink = node.ink;
  if (!ink) return false;
  const x = at.x - node.x, y = at.y - node.y;
  if (x < -reach || y < -reach || x > ink.width + reach || y > ink.height + reach) return false;
  let segments = outlines.get(ink);
  if (!segments) outlines.set(ink, segments = outline(ink.path));
  const local = { x, y };
  return segments.some(({ from, to, control }) => control
    ? quadraticHit(local, from, control, to, reach)
    : segmentDistance(local, from, to) <= reach);
}
