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

async function resolveDataUrl(url: string): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith('data:')) return url;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function exportFileName(block: GraphBlock, selected: boolean) {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${blockName(block)}${selected ? '-选中' : ''}-${stamp}.png`;
}

export function downloadPng(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Renders a graph block (or selected subset) directly from pure SVG to a Retina PNG blob.
 * Avoids `<foreignObject>` so WebKit / Safari / Tauri WKWebView never taints the canvas.
 */
export async function renderGraphPng(
  block: GraphBlock,
  host: HTMLElement,
  loadImage?: (target: string) => Promise<string>,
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
    bounds.push(from, to, geometry.center, ...geometry.polyline);
    if (edge.bend) bounds.push(edge.bend);
  }

  const margin = 40;
  const minX = Math.min(...bounds.map(point => point.x)) - margin;
  const minY = Math.min(...bounds.map(point => point.y)) - margin;
  const maxX = Math.max(...bounds.map(point => point.x)) + margin;
  const maxY = Math.max(...bounds.map(point => point.y)) + margin;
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
    await Promise.all(
      nodes
        .filter(node => node.shape === 'image' && node.image)
        .map(async node => {
          try {
            const url = await loadImage(node.image!);
            const dataUrl = await resolveDataUrl(url);
            if (dataUrl) imageDataUrls.set(node.id, dataUrl);
          } catch {
            // Skip unreadable image assets rather than failing the whole export.
          }
        }),
    );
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
      img.onerror = () => reject(new Error('无法渲染画板图像'));
      img.src = svgUrl;
    });
    const scale = Math.min(2, 4096 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.scale(scale, scale);
    context.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
