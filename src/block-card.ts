import boardIcon from 'lucide-static/icons/presentation.svg?raw';
import mindIcon from 'lucide-static/icons/network.svg?raw';
import flowIcon from 'lucide-static/icons/workflow.svg?raw';
import gridIcon from 'lucide-static/icons/table-2.svg?raw';
import galleryIcon from 'lucide-static/icons/images.svg?raw';
import kanbanIcon from 'lucide-static/icons/columns-3.svg?raw';
import openIcon from 'lucide-static/icons/arrow-up-right.svg?raw';
import { edgeGeometry, nodeCenter, resolveEnd, rotatedSize, shapeTextColor } from './graph-geometry';
import { graphShape, isGraphShape } from './graph-shapes';
import { layoutGraph, topicLines } from './mind-map';
import {
  blockName, nodeSize, recordStatuses, stickyNoteColor,
  type DataBlock, type GraphBlock, type NoteBlock,
} from './note-blocks';

const icons = { board: boardIcon, mind: mindIcon, flow: flowIcon, grid: gridIcon, gallery: galleryIcon, kanban: kanbanIcon };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  return node;
}

function graphPreview(block: GraphBlock) {
  const projected = layoutGraph(block);
  const nodes = projected.nodes.slice(0, 80);
  const byId = new Map(nodes.map(node => [node.id, node]));
  const lines = projected.edges.slice(0, 160).flatMap(edge => {
    const from = resolveEnd(edge.source, edge.sourcePort ?? 'right', byId);
    const to = resolveEnd(edge.target, edge.targetPort ?? 'left', byId);
    return from && to ? [{ edge, from, to, geometry: edgeGeometry(edge, from, to, block.kind) }] : [];
  });
  if (!nodes.length && !lines.length) return element('p', 'note-block-empty', '空画布');
  const bounds = nodes.flatMap(node => {
    const center = nodeCenter(node), size = rotatedSize(node);
    return [{ x: center.x - size.width / 2, y: center.y - size.height / 2 },
      { x: center.x + size.width / 2, y: center.y + size.height / 2 }];
  });
  for (const { edge, from, to, geometry } of lines) {
    bounds.push(from, to, geometry.center);
    if (edge.bend) bounds.push(edge.bend);
  }
  const margin = lines.length ? 36 : 20;
  const x = Math.min(...bounds.map(point => point.x)) - margin;
  const y = Math.min(...bounds.map(point => point.y)) - margin;
  const width = Math.max(...bounds.map(point => point.x)) - x + margin;
  const height = Math.max(...bounds.map(point => point.y)) - y + margin;
  const canvas = svgElement('svg', {
    class: 'note-block-diagram', viewBox: [x, y, width, height].join(' '), role: 'img', 'aria-label': blockName(block),
  });
  if (block.kind === 'board') {
    canvas.setAttribute('width', String(width));
    canvas.setAttribute('height', String(height));
  }
  for (const { edge, geometry } of lines) {
    const line = svgElement('path', { class: 'note-block-connector', d: geometry.path });
    line.style.strokeWidth = String(geometry.weight);
    if (edge.style?.stroke) line.style.stroke = edge.style.stroke;
    if (edge.style?.dashed) line.style.strokeDasharray = '6 4';
    canvas.append(line);
    for (const points of [geometry.startArrow, geometry.endArrow]) {
      if (!points) continue;
      const arrow = svgElement('polygon', { class: 'note-block-arrow', points });
      if (edge.style?.stroke) arrow.style.fill = edge.style.stroke;
      canvas.append(arrow);
    }
    if (edge.label) {
      const label = svgElement('text', { class: 'note-block-edge-label', x: geometry.center.x, y: geometry.center.y,
        'dominant-baseline': 'central', 'text-anchor': 'middle' });
      label.textContent = edge.label;
      canvas.append(label);
    }
  }
  for (const node of nodes) {
    const { x, y, shape } = node;
    if (shape === 'ink' && node.ink) {
      canvas.append(svgElement('path', {
        class: 'note-block-ink', d: node.ink.path, transform: 'translate(' + x + ' ' + y + ')',
      }));
      continue;
    }
    const { width: w, height: h } = nodeSize(node);
    if (node.topicView) {
      const root = node.topicView.depth === 0;
      const shape = svgElement('rect', { class: 'note-topic-shape' + (root ? ' is-root' : ''), x, y, width: w, height: h, rx: root ? 11 : 8 });
      shape.style.setProperty('--topic-tone', node.topicView.color);
      const text = svgElement('text', { class: 'note-topic-text' + (root ? ' is-root' : ''), 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      const rows = topicLines(node.label, w - (root ? 34 : 25));
      rows.forEach((row, i) => {
        const line = svgElement('tspan', { x: x + w / 2, y: y + h / 2 + (i - (rows.length - 1) / 2) * 17 });
        line.textContent = row;
        text.append(line);
      });
      canvas.append(shape, text);
      continue;
    }
    const group = svgElement('g', node.rotation ? { transform: 'rotate(' + node.rotation + ' ' + (x + w / 2) + ' ' + (y + h / 2) + ')' } : {});
    const className = 'note-block-shape is-' + shape;
    function paint(path: SVGElement, fill: boolean) {
      if (fill && node.style?.fill) path.style.fill = node.style.fill;
      if (node.style?.stroke) path.style.stroke = node.style.stroke;
      if (node.style?.weight !== undefined) path.style.strokeWidth = String(node.style.weight);
      if (node.style?.dashed) path.style.strokeDasharray = '5 4';
      return path;
    }
    if (shape === 'note') {
      const fill = node.style?.fill ?? stickyNoteColor;
      const paper = paint(svgElement('rect', { class: className, x, y, width: w, height: h, rx: 3 }), true);
      paper.style.fill = fill;
      if (fill === 'transparent') paper.style.filter = 'none';
      group.append(paper);
      if (node.label) {
        const copy = svgElement('foreignObject', { x: x + 14, y: y + 12, width: Math.max(0, w - 28), height: Math.max(0, h - 24) });
        const label = element('div', 'note-block-note-text', node.label);
        label.style.color = shapeTextColor(fill) ?? '';
        copy.append(label);
        group.append(copy);
      }
      canvas.append(group);
      continue;
    }
    if (isGraphShape(shape)) {
      const { outline, detail } = graphShape(shape);
      const art = svgElement('svg', { x, y, width: w, height: h, viewBox: '0 0 100 100', preserveAspectRatio: 'none', overflow: 'visible' });
      art.append(paint(svgElement('path', { class: className, d: outline, 'vector-effect': 'non-scaling-stroke' }), true));
      if (detail) art.append(paint(svgElement('path', { class: 'note-block-shape-detail', d: detail, 'vector-effect': 'non-scaling-stroke' }), false));
      group.append(art);
    } else {
      group.append(paint(svgElement('rect', { class: className, x, y, width: w, height: h, rx: 8 }), true));
    }
    if (shape === 'image' && node.image) group.append(svgElement('image', {
      'data-asset': node.image, x: x+4, y: y+3, width: w-8, height: h-6, preserveAspectRatio: 'xMidYMid meet',
    }));
    if (node.label && (!node.image || shape !== 'image')) {
      const label = svgElement('text', { x: x+w/2, y: y+h/2, 'dominant-baseline': 'central', 'text-anchor': 'middle' });
      const characters = Array.from(node.label);
      label.textContent = characters.length > 9 ? characters.slice(0, 8).join('') + '…' : node.label;
      label.style.fill = shapeTextColor(node.style?.fill) ?? '';
      group.append(label);
    }
    canvas.append(group);
  }
  return canvas;
}

function dataPreview(block: DataBlock) {
  const { view, records, fields } = block;
  if (!records.length) return element('p', 'note-block-empty', '暂无记录');
  if (view === 'gallery') {
    const gallery = element('div', 'note-block-gallery');
    for (const record of records.slice(0, 6)) {
      const card = element('div', 'note-block-photo');
      const frame = element('div', 'note-block-cover');
      if (record.cover) {
        const image = element('img', '');
        image.dataset.asset = record.cover;
        image.alt = record.title;
        frame.append(image);
      } else frame.textContent = '暂无封面';
      card.append(frame, element('span', '', record.title));
      gallery.append(card);
    }
    return gallery;
  }
  if (view === 'kanban') {
    const board = element('div', 'note-block-kanban');
    for (const [status, name] of Object.entries(recordStatuses)) {
      const column = element('div', 'note-block-lane');
      column.append(element('strong', '', name));
      for (const record of records.filter(record => record.status === status).slice(0, 3)) {
        column.append(element('span', 'note-block-task', record.title));
      }
      board.append(column);
    }
    return board;
  }
  const frame = element('div', 'note-block-grid');
  const table = element('table', '');
  const heading = table.createTHead().insertRow();
  const visibleFields = fields.slice(0, 5);
  for (const name of ['名称', '状态', ...visibleFields.map(field => field.name)]) {
    heading.append(element('th', '', name));
  }
  const body = table.createTBody();
  for (const record of records.slice(0, 6)) {
    const row = body.insertRow();
    row.insertCell().textContent = record.title;
    row.insertCell().textContent = recordStatuses[record.status];
    for (const field of visibleFields) {
      row.insertCell().textContent = Object.hasOwn(record.values, field.id) ? record.values[field.id] : '';
    }
  }
  frame.append(table);
  return frame;
}

export function blockCard(block: NoteBlock, edit?: () => void) {
  const name = blockName(block);
  const card = element('section', 'note-block');
  card.setAttribute('aria-label', name);
  if (block.kind === 'board') {
    card.classList.add('note-block--board');
    if (block.nodes.length) card.append(graphPreview(block));
    if (edit) {
      const button = element('button', 'note-board-edit');
      button.type = 'button';
      button.setAttribute('aria-label', '编辑画板');
      const icon = element('span', 'note-block-open-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = openIcon;
      button.append(icon);
      button.addEventListener('mousedown', event => event.preventDefault());
      button.addEventListener('click', edit);
      card.append(button);
    }
    return card;
  }
  const header = element('header', 'note-block-heading');
  const icon = element('span', 'note-block-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = icons[block.kind === 'data' ? block.view : block.kind];
  header.append(icon, element('strong', '', name));
  if (block.kind === 'data' && block.records.length) {
    header.append(element('span', 'note-block-count', String(block.records.length) + ' 条记录'));
  }
  if (edit) {
    card.classList.add('note-block-editable');
    const button = element('button', 'note-block-edit', '打开');
    button.type = 'button';
    button.setAttribute('aria-label', '打开' + name);
    const arrow = element('span', 'note-block-open-icon');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.innerHTML = openIcon;
    button.append(arrow);
    card.addEventListener('mousedown', event => event.preventDefault());
    card.addEventListener('click', edit);
    header.append(button);
  }
  card.append(header, block.kind === 'data' ? dataPreview(block) : graphPreview(block));
  return card;
}

export function observeAssets(root: HTMLElement, load: (target: string) => Promise<string>, onLoad?: () => void) {
  let live = true;
  let active = 0;
  const pending: Element[] = [];
  const urls: string[] = [];
  function pump() {
    while (live && active < 2 && pending.length) {
      const image = pending.shift()!;
      const target = image.getAttribute('data-asset');
      if (!target) continue;
      active++;
      image.addEventListener('load', () => { image.classList.add('loaded'); onLoad?.(); }, { once: true });
      image.addEventListener('error', () => image.classList.add('missing'), { once: true });
      void load(target).then(url => {
        if (!live) { URL.revokeObjectURL(url); return; }
        urls.push(url);
        image.setAttribute(image instanceof HTMLImageElement ? 'src' : 'href', url);
      }).catch(() => { if (live) image.classList.add('missing'); })
        .finally(() => { active--; pump(); });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      pending.push(entry.target);
    }
    pump();
  }, { rootMargin: '160px' });
  root.querySelectorAll('img[data-asset], image[data-asset]').forEach(image => observer.observe(image));
  return () => {
    live = false;
    observer.disconnect();
    urls.forEach(url => URL.revokeObjectURL(url));
  };
}
