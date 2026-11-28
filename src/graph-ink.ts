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

const outlines = new WeakMap<object, Float64Array>();

/**
 * Whether `at` (flow coordinates) lies within `reach` of a pen stroke. The stroke is followed along the coordinates
 * of its path: the control points are the pen's own samples and the points between them their midpoints, so in path
 * order they trace the line.
 */
export function inkHit(node: GraphNode, at: Point, reach: number) {
  const ink = node.ink;
  if (!ink) return false;
  const x = at.x - node.x, y = at.y - node.y;
  if (x < -reach || y < -reach || x > ink.width + reach || y > ink.height + reach) return false;
  let points = outlines.get(ink);
  if (!points) {
    points = Float64Array.from(ink.path.match(/-?\d*\.?\d+/g) ?? [], Number);
    outlines.set(ink, points);
  }
  if (points.length < 2) return false;
  const limit = reach * reach;
  if (points.length < 4) return (x - points[0]) ** 2 + (y - points[1]) ** 2 <= limit;
  for (let i = 0; i + 3 < points.length; i += 2) {
    const ax = points[i], ay = points[i + 1], dx = points[i + 2] - ax, dy = points[i + 3] - ay;
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    if ((x - ax - dx * t) ** 2 + (y - ay - dy * t) ** 2 <= limit) return true;
  }
  return false;
}
