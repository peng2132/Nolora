/*
 * The sample vault shown in the page's Nolora window. Each folder holds one kind of note, so a
 * visitor can click through and see how Nolora renders it. Blocks are serialised the way the app
 * writes them: a ```nolora-block fence holding the block's JSON.
 *
 * All words come from the locale's `notebook` section; this file only lays out the structure.
 */

const fence = '```';
const block = value => `${fence}nolora-block\n${JSON.stringify(value, null, 2)}\n${fence}`;
const front = tags => `---\ntags: [${tags.join(', ')}]\n---\n\n`;

/** A hand-drawn loop, as the pen tool would record it. */
function inkLoop(width, height) {
  const cx = width / 2, cy = height / 2, rx = width / 2 - 6, ry = height / 2 - 6;
  const points = [];
  for (let i = 0; i <= 70; i++) {
    const t = -0.5 + (i / 70) * (Math.PI * 2 + 0.9);
    const wobble = 1 + 0.035 * Math.sin(t * 3 + 0.6) + 0.025 * Math.sin(t * 7 + 1.3) + (i / 70) * 0.05;
    points.push(`${(cx + Math.cos(t) * rx * wobble).toFixed(1)} ${(cy + Math.sin(t) * ry * wobble).toFixed(1)}`);
  }
  return `M ${points.join(' L ')}`;
}

function build(c) {
  const F = c.folders, N = c.names, T = c.tags;

  // ----- Canvas -----
  const peak = { x: 470, y: 300, w: 196, h: 64 };
  const board = {
    version: 1, kind: 'board',
    nodes: [
      { id: 'window', label: c.board.window, shape: 'text', x: 470, y: 392, size: { width: 240, height: 30 } },
      { id: 'camp', label: c.board.camp, shape: 'terminal', x: 30, y: 136, size: { width: 146, height: 54 }, style: { stroke: 'green' } },
      { id: 'drive', label: c.board.drive, shape: 'process', x: 236, y: 136, size: { width: 160, height: 54 }, style: { stroke: 'blue' } },
      { id: 'sky', label: c.board.sky, shape: 'decision', x: 466, y: 122, size: { width: 170, height: 82 }, style: { stroke: 'yellow' } },
      { id: 'peak', label: c.board.peak, shape: 'oval', x: peak.x, y: peak.y, size: { width: peak.w, height: peak.h }, style: { stroke: 'purple' } },
      { id: 'kit', label: c.board.kit, shape: 'note', x: 40, y: 262, size: { width: 150, height: 112 }, rotation: -3, style: { fill: 'yellow' } },
      { id: 'moon', label: c.board.moon, shape: 'note', x: 246, y: 276, size: { width: 160, height: 86 }, rotation: 2.5, style: { fill: 'pink' } },
      { id: 'loop', label: '', shape: 'ink', x: peak.x - 18, y: peak.y - 16, size: { width: peak.w + 36, height: peak.h + 32 }, ink: { width: peak.w + 36, height: peak.h + 32, path: inkLoop(peak.w + 36, peak.h + 32) } },
    ],
    edges: [
      { source: 'camp', target: 'drive', sourcePort: 'right', targetPort: 'left', route: 'straight', arrows: 'end' },
      { source: 'drive', target: 'sky', sourcePort: 'right', targetPort: 'left', route: 'straight', arrows: 'end' },
      { source: 'sky', target: 'peak', sourcePort: 'bottom', targetPort: 'top', route: 'elbow', arrows: 'end', label: c.board.yes },
      { source: 'sky', target: 'camp', sourcePort: 'top', targetPort: 'top', route: 'curve', arrows: 'end', label: c.board.no, style: { dashed: true } },
    ],
  };

  // ----- Mind map -----
  const branches = [
    ['collect', 'right', 'teal'], ['organize', 'right', 'blue'], ['link', 'left', 'yellow'], ['review', 'left', 'pink'],
  ].map(([id, side, color]) => ({ id, side, color, label: c.mind[id], items: c.mind[`${id}Items`] }));
  const mind = {
    version: 1, kind: 'mind',
    nodes: [
      { id: 'start', label: c.mind.root, shape: 'process', x: 0, y: 0, topic: { layout: 'both' } },
      ...branches.flatMap(({ id, label, side, color, items }) => [
        { id, label, shape: 'process', x: 0, y: 0, topic: { side, color } },
        ...items.map((item, i) => ({ id: `${id}-${i}`, label: item, shape: 'process', x: 0, y: 0, topic: {} })),
      ]),
    ],
    edges: branches.flatMap(({ id, items }) => [
      { source: 'start', target: id, branch: true },
      ...items.map((_, i) => ({ source: id, target: `${id}-${i}`, branch: true })),
    ]),
  };

  // ----- Flowchart -----
  const flow = {
    version: 1, kind: 'flow',
    nodes: [
      { id: 'start', label: c.flow.start, shape: 'terminal', x: 170, y: 0, size: { width: 160, height: 50 } },
      { id: 'open', label: c.flow.open, shape: 'process', x: 150, y: 96, size: { width: 200, height: 54 } },
      { id: 'check', label: c.flow.check, shape: 'decision', x: 150, y: 196, size: { width: 200, height: 92 } },
      { id: 'link', label: c.flow.link, shape: 'process', x: 420, y: 215, size: { width: 210, height: 54 } },
      { id: 'write', label: c.flow.write, shape: 'process', x: 150, y: 336, size: { width: 200, height: 54 } },
      { id: 'end', label: c.flow.end, shape: 'terminal', x: 170, y: 436, size: { width: 160, height: 50 } },
    ],
    edges: [
      { source: 'start', target: 'open', sourcePort: 'bottom', targetPort: 'top', route: 'elbow', arrows: 'end' },
      { source: 'open', target: 'check', sourcePort: 'bottom', targetPort: 'top', route: 'elbow', arrows: 'end' },
      { source: 'check', target: 'link', sourcePort: 'right', targetPort: 'left', route: 'elbow', arrows: 'end', label: c.flow.yes },
      { source: 'check', target: 'write', sourcePort: 'bottom', targetPort: 'top', route: 'elbow', arrows: 'end', label: c.flow.no },
      { source: 'link', target: 'write', sourcePort: 'bottom', targetPort: 'right', route: 'elbow', arrows: 'end' },
      { source: 'write', target: 'end', sourcePort: 'bottom', targetPort: 'top', route: 'elbow', arrows: 'end' },
    ],
  };

  // ----- Data: reading list with four views of the same records -----
  const B = c.books;
  const bookFacts = [
    ['done', 5, '2026-11-03', 'blue'], ['done', 4, '2026-11-09', 'yellow'], ['done', 4, '2026-11-17', 'purple'],
    ['done', 5, '2026-11-24', 'green'], ['reading', 0, '', 'pink'], ['want', 0, '', 'teal'],
  ];
  const reading = {
    version: 2, kind: 'data',
    fields: [
      { id: 'title', name: B.fields.title, type: 'text' },
      { id: 'author', name: B.fields.author, type: 'text' },
      { id: 'status', name: B.fields.status, type: 'select', options: [
        { id: 'want', name: B.status.want, color: 'gray' },
        { id: 'reading', name: B.status.reading, color: 'blue' },
        { id: 'done', name: B.status.done, color: 'green' },
      ] },
      { id: 'rating', name: B.fields.rating, type: 'rating' },
      { id: 'finished', name: B.fields.finished, type: 'date' },
    ],
    records: B.items.map(([title, author], i) => {
      const [status, rating, finished, cover] = bookFacts[i];
      return { id: `b${i + 1}`, cover, values: { title, author, status, rating, finished } };
    }),
    views: [
      { id: 'v-grid', type: 'grid', name: B.views.grid },
      { id: 'v-kanban', type: 'kanban', name: B.views.kanban, group: 'status' },
      { id: 'v-gallery', type: 'gallery', name: B.views.gallery },
      { id: 'v-calendar', type: 'calendar', name: B.views.calendar, date: 'finished', month: '2026-11' },
    ],
    active: 'v-grid',
  };

  const R = c.release;
  const stages = ['doing', 'todo', 'doing', 'shipped', 'shipped', 'todo'];
  const release = {
    version: 2, kind: 'data',
    fields: [
      { id: 'title', name: R.fields.title, type: 'text' },
      { id: 'stage', name: R.fields.stage, type: 'select', options: [
        { id: 'todo', name: R.stages.todo, color: 'gray' },
        { id: 'doing', name: R.stages.doing, color: 'yellow' },
        { id: 'shipped', name: R.stages.shipped, color: 'green' },
      ] },
      { id: 'area', name: R.fields.area, type: 'text' },
    ],
    records: R.items.map(([title, area], i) => ({ id: `t${i + 1}`, values: { title, stage: stages[i], area } })),
    views: [
      { id: 'v-board', type: 'kanban', name: R.views.kanban, group: 'stage' },
      { id: 'v-table', type: 'grid', name: R.views.grid },
    ],
    active: 'v-board',
  };

  // ----- Notes -----
  const notes = {};
  const kinds = {};
  const add = (folder, name, kind, body) => {
    const path = folder ? `${folder}/${name}.md` : `${name}.md`;
    notes[path] = body;
    kinds[path] = kind;
    return path;
  };
  const b = c.bodies;
  const welcome = add('', N.welcome, 'text', front([T.index]) + b.welcome(N));
  add(F.writing, N.trip, 'text', front([T.travel, T.stars]) + b.trip(N));
  add(F.writing, N.quotes, 'text', front([T.reading]) + b.quotes(N));
  const lensing = add(F.math, N.lensing, 'math', front([T.astronomy]) + b.lensing(N));
  add(F.math, N.orbits, 'math', front([T.astronomy]) + b.orbits(N));
  const route = add(F.board, N.route, 'board', front([T.stars]) + b.route(N, block(board)));
  const method = add(F.mind, N.method, 'mind', front([T.method]) + b.method(N, block(mind)));
  add(F.flow, N.review, 'flow', front([T.review]) + b.review(N, block(flow)));
  const books = add(F.data, N.books, 'data', front([T.reading]) + b.books(N, block(reading)));
  add(F.data, N.release, 'data', front([T.project]) + b.release(N, block(release)));
  add(F.code, N.snippets, 'code', front([T.dev]) + b.snippets(N));
  add(F.daily, N.today, 'daily', front([T.daily]) + b.today(N));

  return {
    notes,
    kinds,
    folders: [F.writing, F.math, F.board, F.mind, F.flow, F.data, F.code, F.daily],
    open: [route, method, lensing, books],
    welcome,
  };
}

const cache = new Map();
export function showcase(lang, content) {
  if (!cache.has(lang)) cache.set(lang, build(content));
  return cache.get(lang);
}

export const noteName = path => path.split('/').pop().replace(/\.md$/, '');
export const noteFolder = path => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
