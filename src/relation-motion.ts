import { forceCollide, forceLink, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import { relationDefaults } from './relation-model';

interface MotionNode extends SimulationNodeDatum {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  originX: number;
  originY: number;
}

interface MotionLink {
  source: MotionNode;
  target: MotionNode;
  length: number;
}

const step = 1 / 120;
const settlingSteps = 5;

export function startRelationMotion(source: number, coordinates: Float32Array, connected: readonly ReadonlySet<number>[], radii: readonly number[]) {
  const direct = connected[source];
  if (!direct.size) return null;

  const involved = new Set([source, ...direct]);
  // Around a hub the second ring can be most of the library. Simulate the nearest part of it on the main thread
  // and leave the rest where it is.
  const limit = direct.size + 1 + 600;
  ring: for (const id of direct) {
    for (const neighbor of connected[id]) {
      involved.add(neighbor);
      if (involved.size >= limit) break ring;
    }
  }

  const byId = new Map<number, MotionNode>();
  for (const id of involved) {
    const x = coordinates[id * 2], y = coordinates[id * 2 + 1];
    byId.set(id, { id, x, y, vx: 0, vy: 0, originX: x, originY: y });
  }
  const nodes = [...byId.values()];
  const [grabbed, ...followers] = nodes;
  grabbed.fx = grabbed.x;
  grabbed.fy = grabbed.y;

  // Start from the layout on screen so that only a change in link length exerts force.
  const links: MotionLink[] = [];
  for (const node of nodes) {
    for (const id of connected[node.id]) {
      if (id <= node.id) continue;
      const target = byId.get(id);
      if (target) links.push({ source: node, target, length: Math.hypot(target.x - node.x, target.y - node.y) });
    }
  }
  const anchor = (node: MotionNode) => direct.has(node.id) ? 0.045 : 0.09;
  const simulation = forceSimulation(nodes).stop()
    .alphaDecay(0)
    .velocityDecay(0.42)
    .force('links', forceLink<MotionNode, MotionLink>(links).distance(link => link.length)
      .strength(({ source, target }) => relationDefaults.linkForce / Math.sqrt(Math.min(connected[source.id].size, connected[target.id].size))))
    .force('anchor-x', forceX<MotionNode>(node => node.originX).strength(anchor))
    .force('anchor-y', forceY<MotionNode>(node => node.originY).strength(anchor))
    .force('collision', forceCollide<MotionNode>(node => radii[node.id] + 2).strength(0.7));

  let remaining = 0;
  let quietSteps = settlingSteps;
  return {
    source,
    advance(seconds: number, scale: number) {
      const x = coordinates[source * 2], y = coordinates[source * 2 + 1];
      if (x !== grabbed.fx || y !== grabbed.fy) {
        grabbed.x = grabbed.fx = x;
        grabbed.y = grabbed.fy = y;
        quietSteps = 0;
      }
      remaining = Math.min(remaining + seconds, 6 * step);
      const tolerance = 0.06 / scale;
      while (remaining >= step && quietSteps < settlingSteps) {
        remaining -= step;
        simulation.tick();
        let quiet = true;
        for (const node of followers) {
          coordinates[node.id * 2] = node.x;
          coordinates[node.id * 2 + 1] = node.y;
          if (Math.max(Math.abs(node.vx), Math.abs(node.vy)) > tolerance) quiet = false;
        }
        quietSteps = quiet ? quietSteps + 1 : 0;
      }
      if (quietSteps < settlingSteps) return true;
      remaining = 0;
      return false;
    },
  };
}
