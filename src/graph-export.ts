import { t } from './i18n';
import { desktop } from './desktop';
import { edgeGeometry, labelLayout, nodeCenter, resolveEnd, rotatedSize, shapeTextColor, wrapText } from './graph-geometry';
import { graphShape, isGraphShape } from './graph-shapes';
import { topicMarkerInfo } from './graph-tools';
import { layoutDecorations, layoutGraph, topicLines, topicTextWidth } from './mind-map';
import { blockName, nodeSize, stickyNoteColor, type GraphBlock, type Point } from './note-blocks';

const svgFont = 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif';

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function attrs(values: Record<string, string | number | undefined>) {
  return Object.entries(values)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => `${key}="${escapeXml(String(value))}"`)
    .join(' ');
}

let colorProbe: CanvasRenderingContext2D | null | undefined;

function toRgb(color: string): [number, number, number] | null {
  const hex = color.trim().match(/^#([\da-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = color.trim().match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  if (colorProbe === undefined) {
    colorProbe = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  }
  if (!colorProbe) return null;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = '#000000';
  colorProbe.fillStyle = color;
  colorProbe.fillRect(0, 0, 1, 1);
  const [r, g, b] = colorProbe.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function mixColor(foreground: string, background: string, weight: number) {
  const fg = toRgb(foreground);
  const bg = toRgb(background);
  if (!fg || !bg) return foreground;
  const r = Math.round(fg[0] * weight + bg[0] * (1 - weight));
  const g = Math.round(fg[1] * weight + bg[1] * (1 - weight));
  const b = Math.round(fg[2] * weight + bg[2] * (1 - weight));
  return `rgb(${r}, ${g}, ${b})`;
}

function loadImageElement(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(t('graph.couldNotReadImage')));
    image.src = url;
  });
}

const embedLimit = 2048;

/** Lets input and painting happen before the export carries on. */
const nextTask = () => new Promise<void>(resolve => window.setTimeout(resolve));

function blobDataUrl(blob: Blob) {
  return new Promise<string | null>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/**
 * An image as a data URL for embedding in the exported SVG. It is decoded through an `<img>` and re-encoded at no more
 * than 2048px: the webview's connect-src policy blocks `fetch()` of blob and remote URLs, and a board of full-size
 * photos would otherwise sit in memory several times over as base64. The encoding goes through `toBlob`, which hands
 * the result back in a later task; `toDataURL` held the interface for the whole encode of every picture.
 */
async function resolveDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:') && url.length < 1_500_000) return url;
  let temporary: string | undefined;
  try {
    let source = url;
    if (/^https?:\/\//i.test(url)) {
      // Drawing a cross-origin image would taint the canvas, so the host fetches the bytes.
      temporary = URL.createObjectURL(await desktop.fetchRemoteImage(url));
      source = temporary;
    }
    const image = await loadImageElement(source);
    const longest = Math.max(image.naturalWidth, image.naturalHeight);
    if (!longest) return null;
    const scale = Math.min(1, embedLimit / longest);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.width = canvas.height = 0;
    return encoded ? await blobDataUrl(encoded) : null;
  } catch {
    return null;
  } finally {
    if (temporary) URL.revokeObjectURL(temporary);
  }
}

export function exportFileName(block: GraphBlock, selected: boolean) {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${blockName(block)}${selected ? '-选中' : ''}-${stamp}.png`;
}

/** The export is drawn at twice the board's size unless that would exceed what a canvas can safely hold. */
const fullScale = 2;
/**
 * WebKit and Chromium give up on a canvas beyond 16384 px on a side or 16384² pixels in area, and then draw nothing
 * without raising an error. The export stays at a quarter of that area: every pixel costs four bytes in the canvas
 * and as many again while the SVG is rasterised, so 8192² is already half a gigabyte in flight.
 */
const maxSide = 16384;
const maxArea = 8192 * 8192;
/** The size the export was limited to before; the last resort when a larger canvas cannot be had. */
const safeArea = 4096 * 4096;

function exportScale(width: number, height: number, area: number) {
  return Math.min(fullScale, maxSide / Math.max(width, height), Math.sqrt(area / (width * height)));
}

/** `scale` is bitmap pixels per board pixel; `reduced` is set when the board was too large for the full scale. */
export type GraphPngInfo = { scale: number; reduced: boolean };

/**
 * Renders a graph block (or selected subset) directly from pure SVG to a Retina PNG blob.
 * Avoids `<foreignObject>` so WebKit / Safari / Tauri WKWebView never taints the canvas.
 */
export async function renderGraphPng(
  block: GraphBlock,
  host: HTMLElement,
  loadImage?: (target: string) => Promise<string>,
  report?: (info: GraphPngInfo) => void,
): Promise<Blob | null> {
  const projected = layoutGraph(block);
  const nodes = projected.nodes;
  if (!nodes.length && !projected.edges.length) return null;

  const byId = new Map(nodes.map(node => [node.id, node]));
  const decorations = layoutDecorations(block, nodes);
  const lines = projected.edges.flatMap(edge => {
    const from = resolveEnd(edge.source, edge.sourcePort ?? 'right', byId);
    const to = resolveEnd(edge.target, edge.targetPort ?? 'left', byId);
    return from && to ? [{ edge, from, to, geometry: edgeGeometry(edge, from, to, block.kind) }] : [];
  });
  if (!nodes.length && !lines.length) return null;

  const bounds: Point[] = [];
  for (const node of nodes) {
    const center = nodeCenter(node);
    const size = rotatedSize(node);
    bounds.push(
      { x: center.x - size.width / 2, y: center.y - size.height / 2 },
      { x: center.x + size.width / 2, y: center.y + size.height / 2 },
    );
  }
  for (const b of decorations.boundaries) {
    bounds.push({ x: b.rect.x, y: b.rect.y }, { x: b.rect.x + b.rect.width, y: b.rect.y + b.rect.height });
  }
  for (const s of decorations.summaries) {
    bounds.push(
      { x: s.x1, y: s.y1 },
      { x: s.x2, y: s.y2 },
      { x: s.tipX, y: s.tipY },
      { x: s.labelRect.x, y: s.labelRect.y },
      { x: s.labelRect.x + s.labelRect.width, y: s.labelRect.y + s.labelRect.height },
    );
  }
  for (const spine of decorations.spines) {
    bounds.push({ x: spine.x1 - 16, y: spine.y1 - 8 }, { x: spine.x2, y: spine.y2 + 8 });
    for (const rib of spine.ribs) bounds.push({ x: rib.x1, y: rib.y1 }, { x: rib.x2, y: rib.y2 });
  }
  for (const { edge, from, to, geometry } of lines) {
    if (geometry.weight <= 0 || edge.style?.stroke === 'transparent') continue;
    bounds.push(from, to, geometry.center);
    for (const point of geometry.polyline) bounds.push(point);
    if (edge.bend) bounds.push(edge.bend);
  }

  const margin = 40;
  // A loop, not `Math.min(...points)`: a large board has more points than a call can take as arguments.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of bounds) {
    minX = Math.min(minX, point.x); minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x); maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return null;
  minX -= margin; minY -= margin; maxX += margin; maxY += margin;
  const width = Math.max(1, Math.ceil(maxX - minX));
  const height = Math.max(1, Math.ceil(maxY - minY));

  const styles = getComputedStyle(host);
  const dark = document.documentElement.dataset.theme === 'dark';
  const token = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;

  const paper = token('--canvas-paper', dark ? '#1f2320' : '#fafaf7');
  const controls = token('--canvas-controls', dark ? '#262b27' : '#ffffff');
  const ink = token('--ink', dark ? '#edf1ec' : '#1f2621');
  const inkSecondary = token('--ink-secondary', dark ? '#b8c1b9' : '#4a544d');
  const lineStrong = token('--line-strong', dark ? '#454e47' : '#cfd6d0');
  const shapeStroke = token('--canvas-shape-stroke', inkSecondary);
  const edgeLine = token('--canvas-line', token('--accent', '#3a7a5c'));
  const accentStrong = token('--accent-strong', '#2b674c');
  const accentTint = token('--accent-tint', dark ? '#263a30' : '#e5f1ea');
  const warning = token('--warning', dark ? '#453b22' : '#fdf1cf');

  const imageDataUrls = new Map<string, string>();
  if (loadImage) {
    // One at a time: decoding every picture of a board at once is what made large exports run out of memory.
    const embedded = new Map<string, string | null>();
    for (const node of nodes) {
      if (node.shape !== 'image' || !node.image) continue;
      let dataUrl = embedded.get(node.image);
      if (dataUrl === undefined) {
        // Decoding and re-encoding a picture is the slow part of an export: give way between two of them.
        await nextTask();
        try {
          dataUrl = await resolveDataUrl(await loadImage(node.image));
        } catch {
          // Skip unreadable image assets rather than failing the whole export.
          dataUrl = null;
        }
        embedded.set(node.image, dataUrl);
      }
      if (dataUrl) imageDataUrls.set(node.id, dataUrl);
    }
  }

  const parts: string[] = [];
  parts.push(
    `<svg ${attrs({
      xmlns: 'http://www.w3.org/2000/svg',
      width,
      height,
      viewBox: `${minX} ${minY} ${width} ${height}`,
      style: `font-family:${svgFont}`,
    })}>`,
  );
  parts.push(
    '<defs><filter id="note-shadow" x="-12%" y="-12%" width="124%" height="132%"><feDropShadow dx="0" dy="4" stdDeviation="4" flood-color="#322b21" flood-opacity="0.16" /></filter></defs>',
  );
  parts.push(`<rect ${attrs({ x: minX, y: minY, width, height, fill: paper })} />`);

  for (const b of decorations.boundaries) {
    parts.push(
      `<rect ${attrs({
        x: b.rect.x,
        y: b.rect.y,
        width: b.rect.width,
        height: b.rect.height,
        rx: 14,
        fill: mixColor(b.color, paper, 0.08),
        stroke: mixColor(b.color, controls, 0.56),
        'stroke-width': 1.5,
        'stroke-dasharray': '6 4',
      })} />`,
    );
    if (b.label) {
      parts.push(
        `<text ${attrs({ x: b.rect.x + 12, y: b.rect.y + 18, fill: b.color, 'font-size': 12, 'font-weight': 600 })}>${escapeXml(b.label)}</text>`,
      );
    }
  }

  for (const s of decorations.summaries) {
    const d = s.side === 'bottom'
      ? `M ${s.x1} ${s.y1} Q ${s.x1} ${(s.y1 + s.tipY) / 2} ${(s.x1 + s.tipX) / 2} ${(s.y1 + s.tipY) / 2} T ${s.tipX} ${s.tipY} Q ${s.tipX} ${(s.y1 + s.tipY) / 2} ${(s.x2 + s.tipX) / 2} ${(s.y1 + s.tipY) / 2} T ${s.x2} ${s.y2}`
      : `M ${s.x1} ${s.y1} Q ${(s.x1 + s.tipX) / 2} ${s.y1} ${(s.x1 + s.tipX) / 2} ${(s.y1 + s.tipY) / 2} T ${s.tipX} ${s.tipY} Q ${(s.x1 + s.tipX) / 2} ${s.tipY} ${(s.x1 + s.tipX) / 2} ${(s.y2 + s.tipY) / 2} T ${s.x2} ${s.y2}`;
    parts.push(`<path ${attrs({ d, fill: 'none', stroke: s.color, 'stroke-width': 1.8, 'stroke-linecap': 'round' })} />`);
    parts.push(
      `<rect ${attrs({
        x: s.labelRect.x,
        y: s.labelRect.y,
        width: s.labelRect.width,
        height: s.labelRect.height,
        rx: 8,
        fill: mixColor(s.color, controls, 0.14),
        stroke: mixColor(s.color, controls, 0.52),
        'stroke-width': 1.25,
      })} />`,
    );
    parts.push(
      `<text ${attrs({
        x: s.labelRect.x + s.labelRect.width / 2,
        y: s.labelRect.y + s.labelRect.height / 2,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        fill: ink,
        'font-size': 12,
        'font-weight': 560,
      })}>${escapeXml(s.label)}</text>`,
    );
  }

  for (const spine of decorations.spines) {
    parts.push(
      `<line ${attrs({ x1: spine.x1, y1: spine.y1, x2: spine.x2, y2: spine.y2, stroke: mixColor(spine.color, paper, 0.78), 'stroke-width': 2.6, 'stroke-linecap': 'round' })} />`,
    );
    parts.push(
      `<polygon ${attrs({ points: `${spine.x1 - 14},${spine.y1 - 8} ${spine.x1},${spine.y1} ${spine.x1 - 14},${spine.y1 + 8}`, fill: mixColor(spine.color, paper, 0.45) })} />`,
    );
    for (const rib of spine.ribs) {
      parts.push(
        `<line ${attrs({ x1: rib.x1, y1: rib.y1, x2: rib.x2, y2: rib.y2, stroke: rib.color, 'stroke-width': 2, 'stroke-linecap': 'round' })} />`,
      );
    }
  }

  for (const { edge, geometry } of lines) {
    if (geometry.weight <= 0 || edge.style?.stroke === 'transparent') continue;
    const stroke = edge.style?.stroke ?? edgeLine;
    parts.push(
      `<path ${attrs({
        d: geometry.path,
        fill: 'none',
        stroke,
        'stroke-width': geometry.weight,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'stroke-dasharray': edge.style?.dashed ? '6 4' : undefined,
      })} />`,
    );
    for (const points of [geometry.startArrow, geometry.endArrow]) {
      if (points) parts.push(`<polygon ${attrs({ points, fill: stroke })} />`);
    }
    if (edge.label) {
      const linesOfLabel = edge.label.split('\n');
      const spans = linesOfLabel
        .map((row, index) => {
          const y = geometry.center.y + (index - (linesOfLabel.length - 1) / 2) * 16;
          return `<tspan ${attrs({ x: geometry.center.x, y })}>${escapeXml(row)}</tspan>`;
        })
        .join('');
      parts.push(
        `<text ${attrs({
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          fill: inkSecondary,
          stroke: paper,
          'stroke-width': 6,
          'stroke-linejoin': 'round',
          'paint-order': 'stroke fill',
          'font-size': 12,
          'font-weight': 500,
        })}>${spans}</text>`,
      );
    }
  }

  for (const node of nodes) {
    const { x, y, shape } = node;
    if (shape === 'ink' && node.ink) {
      parts.push(
        `<path ${attrs({
          d: node.ink.path,
          transform: `translate(${x} ${y})`,
          fill: 'none',
          stroke: node.style?.stroke ?? accentStrong,
          'stroke-width': node.style?.weight ?? 2.6,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'stroke-dasharray': node.style?.dashed ? '7 6' : undefined,
        })} />`,
      );
      continue;
    }

    const { width: w, height: h } = nodeSize(node);

    if (node.topicView) {
      const depth = node.topicView.depth;
      const root = depth === 0;
      const fill = root ? accentStrong
        : depth === 1 ? mixColor(node.topicView.color, controls, 0.19)
        : depth === 2 ? mixColor(node.topicView.color, controls, 0.1)
        : mixColor(node.topicView.color, paper, 0.05);
      const stroke = root ? accentStrong
        : depth === 1 ? mixColor(node.topicView.color, controls, 0.56)
        : depth === 2 ? mixColor(node.topicView.color, controls, 0.34)
        : 'none';
      const textFill = root ? (dark ? '#19251f' : '#fffdf5') : depth >= 3 ? inkSecondary : ink;
      parts.push(
        `<rect ${attrs({
          x,
          y,
          width: w,
          height: h,
          rx: root ? 11 : 8,
          fill,
          stroke,
          'stroke-width': stroke === 'none' ? 0 : 1,
        })} />`,
      );
      if (depth >= 3) {
        parts.push(
          `<line ${attrs({
            x1: x + 6, y1: y + h - 0.8, x2: x + w - 6, y2: y + h - 0.8,
            stroke: mixColor(node.topicView.color, paper, 0.44),
            'stroke-width': 1.5, 'stroke-linecap': 'round',
          })} />`,
        );
      }
      if (node.topic?.todo) {
        const done = node.topic.todo === 'done';
        const boxX = x + 10;
        const boxY = y + h / 2 - 7 - (node.topic?.tags?.length ? 8 : 0);
        parts.push(
          `<rect ${attrs({
            x: boxX,
            y: boxY,
            width: 14,
            height: 14,
            rx: 4,
            fill: done ? (root ? '#fffdf5' : accentStrong) : 'none',
            stroke: done ? (root ? '#fffdf5' : accentStrong) : textFill,
            'stroke-width': 1.4,
            opacity: done ? 1 : 0.65,
          })} />`,
        );
        if (done) {
          parts.push(
            `<path ${attrs({
              d: `M ${boxX + 3.5} ${boxY + 7.2} L ${boxX + 6} ${boxY + 9.8} L ${boxX + 10.6} ${boxY + 4.4}`,
              fill: 'none',
              stroke: root ? accentStrong : '#ffffff',
              'stroke-width': 1.7,
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
            })} />`,
          );
        }
      }
      if (node.topic?.marker) {
        const info = topicMarkerInfo[node.topic.marker];
        const pillX = x + (node.topic.todo ? 28 : 10);
        const pillY = y + h / 2 - 8 - (node.topic?.tags?.length ? 8 : 0);
        if (info.short) {
          parts.push(
            `<rect ${attrs({ x: pillX, y: pillY, width: 20, height: 16, rx: 8, fill: info.color })} />`,
          );
          parts.push(
            `<text ${attrs({
              x: pillX + 10,
              y: pillY + 8,
              'text-anchor': 'middle',
              'dominant-baseline': 'central',
              fill: '#ffffff',
              'font-size': 9.5,
              'font-weight': 700,
            })}>${escapeXml(info.short)}</text>`,
          );
        } else {
          const iconPaths: Record<string, string> = {
            star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.3-6.2 3.3 1.2-6.8-5-4.9 6.9-1z',
            flag: 'M5 3v18M5 4h11l-2 4 2 4H5',
            warn: 'M12 3L2 20h20zM12 9v5M12 17h.01',
            idea: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.4 1.5 2.4h4.6c.2-1 .8-1.8 1.5-2.4A6 6 0 0 0 12 3',
            question: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm-2.5-13a2.7 2.7 0 0 1 5.2.9c0 1.8-2.7 2.3-2.7 4m0 3.2h.01',
          };
          const d = iconPaths[node.topic.marker] ?? iconPaths.star;
          parts.push(
            `<path ${attrs({
              d,
              transform: `translate(${pillX} ${pillY + 1}) scale(0.58)`,
              fill: node.topic.marker === 'star' ? info.color : 'none',
              stroke: info.color,
              'stroke-width': 2.3,
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
            })} />`,
          );
        }
      }
      if (node.label) {
        const rows = topicLines(node.label, topicTextWidth(node));
        const shiftX = (node.topic?.todo ? 10 : 0) + (node.topic?.marker ? 11 : 0)
          - (node.topicView.progress?.total ? 9 : 0) - ((node.topic?.note || node.topic?.link) ? 8 : 0);
        const shiftY = node.topic?.tags?.length ? -9 : 0;
        const spans = rows
          .map((row, index) => `<tspan ${attrs({ x: x + w / 2 + shiftX, y: y + h / 2 + shiftY + (index - (rows.length - 1) / 2) * 19 })}>${escapeXml(row)}</tspan>`)
          .join('');
        parts.push(
          `<text ${attrs({
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            fill: textFill,
            'font-size': root ? 15.5 : depth === 1 ? 13.5 : depth >= 3 ? 12.5 : 13,
            'font-weight': root ? 600 : depth === 1 ? 560 : 500,
            'text-decoration': node.topic?.todo === 'done' ? 'line-through' : undefined,
            opacity: node.topic?.todo === 'done' ? 0.65 : undefined,
          })}>${spans}</text>`,
        );
      }
      const rightBadges: string[] = [];
      let badgeX = x + w - 12;
      const badgeY = y + h / 2 - (node.topic?.tags?.length ? 9 : 0);
      if (node.topic?.link) {
        badgeX -= 13;
        rightBadges.push(`<circle ${attrs({ cx: badgeX + 6, cy: badgeY, r: 5.5, fill: 'none', stroke: textFill, opacity: 0.65, 'stroke-width': 1.3 })} />`);
        badgeX -= 4;
      }
      if (node.topic?.note) {
        badgeX -= 13;
        rightBadges.push(`<rect ${attrs({ x: badgeX, y: badgeY - 6, width: 12, height: 12, rx: 2.5, fill: 'none', stroke: textFill, opacity: 0.65, 'stroke-width': 1.3 })} />`);
        badgeX -= 4;
      }
      if (node.topicView.progress?.total) {
        const { done, total } = node.topicView.progress;
        const r = 5.2;
        const c = 2 * Math.PI * r;
        const cx = badgeX - 7;
        const ringColor = done === total ? accentStrong : node.topicView.color;
        rightBadges.push(
          `<circle ${attrs({ cx, cy: badgeY, r, fill: 'none', stroke: mixColor(textFill, paper, 0.2), 'stroke-width': 1.9 })} />`,
          `<circle ${attrs({ cx, cy: badgeY, r, fill: 'none', stroke: ringColor, 'stroke-width': 2.1, 'stroke-linecap': 'round', 'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - done / total), transform: `rotate(-90 ${cx} ${badgeY})` })} />`,
        );
      }
      if (rightBadges.length) parts.push(...rightBadges);
      if (node.topic?.tags?.length) {
        const tagLine = node.topic.tags.map(tag => '#' + tag).join('  ');
        parts.push(
          `<text ${attrs({
            x: x + w / 2,
            y: y + h - 11,
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            fill: root ? textFill : inkSecondary,
            'font-size': 10.5,
            opacity: 0.85,
          })}>${escapeXml(tagLine)}</text>`,
        );
      }
      continue;
    }

    const openGroup = node.rotation ? `<g ${attrs({ transform: `rotate(${node.rotation} ${x + w / 2} ${y + h / 2})` })}>` : '';
    const closeGroup = node.rotation ? '</g>' : '';
    parts.push(openGroup);

    if (shape === 'note') {
      const fill = node.style?.fill ?? stickyNoteColor;
      parts.push(
        `<rect ${attrs({
          x,
          y,
          width: w,
          height: h,
          rx: 3,
          fill: fill === 'transparent' ? 'none' : fill,
          stroke: fill === 'transparent' ? lineStrong : 'none',
          'stroke-width': fill === 'transparent' ? 1 : undefined,
          filter: fill === 'transparent' ? undefined : 'url(#note-shadow)',
        })} />`,
      );
      if (node.label) {
        const rows = wrapText(node.label, Math.max(12, w - 28), 14, 400);
        const lineHeight = 21;
        const maxRows = Math.max(1, Math.floor((h - 24) / lineHeight));
        if (rows.length > maxRows) {
          rows.length = maxRows;
          rows[maxRows - 1] = Array.from(rows[maxRows - 1]).slice(0, -1).join('') + '…';
        }
        const textFill = shapeTextColor(fill) ?? ink;
        const spans = rows
          .map((row, index) => `<tspan ${attrs({ x: x + 14, y: y + 12 + 10.5 + index * lineHeight })}>${escapeXml(row)}</tspan>`)
          .join('');
        parts.push(
          `<text ${attrs({
            'text-anchor': 'start',
            'dominant-baseline': 'central',
            fill: textFill,
            'font-size': 14,
            'font-weight': 400,
          })}>${spans}</text>`,
        );
      }
      parts.push(closeGroup);
      continue;
    }

    if (isGraphShape(shape)) {
      const { outline, detail } = graphShape(shape);
      const defaultFill = shape === 'terminal' ? accentTint : shape === 'decision' ? warning : controls;
      const fill = node.style?.fill ?? defaultFill;
      const stroke = node.style?.stroke ?? shapeStroke;
      const weight = node.style?.weight ?? 1.25;
      const dash = node.style?.dashed ? '5 4' : undefined;
      parts.push(
        `<svg ${attrs({ x, y, width: w, height: h, viewBox: '0 0 100 100', preserveAspectRatio: 'none', overflow: 'visible' })}>`,
      );
      parts.push(
        `<path ${attrs({
          d: outline,
          fill: fill === 'transparent' ? 'none' : fill,
          stroke: weight === 0 ? 'none' : stroke,
          'stroke-width': weight,
          'stroke-linejoin': 'round',
          'stroke-dasharray': dash,
          'vector-effect': 'non-scaling-stroke',
        })} />`,
      );
      if (detail) {
        parts.push(
          `<path ${attrs({
            d: detail,
            fill: 'none',
            stroke: weight === 0 ? 'none' : stroke,
            'stroke-width': weight,
            'stroke-dasharray': dash,
            'vector-effect': 'non-scaling-stroke',
          })} />`,
        );
      }
      parts.push('</svg>');
    } else if (shape !== 'text') {
      const fill = node.style?.fill ?? controls;
      const stroke = node.style?.stroke ?? lineStrong;
      parts.push(
        `<rect ${attrs({
          x,
          y,
          width: w,
          height: h,
          rx: shape === 'image' ? 5 : 9,
          fill: fill === 'transparent' ? 'none' : fill,
          stroke,
          'stroke-width': node.style?.weight ?? 1,
          'stroke-dasharray': node.style?.dashed ? '5 4' : undefined,
        })} />`,
      );
    }

    const assetData = shape === 'image' ? imageDataUrls.get(node.id) : undefined;
    if (assetData) {
      parts.push(
        `<image ${attrs({
          href: assetData,
          x: x + 3,
          y: y + 3,
          width: Math.max(0, w - 6),
          height: Math.max(0, h - 6),
          preserveAspectRatio: 'xMidYMid meet',
        })} />`,
      );
    }

    if (node.label && (!assetData || shape !== 'image')) {
      const { box, padX, padY, size, weight, line: lineHeight } = labelLayout(node);
      const rows = wrapText(node.label, Math.max(12, box.width - padX * 2), size, weight);
      const fits = Math.max(1, Math.floor((box.height - padY * 2 + 2) / lineHeight));
      if (rows.length > fits) {
        rows.length = fits;
        rows[fits - 1] = Array.from(rows[fits - 1]).slice(0, -1).join('') + '…';
      }
      const textFill = shapeTextColor(node.style?.fill) ?? ink;
      const middle = y + box.y + box.height / 2;
      const spans = rows
        .map((row, index) => `<tspan ${attrs({ x: x + box.x + box.width / 2, y: middle + (index - (rows.length - 1) / 2) * lineHeight })}>${escapeXml(row)}</tspan>`)
        .join('');
      parts.push(
        `<text ${attrs({
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          fill: textFill,
          'font-size': size,
          'font-weight': weight,
        })}>${spans}</text>`,
      );
    }

    parts.push(closeGroup);
  }

  parts.push('</svg>');
  const svgBlob = new Blob([parts.join('')], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t('graph.couldNotRenderWhiteboardImage')));
      img.src = svgUrl;
    });
    if (imageDataUrls.size) {
      // WebKit can report an SVG as loaded before the pictures embedded in it are decoded; the first draw then
      // misses them. Wait for the decode and one more turn before drawing.
      try { await image.decode(); } catch { /* Drawn as loaded. */ }
      await new Promise(resolve => window.setTimeout(resolve, 60));
    }
    const canvas = document.createElement('canvas');
    try {
      // A canvas the engine could not allocate stays blank instead of failing, so each attempt is checked and a
      // smaller one follows. The paper fills the whole picture: a transparent corner means nothing was drawn.
      for (let area = maxArea; ; area = Math.max(safeArea, area / 2)) {
        const scale = exportScale(width, height, area);
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        let drew = false;
        if (context) {
          context.setTransform(scale, 0, 0, scale, 0, 0);
          context.drawImage(image, 0, 0, width, height);
          try { drew = context.getImageData(0, 0, 1, 1).data[3] > 0; } catch { drew = true; }
        }
        const blob = drew ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png')) : null;
        if (blob) {
          report?.({ scale, reduced: scale < fullScale - .001 });
          return blob;
        }
        // Trying again only helps when the next attempt is actually smaller.
        if (area <= safeArea || exportScale(width, height, Math.max(safeArea, area / 2)) >= scale) return null;
      }
    } finally {
      // Release the backing store now instead of waiting for the collector.
      canvas.width = canvas.height = 0;
    }
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
