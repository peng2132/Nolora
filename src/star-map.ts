import type { RelationPlot } from './relation-model';
import type { Relations } from './types';

export type Point = readonly [number, number];
export type StarEdge = readonly [number, number];
export type LinkPaths = readonly [string, string];

export const starColors = [
  [181, 211, 250], [145, 193, 255], [133, 216, 205], [194, 167, 236], [236, 171, 184], [174, 203, 244],
] as const;
export const goldenStar = [255, 193, 119] as const;
export const goldenAngle = Math.PI * (3 - Math.sqrt(5));

/** Orbits are drawn on a tilted plane, matching the focused star-system view. */
export const tilt = .74;

/**
 * Angular speed, in radians per second of sky time, of a body on an orbit of this radius (world units). Inner orbits
 * run faster, roughly as Kepler found; a close moon is capped so it circles calmly instead of spinning.
 */
export const orbitSpeed = (radius: number) => Math.min(.5, 90 / Math.max(20, radius) ** 1.5);
/** Every body in one system turns the same way; neighbouring systems may turn the other way. */
export const orbitTurn = (seed: number) => seed < .5 ? 1 : -1;
/** How fast the rings of a focused system turn, in radians per second of sky time: alternate rings turn opposite ways. */
export const ringTurn = [.032, -.02, .013] as const;

/** The part of a plot the sky layout reads; small enough to post to a worker. */
export type StarPlot = {
  nodes: readonly { path: string }[];
  connected: readonly ReadonlySet<number>[];
  incoming: ArrayLike<number>;
};

function textHash(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash >>> 0) / 4294967296;
}

function seeded(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Uniform grid of discs, so packing stays fast for libraries with hundreds of star systems. */
function discGrid(cell: number) {
  const cells = new Map<number, number[]>();
  const discs: { x: number; y: number; r: number }[] = [];
  const keys = (x: number, y: number, r: number, visit: (key: number) => boolean | void) => {
    for (let cx = Math.floor((x - r) / cell); cx <= Math.floor((x + r) / cell); cx++) {
      for (let cy = Math.floor((y - r) / cell); cy <= Math.floor((y + r) / cell); cy++) if (visit(cx * 65536 + cy)) return true;
    }
    return false;
  };
  return {
    add(x: number, y: number, r: number) {
      const id = discs.push({ x, y, r }) - 1;
      keys(x, y, r, key => { const list = cells.get(key); if (list) list.push(id); else cells.set(key, [id]); });
    },
    free(x: number, y: number, r: number) {
      const left = Math.floor((x - r) / cell), right = Math.floor((x + r) / cell);
      const top = Math.floor((y - r) / cell), bottom = Math.floor((y + r) / cell);
      for (let col = left; col <= right; col++) for (let row = top; row <= bottom; row++) {
        const nearby = cells.get(col * 65536 + row);
        if (!nearby) continue;
        for (const id of nearby) {
          const disc = discs[id];
          const dx = disc.x - x, dy = disc.y - y, clearance = disc.r + r;
          if (dx * dx + dy * dy < clearance * clearance) return false;
        }
      }
      return true;
    },
  };
}

/**
 * Lays the library out the way a sky grows: the most linked notes become suns, the notes they link
 * become planets on an orbit, notes reached through a planet become its moons, linked systems drift
 * toward each other, and notes without any link are left as faint lone stars in the gaps.
 */
export function starMap(plot: StarPlot) {
  const count = plot.nodes.length;
  const density = Math.min(1, Math.max(0, (count - 140) / 1360));
  const mass = plot.connected.map((links, i) => links.size + plot.incoming[i] * .5);
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => mass[b] - mass[a] || a - b);
  // 0: a lone note with no links, 1: a sun, 2: a planet orbiting a sun, 3: a moon orbiting a planet.
  const roles = new Uint8Array(count);
  const owner = new Int32Array(count).fill(-1);
  const suns: number[] = [];
  const rank = (i: number) => (4 - roles[i]) * 1e6 + mass[i];
  for (const u of order) {
    if (roles[u] || !plot.connected[u].size) continue;
    let anchor = -1;
    for (const v of plot.connected[u]) if (roles[v] && (anchor < 0 || rank(v) > rank(anchor))) anchor = v;
    if (anchor >= 0 && mass[u] < 3) {
      if (roles[anchor] === 1) { roles[u] = 2; owner[u] = anchor; }
      else { roles[u] = 3; owner[u] = roles[anchor] === 2 ? anchor : owner[anchor]; }
      continue;
    }
    roles[u] = 1;
    owner[u] = u;
    suns.push(u);
    for (const v of plot.connected[u]) {
      if (!roles[v] && mass[v] < Math.max(3, mass[u] * .5)) { roles[v] = 2; owner[v] = u; }
    }
  }

  const positions: Point[] = new Array(count);
  const systemOf = new Int32Array(count).fill(-1);
  const planetsBySun = new Map<number, number[]>();
  const moons = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    if (roles[i] !== 2 && roles[i] !== 3) continue;
    const groups = roles[i] === 2 ? planetsBySun : moons;
    const list = groups.get(owner[i]);
    if (list) list.push(i); else groups.set(owner[i], [i]);
  }
  const phases = plot.nodes.map(note => textHash(note.path));
  const shapes = suns.map(sun => {
    const planets = (planetsBySun.get(sun) ?? []).sort((a, b) => mass[b] - mass[a] || a - b);
    const reach = (planet: number) => { const m = moons.get(planet)?.length ?? 0; return m ? 18 + Math.sqrt(m) * 8 : 0; };
    const local = new Map<number, Point>([[sun, [0, 0]]]);
    const orbits: number[] = [];
    const key = phases[sun];
    const phase = key * Math.PI * 2;
    const random = seeded(key * 4294967296);
    let next = 0, radius = 0, outer = 14;
    while (next < planets.length) {
      const left = planets.length - next;
      const width = 34 + 2 * Math.max(0, ...planets.slice(next, next + 24).map(reach));
      radius = orbits.length ? radius + 30 + width * .5 : Math.max(58 + Math.sqrt(planets.length) * 12, width * Math.min(left, 24) / (2 * Math.PI));
      const ring = planets.slice(next, next + Math.max(1, Math.floor(2 * Math.PI * radius / width)));
      next += ring.length;
      orbits.push(radius);
      const offset = phase + orbits.length * .7;
      for (const [j, planet] of ring.entries()) {
        // Loosen repeated rings at library scale. The focused view lays out its own orbits.
        const angle = offset + (j + (random() - .5) * density * .8) / ring.length * Math.PI * 2;
        const distance = radius * (1 + (random() * .65 - .48) * density);
        const at: Point = [Math.cos(angle) * distance, Math.sin(angle) * distance * tilt];
        local.set(planet, at);
        const satellites = moons.get(planet) ?? [];
        const around = reach(planet);
        for (const [k, moon] of satellites.entries()) {
          const turn = angle + .6 + k / satellites.length * Math.PI * 2;
          local.set(moon, [at[0] + Math.cos(turn) * around, at[1] + Math.sin(turn) * around * tilt]);
        }
        outer = Math.max(outer, distance + around);
      }
    }
    return { sun, local, orbits, radius: outer + 22, mass: [...local.keys()].reduce((sum, id) => sum + mass[id], 0) };
  }).sort((a, b) => b.local.size - a.local.size || b.mass - a.mass);

  const packed = discGrid(160);
  // Only systems that have really gathered notes earn a colour; small pairs stay neutral so the sky stays calm.
  let palette = 0;
  const systems = shapes.map((shape, k) => {
    const members = [...shape.local.keys()];
    let tx = 0, ty = 0, pull = 0;
    for (const id of members) for (const other of plot.connected[id]) {
      const placed = systemOf[other];
      if (placed >= 0) { tx += positions[other][0]; ty += positions[other][1]; pull++; }
    }
    const target: Point = pull ? [tx / pull, ty / pull] : [0, 0];
    const phase = phases[shape.sun] * Math.PI * 2;
    let center: Point = target;
    search: for (let step = 0; k > 0; step++) {
      const distance = step * 16;
      const samples = step ? Math.min(48, Math.ceil(2 * Math.PI * distance / 26)) : 1;
      for (let j = 0; j < samples; j++) {
        const angle = phase + j / samples * Math.PI * 2;
        const x = target[0] + Math.cos(angle) * distance, y = target[1] + Math.sin(angle) * distance * .82;
        if (packed.free(x, y, shape.radius + 34)) { center = [x, y]; break search; }
      }
    }
    packed.add(center[0], center[1], shape.radius);
    for (const [id, [x, y]] of shape.local) {
      positions[id] = [center[0] + x, center[1] + y];
      systemOf[id] = k;
    }
    return { sun: shape.sun, center, members, orbits: shape.orbits, radius: shape.radius, size: members.length,
      color: members.length >= 4 ? 1 + palette++ % 5 : 0 };
  });

  const lone = plot.nodes.map((_, i) => i).filter(i => !roles[i]).sort((a, b) => phases[a] - phases[b]);
  const universe = systems.reduce((edge, system) => Math.max(edge, Math.hypot(...system.center) + system.radius), 0);
  let field = Math.max(universe * 1.08, 40 + Math.sqrt(lone.length) * 46);
  const random = seeded(52711 + lone.length);
  const drift = discGrid(80);
  for (const id of lone) {
    for (let attempt = 0; ; attempt++) {
      if (attempt && attempt % 40 === 0) field *= 1.07;
      const angle = random() * Math.PI * 2, distance = field * Math.sqrt(random());
      const x = Math.cos(angle) * distance, y = Math.sin(angle) * distance * .8;
      if (lone.length === 1 && !systems.length) { positions[id] = [0, 0]; break; }
      if (packed.free(x, y, 30) && drift.free(x, y, 40)) {
        positions[id] = [x, y];
        drift.add(x, y, 0);
        break;
      }
    }
  }

  const colors = Array.from({ length: count }, (_, i) => systemOf[i] >= 0 ? systems[systemOf[i]].color : 0);
  const brightness = plot.connected.map((links, i) => Math.min(1, Math.sqrt(links.size + plot.incoming[i]) / 4));
  const brightest = suns.reduce((best, sun) => best < 0 || mass[sun] > mass[best] ? sun : best, -1);
  // What each body circles: a planet its sun, a moon its planet. Suns and lone stars hold still.
  const anchors = Int32Array.from(owner, (anchor, i) => roles[i] === 2 || roles[i] === 3 ? anchor : -1);
  // Seeds come from the note path, so a note keeps its look and its place on the orbit when other notes change.
  const seeds = Float32Array.from(phases);
  const labels = Array.from({ length: count }, (_, i) => i)
    .sort((a, b) => (roles[a] || 4) - (roles[b] || 4) || mass[b] - mass[a] || a - b);
  const ids = new Map(plot.nodes.map((node, index) => [node.path, index]));
  return { positions, systems, roles, colors, brightness, brightest, labels, ids, density, anchors, seeds };
}

export type StarMap = ReturnType<typeof starMap>;

export function starSystem(plot: RelationPlot, map: StarMap, center: number, origin: Point, radius: number, depth: number) {
  const levels = new Map([[center, 0]]);
  const parents: { from: number; to: number; level: number }[] = [];
  const positions = new Map<number, Point>([[center, origin]]);
  const orbits: number[] = [];
  let frontier = [center];
  for (let level = 1; level <= depth && frontier.length; level++) {
    const ring: number[] = [];
    for (const from of frontier) for (const to of plot.connected[from]) {
      if (levels.has(to)) continue;
      levels.set(to, level);
      parents.push({ from, to, level });
      ring.push(to);
    }
    if (!ring.length) break;
    const distance = radius * (.50 + (level - 1) * (depth === 3 ? .23 : .42));
    orbits.push(distance);
    const bearing = (index: number) => Math.atan2(map.positions[index][1] - origin[1], map.positions[index][0] - origin[0]);
    ring.sort((a, b) => bearing(a) - bearing(b));
    const start = bearing(ring[0]);
    for (const [i, id] of ring.entries()) {
      const angle = start + i / ring.length * 2 * Math.PI;
      const spread = ring.length > 30 ? ((i % 6) - 2.5) * Math.min(distance * .075, radius * .034) : 0;
      positions.set(id, [origin[0] + Math.cos(angle) * (distance + spread), origin[1] + Math.sin(angle) * (distance + spread) * .72]);
    }
    frontier = ring;
  }
  const bands: StarEdge[][] = Array.from({ length: depth }, () => []);
  for (const [source, target] of plot.edges) {
    const a = levels.get(source), b = levels.get(target);
    // A link from the centre to itself belongs to no band.
    if (a !== undefined && b !== undefined && (a || b)) bands[Math.max(a, b) - 1].push([source, target]);
  }
  return { center, origin, levels, positions, orbits, parents, bands };
}

export type StarSystem = ReturnType<typeof starSystem>;

export function addedLinks(before: Relations | null, next: Relations): LinkPaths[] {
  if (!before) return [];
  const outgoing = new Map<string, Set<string>>();
  for (const [source, target] of before.edges) {
    const path = before.nodes[source].path;
    const others = outgoing.get(path);
    if (others) others.add(before.nodes[target].path);
    else outgoing.set(path, new Set([before.nodes[target].path]));
  }
  return next.edges.flatMap(([source, target]) => {
    const from = next.nodes[source].path, to = next.nodes[target].path;
    return outgoing.get(from)?.has(to) ? [] : [[from, to] as const];
  });
}

/** Connects tagged stars via a Minimum Spanning Tree so tag filters form clean, non-crossing constellations. */
export function constellationEdges(ids: ReadonlySet<number>, positions: readonly Point[]): StarEdge[] {
  if (ids.size < 2) return [];
  const sorted = [...ids].sort((a, b) => a - b);
  const step = Math.max(1, Math.ceil(sorted.length / 110));
  const nodes = sorted.filter((_, i) => i % step === 0 || i === sorted.length - 1);
  if (nodes.length < 2) return [];

  const n = nodes.length;
  const used = new Uint8Array(n);
  const bestDist = new Float64Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const edges: StarEdge[] = [];
  bestDist[0] = 0;

  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let min = Infinity;
    for (let i = 0; i < n; i++) {
      if (!used[i] && bestDist[i] < min) {
        min = bestDist[i];
        u = i;
      }
    }
    if (u < 0) break;
    used[u] = 1;
    if (parent[u] >= 0) edges.push([nodes[parent[u]], nodes[u]]);
    const [ux, uy] = positions[nodes[u]];
    for (let v = 0; v < n; v++) {
      if (used[v]) continue;
      const [vx, vy] = positions[nodes[v]];
      const dist = (vx - ux) ** 2 + (vy - uy) ** 2;
      if (dist < bestDist[v]) {
        bestDist[v] = dist;
        parent[v] = u;
      }
    }
  }
  return edges;
}
