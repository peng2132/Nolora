import { t } from './i18n';
import { onAssetChange } from './attachment';
import boardIcon from 'lucide-static/icons/presentation.svg?raw';
import mindIcon from 'lucide-static/icons/network.svg?raw';
import flowIcon from 'lucide-static/icons/workflow.svg?raw';
import gridIcon from 'lucide-static/icons/table-2.svg?raw';
import galleryIcon from 'lucide-static/icons/images.svg?raw';
import kanbanIcon from 'lucide-static/icons/columns-3.svg?raw';
import calendarIcon from 'lucide-static/icons/calendar-days.svg?raw';
import openIcon from 'lucide-static/icons/arrow-up-right.svg?raw';
import { edgeGeometry, labelLayout, nodeCenter, resolveEnd, rotatedSize, shapeTextColor, wrapText } from './graph-geometry';
import { graphShape, isGraphShape } from './graph-shapes';
import { layoutGraph, topicLines } from './mind-map';
import { cellText, groupRecords, hasOptions, materialize, optionsOf, viewRecords, type CellValue, type DataField, type DataRecord } from './data-model';
import {
  blockName, nodeSize, stickyNoteColor,
  type DataBlock, type GraphBlock, type NoteBlock,
} from './note-blocks';

const icons = { board: boardIcon, mind: mindIcon, flow: flowIcon, grid: gridIcon, gallery: galleryIcon, kanban: kanbanIcon, calendar: calendarIcon };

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
  if (!nodes.length && !lines.length) {
    const empty = element('div', 'note-block-canvas is-empty');
    const icon = element('span', 'note-block-empty-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = icons[block.kind];
    empty.append(icon, element('p', 'note-block-empty', block.kind === 'board' ? t('block.blankWhiteboardClickDraw') : t('block.emptyClickEdit', { value: blockName(block) })));
    return empty;
  }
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
    preserveAspectRatio: 'xMidYMid meet',
  });
  // Natural size at most (never upscaled), following the content's aspect ratio; CSS clamps the height.
  canvas.style.aspectRatio = width + ' / ' + height;
  canvas.style.maxWidth = Math.ceil(width) + 'px';
  const frame = element('div', 'note-block-canvas');
  frame.append(canvas);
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
      const stroke = svgElement('path', {
        class: 'note-block-ink', d: node.ink.path, transform: 'translate(' + x + ' ' + y + ')',
      });
      // Colour, width and dash chosen on the board; without them the stylesheet's default ink applies.
      if (node.style?.stroke) stroke.style.stroke = node.style.stroke;
      if (node.style?.weight) stroke.style.strokeWidth = String(node.style.weight);
      if (node.style?.dashed) stroke.style.strokeDasharray = '7 6';
      canvas.append(stroke);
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
      // Same inscribed text box and wrapping as the editor; lines that don't fit end with an ellipsis.
      const { box, padX, padY, line: lineHeight } = labelLayout(node);
      const size = shape === 'text' ? 15 : 12, rowHeight = Math.round(lineHeight * size / (shape === 'text' ? 16 : 13));
      const rows = wrapText(node.label, Math.max(12, box.width - padX * 2), size, shape === 'text' ? 400 : 500);
      const fits = Math.max(1, Math.floor((box.height - padY * 2 + 2) / rowHeight));
      if (rows.length > fits) {
        rows.length = fits;
        rows[fits - 1] = Array.from(rows[fits - 1]).slice(0, -1).join('') + '…';
      }
      const label = svgElement('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central', class: shape === 'text' ? 'is-text' : '' });
      const middle = y + box.y + box.height / 2;
      rows.forEach((row, index) => {
        const span = svgElement('tspan', { x: x + box.x + box.width / 2, y: middle + (index - (rows.length - 1) / 2) * rowHeight });
        span.textContent = row;
        label.append(span);
      });
      label.style.fill = shapeTextColor(node.style?.fill) ?? '';
      group.append(label);
    }
    canvas.append(group);
  }
  return frame;
}

function chip(text: string, color: string) {
  const tag = element('span', 'data-tag', text);
  tag.dataset.color = color;
  return tag;
}

/** Fills a preview cell the way the table shows it: coloured option tags, ticks and plain text for the rest. */
function previewCell(cell: HTMLElement, field: DataField, value: CellValue | undefined) {
  if (hasOptions(field.type)) {
    for (const item of optionsOf(field, value)) cell.append(chip(item.name, item.color));
  } else if (field.type === 'checkbox') {
    cell.textContent = value === true ? '☑' : '☐';
    cell.className = 'note-block-check';
  } else cell.textContent = cellText(field, value);
}

function dataPreview(stored: DataBlock) {
  const block = materialize(stored);
  const view = block.views.find(item => item.id === block.active) ?? block.views[0];
  const records = viewRecords(block, view);
  const primary = block.fields[0];
  const title = (record: DataRecord) => cellText(primary, record.values[primary.id]) || t('data.untitledRecord');
  // An empty table and a filter that hides every row are different things to tell the reader.
  if (!records.length) return element('p', 'note-block-empty', block.records.length ? t('block.noRecordsMatchViewFilters') : t('data.noRecords'));
  const dateField = block.fields.find(field => field.id === view.date && field.type === 'date');
  if (view.type === 'calendar' && dateField) {
    // Upcoming first: what a calendar card is for when glanced at inside a note.
    const now = new Date();
    const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const dated = records.filter(record => typeof record.values[dateField.id] === 'string' && record.values[dateField.id])
      .sort((a, b) => String(a.values[dateField.id]).localeCompare(String(b.values[dateField.id])));
    const upcoming = [...dated.filter(record => String(record.values[dateField.id]) >= today), ...dated.filter(record => String(record.values[dateField.id]) < today).reverse()];
    const list = element('ul', 'note-block-agenda');
    for (const record of upcoming.slice(0, 6)) {
      const item = element('li', '');
      const day = String(record.values[dateField.id]);
      item.append(element('time', day < today ? 'past' : '', day.slice(5).replace('-', '/')), element('span', '', title(record)));
      list.append(item);
    }
    if (!upcoming.length) return element('p', 'note-block-empty', t('block.noRecordsHaveDatesYet'));
    return list;
  }
  const stack = block.fields.find(field => field.id === view.stack && field.type === 'select');
  if (view.type === 'kanban' && stack) {
    const board = element('div', 'note-block-kanban');
    for (const group of groupRecords(stack, records).filter(group => group.option || group.records.length).slice(0, 4)) {
      const column = element('div', 'note-block-lane');
      const heading = element('strong', '');
      heading.append(group.option ? chip(group.label, group.option.color) : element('span', '', group.label), element('span', '', String(group.records.length)));
      column.append(heading);
      for (const record of group.records.slice(0, 3)) column.append(element('span', 'note-block-task', title(record)));
      board.append(column);
    }
    return board;
  }
  if (view.type === 'gallery') {
    const cover = block.fields.find(field => field.id === view.cover && field.type === 'image');
    const gallery = element('div', 'note-block-gallery');
    for (const record of records.slice(0, 6)) {
      const card = element('div', 'note-block-photo');
      const frame = element('div', 'note-block-cover');
      const image = cover && Array.isArray(record.values[cover.id]) ? (record.values[cover.id] as string[])[0] : '';
      if (image) {
        const picture = element('img', '');
        picture.dataset.asset = image;
        picture.alt = title(record);
        frame.append(picture);
      } else frame.textContent = t('block.noCover');
      card.append(frame, element('span', '', title(record)));
      gallery.append(card);
    }
    return gallery;
  }
  const frame = element('div', 'note-block-grid');
  const table = element('table', '');
  const fields = block.fields.filter(field => !view.hidden.includes(field.id) && field.type !== 'image').slice(0, 5);
  const heading = table.createTHead().insertRow();
  for (const field of fields) heading.append(element('th', '', field.name));
  const body = table.createTBody();
  for (const record of records.slice(0, 6)) {
    const row = body.insertRow();
    for (const field of fields) previewCell(row.insertCell(), field, record.values[field.id]);
  }
  frame.append(table);
  if (records.length > 6) frame.append(element('p', 'note-block-more', t('block.moreRecords', { count: (records.length - 6) })));
  return frame;
}

export function blockCard(block: NoteBlock, edit?: () => void) {
  const name = blockName(block);
  const card = element('section', 'note-block');
  card.setAttribute('aria-label', name);
  const header = element('header', 'note-block-heading');
  const icon = element('span', 'note-block-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = icons[block.kind === 'data' ? (block.views.find(view => view.id === block.active) ?? block.views[0]).type : block.kind];
  header.append(icon, element('strong', '', name));
  if (block.kind === 'data' && block.records.length) {
    header.append(element('span', 'note-block-count', t('block.records', { count: block.records.length })));
  }
  if (edit) {
    card.classList.add('note-block-editable');
    const button = element('button', 'note-block-edit', t('common.open'));
    button.type = 'button';
    button.setAttribute('aria-label', t('block.open', { name }));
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

export function observeAssets(root: HTMLElement, load: (target: string, refresh?: boolean) => Promise<string>, onLoad?: () => void, visibilityRoot?: Element) {
  let live = true;
  let active = 0;
  const pending = new Set<Element>();
  const versions = new Map<Element, number>();
  const images = root.querySelectorAll('img[data-asset], image[data-asset]');
  if (!images.length) return () => {};
  const observed = (image: Element) => visibilityRoot ?? image;

  function loaded(event: Event) {
    const image = event.currentTarget as Element;
    image.classList.add('loaded');
    image.classList.remove('missing');
    onLoad?.();
  }
  function missing(image: Element) {
    image.classList.remove('loaded');
    image.classList.add('missing');
    onLoad?.();
  }
  function failed(event: Event) { missing(event.currentTarget as Element); }
  function pump() {
    while (live && active < 2 && pending.size) {
      const image = pending.values().next().value!;
      pending.delete(image);
      const target = image.getAttribute('data-asset');
      if (!target) continue;
      const version = versions.get(image) ?? 0;
      active++;
      void load(target, version > 0).then(url => {
        if (live && version === (versions.get(image) ?? 0)) {
          image.setAttribute(image instanceof HTMLImageElement ? 'src' : 'href', url);
        }
      }).catch(() => {
        if (live && version === (versions.get(image) ?? 0)) {
          image.removeAttribute(image instanceof HTMLImageElement ? 'src' : 'href');
          missing(image);
        }
      }).finally(() => { active--; pump(); });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      pending.add(entry.target === visibilityRoot ? images[0] : entry.target);
    }
    pump();
  }, { rootMargin: '160px' });
  images.forEach(image => {
    image.addEventListener('load', loaded);
    image.addEventListener('error', failed);
    observer.observe(observed(image));
  });
  const unsubscribe = onAssetChange(changed => {
    images.forEach(image => {
      if (!changed(image.getAttribute('data-asset') ?? '')) return;
      versions.set(image, (versions.get(image) ?? 0) + 1);
      observer.unobserve(observed(image));
      observer.observe(observed(image));
    });
  });
  return () => {
    live = false;
    unsubscribe();
    observer.disconnect();
    images.forEach(image => {
      image.removeEventListener('load', loaded);
      image.removeEventListener('error', failed);
    });
  };
}
