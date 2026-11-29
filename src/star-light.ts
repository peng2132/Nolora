import { t } from './i18n';
import type { RelationPlot } from './relation-model';
import { goldenStar, starColors, tilt, type StarEdge, type StarMap, type StarSystem } from './star-map';

export const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
export const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;
type Color = readonly [number, number, number];
const ink = [241, 246, 255] as const;
/** Night is the glowing sky of the dark theme; paper is a printed star atlas that sits inside the light theme. */
export type Look = 'night' | 'paper';
const paperInks: readonly Color[] = [[96, 108, 128], [58, 96, 148], [40, 118, 108], [120, 88, 148], [164, 84, 92], [66, 116, 166]];
const paperGold = [184, 104, 36] as const;
const rgba = (color: Color, alpha: number) => 'rgba(' + color.join(',') + ',' + clamp(alpha) + ')';
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const typeface = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif';
const inkStyle = 'rgb(' + ink.join(',') + ')';
/** Halo size per role (lone, sun, planet, moon), in star radii. */
const glowReach = [6.0, 10, 7.2, 5.6];
export type LabelBox = { id: number; x: number; y: number; w: number; h: number };

type Frame = {
  width: number; height: number; x: number; y: number; scale: number; fitted: number;
  screenX: Float32Array; screenY: Float32Array;
  system: StarSystem | null; arrival: number; shift: number; flight: number; preview: number; lock: number; hover: number;
  tagged: ReadonlySet<number>; constellation: StarEdge[]; fresh: StarEdge[]; freshAge: number; arrows: boolean;
  intro: number; time: number; parallaxX: number; parallaxY: number;
};

function seeded(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
}
const spread = (random: () => number) => (random() + random() + random() - 1.5) / 1.5;
const hash = (i: number) => (Math.imul(i + 1, 2654435761) >>> 0) / 4294967296;

function starSprite(color: Color, paper: boolean) {
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = 96;
  const ctx = stamp.getContext('2d')!;
  const halo = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  if (paper) {
    halo.addColorStop(0, rgba(color, .5));
    halo.addColorStop(.18, rgba(color, .26));
    halo.addColorStop(.45, rgba(color, .08));
    halo.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, 96, 96);
    return stamp;
  }
  halo.addColorStop(0, '#fff9e9');
  halo.addColorStop(.06, '#fffdf6');
  halo.addColorStop(.13, rgba(color, .86));
  halo.addColorStop(.23, rgba(color, .37));
  halo.addColorStop(.43, rgba(color, .12));
  halo.addColorStop(.71, rgba(color, .028));
  halo.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 96, 96);
  return stamp;
}

function seededStars(count: number) {
  const random = seeded(69137);
  return Array.from({ length: count }, () => ({
    x: random(), y: random(), depth: random(), size: .35 + random() ** 3 * .85, light: .15 + random() ** 3 * .65,
  }));
}

// The backdrop depends only on the theme and the stage size, so it outlives any one sky: a theme switch,
// a new layout or a resize back and forth across a size bucket reuses what was already painted.
let backdropStars: ReturnType<typeof seededStars> | undefined;
const spriteSets = new Map<Look, HTMLCanvasElement[]>();
const galaxies: (ReturnType<typeof milkyWay> & { paper: boolean })[] = [];

/**
 * Hands back the bitmaps kept for the backdrop. They are tens of megabytes and only the star view uses them, so
 * they go when it closes instead of staying for the life of the app; the next visit paints them again.
 */
export function releaseStarBackdrops() {
  for (const galaxy of galaxies) galaxy.canvas.width = galaxy.canvas.height = 0;
  galaxies.length = 0;
  for (const sprites of spriteSets.values()) for (const sprite of sprites) sprite.width = sprite.height = 0;
  spriteSets.clear();
  backdropStars = undefined;
}

const cachedGalaxy = (length: number, band: number, paper: boolean) =>
  galaxies.find(item => item.paper === paper && item.length === length && item.band === band);

function galaxyFor(length: number, band: number, paper: boolean) {
  const found = galaxies.findIndex(item => item.paper === paper && item.length === length && item.band === band);
  const galaxy = found >= 0 ? galaxies.splice(found, 1)[0] : { ...milkyWay(length, band, paper), paper };
  galaxies.push(galaxy);
  // Each one is a large bitmap: keep the last few and hand the memory of the rest straight back.
  while (galaxies.length > 3) {
    const old = galaxies.shift()!;
    old.canvas.width = old.canvas.height = 0;
  }
  return galaxy;
}

/** Fine star dust that hugs the Milky Way band, stored in band units so it survives resizes. */
function bandDust(count: number) {
  const random = seeded(20519);
  return Array.from({ length: count }, () => {
    const along = random() - .5;
    return { along, across: spread(random) * (.5 - Math.abs(along) * .35), size: .4 + random() ** 4 * .9, light: .1 + random() ** 2 * .42 };
  });
}

/** Paints the Milky Way and its dust once per size bucket. */
const galaxySize = (width: number, height: number) => ({
  length: Math.ceil(Math.hypot(width, height) * 1.45 / 160) * 160,
  band: Math.ceil(Math.max(150, Math.min(width, height) * .3) / 60) * 60,
});

function milkyWay(length: number, band: number, paper: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = length;
  canvas.height = Math.ceil(band * 3.4);
  const ctx = canvas.getContext('2d')!;
  const random = seeded(40213);
  const cx = canvas.width / 2, cy = canvas.height / 2;
  const curve = (x: number) => Math.sin(x / length * 4.1 + .7) * band * .3;
  const tints: Color[] = paper ? [[118, 128, 150], [132, 140, 162], [146, 136, 160], [118, 140, 150], [170, 140, 128]]
    : [[86, 116, 182], [112, 144, 210], [138, 128, 200], [96, 156, 178], [198, 156, 168]];
  const strength = paper ? 1.3 : 1;
  function cloud(x: number, y: number, radius: number, color: Color, alpha: number) {
    const gradient = ctx.createRadialGradient(cx + x, cy + y, 0, cx + x, cy + y, radius);
    gradient.addColorStop(0, rgba(color, alpha));
    gradient.addColorStop(.4, rgba(color, alpha * .55));
    gradient.addColorStop(.75, rgba(color, alpha * .14));
    gradient.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = gradient;
    ctx.fillRect(cx + x - radius, cy + y - radius, radius * 2, radius * 2);
  }
  ctx.globalCompositeOperation = paper ? 'source-over' : 'lighter';
  for (let i = 0; i < 190; i++) {
    const x = (random() - .5) * length, end = Math.abs(x) / (length / 2), taper = 1 - end * end * .55;
    cloud(x, curve(x) + spread(random) * band * .42 * taper, band * (.16 + random() ** 2 * .55) * taper,
      tints[random() < .07 ? 4 : Math.floor(random() * 4)], (.02 + random() * .036) * (1 - end * .6) * strength);
  }
  for (let i = 0; i < 34; i++) {
    const x = (random() - .5) * length * .8;
    cloud(x, curve(x) + spread(random) * band * .14, band * (.05 + random() * .12), paper ? [104, 116, 142] : [176, 194, 236], .04 + random() * .05);
  }
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 90; i++) {
    const x = (random() - .5) * length * .92;
    cloud(x, curve(x) + band * .04 + spread(random) * band * .09, band * (.06 + random() * .12), [0, 0, 0], .1 + random() * .14);
  }
  ctx.globalCompositeOperation = 'destination-in';
  for (const vertical of [true, false]) {
    const mask = ctx.createLinearGradient(0, 0, vertical ? 0 : canvas.width, vertical ? canvas.height : 0);
    mask.addColorStop(0, '#fff0');
    mask.addColorStop(vertical ? .24 : .12, '#fff');
    mask.addColorStop(vertical ? .76 : .88, '#fff');
    mask.addColorStop(1, '#fff0');
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = paper ? '#56617a' : '#cad8f1';
  for (const star of bandDust(1100)) {
    const x = star.along * length;
    ctx.globalAlpha = star.light * (paper ? .55 : 1);
    ctx.fillRect(cx + x, cy + curve(x) + star.across * band, star.size, star.size);
  }
  ctx.globalAlpha = 1;
  return { canvas, length, band };
}

/** Pre-rendered night-sky names: the soft shadow behind each one is costly to blur again on every frame. */
const labelSprites = 96, labelPad = 9;

/**
 * Returns the painter for one sky. `repaint` is asked for a frame when something finished outside a frame (the
 * backdrop for a new window size); `release` drops what this sky keeps and stops anything it has pending.
 */
export function starLight(
  ctx: CanvasRenderingContext2D,
  plot: RelationPlot,
  map: StarMap,
  look: Look = 'night',
  noteTags?: () => ReadonlyMap<string, string[]> | undefined,
  repaint?: () => void,
) {
  const paper = look === 'paper';
  const palette = paper ? paperInks : starColors;
  const sunGold: Color = paper ? paperGold : goldenStar;
  const starInk: Color = paper ? [34, 42, 56] : ink;
  const ground = paper ? getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() || '#fdfdfd' : '#070b14';
  let sprites = spriteSets.get(look);
  if (!sprites) spriteSets.set(look, sprites = [...palette, sunGold].map(color => starSprite(color, paper)));
  const gold = sprites.length - 1;
  const layers = backdropStars ??= seededStars(760);
  const { density } = map;
  const landmarks = new Set(map.labels.slice(0, 8).filter(id => map.roles[id] === 1));
  const few = clamp(1 - plot.nodes.length / 120);
  const widths = new Float32Array(plot.nodes.length).fill(-1);
  const alphas = new Float32Array(plot.nodes.length);
  const radii = new Float32Array(plot.nodes.length);
  const hashes = Float64Array.from({ length: plot.nodes.length }, (_, i) => hash(i));
  const outgoing = new Uint32Array(plot.nodes.length);
  const incident = plot.nodes.map((): StarEdge[] => []);
  for (const edge of plot.edges) {
    outgoing[edge[0]]++;
    incident[edge[0]].push(edge);
    incident[edge[1]].push(edge);
  }
  const lineTints = map.colors.map((color, i): Color => {
    const tint = i === map.brightest ? sunGold : palette[color];
    return paper ? tint : [mix(tint[0], 255, .3), mix(tint[1], 255, .3), mix(tint[2], 255, .3)];
  });
  let galaxy: ReturnType<typeof milkyWay> | undefined;
  // The size the backdrop is waiting to be painted at while a resize goes on.
  let wanted: { length: number; band: number } | null = null, rebuild = 0;
  const names = new Map<string, HTMLCanvasElement>();
  let vignette: CanvasGradient | undefined, vignetteWidth = 0, vignetteHeight = 0;
  // Scratch space reused by every frame, so a steady view allocates next to nothing.
  let lines = new Float32Array(9 * 512);
  const cells = new Map<number, number[]>();
  let orderSystem: StarSystem | null = null, systemOrder: number[] = [];

  function glow(x: number, y: number, radius: number, color: number, alpha: number) {
    ctx.globalAlpha = clamp(alpha);
    ctx.drawImage(sprites![color], x - radius, y - radius, radius * 2, radius * 2);
    ctx.globalAlpha = 1;
  }

  function sky(frame: Frame) {
    const { width, height, x, y, scale, fitted, flight, shift, time, parallaxX, parallaxY } = frame;
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    if (paper) graticule(frame);
    const size = galaxySize(width, height);
    if (galaxy?.length !== size.length || galaxy.band !== size.band) {
      const cached = cachedGalaxy(size.length, size.band, paper);
      if (!galaxy || cached) {
        window.clearTimeout(rebuild);
        wanted = null;
        galaxy = galaxyFor(size.length, size.band, paper);
      } else if (wanted?.length !== size.length || wanted.band !== size.band) {
        // Painting the Milky Way takes a few hundred gradients over megapixels. While the window is being dragged
        // to a new size the old one is stretched to fit, and the new one is painted once the size stays put.
        wanted = size;
        window.clearTimeout(rebuild);
        rebuild = window.setTimeout(() => {
          const target = wanted;
          wanted = null;
          if (!target) return;
          galaxy = galaxyFor(target.length, target.band, paper);
          repaint?.();
        }, 240);
      }
    }
    const stretchX = size.length / galaxy.length, stretchY = size.band / galaxy.band;
    const drawnWidth = galaxy.canvas.width * stretchX, drawnHeight = galaxy.canvas.height * stretchY;
    ctx.save();
    ctx.translate(width * .52 - x * .06 + parallaxX * .45, height * .47 - y * .06 + parallaxY * .45);
    ctx.rotate(-.42);
    ctx.drawImage(galaxy.canvas, -drawnWidth / 2, -drawnHeight / 2, drawnWidth, drawnHeight);
    ctx.restore();
    const wrap = (value: number, size: number) => ((value % size) + size) % size;
    const zoomDepth = Math.log(Math.max(.5, scale / fitted));
    ctx.fillStyle = paper ? '#4a5468' : '#9fbde6';
    for (let idx = 0; idx < layers.length; idx++) {
      const star = layers[idx];
      const parallax = .11 + star.depth * .28;
      const zoom = 1 + zoomDepth * parallax;
      const px = wrap((star.x - .5) * width * zoom + width / 2 - x * parallax + parallaxX * (.25 + star.depth), width);
      const py = wrap((star.y - .5) * height * zoom + height / 2 - y * parallax + parallaxY * (.25 + star.depth), height);
      const twinkle = !paper && star.light > .45 ? .78 + .22 * Math.sin(time * .0014 + idx * 1.9) : 1;
      ctx.globalAlpha = star.light * twinkle * (.24 + star.depth * .3) * (paper ? .5 : 1);
      ctx.fillRect(px, py, star.size, star.size);
      if (flight > .04 && star.depth > .94 && star.size > .7) {
        ctx.globalAlpha = flight * star.light * .55;
        ctx.strokeStyle = paper ? '#7d889c' : '#b0cbea';
        ctx.lineWidth = star.size * .7;
        const reach = (1 + shift) * 28 * flight;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + (px / width - .5) * reach, py + (py / height - .5) * reach);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (!vignette || vignetteWidth !== width || vignetteHeight !== height) {
      vignette = ctx.createRadialGradient(width / 2, height * .46, Math.min(width, height) * .32,
        width / 2, height * .46, Math.hypot(width, height) * .64);
      vignette.addColorStop(0, paper ? 'rgba(85,85,85,0)' : 'rgba(4,7,13,0)');
      vignette.addColorStop(1, paper ? 'rgba(85,85,85,.08)' : 'rgba(4,7,13,.46)');
      vignetteWidth = width;
      vignetteHeight = height;
    }
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }

  /** A faint coordinate grid, like the right-ascension and declination lines on a printed atlas. */
  function graticule(frame: Frame) {
    const { width, height, x, y, scale } = frame;
    let step = 240 * scale;
    while (step < 90) step *= 2;
    while (step > 360) step /= 2;
    const left = ((width / 2 - x * scale) % step + step) % step, top = ((height / 2 - y * scale) % step + step) % step;
    ctx.beginPath();
    for (let gx = left; gx < width; gx += step) { ctx.moveTo(gx, 0); ctx.lineTo(gx, height); }
    for (let gy = top; gy < height; gy += step) { ctx.moveTo(0, gy); ctx.lineTo(width, gy); }
    ctx.strokeStyle = 'rgba(70,84,110,.075)';
    ctx.lineWidth = .6;
    ctx.stroke();
  }

  /** Sweeping stroke for orbits: bright where light catches the ring, fading around the far side. */
  function sweep(x: number, y: number, phase: number, alpha: number) {
    const bright: Color = paper ? [64, 80, 106] : [196, 214, 242], dim: Color = paper ? [96, 110, 134] : [153, 188, 230];
    if (paper) alpha *= 1.7;
    if (typeof ctx.createConicGradient !== 'function') return rgba(dim, alpha * .7);
    const gradient = ctx.createConicGradient(phase, x, y);
    gradient.addColorStop(0, rgba(bright, alpha * 1.25));
    gradient.addColorStop(.32, rgba(dim, alpha * .4));
    gradient.addColorStop(.62, rgba(dim, alpha * .12));
    gradient.addColorStop(1, rgba(bright, alpha * 1.25));
    return gradient;
  }

  /** Every sun carries a gravitational aura and faint orbits; the more notes it gathers, the wider it glows. */
  function auras(frame: Frame, distance: number) {
    const { width, height, screenX: xs, screenY: ys, scale, system, intro, flight } = frame;
    const appear = smooth((intro - 220) / 820);
    if (appear < .01) return;
    for (const star of map.systems) {
      if (star.size < 2) continue;
      const prominence = landmarks.has(star.sun) ? 1 : 1 - distance;
      if (prominence < .02) continue;
      const x = xs[star.sun], y = ys[star.sun];
      const radius = star.radius * scale * 1.2;
      if (radius < 8 || x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
      const tint = star.sun === map.brightest ? sunGold : palette[star.color];
      const light = Math.min(.13, .05 + Math.sqrt(star.size) * .016) * (system ? .35 : 1) * appear * (paper ? 1.25 : 1) * prominence;
      const ring = clamp((star.orbits[0] ?? star.radius * .6) / (star.radius * 1.2), .25, .78);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(1, tilt);
      const aura = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      aura.addColorStop(0, rgba(tint, light));
      aura.addColorStop(ring * .4, rgba(tint, light * .48));
      aura.addColorStop(ring, rgba(tint, light * .32));
      aura.addColorStop(ring + (1 - ring) * .45, rgba(tint, light * .09));
      aura.addColorStop(1, rgba(tint, 0));
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      const alpha = appear * (1 - smooth(flight * 3)) * .17 * (1 - density);
      if (system || alpha < .005) continue;
      ctx.lineWidth = .8;
      if (paper) ctx.setLineDash([2, 4]);
      for (const [i, orbit] of star.orbits.entries()) {
        const screen = orbit * scale;
        if (screen < 16) continue;
        ctx.strokeStyle = sweep(x, y, -2.2 + star.sun * .37 + i * .9, alpha);
        ctx.beginPath();
        ctx.ellipse(x, y, screen, screen * tilt, 0, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }

  /** Links are gently bowed gravity lines: they stop short of each body and glow in the colours of both ends. */
  function strokeEdges(edges: StarEdge[], frame: Frame, alpha: number) {
    const { width, height, screenX: xs, screenY: ys, system, arrows } = frame;
    if (alpha < .005 || !edges.length) return;
    if (paper) alpha = Math.min(.75, alpha * 1.6);
    const gap = system ? 8 : 6;
    let filled = 0;
    for (const [a, b] of edges) {
      const x = xs[a], y = ys[a], endX = xs[b], endY = ys[b];
      const dx = endX - x, dy = endY - y;
      const distance = Math.hypot(dx, dy);
      const bend = Math.min(distance * (system ? .07 : .13), 70);
      if (Math.max(x, endX) < -bend || Math.min(x, endX) > width + bend || Math.max(y, endY) < -bend || Math.min(y, endY) > height + bend) continue;
      if (distance < gap * 2 + 4) continue;
      // A constant side means a link and its reverse bow apart into a lens instead of overlapping.
      const cx = (x + endX) / 2 - dy / distance * bend, cy = (y + endY) / 2 + dx / distance * bend;
      const startLength = Math.hypot(cx - x, cy - y), endLength = Math.hypot(endX - cx, endY - cy);
      if (filled + 9 > lines.length) {
        const grown = new Float32Array(lines.length * 2);
        grown.set(lines);
        lines = grown;
      }
      lines[filled++] = a;
      lines[filled++] = b;
      lines[filled++] = x + (cx - x) / startLength * gap;
      lines[filled++] = y + (cy - y) / startLength * gap;
      lines[filled++] = cx;
      lines[filled++] = cy;
      lines[filled++] = endX - (endX - cx) / endLength * gap;
      lines[filled++] = endY - (endY - cy) / endLength * gap;
      lines[filled++] = distance;
    }
    if (!filled) return;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    if (filled / 9 > 260) {
      ctx.beginPath();
      for (let k = 0; k < filled; k += 9) {
        ctx.moveTo(lines[k + 2], lines[k + 3]);
        ctx.quadraticCurveTo(lines[k + 4], lines[k + 5], lines[k + 6], lines[k + 7]);
      }
      ctx.strokeStyle = rgba(paper ? [70, 84, 108] : [164, 196, 236], alpha);
      ctx.stroke();
    } else for (let k = 0; k < filled; k += 9) {
      const gradient = ctx.createLinearGradient(lines[k + 2], lines[k + 3], lines[k + 6], lines[k + 7]);
      gradient.addColorStop(0, rgba(lineTints[lines[k]], alpha * 1.3));
      gradient.addColorStop(.5, rgba(paper ? [112, 124, 144] : [150, 180, 226], alpha * .55));
      gradient.addColorStop(1, rgba(lineTints[lines[k + 1]], alpha * 1.3));
      ctx.strokeStyle = gradient;
      ctx.beginPath();
      ctx.moveTo(lines[k + 2], lines[k + 3]);
      ctx.quadraticCurveTo(lines[k + 4], lines[k + 5], lines[k + 6], lines[k + 7]);
      ctx.stroke();
    }
    if (!arrows || (!system && filled / 9 > 220)) return;
    ctx.beginPath();
    for (let k = 0; k < filled; k += 9) {
      if (lines[k + 8] < (system ? 30 : 42)) continue;
      const tipX = lines[k + 6], tipY = lines[k + 7];
      const dx = tipX - lines[k + 4], dy = tipY - lines[k + 5], length = Math.hypot(dx, dy) || 1;
      const ux = dx / length, uy = dy / length;
      const head = system ? 5 : 4.2, wing = system ? 2.6 : 2.1;
      ctx.moveTo(tipX - ux * head - uy * wing, tipY - uy * head + ux * wing);
      ctx.lineTo(tipX, tipY);
      ctx.lineTo(tipX - ux * head + uy * wing, tipY - uy * head - ux * wing);
    }
    ctx.strokeStyle = rgba(paper ? [60, 74, 98] : [186, 210, 242], Math.min(.88, Math.max(alpha * 1.45, system ? .45 : .28)));
    ctx.stroke();
  }

  function trace(from: number, to: number, progress: number, frame: Frame, color: Color, sprite: number, trail: boolean) {
    if (progress <= 0) return;
    const { screenX: xs, screenY: ys } = frame;
    const x = xs[from], y = ys[from], dx = xs[to] - x, dy = ys[to] - y;
    if (Math.hypot(dx, dy) < 1) return;
    const head = clamp(progress);
    const tail = trail ? 0 : Math.max(0, head - .35);
    const gx = x + dx * head, gy = y + dy * head;
    const gradient = ctx.createLinearGradient(x + dx * tail, y + dy * tail, gx, gy);
    const fade = 1 - clamp((progress - 1) / .95);
    gradient.addColorStop(0, rgba(color, trail ? .24 * fade : 0));
    gradient.addColorStop(1, rgba(color, .91 * fade));
    ctx.strokeStyle = gradient;
    ctx.lineWidth = trail ? 1.4 : 1.15;
    ctx.beginPath();
    ctx.moveTo(x + dx * tail, y + dy * tail);
    ctx.lineTo(gx, gy);
    ctx.stroke();
    glow(gx, gy, 17, sprite, fade * .77);
  }

  function orbits(frame: Frame, system: StarSystem) {
    const { screenX: xs, screenY: ys, scale, arrival } = frame;
    const alpha = smooth((arrival - 500) / 520) * .3;
    if (alpha < .005) return;
    const x = xs[system.center], y = ys[system.center];
    ctx.lineWidth = .9;
    if (paper) ctx.setLineDash([2, 4]);
    for (const [i, radius] of system.orbits.entries()) {
      ctx.strokeStyle = sweep(x, y, -2.2 + i * .9, alpha);
      ctx.beginPath();
      ctx.ellipse(x, y, radius * scale, radius * scale * .72, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  function ringLabel(node: number, x: number, y: number, frame: Frame) {
    const { width, height, preview } = frame;
    const item = plot.nodes[node];
    const label = item.label;
    const inCount = plot.incoming[node];
    const outCount = outgoing[node];
    const nodeTags = noteTags?.()?.get(item.path);
    const linkSummary = inCount || outCount ? t('relations.incomingOutgoing', { value: inCount, detail: outCount }) : t('relations.noIncomingOrOutgoingLinks');
    const metaText = nodeTags?.length ? `${linkSummary} · ${nodeTags.slice(0, 2).map(tag => '#' + tag).join(' ')}` : linkSummary;

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = '500 13px ' + typeface;
    const titleW = ctx.measureText(label).width;
    ctx.font = '400 11px ' + typeface;
    const metaW = ctx.measureText(metaText).width;
    const w = clamp(Math.max(titleW, metaW) + 22, 84, width - 20);
    const h = 44;
    const px = clamp(x + 14, 10, width - w - 10), py = clamp(y - 52, 7, height - h - 10);

    ctx.fillStyle = paper ? 'rgba(255,255,253,.97)' : 'rgba(12,18,30,.96)';
    ctx.strokeStyle = preview === node ? (paper ? '#c9a27a' : '#846b4e') : paper ? '#d7dfd5' : '#354559';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(px, py, w, h, 8);
    ctx.fill();
    ctx.stroke();

    ctx.font = '500 13px ' + typeface;
    ctx.fillStyle = paper ? '#242c26' : '#e8effb';
    ctx.fillText(label, px + 11, py + 15, w - 22);

    ctx.font = '400 11px ' + typeface;
    ctx.fillStyle = paper ? '#5b677d' : '#9ab0cc';
    ctx.fillText(metaText, px + 11, py + 31, w - 22);
  }

  /** Printed-atlas star: an ink disc with a paper-coloured gap around it, so lines break before touching the star. */
  function printStar(i: number, x: number, y: number, radius: number, role: number, alpha: number, special: boolean, warm: boolean,
    golden: boolean, distance: number) {
    const detail = 1 - distance;
    const r = Math.max(mix(role ? 1.5 : 1.7, .60, distance), radius * (role === 1 ? 1.05 : .85));
    radii[i] = r + detail;
    const tint: Color = golden ? sunGold : role === 1 ? palette[map.colors[i]] : starInk;
    if (detail > .05) {
      if (role === 1 || special) glow(x, y, r * 7, golden ? gold : map.colors[i], alpha * .55 * detail);
      ctx.globalAlpha = alpha * detail;
      ctx.fillStyle = ground;
      ctx.beginPath();
      ctx.arc(x, y, r + 2.2, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    if (!role && !special) {
      ctx.strokeStyle = rgba(starInk, .6);
      ctx.lineWidth = .9;
      ctx.stroke();
    } else {
      ctx.fillStyle = rgba(tint, role === 1 || golden ? .95 : role === 3 ? .7 : .86);
      ctx.fill();
    }
    if ((role === 1 || special) && detail > .05) {
      ctx.strokeStyle = rgba(tint, .7 * detail);
      ctx.lineWidth = .8;
      ctx.beginPath();
      ctx.arc(x, y, r + 2.8, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (golden || warm) {
      ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.moveTo(x + dx * (r + 5), y + dy * (r + 5));
        ctx.lineTo(x + dx * (r + 10), y + dy * (r + 10));
      }
      ctx.strokeStyle = rgba(sunGold, .85);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** One name in one font and colour, drawn once with its halo at the canvas resolution and then reused. */
  function nameSprite(id: number, font: string, color: Color, w: number, h: number) {
    const ratio = ctx.getTransform().a || 1;
    const key = id + '|' + font + '|' + color.join(',') + '|' + ratio;
    let sprite = names.get(key);
    if (sprite) {
      // Most recently used last, so the oldest is the one dropped.
      names.delete(key);
      names.set(key, sprite);
      return sprite;
    }
    sprite = document.createElement('canvas');
    sprite.width = Math.ceil((w + labelPad * 2) * ratio);
    sprite.height = Math.ceil((h + labelPad * 2) * ratio);
    const pen = sprite.getContext('2d')!;
    pen.scale(ratio, ratio);
    pen.font = font;
    pen.textBaseline = 'middle';
    pen.textAlign = 'left';
    pen.shadowColor = 'rgba(3,6,12,.95)';
    // Like the stage itself: shadowBlur ignores the scale, so this is the same 7 device pixels as before.
    pen.shadowBlur = 7;
    pen.fillStyle = 'rgb(' + color.join(',') + ')';
    pen.fillText(plot.nodes[id].label, labelPad, labelPad + h / 2 + .5);
    names.set(key, sprite);
    if (names.size > labelSprites) {
      const [oldest, old] = names.entries().next().value!;
      old.width = old.height = 0;
      names.delete(oldest);
    }
    return sprite;
  }

  const overlaps = (boxes: LabelBox[], x: number, y: number, w: number, h: number) =>
    boxes.some(box => x < box.x + box.w + 6 && x + w + 6 > box.x && y < box.y + box.h + 3 && y + h + 3 > box.y);

  /** Keeps names clear of nearby stars with enough contrast to compete with the text. */
  function starGrid(xs: Float32Array, ys: Float32Array, minAlpha: number) {
    // Only on-screen stars are filed, so the set of cells is bounded by the stage and can be reused.
    for (const cell of cells.values()) cell.length = 0;
    for (let i = 0; i < plot.nodes.length; i++) {
      if (alphas[i] < minAlpha) continue;
      const key = Math.floor(xs[i] / 24) * 8192 + Math.floor(ys[i] / 24);
      const cell = cells.get(key);
      if (cell) cell.push(i); else cells.set(key, [i]);
    }
    return (id: number, x: number, y: number, w: number, h: number) => {
      for (let cx = Math.floor((x - 4) / 24); cx <= Math.floor((x + w + 4) / 24); cx++) {
        for (let cy = Math.floor((y - 4) / 24); cy <= Math.floor((y + h + 4) / 24); cy++) {
          for (const other of cells.get(cx * 8192 + cy) ?? []) {
            if (other !== id && xs[other] > x - 4 && xs[other] < x + w + 4 && ys[other] > y - 4 && ys[other] < y + h + 4) return true;
          }
        }
      }
      return false;
    };
  }

  /** Keep a few landmarks in the overview, then let nearby names resolve as the camera moves in. */
  function nameStars(frame: Frame) {
    const { width, height, screenX: xs, screenY: ys, system, scale, fitted, hover, preview, flight, intro, arrival, tagged } = frame;
    const placed: LabelBox[] = [];
    const reveal = smooth((intro - 810) / 520) * (1 - smooth(flight * 3));
    if (reveal < .02) return placed;
    const zoom = scale / fitted;
    const overview = !system && zoom < 1.38;
    const sparse = plot.nodes.length <= 28;
    const overviewBudget = sparse ? Math.min(18, plot.nodes.length) : Math.round(mix(8, 4, density));
    const budget = system ? 28 : overview ? overviewBudget : Math.min(52, Math.round(8 + (zoom - 1) * 16));
    const covers = starGrid(xs, ys, overview ? mix(.3, .55, density) : .3);
    if (system && orderSystem !== system) {
      orderSystem = system;
      systemOrder = [system.center, ...map.labels.filter(id => id !== system.center && system.levels.has(id))];
    }
    const order = system ? systemOrder : map.labels;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = ground;
    for (const id of order) {
      if (placed.length >= budget) break;
      if (id === hover || id === preview || alphas[id] < .3) continue;
      if (system && !system.levels.has(id)) continue;
      if (tagged.size && !tagged.has(id) && id !== system?.center) continue;
      if (overview && !tagged.has(id) && !sparse && map.roles[id] !== 1) continue;
      if (overview && density >= .65 && !landmarks.has(id) && !tagged.has(id)) continue;
      const x = xs[id], y = ys[id];
      if (x < -20 || y < 40 || x > width + 20 || y > height - 40) continue;
      const focus = id === system?.center, sun = !system && map.roles[id] === 1;
      const level = system?.levels.get(id);
      const labelAlpha = reveal * (level ? smooth((arrival - 395 - (level - 1) * 390) / 260) : 1);
      if (labelAlpha < .05) continue;
      const font = (focus ? '600 13px ' : sun ? '600 12px ' : '500 12px ') + typeface;
      ctx.font = font;
      let w = focus || sun ? -1 : widths[id];
      if (w < 0) {
        w = ctx.measureText(plot.nodes[id].label).width;
        if (!focus && !sun) widths[id] = w;
      }
      const warm = id === map.brightest && map.brightness[id] >= .34;
      const h = focus ? 17 : 15, r = radii[id] + (warm && !focus ? radii[id] * 3.4 : 6);
      const spots: [number, number][] = focus ? [[x - w / 2, y + r + 12]] : [
        [x + r, y - h / 2], [x - r - w, y - h / 2], [x - w / 2, y + r - 2], [x - w / 2, y - r - h + 2],
      ];
      const spot = spots.find(([sx, sy]) => sx > 6 && sx + w < width - 6 && sy > 58 && sy + h < height - 62
        && !overlaps(placed, sx, sy, w, h) && !covers(id, sx, sy, w, h));
      if (!spot) continue;
      placed.push({ id, x: spot[0], y: spot[1], w, h });
      const weight = focus ? 1 : level === 1 ? .9 : system ? .66 : [overview ? .64 : .72, .94, .81, .72][map.roles[id]];
      if (!paper) {
        // The sprite holds the colour; how strongly the name shows is the opacity it is drawn with.
        ctx.globalAlpha = clamp(focus ? labelAlpha : weight * labelAlpha * Math.min(1, alphas[id] + .1));
        ctx.drawImage(nameSprite(id, font, focus ? [246, 220, 182] : starInk, w, h), spot[0] - labelPad, spot[1] - labelPad, w + labelPad * 2, h + labelPad * 2);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.fillStyle = focus ? rgba([150, 82, 24], labelAlpha)
        : rgba(starInk, weight * labelAlpha * Math.min(1, alphas[id] + .1) * 1.05);
      ctx.globalAlpha = labelAlpha;
      ctx.strokeText(plot.nodes[id].label, spot[0], spot[1] + h / 2 + .5);
      ctx.globalAlpha = 1;
      ctx.fillText(plot.nodes[id].label, spot[0], spot[1] + h / 2 + .5);
    }
    return placed;
  }

  const paint = (frame: Frame): LabelBox[] => {
    sky(frame);
    const { width, height, screenX: xs, screenY: ys, system, scale, arrival, flight, preview, lock, hover, tagged,
      constellation, fresh, freshAge, intro, time } = frame;
    const distance = density * (system ? .7 : 1 - smooth((scale / frame.fitted - 1.2) / 1.4));
    auras(frame, distance);
    const focus = system?.center ?? -1;
    if (system) {
      orbits(frame, system);
      system.bands.forEach((edges, band) => {
        strokeEdges(edges, frame, clamp((arrival - 450 - band * 390) / 360) * (.5 - band * .14));
      });
    } else {
      const sparse = clamp(1 - plot.edges.length / 700) * .3;
      const zoomed = clamp((scale / frame.fitted - (density > .35 ? 2.2 : 1.04)) / 1.5) * .13;
      strokeEdges(plot.edges, frame, Math.max(sparse, zoomed) * smooth((intro - 900) / 800) * (tagged.size ? .45 : 1));
    }
    const highlight = hover >= 0 && preview < 0 && (!system || arrival > 600) ? hover : -1;
    const neighbors = highlight >= 0 ? plot.connected[highlight] : undefined;
    if (neighbors?.size) {
      const edges = incident[highlight];
      strokeEdges(system ? edges.filter(([from, to]) => system.levels.has(from) && system.levels.has(to)) : edges, frame, .57);
    }
    if (constellation.length) {
      ctx.strokeStyle = paper ? 'rgba(40,118,108,.72)' : 'rgba(120,216,194,.69)';
      ctx.lineWidth = 1.15;
      ctx.setLineDash([3, 6]);
      ctx.beginPath();
      for (const [a, b] of constellation) {
        ctx.moveTo(xs[a], ys[a]);
        ctx.lineTo(xs[b], ys[b]);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (system && arrival < 1630) for (const { from, to, level } of system.parents) {
      trace(from, to, (arrival - 180 - (level - 1) * 390) / 350, frame, level === 1 ? sunGold : palette[1],
        level === 1 ? gold : 1, false);
    }
    for (const [i, [a, b]] of fresh.entries()) {
      const progress = (freshAge - 230 - i * 125) / 960;
      trace(a, b, progress, frame, sunGold, gold, true);
      const spark = Math.sin(Math.PI * clamp((progress - .91) / .55));
      if (spark > .012) glow(xs[b], ys[b], 44, gold, spark * .85);
    }

    for (let i = 0; i < plot.nodes.length; i++) {
      const x = xs[i], y = ys[i];
      alphas[i] = 0;
      if (x < -42 || y < -42 || x > width + 42 || y > height + 42) continue;
      const level = system?.levels.get(i);
      const lit = level ? clamp((arrival - 380 - (level - 1) * 390) / 280) : 0;
      const special = i === focus || i === preview || i === hover;
      const warm = i === map.brightest && map.brightness[i] >= .34;
      const role = map.roles[i];
      const sprite = warm || i === focus || i === preview ? gold : map.colors[i];
      const emphasized = special || tagged.has(i) || (neighbors?.has(i) && (!system || level !== undefined));
      const distant = emphasized || warm || landmarks.has(i) || level !== undefined ? 0 : distance;
      const seed = hashes[i];
      const dawn = smooth((intro - (role === 1 ? 80 : role === 2 ? 330 + seed * 220 : role === 3 ? 560 + seed * 260 : 760 + seed * 380)) / 460);
      const intensity = (emphasized ? 1
        : system ? (level === undefined ? .25 : .23 + .72 * lit) : tagged.size ? .33 : role ? .94 : .85) * dawn;
      if (intensity < .01) continue;
      const power = map.brightness[i];
      const pixel = i === focus ? 4.35 : i === preview ? 3.0 : i === hover ? 2.6
        : role === 1 ? 1.9 + few * .6 + power * 1.6 : role === 2 ? 1.2 + few * .5 + power * 1.4
        : role === 3 ? 1 + few * .35 + power : 1.45 + few * .45;
      const radius = pixel * clamp(.80 + scale / frame.fitted * .20, .82, 1.21) * (1 - .54 * distant);
      const variation = mix(1, role === 1 ? .30 + seed * .20 : .18 + seed * .30, distant);
      alphas[i] = intensity * variation;
      radii[i] = radius;
      if (paper) {
        printStar(i, x, y, radius, role, alphas[i], special, warm, i === focus || i === preview || warm, distant);
        continue;
      }
      const breath = warm || i === focus ? 1 + .045 * Math.sin(time * .0011 + i) : 1;
      const glowAlpha = alphas[i] * (.6 + power * .4) * (1 - .82 * distant);
      if (glowAlpha >= .04) glow(x, y, radius * (i === focus ? 16 : warm ? 11.5 : glowReach[role]) * breath, sprite, glowAlpha);
      const coreR = Math.max(mix(role ? 1.15 : 1.05, .55, distant), radius * .7);
      // One opaque ink with the opacity on the context: the same pixels as an rgba() string per star, without the strings.
      ctx.globalAlpha = clamp(alphas[i] * (power > 0 ? .92 : .78));
      ctx.fillStyle = inkStyle;
      ctx.beginPath();
      ctx.arc(x, y, coreR, 0, 2 * Math.PI);
      ctx.fill();
      if (role === 0 && !special && distant < .7) {
        ctx.globalAlpha = clamp(alphas[i] * .26 * (1 - distant));
        ctx.strokeStyle = inkStyle;
        ctx.lineWidth = .7;
        ctx.beginPath();
        ctx.arc(x, y, coreR + 2.4, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if ((warm || i === focus) && intensity > .7) {
        for (const [span, thick, vertical] of [[radius * 5.5, .7, false], [radius * 3.2, .6, true]] as const) {
          const flare = vertical ? ctx.createLinearGradient(x, y - span, x, y + span) : ctx.createLinearGradient(x - span, y, x + span, y);
          flare.addColorStop(0, '#f9d3a000');
          flare.addColorStop(.5, vertical ? '#fff5d980' : '#fff5d9c4');
          flare.addColorStop(1, '#f9d3a000');
          ctx.fillStyle = flare;
          if (vertical) ctx.fillRect(x - thick / 2, y - span, thick, span * 2);
          else ctx.fillRect(x - span, y - thick / 2, span * 2, thick);
        }
      }
    }
    const placed = nameStars(frame);
    if (preview >= 0) {
      const x = clamp(xs[preview], 30, width - 30), y = clamp(ys[preview], 95, height - 44);
      const offscreen = xs[preview] !== x || ys[preview] !== y;
      const shade = ctx.createRadialGradient(x, y, 25, x, y, Math.max(130, width * .56));
      shade.addColorStop(0, paper ? 'rgba(250,250,246,0)' : '#04071200');
      shade.addColorStop(1, paper ? 'rgba(250,250,246,.72)' : 'rgba(3,6,13,.61)');
      ctx.fillStyle = shade;
      ctx.fillRect(0, 0, width, height);
      const radius = mix(61, 18, lock);
      ctx.strokeStyle = rgba(sunGold, .88);
      ctx.lineWidth = 1.25;
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(x, y, radius, i * Math.PI / 2 - .19, i * Math.PI / 2 + .19);
        ctx.stroke();
      }
      if (offscreen) {
        const direction = Math.atan2(ys[preview] - y, xs[preview] - x);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(direction);
        ctx.beginPath();
        ctx.moveTo(-5, -6); ctx.lineTo(4, 0); ctx.lineTo(-5, 6);
        ctx.stroke();
        ctx.restore();
      }
      if (flight < .04) ringLabel(preview, x, y, frame);
    } else if (hover >= 0 && flight < .04) {
      ringLabel(hover, xs[hover], ys[hover], frame);
    }
    return placed.filter(box => box.id >= 0);
  };
  return Object.assign(paint, {
    release() {
      window.clearTimeout(rebuild);
      wanted = null;
      galaxy = undefined;
      for (const sprite of names.values()) sprite.width = sprite.height = 0;
      names.clear();
    },
  });
}
