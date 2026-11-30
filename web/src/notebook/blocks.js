/*
 * Read-only renderers for Nolora's note blocks: canvas, mind map, flowchart and data views.
 * They take the same JSON the app stores in a ```nolora-block fence.
 */

export const tones = {
  yellow: '#f0c27b', pink: '#e9a5b1', green: '#a9c8a2', blue: '#9cc3f2', purple: '#c4a8ee',
  teal: '#86d3c6', gray: '#bdbfb8', orange: '#efa86f', red: '#ec8f8a',
};
const sticky = { yellow: '#e9d08f', pink: '#e8b5be', green: '#bcd6b0', blue: '#b5cff0' };
const cream = '#efe6d4';
const inkDark = '#2a2417';

const esc = text => String(text ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const wide = /[⺀-鿿豈-﫿＀-￯]/;
function measure(text, size) {
  let width = 0;
  for (const ch of text) width += wide.test(ch) ? size : /[A-Z0-9]/.test(ch) ? size * 0.62 : ch === ' ' ? size * 0.3 : size * 0.53;
  return width;
}
const n1 = v => Number(v.toFixed(1));

function lines(label, x, y, size, attrs = '') {
  const rows = String(label).split('\n');
  const lead = size * 1.4;
  const top = y - ((rows.length - 1) * lead) / 2;
  return rows.map((row, i) => `<text x="${n1(x)}" y="${n1(top + i * lead)}" font-size="${size}" dominant-baseline="central" ${attrs}>${esc(row)}</text>`).join('');
}

// ---------- Canvas and flowchart ----------

const portOf = (box, port) => {
  switch (port) {
    case 'top': return [box.x + box.w / 2, box.y];
    case 'bottom': return [box.x + box.w / 2, box.y + box.h];
    case 'left': return [box.x, box.y + box.h / 2];
    default: return [box.x + box.w, box.y + box.h / 2];
  }
};
const direction = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
const vertical = port => port === 'top' || port === 'bottom';

function edgePath(a, b, sp, tp, route) {
  const [x1, y1] = a, [x2, y2] = b;
  if (route === 'curve') {
    const k = Math.max(70, Math.hypot(x2 - x1, y2 - y1) * 0.45);
    const [dx1, dy1] = direction[sp], [dx2, dy2] = direction[tp];
    const c1 = [x1 + dx1 * k, y1 + dy1 * k], c2 = [x2 + dx2 * k, y2 + dy2 * k];
    const mid = [0.125 * x1 + 0.375 * c1[0] + 0.375 * c2[0] + 0.125 * x2, 0.125 * y1 + 0.375 * c1[1] + 0.375 * c2[1] + 0.125 * y2];
    return { d: `M ${n1(x1)} ${n1(y1)} C ${n1(c1[0])} ${n1(c1[1])} ${n1(c2[0])} ${n1(c2[1])} ${n1(x2)} ${n1(y2)}`, mid, extent: [c1, c2] };
  }
  if (route === 'straight' || (x1 === x2 || y1 === y2)) {
    return { d: `M ${n1(x1)} ${n1(y1)} L ${n1(x2)} ${n1(y2)}`, mid: [(x1 + x2) / 2, (y1 + y2) / 2], extent: [] };
  }
  if (vertical(sp) && vertical(tp)) {
    const ym = (y1 + y2) / 2;
    return { d: `M ${n1(x1)} ${n1(y1)} V ${n1(ym)} H ${n1(x2)} V ${n1(y2)}`, mid: [(x1 + x2) / 2, ym], extent: [] };
  }
  if (!vertical(sp) && !vertical(tp)) {
    const xm = (x1 + x2) / 2;
    return { d: `M ${n1(x1)} ${n1(y1)} H ${n1(xm)} V ${n1(y2)} H ${n1(x2)}`, mid: [xm, (y1 + y2) / 2], extent: [] };
  }
  if (vertical(sp)) return { d: `M ${n1(x1)} ${n1(y1)} V ${n1(y2)} H ${n1(x2)}`, mid: [x1, (y1 + y2) / 2], extent: [] };
  return { d: `M ${n1(x1)} ${n1(y1)} H ${n1(x2)} V ${n1(y2)}`, mid: [(x1 + x2) / 2, y1], extent: [] };
}

function shape(node, box) {
  const tone = tones[node.style?.stroke] ?? '#d9d2c2';
  const { x, y, w, h } = box;
  const cx = x + w / 2, cy = y + h / 2;
  const outline = `fill="${tone}" fill-opacity="0.1" stroke="${tone}" stroke-width="1.5"`;
  const label = lines(node.label, cx, cy, 14, `class="g-label" text-anchor="middle"`);
  switch (node.shape) {
    case 'terminal':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" ${outline}/>${label}`;
    case 'decision':
      return `<polygon points="${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}" ${outline}/>${label}`;
    case 'oval':
      return `<ellipse cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}" ${outline}/>${label}`;
    case 'note': {
      const fill = sticky[node.style?.fill] ?? sticky.yellow;
      const turn = `transform="rotate(${node.rotation ?? 0} ${cx} ${cy})"`;
      return `<g ${turn}><rect x="${x + 3}" y="${y + 5}" width="${w}" height="${h}" rx="3" fill="#000" opacity="0.35"/>` +
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" fill="${fill}"/>` +
        `<path d="M ${x + w - 18} ${y + h} L ${x + w} ${y + h - 18} L ${x + w} ${y + h} Z" fill="#000" opacity="0.08"/>` +
        lines(node.label, x + 14, cy, 13.5, `class="g-sticky" fill="${inkDark}"`) + '</g>';
    }
    case 'text':
      return `<text x="${x}" y="${y + h * 0.62}" class="g-title" font-size="20" fill="${cream}">${esc(node.label)}</text>`;
    case 'ink':
      return `<path d="${node.ink.path}" transform="translate(${x} ${y})" fill="none" stroke="${tones.yellow}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.9"/>`;
    default:
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" ${outline}/>${label}`;
  }
}

export function renderGraph(block) {
  const boxes = new Map(block.nodes.map(node => [node.id, { x: node.x, y: node.y, w: node.size?.width ?? 146, h: node.size?.height ?? 54 }]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const grow = (x, y) => { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); };
  boxes.forEach(b => { grow(b.x, b.y); grow(b.x + b.w, b.y + b.h); });

  const edges = block.edges.map(edge => {
    const a = boxes.get(edge.source), b = boxes.get(edge.target);
    const sp = edge.sourcePort ?? 'right', tp = edge.targetPort ?? 'left';
    const path = edgePath(portOf(a, sp), portOf(b, tp), sp, tp, edge.route ?? 'elbow');
    if (edge.label || edge.route === 'curve') { grow(path.mid[0], path.mid[1] - 14); grow(path.mid[0], path.mid[1] + 14); }
    return { edge, path };
  });

  const pad = 28;
  const vx = minX - pad, vy = minY - pad, vw = maxX - minX + pad * 2, vh = maxY - minY + pad * 2;
  const id = `g${Math.random().toString(36).slice(2, 8)}`;
  const defs = `<defs>
    <marker id="${id}-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#cfc6b3"/></marker>
    <pattern id="${id}-dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="${cream}" opacity="0.13"/></pattern>
  </defs>`;
  const backdrop = block.kind === 'board' ? `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="url(#${id}-dots)"/>` : '';

  const lineParts = edges.map(({ edge, path }) => {
    const dash = edge.style?.dashed ? ' stroke-dasharray="6 6"' : '';
    const start = edge.arrows === 'start' || edge.arrows === 'both' ? ` marker-start="url(#${id}-arrow)"` : '';
    const end = edge.arrows === 'end' || edge.arrows === 'both' ? ` marker-end="url(#${id}-arrow)"` : '';
    return `<path d="${path.d}" fill="none" stroke="#cfc6b3" stroke-opacity="0.75" stroke-width="1.5"${dash}${start}${end}/>`;
  }).join('');
  const labelParts = edges.filter(({ edge }) => edge.label).map(({ edge, path }) => {
    const [x, y] = path.mid;
    const w = measure(edge.label, 12.5) + 14;
    return `<rect x="${n1(x - w / 2)}" y="${n1(y - 11)}" width="${n1(w)}" height="22" rx="11" class="g-chip"/>` +
      `<text x="${n1(x)}" y="${n1(y)}" font-size="12.5" text-anchor="middle" dominant-baseline="central" class="g-chip-text">${esc(edge.label)}</text>`;
  }).join('');
  const nodeParts = block.nodes.filter(node => node.shape !== 'ink').map(node => shape(node, boxes.get(node.id))).join('');
  const inkParts = block.nodes.filter(node => node.shape === 'ink').map(node => shape(node, boxes.get(node.id))).join('');

  const kind = block.kind === 'board' ? 'board' : 'flow';
  return `<figure class="nb-block nb-${kind}"><svg viewBox="${n1(vx)} ${n1(vy)} ${n1(vw)} ${n1(vh)}" role="img" aria-label="${kind}">${defs}${backdrop}${lineParts}${nodeParts}${inkParts}${labelParts}</svg></figure>`;
}

// ---------- Mind map ----------

export function renderMind(block) {
  const byId = new Map(block.nodes.map(node => [node.id, node]));
  const kids = id => block.edges.filter(edge => edge.source === id).map(edge => byId.get(edge.target));
  const root = byId.get('start') ?? block.nodes[0];
  const first = kids(root.id);
  const LEAF = 34, GAP = 26;
  const rootW = measure(root.label, 18) + 52, rootH = 50;
  const parts = [];
  let minX = -rootW / 2, maxX = rootW / 2, minY = -rootH / 2, maxY = rootH / 2;

  for (const side of [1, -1]) {
    const branches = first.filter(node => (node.topic?.side === 'left' ? -1 : 1) === side);
    const heights = branches.map(node => Math.max(44, kids(node.id).length * LEAF));
    const total = heights.reduce((a, b) => a + b, 0) + GAP * Math.max(0, branches.length - 1);
    let y = -total / 2;
    branches.forEach((branch, i) => {
      const tone = tones[branch.topic?.color] ?? tones.blue;
      const cy = y + heights[i] / 2;
      y += heights[i] + GAP;
      const bw = measure(branch.label, 15) + 30, bh = 36;
      const inner = side * (rootW / 2 + 66);
      const outer = inner + side * bw;
      const bx = side > 0 ? inner : outer;
      parts.push(`<path d="M ${n1(side * rootW / 2)} 0 C ${n1(side * (rootW / 2 + 40))} 0 ${n1(inner - side * 40)} ${n1(cy)} ${n1(inner)} ${n1(cy)}" fill="none" stroke="${tone}" stroke-width="2.6" stroke-linecap="round"/>`);
      parts.push(`<rect x="${n1(bx)}" y="${n1(cy - bh / 2)}" width="${n1(bw)}" height="${bh}" rx="10" fill="${tone}" fill-opacity="0.16" stroke="${tone}" stroke-width="1.4"/>`);
      parts.push(`<text x="${n1(bx + bw / 2)}" y="${n1(cy)}" font-size="15" text-anchor="middle" dominant-baseline="central" class="m-branch">${esc(branch.label)}</text>`);
      const leaves = kids(branch.id);
      const top = cy - (leaves.length * LEAF) / 2 + LEAF / 2;
      leaves.forEach((leaf, k) => {
        const ly = top + k * LEAF;
        const lw = measure(leaf.label, 14) + 12;
        const start = outer + side * 40;
        const end = start + side * lw;
        const line = ly + 10;
        parts.push(`<path d="M ${n1(outer)} ${n1(cy)} C ${n1(outer + side * 22)} ${n1(cy)} ${n1(start - side * 22)} ${n1(line)} ${n1(start)} ${n1(line)} L ${n1(end)} ${n1(line)}" fill="none" stroke="${tone}" stroke-width="1.6" stroke-opacity="0.85" stroke-linecap="round"/>`);
        parts.push(`<text x="${n1(start + side * 6)}" y="${n1(ly)}" font-size="14" text-anchor="${side > 0 ? 'start' : 'end'}" dominant-baseline="central" class="m-leaf">${esc(leaf.label)}</text>`);
        minX = Math.min(minX, start, end); maxX = Math.max(maxX, start, end);
        minY = Math.min(minY, ly - 14); maxY = Math.max(maxY, line + 4);
      });
      minX = Math.min(minX, bx); maxX = Math.max(maxX, bx + bw);
      minY = Math.min(minY, cy - bh / 2); maxY = Math.max(maxY, cy + bh / 2);
    });
  }
  parts.push(`<rect x="${n1(-rootW / 2)}" y="${-rootH / 2}" width="${n1(rootW)}" height="${rootH}" rx="${rootH / 2}" fill="${tones.yellow}"/>`);
  parts.push(`<text x="0" y="0" font-size="18" text-anchor="middle" dominant-baseline="central" class="m-root" fill="${inkDark}">${esc(root.label)}</text>`);
  const pad = 26;
  const view = `${n1(minX - pad)} ${n1(minY - pad)} ${n1(maxX - minX + pad * 2)} ${n1(maxY - minY + pad * 2)}`;
  return `<figure class="nb-block nb-mind"><svg viewBox="${view}" role="img" aria-label="mind map">${parts.join('')}</svg></figure>`;
}

// ---------- Data views ----------

const viewIcons = {
  grid: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 6.5h12M6.5 6.5V13" stroke="currentColor" stroke-width="1.3"/></svg>',
  kanban: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="3" width="3.5" height="9" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="6.5" y="3" width="3.5" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="11" y="3" width="3" height="10" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  gallery: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="2.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="2.5" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="2" y="9" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="9" width="5" height="5" rx="1" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>',
  calendar: '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" stroke-width="1.3"/></svg>',
};

function cell(field, value) {
  if (field.type === 'select') {
    const option = field.options.find(o => o.id === value);
    return option ? `<span class="dv-pill" style="--tone:${tones[option.color]}">${esc(option.name)}</span>` : '';
  }
  if (field.type === 'rating') {
    return value ? `<span class="dv-stars" aria-label="${value}/5">${'★'.repeat(value)}<i>${'★'.repeat(5 - value)}</i></span>` : '<span class="dv-empty">—</span>';
  }
  if (field.type === 'date') return value ? `<span class="dv-date">${esc(value)}</span>` : '<span class="dv-empty">—</span>';
  return esc(value);
}

function grid(block) {
  return `<div class="dv-scroll"><table class="dv-grid"><thead><tr><th class="dv-index">#</th>${block.fields.map(f => `<th>${esc(f.name)}</th>`).join('')}</tr></thead>` +
    `<tbody>${block.records.map((r, i) => `<tr><td class="dv-index">${i + 1}</td>${block.fields.map((f, k) => `<td${k === 0 ? ' class="dv-primary"' : ''}>${cell(f, r.values[f.id])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function kanban(block, view) {
  const group = block.fields.find(f => f.id === view.group);
  const [primary, ...rest] = block.fields.filter(f => f !== group);
  return `<div class="dv-scroll"><div class="dv-kanban">${group.options.map(option => {
    const cards = block.records.filter(r => r.values[group.id] === option.id);
    return `<section class="dv-col"><header><span class="dv-pill" style="--tone:${tones[option.color]}">${esc(option.name)}</span><small>${cards.length}</small></header>` +
      cards.map(r => `<article class="dv-card"><b>${esc(r.values[primary.id])}</b><span class="dv-meta">${rest.map(f => {
        const v = r.values[f.id];
        return v && f.type !== 'date' ? `<span>${cell(f, v)}</span>` : '';
      }).join('')}</span></article>`).join('') + '</section>';
  }).join('')}</div></div>`;
}

function gallery(block) {
  const [primary, second] = block.fields;
  const rating = block.fields.find(f => f.type === 'rating');
  return `<div class="dv-gallery">${block.records.map(r => `<article class="dv-tile">
    <div class="dv-cover" style="--tone:${tones[r.cover] ?? tones.blue}"><span>${esc(r.values[primary.id])}</span></div>
    <b>${esc(r.values[primary.id])}</b><small>${esc(r.values[second.id])}</small>${rating ? cell(rating, r.values[rating.id]) : ''}
  </article>`).join('')}</div>`;
}

function calendar(block, view, lang) {
  const field = block.fields.find(f => f.id === view.date);
  const primary = block.fields[0];
  const [year, month] = view.month.split('-').map(Number);
  const first = new Date(year, month - 1, 1);
  const days = new Date(year, month, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  // Monday-first weekday names and the month title in the page's language.
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'short' });
  const names = Array.from({ length: 7 }, (_, i) => weekday.format(new Date(2026, 10, 2 + i)));
  const title = new Intl.DateTimeFormat(lang, { year: 'numeric', month: 'long' }).format(first);
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="dv-day is-out"></div>');
  for (let d = 1; d <= days; d++) {
    const date = `${view.month}-${String(d).padStart(2, '0')}`;
    const items = block.records.filter(r => r.values[field.id] === date);
    cells.push(`<div class="dv-day"><span>${d}</span>${items.map(r => `<em style="--tone:${tones[r.cover] ?? tones.green}">${esc(r.values[primary.id])}</em>`).join('')}</div>`);
  }
  while (cells.length % 7) cells.push('<div class="dv-day is-out"></div>');
  return `<div class="dv-calendar"><p class="dv-month">${esc(title)}</p><div class="dv-week">${names.map(n => `<span>${n}</span>`).join('')}</div><div class="dv-days">${cells.join('')}</div></div>`;
}

export function renderData(block, lang) {
  const tabs = block.views.map(view => `<button type="button" class="dv-tab${view.id === block.active ? ' is-on' : ''}" data-view="${view.id}" aria-pressed="${view.id === block.active}">${viewIcons[view.type]}<span>${esc(view.name)}</span></button>`).join('');
  const panes = block.views.map(view => {
    const body = view.type === 'kanban' ? kanban(block, view) : view.type === 'gallery' ? gallery(block) : view.type === 'calendar' ? calendar(block, view, lang) : grid(block);
    return `<div class="dv-pane" data-pane="${view.id}"${view.id === block.active ? '' : ' hidden'}>${body}</div>`;
  }).join('');
  return `<figure class="nb-block nb-data"><div class="dv-tabs" role="group">${tabs}</div>${panes}</figure>`;
}

export function renderBlock(block, lang) {
  if (block.kind === 'data') return renderData(block, lang);
  if (block.kind === 'mind') return renderMind(block);
  return renderGraph(block);
}
