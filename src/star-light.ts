import { t } from './i18n';
import type { RelationPlot } from './relation-model';
import { goldenStar, orbitTurn, ringTurn, starColors, tilt, type StarEdge, type StarMap, type StarSystem } from './star-map';

export const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));
export const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;
type Color = readonly [number, number, number];
const ink = [241, 246, 255] as const;
/** Night is the glowing sky of the dark theme; paper is a printed star atlas that sits inside the light theme. */
export type Look = 'night' | 'paper';
const paperInks: readonly Color[] = [[96, 108, 128], [58, 96, 148], [40, 118, 108], [120, 88, 148], [164, 84, 92], [66, 116, 166]];
const paperGold = [184, 104, 36] as const;
const rgba = (color: Color, alpha: number) => 'rgba(' + color.join(',') + ',' + clamp(alpha) + ')';
const blend = (from: Color, to: Color, amount: number): Color =>
  [Math.round(mix(from[0], to[0], amount)), Math.round(mix(from[1], to[1], amount)), Math.round(mix(from[2], to[2], amount))];
const white: Color = [255, 255, 255], black: Color = [0, 0, 0];
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const typeface = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif';
const inkStyle = 'rgb(' + ink.join(',') + ')';
/** Halo size per role (lone, sun, planet, moon), in star radii. */
const glowReach = [6.0, 10, 7.2, 5.6];
/** A planet's rings: distance and width in planet radii, and how strongly each band shows, with a gap like Cassini's. */
const ringBands = [[1.42, .2, .45], [1.7, .28, .85], [2.02, .14, .5], [2.22, .07, .3]] as const;
export type LabelBox = { id: number; x: number; y: number; w: number; h: number };

type Frame = {
  width: number; height: number; x: number; y: number; scale: number; fitted: number;
  screenX: Float32Array; screenY: Float32Array;
  system: StarSystem | null; arrival: number; shift: number; flight: number; preview: number; lock: number; hover: number;
  tagged: ReadonlySet<number>; constellation: StarEdge[]; fresh: StarEdge[]; freshAge: number; arrows: boolean;
  intro: number; time: number; parallaxX: number; parallaxY: number;
  /** 1 while the sky is awake and may move on its own (flowing links, meteors); eases to 0 as it falls asleep. */
  motion: number;
  /** Sky time in milliseconds: it only runs while the sky is awake, and turns sun rays and orbit sweeps. */
  clock: number;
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
    x: random(), y: random(), depth: random(), size: .35 + random() ** 3 * .85, light: .15 + random() ** 3 * .65, tint: random(),
  }));
}

/** Field stars are mostly blue-white, with the odd warm giant and violet dwarf. */
const fieldTints = ['#9fbde6', '#d3defc', '#ffd6ab', '#b8a6ff'];
const fieldTint = (tint: number) => tint < .62 ? 0 : tint < .82 ? 1 : tint < .93 ? 2 : 3;

/** A meteor crosses the night sky in most windows of this length; it is a pure function of time so every frame agrees. */
const meteorPeriod = 8200, meteorSpan = 1150;
export function meteorAt(time: number) {
  const k = Math.floor(time / meteorPeriod);
  if (hash(k + 31) < .3) return null;
  const start = k * meteorPeriod + hash(k + 7) * (meteorPeriod - meteorSpan);
  const progress = (time - start) / meteorSpan;
  return progress >= 0 && progress <= 1 ? { k, progress } : null;
}

/** A soft, lumpy gas cloud in one hue with a cooler second hue and a few dark dust lanes, faded to nothing at the rim. */
function nebulaSprite(color: Color, seed: number) {
  const size = 320;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(seed);
  const cool: Color = [mix(color[0], 112, .5), mix(color[1], 92, .5), mix(color[2], 236, .5)];
  const puff = (x: number, y: number, radius: number, tint: Color, alpha: number) => {
    const gradient = pen.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, rgba(tint, alpha));
    gradient.addColorStop(.45, rgba(tint, alpha * .5));
    gradient.addColorStop(1, rgba(tint, 0));
    pen.fillStyle = gradient;
    pen.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };
  pen.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 30; i++) {
    const angle = random() * Math.PI * 2, reach = random() ** .9 * size * .24;
    puff(size / 2 + Math.cos(angle) * reach, size / 2 + Math.sin(angle) * reach * .78, size * (.1 + random() * .2),
      random() < .38 ? cool : color, .045 + random() * .07);
  }
  puff(size / 2, size / 2, size * .2, [mix(color[0], 255, .35), mix(color[1], 255, .35), mix(color[2], 255, .35)], .045);
  pen.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 9; i++) {
    const angle = random() * Math.PI * 2, reach = (.06 + random() * .2) * size;
    puff(size / 2 + Math.cos(angle) * reach, size / 2 + Math.sin(angle) * reach, size * (.04 + random() * .07), [0, 0, 0], .3 + random() * .25);
  }
  pen.globalCompositeOperation = 'destination-in';
  const rim = pen.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  rim.addColorStop(0, '#fff');
  rim.addColorStop(.5, '#fffc');
  rim.addColorStop(1, '#fff0');
  pen.fillStyle = rim;
  pen.fillRect(0, 0, size, size);
  return stamp;
}

/** Planet surfaces: 0 a banded gas giant, 1 a cratered rocky world, 2 a pale ice giant, 3 an ocean world. */
type Surface = 0 | 1 | 2 | 3;
/** Typical hues per surface. A planet takes one by its seed and leans it toward its system's colour. */
const surfaceHues: readonly (readonly Color[])[] = [
  [[222, 176, 124], [204, 142, 112], [184, 162, 214], [150, 186, 214]],
  [[176, 146, 124], [156, 128, 118], [196, 178, 156]],
  [[176, 214, 236], [156, 204, 222], [204, 218, 244]],
  [[58, 118, 192], [46, 138, 162], [76, 102, 186]],
];
const moonHues: readonly Color[] = [[168, 166, 170], [184, 176, 166], [150, 156, 168]];
const skinSize = 64;

/** One planet surface, drawn flat on a disc and darkened toward the limb so it reads as a ball. */
function planetSkin(base: Color, surface: Surface, seed: number) {
  const size = skinSize, c = size / 2, r = c - .5;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(seed);
  const tone = (amount: number) => amount >= 0 ? blend(base, white, amount) : blend(base, black, -amount);
  const blob = (x: number, y: number, radius: number, color: Color, alpha: number) => {
    const gradient = pen.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, rgba(color, alpha));
    gradient.addColorStop(.6, rgba(color, alpha * .6));
    gradient.addColorStop(1, rgba(color, 0));
    pen.fillStyle = gradient;
    pen.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  };
  pen.beginPath();
  pen.arc(c, c, r, 0, 2 * Math.PI);
  pen.clip();
  if (surface === 0) {
    // Cloud bands that waver along the equator, and often a great storm.
    pen.fillStyle = rgba(tone(-.08), 1);
    pen.fillRect(0, 0, size, size);
    for (let y = 0; y < size;) {
      const band = 1.5 + random() * 5.5, wobble = random() * 6.3;
      pen.fillStyle = rgba(tone(random() * .75 - .42), .45 + random() * .45);
      pen.beginPath();
      pen.moveTo(0, y);
      for (let x = 0; x <= size; x += 6) pen.lineTo(x, y + Math.sin(x * .12 + wobble) * .9);
      for (let x = size; x >= 0; x -= 6) pen.lineTo(x, y + band + Math.sin(x * .12 + wobble + 1.3) * .9);
      pen.closePath();
      pen.fill();
      y += band * (.7 + random() * .5);
    }
    if (random() < .75) {
      const x = c + (random() - .5) * r * .9, y = c + r * (.12 + random() * .3);
      pen.fillStyle = rgba(blend(tone(-.15), [206, 104, 76], .5), .9);
      pen.beginPath();
      pen.ellipse(x, y, r * .2, r * .1, 0, 0, 2 * Math.PI);
      pen.fill();
      blob(x - r * .03, y - r * .02, r * .09, tone(.4), .6);
    }
  } else if (surface === 1) {
    // Mottled plains and a scatter of craters, each with a bright rim on one side.
    pen.fillStyle = rgba(tone(-.28), 1);
    pen.fillRect(0, 0, size, size);
    for (let i = 0; i < 30; i++) blob(random() * size, random() * size, 3 + random() * 10, tone(random() * .6 - .32), .55);
    for (let i = 0; i < 9; i++) {
      const x = random() * size, y = random() * size, radius = 1.2 + random() * 3.8;
      pen.fillStyle = rgba(tone(-.5), .55);
      pen.beginPath();
      pen.arc(x, y, radius, 0, 2 * Math.PI);
      pen.fill();
      pen.strokeStyle = rgba(tone(.4), .5);
      pen.lineWidth = .8;
      pen.beginPath();
      pen.arc(x, y, radius, Math.PI * .9, Math.PI * 1.6);
      pen.stroke();
    }
  } else if (surface === 2) {
    // Smooth and pale, with faint streaks and white polar caps.
    pen.fillStyle = rgba(tone(.18), 1);
    pen.fillRect(0, 0, size, size);
    for (let i = 0; i < 12; i++) {
      pen.fillStyle = rgba(tone(random() * .5 - .1), .28);
      pen.fillRect(0, random() * size, size, .8 + random() * 2.4);
    }
    blob(c, c - r * 1.05, r * .62, [246, 250, 255], .95);
    blob(c, c + r * 1.08, r * .45, [240, 246, 255], .8);
  } else {
    // Deep water, a few continents and drifting cloud.
    pen.fillStyle = rgba(tone(-.32), 1);
    pen.fillRect(0, 0, size, size);
    const land = blend(tone(.05), [146, 164, 108], .6);
    for (let i = 0; i < 5; i++) {
      const x = random() * size, y = c + (random() - .5) * r * 1.4;
      for (let k = 0; k < 6; k++) blob(x + (random() - .5) * 14, y + (random() - .5) * 9, 3 + random() * 6, land, .95);
    }
    pen.fillStyle = 'rgba(248,251,255,.5)';
    for (let i = 0; i < 11; i++) {
      pen.beginPath();
      pen.ellipse(random() * size, random() * size, 4 + random() * 9, .8 + random() * 1.6, random() * .5 - .25, 0, 2 * Math.PI);
      pen.fill();
    }
  }
  const limb = pen.createRadialGradient(c - r * .2, c - r * .2, r * .1, c, c, r);
  limb.addColorStop(0, 'rgba(255,255,255,.07)');
  limb.addColorStop(.72, 'rgba(0,0,0,.06)');
  limb.addColorStop(1, 'rgba(0,0,0,.38)');
  pen.fillStyle = limb;
  pen.fillRect(0, 0, size, size);
  return stamp;
}

/** The night side of a planet, lit from the right: turned toward its sun when drawn, so the day side follows the orbit. */
function shadeSprite() {
  const size = skinSize, c = size / 2, r = c - .5;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  pen.beginPath();
  pen.arc(c, c, r, 0, 2 * Math.PI);
  pen.clip();
  const night = pen.createLinearGradient(0, 0, size, 0);
  night.addColorStop(0, 'rgba(2,4,10,.9)');
  night.addColorStop(.38, 'rgba(2,4,10,.8)');
  night.addColorStop(.56, 'rgba(2,4,10,.26)');
  night.addColorStop(.7, 'rgba(2,4,10,0)');
  pen.fillStyle = night;
  pen.fillRect(0, 0, size, size);
  const sheen = pen.createRadialGradient(c + r * .45, c - r * .2, 0, c + r * .45, c - r * .2, r * .6);
  sheen.addColorStop(0, 'rgba(255,255,255,.3)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  pen.fillStyle = sheen;
  pen.fillRect(0, 0, size, size);
  return stamp;
}

/** Soft beams of light around a sun, uneven in length and width; two copies turning against each other shimmer. */
function raySprite(color: Color, seed: number) {
  const size = 256, c = size / 2;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(seed);
  const tint = blend(color, white, .45);
  pen.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 22; i++) {
    const angle = random() * Math.PI * 2, reach = c * (.38 + random() ** 2 * .62), spread = .012 + random() * .032;
    const beam = pen.createRadialGradient(c, c, 0, c, c, reach);
    beam.addColorStop(0, rgba(tint, .5));
    beam.addColorStop(.3, rgba(tint, .2));
    beam.addColorStop(1, rgba(tint, 0));
    pen.fillStyle = beam;
    pen.beginPath();
    pen.moveTo(c, c);
    pen.arc(c, c, reach, angle - spread, angle + spread);
    pen.closePath();
    pen.fill();
  }
  return stamp;
}

/** The paper of the atlas: a warm ivory with fine grain, fibres and faint mottling, made to tile without seams. */
function paperTile(ground: Color) {
  const size = 512;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(7717);
  pen.fillStyle = rgba(ground, 1);
  pen.fillRect(0, 0, size, size);
  for (let i = 0; i < 26; i++) {
    const x = random() * size, y = random() * size, radius = 60 + random() * 140;
    const tint: Color = random() < .5 ? [176, 150, 110] : [150, 160, 182];
    for (const dx of [-size, 0, size]) for (const dy of [-size, 0, size]) {
      const mottle = pen.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, radius);
      mottle.addColorStop(0, rgba(tint, .028));
      mottle.addColorStop(1, rgba(tint, 0));
      pen.fillStyle = mottle;
      pen.fillRect(x + dx - radius, y + dy - radius, radius * 2, radius * 2);
    }
  }
  for (let i = 0; i < 14000; i++) {
    const dark = random() < .62;
    pen.fillStyle = dark ? rgba([96, 78, 52], .02 + random() * .05) : rgba(white, .35 + random() * .4);
    pen.fillRect(random() * size, random() * size, 1, 1);
  }
  pen.lineWidth = .7;
  for (let i = 0; i < 70; i++) {
    const x = random() * size, y = random() * size, turn = random() * Math.PI * 2, reach = 6 + random() * 18;
    pen.strokeStyle = rgba([120, 100, 70], .03 + random() * .04);
    pen.beginPath();
    pen.moveTo(x, y);
    pen.quadraticCurveTo(x + Math.cos(turn + .6) * reach * .6, y + Math.sin(turn + .6) * reach * .6, x + Math.cos(turn) * reach, y + Math.sin(turn) * reach);
    pen.stroke();
  }
  return stamp;
}

/**
 * A watercolour wash for a star system on the atlas: a few blots of pigment that pool darker at their edges, in the
 * system's ink with a softer and a warmer note, speckled with granulation where pigment settled in the paper.
 */
function washSprite(color: Color, seed: number) {
  const size = 320, c = size / 2;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(seed);
  const tints = [color, blend(color, white, .4), blend(color, [214, 150, 118], .35)];
  for (let i = 0; i < 15; i++) {
    const angle = random() * Math.PI * 2, reach = random() ** .8 * size * .2;
    const x = c + Math.cos(angle) * reach, y = c + Math.sin(angle) * reach * .8, radius = size * (.09 + random() * .16);
    const tint = tints[Math.floor(random() * tints.length)], alpha = .07 + random() * .08;
    const blot = pen.createRadialGradient(x, y, 0, x, y, radius);
    blot.addColorStop(0, rgba(tint, alpha * .45));
    blot.addColorStop(.7, rgba(tint, alpha * .7));
    blot.addColorStop(.9, rgba(tint, alpha));
    blot.addColorStop(1, rgba(tint, 0));
    pen.fillStyle = blot;
    pen.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  const deep = blend(color, black, .25);
  for (let i = 0; i < 1500; i++) {
    const angle = random() * Math.PI * 2, reach = random() ** 1.3 * size * .34;
    pen.fillStyle = rgba(deep, .05 + random() * .13);
    pen.fillRect(c + Math.cos(angle) * reach, c + Math.sin(angle) * reach * .82, .8 + random() * .9, .8 + random() * .9);
  }
  pen.globalCompositeOperation = 'destination-in';
  const rim = pen.createRadialGradient(c, c, 0, c, c, c);
  rim.addColorStop(0, '#fff');
  rim.addColorStop(.55, '#fffc');
  rim.addColorStop(1, '#fff0');
  pen.fillStyle = rim;
  pen.fillRect(0, 0, size, size);
  return stamp;
}

/** Engraved rays around a sun on the atlas: fine tapering strokes, long and short in turn, clear of the disc. */
function etchSprite(color: Color, seed: number) {
  const size = 256, c = size / 2;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  const random = seeded(seed);
  for (let i = 0; i < 32; i++) {
    const long = i % 2 === 0, angle = i / 32 * Math.PI * 2 + (random() - .5) * .05;
    const reach = c * (long ? .78 + random() * .2 : .4 + random() * .18), base = long ? 2.1 : 1.3;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    pen.fillStyle = rgba(color, long ? .6 : .42);
    pen.beginPath();
    pen.moveTo(c - sin * base, c + cos * base);
    pen.lineTo(c + cos * reach, c + sin * reach);
    pen.lineTo(c + sin * base, c - cos * base);
    pen.closePath();
    pen.fill();
  }
  pen.globalCompositeOperation = 'destination-out';
  pen.beginPath();
  pen.arc(c, c, c * .17, 0, 2 * Math.PI);
  pen.fill();
  pen.globalCompositeOperation = 'source-over';
  pen.strokeStyle = rgba(color, .5);
  pen.lineWidth = 1.2;
  pen.beginPath();
  pen.arc(c, c, c * .2, 0, 2 * Math.PI);
  pen.stroke();
  pen.setLineDash([1.5, 5]);
  pen.beginPath();
  pen.arc(c, c, c * .9, 0, 2 * Math.PI);
  pen.stroke();
  return stamp;
}

/** The night side of a planet on the atlas: an ink wash with engraver's hatching, turned away from the sun like the night shade. */
function hatchSprite() {
  const size = skinSize, c = size / 2, r = c - .5;
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = size;
  const pen = stamp.getContext('2d')!;
  pen.beginPath();
  pen.arc(c, c, r, 0, 2 * Math.PI);
  pen.clip();
  const night = pen.createLinearGradient(0, 0, size, 0);
  night.addColorStop(0, 'rgba(26,32,58,.42)');
  night.addColorStop(.44, 'rgba(26,32,58,.3)');
  night.addColorStop(.54, 'rgba(26,32,58,.06)');
  night.addColorStop(.6, 'rgba(26,32,58,0)');
  pen.fillStyle = night;
  pen.fillRect(0, 0, size, size);
  pen.beginPath();
  pen.rect(0, 0, size * .5, size);
  pen.clip();
  pen.strokeStyle = 'rgba(26,32,58,.32)';
  pen.lineWidth = 1;
  pen.beginPath();
  for (let k = -size; k < size; k += 4.2) {
    pen.moveTo(k, size);
    pen.lineTo(k + size, 0);
  }
  pen.stroke();
  return stamp;
}

// Planets, their shading and sun rays are small, but there are many: they are kept with the backdrop and go with it.
const planetSkins = new Map<string, HTMLCanvasElement>();
const sunRays = new Map<string, HTMLCanvasElement>();
let planetShade: HTMLCanvasElement | undefined, paperHatch: HTMLCanvasElement | undefined, paperGrain: HTMLCanvasElement | undefined;
let washes: HTMLCanvasElement[] | undefined;

// The backdrop depends only on the theme and the stage size, so it outlives any one sky: a theme switch,
// a new layout or a resize back and forth across a size bucket reuses what was already painted.
let backdropStars: ReturnType<typeof seededStars> | undefined;
const spriteSets = new Map<Look, HTMLCanvasElement[]>();
let nebulae: HTMLCanvasElement[] | undefined;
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
  for (const nebula of nebulae ?? []) nebula.width = nebula.height = 0;
  nebulae = undefined;
  for (const sprite of [...planetSkins.values(), ...sunRays.values(), ...washes ?? [],
    ...[planetShade, paperHatch, paperGrain].filter(sprite => sprite !== undefined)]) sprite.width = sprite.height = 0;
  planetSkins.clear();
  sunRays.clear();
  planetShade = paperHatch = paperGrain = washes = undefined;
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
  // On paper the band is a pale watercolour wash of periwinkle, lilac and teal with a blush of rose, not grey smoke.
  const tints: Color[] = paper ? [[128, 140, 200], [156, 138, 204], [112, 160, 190], [140, 148, 196], [222, 156, 160]]
    : [[74, 108, 198], [108, 138, 228], [146, 112, 222], [72, 158, 192], [226, 148, 172]];
  const strength = paper ? .9 : 1.3;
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
  if (paper) for (let i = 0; i < 18; i++) {
    // Pigment pools at the edge of each wash as it dries, leaving a faint darker rim.
    const x = (random() - .5) * length * .85, radius = band * (.14 + random() * .3);
    const y = curve(x) + spread(random) * band * .3, tint = tints[Math.floor(random() * 4)], alpha = .012 + random() * .014;
    const bloom = ctx.createRadialGradient(cx + x, cy + y, 0, cx + x, cy + y, radius);
    bloom.addColorStop(0, rgba(tint, 0));
    bloom.addColorStop(.78, rgba(tint, alpha * .4));
    bloom.addColorStop(.93, rgba(tint, alpha));
    bloom.addColorStop(1, rgba(tint, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(cx + x - radius, cy + y - radius, radius * 2, radius * 2);
  }
  if (!paper) for (let i = 0; i < 18; i++) {
    // A warm glow where the band is thickest, like the galactic bulge.
    const x = spread(random) * length * .12;
    cloud(x, curve(x) + spread(random) * band * .1, band * (.12 + random() * .2), [236, 190, 150], .025 + random() * .03);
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
  ctx.fillStyle = paper ? '#3e4670' : '#cad8f1';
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
  const starInk: Color = paper ? [30, 38, 66] : ink;
  // The atlas is printed on warm ivory rather than the app's white, with grain fixed to the sheet, not to the sky.
  const ivory: Color = [251, 248, 241];
  const ground = paper ? rgba(ivory, 1) : '#070b14';
  const grain = paper ? ctx.createPattern(paperGrain ??= paperTile(ivory), 'repeat') : null;
  let grainRatio = 0;
  let sprites = spriteSets.get(look);
  if (!sprites) spriteSets.set(look, sprites = [...palette, sunGold].map(color => starSprite(color, paper)));
  const gold = sprites.length - 1;
  const clouds = paper ? washes ??= [...paperInks, paperGold].map((color, i) => washSprite(color, 811 + i * 97))
    : nebulae ??= [...starColors, goldenStar].map((color, i) => nebulaSprite(color, 811 + i * 97));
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
  // Links inside one star system draw its shape; links between systems are bridges and stay quieter, so the
  // overview reads as clusters rather than one tangle.
  const home = new Int32Array(plot.nodes.length).fill(-1);
  map.systems.forEach((star, k) => { for (const id of star.members) home[id] = k; });
  const inner: StarEdge[] = [], bridges: StarEdge[] = [];
  for (const edge of plot.edges) (home[edge[0]] >= 0 && home[edge[0]] === home[edge[1]] ? inner : bridges).push(edge);
  // Each planet and moon gets a surface, maybe rings, and the sun that lights it, all fixed by its note's seed.
  const count = plot.nodes.length;
  const sunOf = Int32Array.from(map.anchors, anchor => anchor < 0 ? -1 : map.roles[anchor] === 1 ? anchor : map.anchors[anchor]);
  const moonCount = new Uint16Array(count);
  for (let i = 0; i < count; i++) if (map.roles[i] === 3) moonCount[map.anchors[i]]++;
  const surfaces = new Uint8Array(count), ringed = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const seed = map.seeds[i], role = map.roles[i];
    if (role === 2) {
      surfaces[i] = map.brightness[i] > .5 ? (seed < .25 ? 3 : 0) : seed < .3 ? 1 : seed < .55 ? 2 : seed < .8 ? 3 : 0;
      ringed[i] = +(moonCount[i] >= 2 || (surfaces[i] === 0 && seed % .1 > .035) || (surfaces[i] === 2 && seed % .1 > .07));
    } else if (role === 3) surfaces[i] = seed < .65 ? 1 : 2;
  }
  const skins: (HTMLCanvasElement | undefined)[] = new Array(count);
  const shade = paper ? paperHatch ??= hatchSprite() : planetShade ??= shadeSprite();
  function skinOf(i: number) {
    const found = skins[i];
    if (found) return found;
    const moon = map.roles[i] === 3, surface = surfaces[i] as Surface, seed = map.seeds[i];
    const hues = moon ? moonHues : surfaceHues[surface];
    const hue = Math.floor(seed * 7919) % hues.length, color = map.colors[i];
    const key = look + (moon ? 'm' : 'p') + surface + '|' + hue + '|' + color;
    let skin = planetSkins.get(key);
    // On the atlas a world is hand-tinted: the same surface, lighter, as if coloured in over the engraving.
    if (!skin) planetSkins.set(key, skin = planetSkin(blend(blend(hues[hue], palette[color], moon ? .12 : .3), white, paper ? .52 : 0),
      surface, 1301 + hue * 31 + surface * 7 + color));
    return skins[i] = skin;
  }
  const ringTints = palette.map(color => blend(color, [232, 214, 184], .55));
  const limbTints = palette.map(color => blend(color, white, .55));
  const raysOf = (sprite: number) => {
    const key = look + sprite, color = sprite === gold ? sunGold : palette[sprite];
    let rays = sunRays.get(key);
    if (!rays) sunRays.set(key, rays = paper ? etchSprite(color, 401 + sprite * 13) : raySprite(color, 401 + sprite * 13));
    return rays;
  };
  // Where each name sat last frame: a moving planet keeps its name on the same side instead of hopping around.
  const nameSide = new Int8Array(count).fill(-1);
  const landmark = new Uint8Array(count);
  for (const id of landmarks) landmark[id] = 1;
  // The bright cores of plain stars are gathered per opacity step and filled together: a few fills instead of thousands.
  const coreSteps = 12;
  const cores = new Float32Array(count * 3), coreStep = new Uint8Array(count);
  const halos = new Float32Array(count * 3), haloStep = new Uint8Array(count);
  const sunPowers = new Float32Array(count);
  // How many bodies share each ring of a focused system, so a crowded ring draws smaller worlds.
  const ringSizes = new WeakMap<StarSystem, number[]>();
  function ringRoom(system: StarSystem, level: number, scale: number) {
    let sizes = ringSizes.get(system);
    if (!sizes) {
      sizes = [];
      for (const ring of system.levels.values()) if (ring) sizes[ring] = (sizes[ring] ?? 0) + 1;
      ringSizes.set(system, sizes);
    }
    const members = sizes[level] ?? 1, orbit = system.orbits[level - 1] ?? 0;
    // Rings of more than thirty are staggered over six rows, which gives each body about two and a half times the room.
    return 2 * Math.PI * orbit * scale * .72 / members * (members > 30 ? 2.5 : 1);
  }
  let ratio = 1;
  /** Draws an image turned about its centre and squashed, without saving and restoring the whole context. */
  function turned(image: HTMLCanvasElement, x: number, y: number, angle: number, half: number, squash = 1) {
    const cos = Math.cos(angle) * ratio, sin = Math.sin(angle) * ratio;
    ctx.setTransform(cos, sin, -sin * squash, cos * squash, x * ratio, y * ratio);
    ctx.drawImage(image, -half, -half, half * 2, half * 2);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  const lineTints = map.colors.map((color, i): Color => {
    const tint = i === map.brightest ? sunGold : palette[color];
    return paper ? tint : [mix(tint[0], 255, .3), mix(tint[1], 255, .3), mix(tint[2], 255, .3)];
  });
  let galaxy: ReturnType<typeof milkyWay> | undefined;
  // The size the backdrop is waiting to be painted at while a resize goes on.
  let wanted: { length: number; band: number } | null = null, rebuild = 0;
  const names = new Map<string, HTMLCanvasElement>();
  let vignette: CanvasGradient | undefined, deep: CanvasGradient[] = [], vignetteWidth = 0, vignetteHeight = 0;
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
    if (grain) {
      const ratio = ctx.getTransform().a || 1;
      if (grainRatio !== ratio) {
        // The tile is drawn at device resolution so the grain stays crisp on any display.
        grain.setTransform(new DOMMatrix([1 / ratio, 0, 0, 1 / ratio, 0, 0]));
        grainRatio = ratio;
      }
      ctx.fillStyle = grain;
    } else ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    if (paper) graticule(frame);
    else {
      if (!deep.length || vignetteWidth !== width || vignetteHeight !== height) {
        // Deep space is not flat black: a faint indigo heart and a violet drift toward one corner.
        const span = Math.hypot(width, height);
        const heart = ctx.createRadialGradient(width * .5, height * .44, 0, width * .5, height * .44, span * .55);
        heart.addColorStop(0, 'rgba(36,54,118,.34)');
        heart.addColorStop(.45, 'rgba(24,30,78,.16)');
        heart.addColorStop(1, 'rgba(7,11,20,0)');
        const drift = ctx.createRadialGradient(width * .86, height * .9, 0, width * .86, height * .9, span * .5);
        drift.addColorStop(0, 'rgba(78,34,98,.2)');
        drift.addColorStop(1, 'rgba(7,11,20,0)');
        const cold = ctx.createRadialGradient(width * .08, height * .12, 0, width * .08, height * .12, span * .42);
        cold.addColorStop(0, 'rgba(20,74,96,.16)');
        cold.addColorStop(1, 'rgba(7,11,20,0)');
        deep = [heart, drift, cold];
        vignette = undefined;
      }
      for (const layer of deep) {
        ctx.fillStyle = layer;
        ctx.fillRect(0, 0, width, height);
      }
    }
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
    ctx.fillStyle = paper ? '#3a4466' : fieldTints[0];
    let tinted = 0;
    for (let idx = 0; idx < layers.length; idx++) {
      const star = layers[idx];
      const parallax = .11 + star.depth * .28;
      const zoom = 1 + zoomDepth * parallax;
      const px = wrap((star.x - .5) * width * zoom + width / 2 - x * parallax + parallaxX * (.25 + star.depth), width);
      const py = wrap((star.y - .5) * height * zoom + height / 2 - y * parallax + parallaxY * (.25 + star.depth), height);
      const twinkle = !paper && star.light > .45 ? .72 + .28 * Math.sin(time * .0014 + idx * 1.9) : 1;
      const tint = paper ? 0 : fieldTint(star.tint);
      if (tint !== tinted) ctx.fillStyle = fieldTints[tinted = tint];
      ctx.globalAlpha = star.light * twinkle * (.24 + star.depth * .3) * (paper ? .5 : 1.15);
      ctx.fillRect(px, py, star.size, star.size);
      if (star.light > .6 && star.depth > .5) {
        // The brightest field stars carry a faint cross, as if seen through a telescope's vanes.
        const reach = 2.5 + star.size * 3.5 * twinkle;
        ctx.globalAlpha *= .55;
        ctx.fillRect(px - reach + star.size / 2, py + star.size / 2 - .3, reach * 2, .6);
        ctx.fillRect(px + star.size / 2 - .3, py - reach + star.size / 2, .6, reach * 2);
      }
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
    if (frame.motion > .01) meteor(frame);
    if (!vignette || vignetteWidth !== width || vignetteHeight !== height) {
      vignette = ctx.createRadialGradient(width / 2, height * .46, Math.min(width, height) * .32,
        width / 2, height * .46, Math.hypot(width, height) * .64);
      // On paper the edges darken warmly, like an old sheet; at night they fall into deep space.
      vignette.addColorStop(0, paper ? 'rgba(150,118,72,0)' : 'rgba(4,7,13,0)');
      vignette.addColorStop(1, paper ? 'rgba(150,118,72,.13)' : 'rgba(4,7,13,.46)');
      vignetteWidth = width;
      vignetteHeight = height;
    }
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }

  /** A shooting star: a quick streak with a bright head that burns out before it leaves the stage. */
  function meteor(frame: Frame) {
    const { width, height, time, motion } = frame;
    const found = meteorAt(time);
    if (!found) return;
    const { k, progress } = found;
    const left = hash(k * 3 + 1) > .5;
    const angle = Math.PI * (.16 + hash(k * 3 + 3) * .14);
    const dx = Math.cos(angle) * (left ? -1 : 1), dy = Math.sin(angle);
    const startX = width * (left ? .45 + hash(k * 3 + 2) * .5 : .05 + hash(k * 3 + 2) * .5), startY = height * (.04 + hash(k * 5) * .3);
    const travel = Math.min(width, height) * (.42 + hash(k * 7) * .2);
    const eased = 1 - (1 - progress) ** 2;
    const headX = startX + dx * travel * eased, headY = startY + dy * travel * eased;
    const life = Math.sin(Math.PI * progress) ** .7 * motion;
    const tail = 40 + 150 * Math.sin(Math.PI * Math.min(1, progress * 1.4));
    const trail = ctx.createLinearGradient(headX - dx * tail, headY - dy * tail, headX, headY);
    // On the atlas it is a comet drawn in ink with a gilded head.
    trail.addColorStop(0, paper ? 'rgba(30,38,66,0)' : 'rgba(160,200,255,0)');
    trail.addColorStop(.7, rgba(paper ? [30, 38, 66] : [190, 216, 255], (paper ? .28 : .35) * life));
    trail.addColorStop(1, rgba(paper ? [176, 112, 40] : [246, 250, 255], .95 * life));
    ctx.save();
    if (!paper) ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = trail;
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(headX - dx * tail, headY - dy * tail);
    ctx.lineTo(headX, headY);
    ctx.stroke();
    ctx.restore();
    if (paper) {
      ctx.fillStyle = rgba(sunGold, .9 * life);
      ctx.beginPath();
      ctx.arc(headX, headY, 1.8, 0, 2 * Math.PI);
      ctx.fill();
      glow(headX, headY, 10, gold, life * .7);
    } else glow(headX, headY, 9, 0, life * .9);
  }

  /** A faint coordinate grid, like the right-ascension and declination lines on a printed atlas. */
  function graticule(frame: Frame) {
    const { width, height, x, y, scale } = frame;
    let step = 240 * scale;
    while (step < 90) step *= 2;
    while (step > 360) step /= 2;
    const originX = width / 2 - x * scale, originY = height / 2 - y * scale;
    const left = (originX % step + step) % step, top = (originY % step + step) % step;
    // Every fourth line is a stronger one, as on a printed chart, counted from the sky so they stay put while panning.
    for (const major of [false, true]) {
      ctx.beginPath();
      for (let gx = left; gx < width; gx += step) {
        if ((Math.round((gx - originX) / step) % 4 === 0) !== major) continue;
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, height);
      }
      for (let gy = top; gy < height; gy += step) {
        if ((Math.round((gy - originY) / step) % 4 === 0) !== major) continue;
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
      }
      ctx.strokeStyle = major ? 'rgba(122,96,60,.13)' : 'rgba(122,96,60,.065)';
      ctx.lineWidth = major ? .8 : .55;
      ctx.stroke();
    }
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
    // Systems come largest first, so the clouds that are drawn are the ones of the biggest systems in view.
    let clouded = 12;
    for (const star of map.systems) {
      if (star.size < 2) continue;
      const prominence = landmarks.has(star.sun) ? 1 : 1 - distance;
      if (prominence < .02) continue;
      const x = xs[star.sun], y = ys[star.sun];
      const radius = star.radius * scale * 1.2;
      if (radius < 8 || x < -radius || x > width + radius || y < -radius || y > height + radius) continue;
      const tint = star.sun === map.brightest ? sunGold : palette[star.color];
      let washed = false;
      if (clouded > 0 && (star.color || star.sun === map.brightest)) {
        // Each gathered system sits in its own gas cloud, tinted like its stars and turned by its own seed.
        const cloud = radius * (1.5 + Math.min(.6, star.size / 60));
        // Clouds read as clouds from afar; close up they would only fog the stars, so they thin out as the camera nears.
        const near = Math.max(1, scale / frame.fitted) ** -.75;
        const cloudAlpha = (.5 + Math.min(.35, star.size / 80)) * appear * prominence * near * (system ? .5 : 1) * (1 - flight * .5);
        if (cloudAlpha > .02 && x > -cloud && x < width + cloud && y > -cloud && y < height + cloud) {
          clouded--;
          washed = paper;
          // Night clouds add light; atlas washes multiply into the paper the way pigment does.
          ctx.globalCompositeOperation = paper ? 'multiply' : 'lighter';
          ctx.globalAlpha = clamp(cloudAlpha * (paper ? .62 : 1));
          turned(clouds[star.sun === map.brightest ? clouds.length - 1 : star.color], x, y,
            hashes[star.sun] * Math.PI * 2 + frame.clock * .000012 * orbitTurn(map.seeds[star.sun]), cloud, .82);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = 'source-over';
        }
      }
      const light = Math.min(.13, .05 + Math.sqrt(star.size) * .016) * (system ? .35 : 1) * appear * (paper ? 1.25 : 1) * prominence
        * (washed ? .35 : 1);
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
        ctx.strokeStyle = sweep(x, y, -2.2 + star.sun * .37 + i * .9 + frame.clock * .00045 * orbitTurn(map.seeds[star.sun]), alpha);
        ctx.beginPath();
        ctx.ellipse(x, y, screen, screen * tilt, 0, 0, 2 * Math.PI);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
  }

  /** Links are gently bowed gravity lines: they stop short of each body and glow in the colours of both ends. */
  /** `crowd` is how many links share the view: past a few hundred the overview leaves out arrowheads. */
  function strokeEdges(edges: StarEdge[], frame: Frame, alpha: number, flow = 0, crowd = edges.length) {
    const { width, height, screenX: xs, screenY: ys, system, arrows, time } = frame;
    if (alpha < .005 || !edges.length) return;
    if (paper) alpha = Math.min(.75, alpha * 1.6);
    const gap = system ? 8 : 6;
    let filled = 0;
    for (const [a, b] of edges) {
      const x = xs[a], y = ys[a], endX = xs[b], endY = ys[b];
      // A bow reaches at most 70 px off the straight line: a link wholly beyond that on one side is out of sight.
      if ((x < -70 && endX < -70) || (y < -70 && endY < -70) || (x > width + 70 && endX > width + 70)
        || (y > height + 70 && endY > height + 70)) continue;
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
    // Each call gets its share of a budget of about 260 coloured links; past it, one plain path is far cheaper.
    if (filled / 9 > 260 * edges.length / Math.max(crowd, edges.length)) {
      ctx.beginPath();
      for (let k = 0; k < filled; k += 9) {
        ctx.moveTo(lines[k + 2], lines[k + 3]);
        ctx.quadraticCurveTo(lines[k + 4], lines[k + 5], lines[k + 6], lines[k + 7]);
      }
      // A dense web of pencil lines greys the paper, so on the atlas the crowd is drawn at half strength.
      ctx.strokeStyle = rgba(paper ? [70, 84, 108] : [164, 196, 236], alpha * (paper ? .45 : 1));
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
    // Past about four hundred links only every so many carry a spark, always the same ones, so a huge system stays smooth.
    const stride = 9 * Math.max(1, Math.ceil(filled / 9 / 400));
    if (!paper && flow > .01) {
      // A spark of light travels each link from the note that links to the note it names, at an even pace.
      ctx.globalCompositeOperation = 'lighter';
      for (let k = 0; k < filled; k += stride) {
        const a = lines[k], b = lines[k + 1];
        const head = (time * .001 * 96 / Math.max(48, lines[k + 8]) + hashes[a] * 5.3 + hashes[b] * 2.9) % 1;
        const sprite = a === map.brightest ? gold : map.colors[a];
        // The head and a short tail behind it, each step smaller and dimmer, so the spark reads as moving.
        for (let step = 0; step < 4; step++) {
          const t = head - step * 26 / Math.max(48, lines[k + 8]);
          if (t <= 0) break;
          const u = 1 - t;
          const px = u * u * lines[k + 2] + 2 * u * t * lines[k + 4] + t * t * lines[k + 6];
          const py = u * u * lines[k + 3] + 2 * u * t * lines[k + 5] + t * t * lines[k + 7];
          glow(px, py, (system ? 12 : 9) * (1 - step * .2), sprite, flow * Math.sin(Math.PI * t) * (1 - step * .26));
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    } else if (paper && flow > .01) {
      // On the atlas the light is a bead of ink running along the line, with a short dotted wake.
      for (let k = 0; k < filled; k += stride) {
        const a = lines[k], b = lines[k + 1];
        const head = (time * .001 * 96 / Math.max(48, lines[k + 8]) + hashes[a] * 5.3 + hashes[b] * 2.9) % 1;
        const tint = a === map.brightest ? sunGold : lineTints[a];
        for (let step = 0; step < 4; step++) {
          const t = head - step * 22 / Math.max(48, lines[k + 8]);
          if (t <= 0) break;
          const u = 1 - t;
          ctx.fillStyle = rgba(tint, flow * Math.sin(Math.PI * t) * (.9 - step * .22));
          ctx.beginPath();
          ctx.arc(u * u * lines[k + 2] + 2 * u * t * lines[k + 4] + t * t * lines[k + 6],
            u * u * lines[k + 3] + 2 * u * t * lines[k + 5] + t * t * lines[k + 7], (system ? 2.2 : 1.8) * (1 - step * .2), 0, 2 * Math.PI);
          ctx.fill();
        }
      }
    }
    if (!arrows || (!system && Math.max(crowd, filled / 9) > 220)) return;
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
    // Printed arrowheads are lighter than the lines they end, so the chart does not bristle.
    ctx.strokeStyle = rgba(paper ? [60, 74, 98] : [186, 210, 242], Math.min(paper ? .55 : .88, Math.max(alpha * (paper ? 1 : 1.45), system ? .45 : .28)));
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
      ctx.strokeStyle = sweep(x, y, -2.2 + i * .9 + frame.clock * .0004 * (i % 2 ? -1 : 1), alpha);
      ctx.beginPath();
      ctx.ellipse(x, y, radius * scale, radius * scale * .72, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  /** Arriving at a star sends a ring of light out across its system, with a second, fainter echo behind it. */
  function shockwave(frame: Frame, system: StarSystem) {
    const { screenX: xs, screenY: ys, width, height, arrival } = frame;
    if (arrival > 1500) return;
    const x = xs[system.center], y = ys[system.center];
    const reach = Math.min(width, height) * .5;
    ctx.save();
    if (!paper) ctx.globalCompositeOperation = 'lighter';
    for (const [delay, strength] of [[0, 1], [220, .45]] as const) {
      const progress = clamp((arrival - delay) / 1250);
      if (progress <= 0 || progress >= 1) continue;
      const eased = 1 - (1 - progress) ** 3;
      const radius = mix(6, reach, eased);
      ctx.strokeStyle = rgba(sunGold, (1 - progress) ** 1.5 * (paper ? .45 : .6) * strength);
      ctx.lineWidth = mix(3.2, .6, progress);
      ctx.beginPath();
      ctx.ellipse(x, y, radius, radius * .72, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
    const flash = 1 - clamp(arrival / 700);
    if (!paper && flash > 0) glow(x, y, mix(150, 40, flash), gold, flash ** 2 * .55);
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

  /**
   * A short fading wake along the orbit behind a moving world, like a long exposure. Its arc follows the orbit's
   * tilt about the sun it circles, or about the centre of a focused system.
   */
  function trail(frame: Frame, i: number, source: number, level: number | undefined, alpha: number, r: number) {
    const squash = level !== undefined ? .72 : tilt;
    const x = frame.screenX[i], y = frame.screenY[i], cx = frame.screenX[source], cy = frame.screenY[source];
    const dx = x - cx, dy = (y - cy) / squash, reach = Math.hypot(dx, dy);
    if (reach < r * 3) return;
    const turn = -Math.sign(level !== undefined ? ringTurn[Math.min(level, ringTurn.length) - 1] : orbitTurn(map.seeds[source]));
    const at = Math.atan2(dy, dx), span = Math.min(.6, 64 / reach);
    ctx.lineCap = 'round';
    // Four pieces, each thinner and fainter than the one before, so the wake tapers away from the world.
    for (let k = 0; k < 4; k++) {
      ctx.lineWidth = Math.max(.5, r * (.5 - k * .11));
      ctx.strokeStyle = rgba(limbTints[map.colors[i]], alpha * (paper ? .26 : .22) * (1 - k / 4));
      ctx.beginPath();
      const from = at + turn * span * k / 4, to = at + turn * span * (k + 1) / 4;
      ctx.ellipse(cx, cy, reach, reach * squash, 0, Math.min(from, to), Math.max(from, to));
      ctx.stroke();
    }
  }

  /** Half a ring system, tipped by the planet's seed: the back half goes under the planet, the front half over it. */
  function planetRing(i: number, x: number, y: number, r: number, alpha: number, front: boolean) {
    const angle = (map.seeds[i] * 13 % 1 - .5) * .8;
    const from = front ? 0 : Math.PI, to = front ? Math.PI : 2 * Math.PI;
    if (paper) {
      ctx.strokeStyle = rgba(starInk, alpha * .7);
      ctx.lineWidth = .8;
      for (const reach of [1.7, 2.05]) {
        ctx.beginPath();
        ctx.ellipse(x, y, r * reach, r * reach * .3, angle, from, to);
        ctx.stroke();
      }
      return;
    }
    const tint = ringTints[map.colors[i]];
    // A small world keeps only the two main bands of its rings.
    for (const [reach, width, strength] of r < 5 ? ringBands.slice(1, 3) : ringBands) {
      ctx.strokeStyle = rgba(tint, alpha * strength);
      ctx.lineWidth = Math.max(.5, r * width);
      ctx.beginPath();
      ctx.ellipse(x, y, r * reach, r * reach * .3, angle, from, to);
      ctx.stroke();
    }
  }

  /**
   * A planet or moon seen up close: its surface, the night side turned away from the sun that lights it, a thin bright
   * limb of atmosphere on the day side, and rings when it has them. Leaves the context drawing additively, as it found it.
   */
  function planetBody(i: number, x: number, y: number, r: number, alpha: number, facing: number, halo: number) {
    if (halo > .02) glow(x, y, r * 3.6, map.colors[i], halo);
    ctx.globalCompositeOperation = 'source-over';
    if (ringed[i]) planetRing(i, x, y, r, alpha, false);
    ctx.globalAlpha = clamp(alpha);
    ctx.drawImage(skinOf(i), x - r, y - r, r * 2, r * 2);
    turned(shade, x, y, facing, r);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'lighter';
    if (r >= 3.6) {
      // The thin bright limb only shows once the world is a few pixels across.
      const limb = Math.max(.6, r * .15);
      ctx.strokeStyle = rgba(limbTints[map.colors[i]], alpha * .6);
      ctx.lineWidth = limb;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(.5, r - limb / 2), facing - 1.15, facing + 1.15);
      ctx.stroke();
    }
    if (ringed[i]) {
      ctx.globalCompositeOperation = 'source-over';
      planetRing(i, x, y, r, alpha, true);
      ctx.globalCompositeOperation = 'lighter';
    }
  }

  /**
   * The atlas draws a planet like a hand-coloured engraving: its surface tinted in, the night side hatched in ink and
   * turned away from its sun. Too small for that, it is a moon-phase symbol: an ink circle with its night half filled.
   */
  function printPlanet(i: number, x: number, y: number, r: number, alpha: number, facing: number) {
    const tint: Color = map.roles[i] === 3 ? starInk : palette[map.colors[i]];
    ctx.globalAlpha = alpha;
    if (ringed[i]) planetRing(i, x, y, r, alpha, false);
    ctx.fillStyle = ground;
    ctx.beginPath();
    ctx.arc(x, y, r + 1.6, 0, 2 * Math.PI);
    ctx.fill();
    if (r >= 3.6) {
      ctx.globalAlpha = alpha * .92;
      ctx.drawImage(skinOf(i), x - r, y - r, r * 2, r * 2);
      turned(shade, x, y, facing, r);
      ctx.globalAlpha = alpha;
    } else {
      ctx.fillStyle = rgba(tint, .55);
      ctx.beginPath();
      ctx.arc(x, y, r, facing + Math.PI / 2, facing + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = rgba(tint, .9);
    ctx.lineWidth = .9;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.stroke();
    if (ringed[i]) planetRing(i, x, y, r, alpha, true);
    ctx.globalAlpha = 1;
  }

  /** Printed-atlas star: an ink disc with a paper-coloured gap around it, so lines break before touching the star. */
  function printStar(i: number, x: number, y: number, radius: number, role: number, alpha: number, special: boolean, warm: boolean,
    golden: boolean, distance: number, beam: boolean, frame: Frame, bare: boolean) {
    // A bare star is a dimmed one behind a crowded focused system: just its ink dot, without the gap and the ring.
    const detail = bare ? 0 : 1 - distance;
    // A gilded sun is the brightest thing on the sheet, so it is struck larger than the inked ones.
    const r = Math.max(mix(role ? 1.5 : 1.7, .60, distance), radius * (golden ? 1.55 : role === 1 ? 1.05 : .85));
    radii[i] = r + detail;
    const tint: Color = golden ? sunGold : role === 1 ? palette[map.colors[i]] : starInk;
    if (beam) {
      // Engraved rays turn slowly about the sun, the atlas's answer to the beams of the night sky.
      const reach = r * (golden ? 12 : 8 + map.brightness[i] * 5);
      if (reach >= 12) {
        ctx.globalAlpha = clamp(alpha * detail * (golden ? 1 : .7));
        turned(raysOf(golden ? gold : map.colors[i]), x, y, frame.clock * .00004 * orbitTurn(map.seeds[i]) + map.seeds[i] * 6.3, reach);
        ctx.globalAlpha = 1;
      }
    }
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
    } else if (golden && r >= 2) {
      // Gold leaf: a metallic disc with a sheen that drifts across it.
      const sheen = (frame.time * .00011 + map.seeds[i]) % 1.8 - .4;
      const foil = ctx.createLinearGradient(x - r, y - r, x + r, y + r);
      foil.addColorStop(0, '#8d5f17');
      foil.addColorStop(clamp(sheen - .22), '#c58f35');
      foil.addColorStop(clamp(sheen), '#f7e6ad');
      foil.addColorStop(clamp(sheen + .22), '#c58f35');
      foil.addColorStop(1, '#7f5414');
      ctx.fillStyle = foil;
      ctx.fill();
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
      const fits = ([sx, sy]: [number, number]) => sx > 6 && sx + w < width - 6 && sy > 58 && sy + h < height - 62
        && !overlaps(placed, sx, sy, w, h) && !covers(id, sx, sy, w, h);
      const side = nameSide[id] >= 0 && nameSide[id] < spots.length && fits(spots[nameSide[id]]) ? nameSide[id] : spots.findIndex(fits);
      nameSide[id] = side;
      if (side < 0) continue;
      const spot = spots[side];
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
    ratio = ctx.getTransform().a || 1;
    sky(frame);
    const { width, height, screenX: xs, screenY: ys, system, scale, arrival, flight, preview, lock, hover, tagged,
      constellation, fresh, freshAge, intro, time } = frame;
    const distance = density * (system ? .7 : 1 - smooth((scale / frame.fitted - 1.2) / 1.4));
    auras(frame, distance);
    const focus = system?.center ?? -1;
    if (system) {
      orbits(frame, system);
      shockwave(frame, system);
      system.bands.forEach((edges, band) => {
        strokeEdges(edges, frame, clamp((arrival - 450 - band * 390) / 360) * (.5 - band * .14) * (paper ? 1 : .8),
          frame.motion * smooth((arrival - 1000 - band * 390) / 600) * (band ? .55 : 1));
      });
    } else {
      const sparse = clamp(1 - plot.edges.length / 700) * .3;
      const zoomed = clamp((scale / frame.fitted - (density > .35 ? 2.2 : 1.04)) / 1.5) * .13;
      const reach = Math.max(sparse, zoomed) * smooth((intro - 900) / 800) * (tagged.size ? .45 : 1);
      strokeEdges(bridges, frame, reach * (paper ? .8 : .5), 0, plot.edges.length);
      strokeEdges(inner, frame, reach * (paper ? 1 : 1.2), 0, plot.edges.length);
    }
    const highlight = hover >= 0 && preview < 0 && (!system || arrival > 600) ? hover : -1;
    const neighbors = highlight >= 0 ? plot.connected[highlight] : undefined;
    if (neighbors?.size) {
      const edges = incident[highlight];
      strokeEdges(system ? edges.filter(([from, to]) => system.levels.has(from) && system.levels.has(to)) : edges, frame, .57, frame.motion);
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

    const zoom = scale / frame.fitted;
    // Count what is on screen first, so a crowded view can spend its detail where it shows.
    let onScreen = 0, bodiesShown = 0, sunsShown = 0;
    for (let i = 0; i < count; i++) {
      const x = xs[i], y = ys[i];
      if (x < -42 || y < -42 || x > width + 42 || y > height + 42) continue;
      onScreen++;
      const role = map.roles[i];
      if (role === 1) sunPowers[sunsShown++] = map.brightness[i];
      else if (role) bodiesShown++;
    }
    // Past a few hundred worlds the smaller ones stay points of light, and only the forty brightest suns get beams.
    const smallest = 3 * Math.max(1, Math.sqrt(bodiesShown / 280));
    const beamPower = sunsShown > 40 ? sunPowers.subarray(0, sunsShown).sort()[sunsShown - 40] : 0;
    const crowded = onScreen > 2500;
    let cored = 0, haloed = 0, beams = crowded ? 16 : 40, coronas = 60;
    if (!paper) ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < count; i++) {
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
      const distant = emphasized || warm || landmark[i] || level !== undefined ? 0 : distance;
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
      if ((role === 2 || role === 3) && i !== focus && distant < .5) {
        // Planets and moons close enough to show a face are drawn as worlds rather than points of light. A world never
        // grows past the room it has: the gap to its neighbours on the orbit, in screen pixels.
        const grow = system ? (level === 1 ? 1.6 : level ? 1.15 : .8) : clamp(.25 + zoom * .48, .6, 2.8);
        const room = system && level ? ringRoom(system, level, scale) * .34 : (role === 2 ? 7.5 : 3.6) * scale;
        const bodyR = Math.min(room, (role === 2 ? 2.2 + power * 2.8 + few * .8 : 1.5 + power * 1.3) * grow * (1 - .5 * distant))
          * (i === hover ? 1.18 : 1);
        if (bodyR >= (special ? 3 : smallest)) {
          const source = system && level !== undefined ? system.center : sunOf[i];
          const facing = source >= 0 ? Math.atan2(ys[source] - y, xs[source] - x) : -Math.PI / 4;
          radii[i] = ringed[i] ? bodyR * 1.9 : bodyR + 1;
          if (source >= 0 && role === 2 && frame.motion > .02 && bodyR >= 3.4) trail(frame, i, source, level, alphas[i] * frame.motion, bodyR);
          if (paper) printPlanet(i, x, y, bodyR, alphas[i], facing);
          else planetBody(i, x, y, bodyR, alphas[i], facing, alphas[i] * (.5 + power * .3) * (special ? 1.6 : 1));
          continue;
        }
      }
      const glowAlpha = alphas[i] * (.6 + power * .4) * (1 - .82 * distant);
      // Only the brightest suns in view get beams (rays at night, engraved rays on the atlas).
      const beam = role === 1 && glowAlpha >= .06 && distant < .5 && (special || (power >= beamPower && beams > 0));
      if (paper) {
        if (beam) beams--;
        printStar(i, x, y, radius, role, alphas[i], special, warm, i === focus || i === preview || warm, distant, beam, frame,
          crowded && !!system && level === undefined && !special);
        continue;
      }
      const breath = role === 1 || i === focus ? 1 + .045 * Math.sin(time * .0011 + seed * 40) : 1;
      if (beam) {
        // Slow beams around a sun, two sets turning against each other so the light seems to shimmer.
        const reach = radius * (i === focus ? 17 : 11 + power * 9) * breath;
        if (reach >= 14) {
          beams--;
          const rays = raysOf(sprite), turn = frame.clock * .00005 * orbitTurn(map.seeds[i]) + map.seeds[i] * 6.3;
          ctx.globalAlpha = clamp(glowAlpha * .34 * (1 - distant * 2));
          turned(rays, x, y, turn, reach);
          ctx.globalAlpha = clamp(glowAlpha * .24 * (1 - distant * 2));
          turned(rays, x, y, turn * -1.7, reach * .7);
          ctx.globalAlpha = 1;
        }
      }
      const glowR = radius * (i === focus ? 16 : warm ? 11.5 : glowReach[role]) * breath;
      // A faint halo only a few pixels wide cannot be told apart from the core; in a crowd it is left out.
      // In a crowd a halo is only drawn where it shows: not around the dimmed stars behind a focused system, and not
      // where it would be both faint and only a few pixels wide.
      const faint = crowded && !special && (system ? level === undefined : glowAlpha * glowR < .45);
      if (glowAlpha >= .04 && !faint) {
        glow(x, y, glowR, sprite, glowAlpha * .9);
      }
      // Suns get a wide, faint corona on top of the halo, so the centre of each system reads from across the sky.
      if (role === 1 && i !== focus && glowAlpha >= .04 && (!crowded || (power >= beamPower && coronas-- > 0))) {
        glow(x, y, radius * (22 + power * 12) * breath, sprite, glowAlpha * .09);
      }
      const coreR = Math.max(mix(role ? 1.15 : 1.05, .55, distant), radius * .7);
      cores[cored * 3] = x;
      cores[cored * 3 + 1] = y;
      cores[cored * 3 + 2] = coreR;
      coreStep[cored++] = Math.round(clamp(alphas[i] * (power > 0 ? .92 : .78)) * coreSteps);
      if (role === 0 && !special && distant < .7) {
        halos[haloed * 3] = x;
        halos[haloed * 3 + 1] = y;
        halos[haloed * 3 + 2] = coreR + 2.4;
        haloStep[haloed++] = Math.round(clamp(alphas[i] * .26 * (1 - distant)) * coreSteps);
      }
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
      } else if (role === 1 && intensity > .7 && distant < .6 && (map.systems[home[i]]?.size ?? 0) >= 6 && (special || power >= beamPower)) {
        // Other suns show smaller diffraction spikes in their own colour.
        const tint = palette[map.colors[i]], strength = (1 - distant) * (.45 + power * .4);
        for (const [span, vertical] of [[radius * (4.2 + power * 3), false], [radius * (3 + power * 2), true]] as const) {
          const flare = vertical ? ctx.createLinearGradient(x, y - span, x, y + span) : ctx.createLinearGradient(x - span, y, x + span, y);
          flare.addColorStop(0, rgba(tint, 0));
          flare.addColorStop(.5, rgba(limbTints[map.colors[i]], strength));
          flare.addColorStop(1, rgba(tint, 0));
          ctx.fillStyle = flare;
          if (vertical) ctx.fillRect(x - .3, y - span, .6, span * 2);
          else ctx.fillRect(x - span, y - .35, span * 2, .7);
        }
      }
    }
    if (!paper) {
      // The cores and the faint rings of lone stars, one path per opacity step. A core under a pixel is a square.
      ctx.fillStyle = inkStyle;
      ctx.strokeStyle = inkStyle;
      ctx.lineWidth = .7;
      for (let step = 1; step <= coreSteps; step++) {
        ctx.globalAlpha = step / coreSteps;
        let any = false;
        ctx.beginPath();
        for (let k = 0; k < cored; k++) {
          if (coreStep[k] !== step) continue;
          const x = cores[k * 3], y = cores[k * 3 + 1], r = cores[k * 3 + 2];
          // Below about a pixel and a quarter a square cannot be told from a disc, and it is far cheaper to fill.
          if (r < 1.25) ctx.rect(x - r, y - r, r * 2, r * 2);
          else { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 2 * Math.PI); }
          any = true;
        }
        if (any) ctx.fill();
        any = false;
        ctx.beginPath();
        for (let k = 0; k < haloed; k++) {
          if (haloStep[k] !== step) continue;
          const x = halos[k * 3], y = halos[k * 3 + 1], r = halos[k * 3 + 2];
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, 2 * Math.PI);
          any = true;
        }
        if (any) ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    ctx.globalCompositeOperation = 'source-over';
    if (hover >= 0 && flight < .04 && alphas[hover] > .1 && frame.motion > .01) {
      // A star under the pointer sends out slow ripples, like sonar, in its own colour.
      const tint = paper ? starInk : hover === map.brightest ? sunGold : palette[map.colors[hover]];
      for (const delay of [0, 900]) {
        const progress = ((time + delay) % 1800) / 1800;
        const reach = radii[hover] + 3 + 30 * (1 - (1 - progress) ** 2);
        ctx.strokeStyle = rgba(tint, (1 - progress) ** 2 * (paper ? .4 : .7) * frame.motion);
        ctx.lineWidth = paper ? .8 : 1.1;
        ctx.beginPath();
        ctx.ellipse(xs[hover], ys[hover], reach, reach * .8, 0, 0, 2 * Math.PI);
        ctx.stroke();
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
