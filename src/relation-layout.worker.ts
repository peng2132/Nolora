import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import { initialPositions, relationDefaults, type RelationLayout } from './relation-model';
import { starMap, type StarPlot } from './star-map';

/** One long-lived worker answers both layouts; the id pairs each answer with its request. */
export type RelationJob = { kind: 'layout'; layout: RelationLayout } | { kind: 'stars'; plot: StarPlot };
export type RelationAnswer = { id: number; result?: unknown; error?: string };

const worker = self as unknown as {
  onmessage: (event: MessageEvent<RelationJob & { id: number }>) => void;
  postMessage: (value: RelationAnswer, transfer?: Transferable[]) => void;
};

worker.onmessage = ({ data }) => {
  try {
    if (data.kind === 'stars') {
      worker.postMessage({ id: data.id, result: starMap(data.plot) });
    } else {
      const positions = forceLayout(data.layout);
      worker.postMessage({ id: data.id, result: positions }, [positions.buffer]);
    }
  } catch (error) {
    worker.postMessage({ id: data.id, error: String(error) });
  }
};

function forceLayout({ radii, groups, edges, center }: RelationLayout) {
  const positions = initialPositions(radii.length);
  if (edges.length) {
    const folders = [...new Set(groups)];
    const spread = center < 0 && radii.length > 240 && folders.length > 1 && folders.length <= 12;
    const anchors = new Map(folders.map((group, index) => {
      const angle = (index / folders.length - 0.25) * 2 * Math.PI;
      const radius = spread ? 11 * Math.sqrt(radii.length) : 0;
      return [group, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius * 0.82, count: 0 }];
    }));
    const nodes = radii.map((radius, i): SimulationNodeDatum & { radius: number; originX: number; originY: number } => {
      const anchor = anchors.get(groups[i])!;
      const slot = anchor.count++;
      const angle = slot * Math.PI * (3 - Math.sqrt(5));
      const distance = 15 * Math.sqrt(slot);
      return {
        x: spread ? anchor.x + Math.cos(angle) * distance : positions[i * 2],
        y: spread ? anchor.y + Math.sin(angle) * distance : positions[i * 2 + 1],
        originX: anchor.x, originY: anchor.y, radius,
        ...(i === center ? { fx: 0, fy: 0 } : {}),
      };
    });
    const small = nodes.length < 140;
    const ticks = small ? 120 : nodes.length < 1800 ? 72 : 42;
    const links = edges.map(([source, target]) => ({ source, target }));
    const { centerForce, repelForce, linkForce, linkDistance } = relationDefaults;
    // Scale D3's position force and convert the repulsion value to a negative charge.
    const centerStrength = centerForce * 0.1;
    const charge = -repelForce * 15;
    forceSimulation(nodes).stop()
      .alphaDecay(1 - Math.pow(0.015, 1 / ticks))
      .force('links', forceLink(links).distance(linkDistance).strength(linkForce))
      .force('repulsion', forceManyBody().strength(charge).theta(1.05).distanceMax(small ? 460 : 245))
      .force('collision', forceCollide<typeof nodes[number]>(node => node.radius + (small ? 14 : 4)))
      .force('x', forceX<typeof nodes[number]>(node => node.originX).strength(centerStrength))
      .force('y', forceY<typeof nodes[number]>(node => node.originY).strength(centerStrength))
      .tick(ticks);
    nodes.forEach((node, i) => {
      positions[i * 2] = node.x!;
      positions[i * 2 + 1] = node.y!;
    });
  }
  return positions;
}
