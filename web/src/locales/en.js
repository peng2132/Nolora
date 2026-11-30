/*
 * English. This file is the template for every other locale: the same keys, the same shapes,
 * the same HTML inside strings. Notes reference each other by title, so [[links]] in `bodies`
 * use the names from `notebook.names`.
 */
const fence = '```';

export default {
  // Page copy, keyed by the data-i18n attributes in index.html.
  page: {
    'meta.title': 'Nolora · Every note is a star',
    'meta.description': 'Nolora is an offline Markdown notes app for the desktop. Link ideas into constellations and keep every note as a plain .md file on your own disk.',
    'a11y.skip': 'Skip to content',
    'nav.stars': 'Star map',
    'nav.write': 'Writing',
    'nav.search': 'Search',
    'nav.local': 'Local',
    'nav.download': 'Download',

    'hero.kicker': 'Offline Markdown notes · macOS · Windows · Linux',
    'hero.title': 'Every note<br>is a <em>star</em>.',
    'hero.lede': 'Link ideas into constellations. Every note is a plain <code>.md</code> file on your disk. Works offline, no account.',
    'hero.cta': 'Download free',
    'hero.try': 'See a sample vault ↓',
    'hero.scroll': 'Scroll down',

    'stars.kicker': 'Star map',
    'stars.title': 'Write a link, light a constellation.',
    'stars.body': 'Type <kbd>[[</kbd> to link a note; backlinks keep themselves. The note with the most links glows gold.',

    'write.kicker': 'Writing',
    'write.title': 'Write Markdown, read finished type.',
    'write.body': 'Open a note on the left to see how canvases, mind maps and math are set. <kbd>⌘E</kbd> shows the source.',
    'write.window': 'Nolora sample vault',

    'search.kicker': 'Search',
    'search.title': '<span class="line">Press <kbd class="kbd-display">⌘K</kbd>.</span><span class="line">Everything falls toward you.</span>',
    'search.body': 'Titles, tags and text at once, all on your own machine.',
    'search.label': 'Search demo',
    'search.placeholder': 'Search notes…',
    'search.scope': 'Search scope',
    'search.all': 'All',
    'search.titleScope': 'Titles',
    'search.tagScope': 'Tags',
    'search.bodyScope': 'Text',

    'local.kicker': 'Local',
    'local.title': 'Your notes live on your own disk.',
    'local.body': 'Plain <code>.md</code> files any editor can open. No account, no analytics.',
    'local.finderLabel': 'The vault on disk',
    'local.vault': 'Notes',
    'local.colName': 'Name',
    'local.colDate': 'Modified',
    'local.colSize': 'Size',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Daily</span><span class="fi-date">Today 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">Today 21:40</span><span class="fi-size">1.2 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Travel</span><span class="fi-date">Yesterday 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">Stargazing trip.md</span><span class="fi-date">Yesterday 18:12</span><span class="fi-size">2.4 KB</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Dark-sky sites.md</span><span class="fi-date">27 Nov 2026</span><span class="fi-size">0.9 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">Reading</span><span class="fi-date">25 Nov 2026</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">Gravitational lensing.md</span><span class="fi-date">25 Nov 2026</span><span class="fi-size">3.1 KB</span></li>',
    'local.summary': '4 notes, 7.6 KB in total · all plain text',
    'local.l1t': 'Version history',
    'local.l1': 'Compare line by line, restore in one click.',
    'local.l2t': 'Scheduled backups',
    'local.l2': 'A ZIP every day or every week.',
    'local.l3t': 'Conflict guard',
    'local.l3': 'If a file changes elsewhere, you choose which to keep.',

    'catalog.kicker': 'Catalog',
    'catalog.title': 'And the rest.',
    'cat.1t': 'Tabs',
    'cat.1': 'Pin, reorder, reopen',
    'cat.2t': 'Daily notes',
    'cat.2': 'Today in one keystroke',
    'cat.3t': 'Data views',
    'cat.3': 'Table, kanban, calendar, gallery',
    'cat.4t': 'Canvas and mind maps',
    'cat.4': 'Pen, shapes, connectors',
    'cat.5t': 'Paste and convert',
    'cat.5': 'Web and Word to Markdown',
    'cat.6t': 'Attachments',
    'cat.6': 'Drop in, or send to an image host',
    'cat.7t': 'Outline and backlinks',
    'cat.7': 'All in the side panel',
    'cat.8t': 'Seven languages',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': 'Start with your <em>first star</em>.',
    'dl.body': 'Download free, open a folder, write your first note.',
    'dl.fine': 'v0.1.1 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': 'No personal data collected. Your notes stay in the folder you choose.',
  },

  // Strings the page scripts build at runtime.
  ui: {
    languageMenu: 'Language',
    cardLinked: n => `Linked with <b>${n}</b> notes`,
    searchEmpty: 'No notes match. Try another word or a different scope.',
    searchDemo: 'star',
  },

  // The constellation and the ⌘K demo. Same order in every locale; index 0 is the golden hub.
  notes: [
    { title: 'Home', path: 'Home.md', tags: ['index'], text: 'The way in: what I am thinking about, active projects, templates I reach for.' },
    { title: '2026-11-29', path: 'Daily/2026-11-29.md', tags: ['daily'], text: 'Sorted out the stargazing trip and linked three old notes along the way.' },
    { title: 'Stargazing trip', path: 'Travel/Stargazing trip.md', tags: ['travel', 'stars'], text: 'Finish the gravitational lensing chapter before we leave, then check the route with Mei.' },
    { title: 'Reading log', path: 'Reading/Reading log.md', tags: ['reading'], text: 'Three books finished this month and the one line from each worth keeping.' },
    { title: 'Gravitational lensing', path: 'Reading/Gravitational lensing.md', tags: ['astronomy', 'reading'], text: 'Massive bodies bend passing light, so distant galaxies get magnified and stretched into arcs.' },
    { title: 'Client A', path: 'Projects/Client A.md', tags: ['projects/client-a'], text: 'Phase two: PDF export, bulk tagging, offline first.' },
    { title: 'Weekly review', path: 'Reviews/Weekly review.md', tags: ['review'], text: 'Nine notes written this week, fourteen new links, two stale tags removed.' },
    { title: 'Idea inbox', path: 'Idea inbox.md', tags: ['ideas'], text: 'Search as a gravity well: the more you type, the closer the results fall.' },
    { title: 'Meeting 11-27', path: 'Projects/Meeting 11-27.md', tags: ['projects/client-a', 'meetings'], text: 'Delivery confirmed for 18 December; design review next week.' },
    { title: 'Roadmap', path: 'Projects/Roadmap.md', tags: ['plans'], text: 'Q1: the new local graph view first, mobile after that.' },
    { title: 'Highlights', path: 'Reading/Highlights.md', tags: ['reading'], text: 'Good lines land here first and get linked to their notes later.' },
    { title: 'Writing plan', path: 'Writing plan.md', tags: ['writing'], text: 'At least one long piece a week, topics picked from the highlights.' },
    { title: 'Learning Rust', path: 'Learning/Learning Rust.md', tags: ['learning'], text: 'Ownership, borrowing and lifetimes: one week through the official book.' },
    { title: 'Kyoto itinerary', path: 'Travel/Kyoto itinerary.md', tags: ['travel'], text: "Day three: the Philosopher's Path, then somewhere dark for the stars." },
    { title: 'Camera kit', path: 'Photo/Camera kit.md', tags: ['photo'], text: '14mm f/1.8, a star tracker, two spare batteries and a red headlamp.' },
    { title: 'Daily template', path: 'Templates/Daily.md', tags: ['templates'], text: '{{date}} {{weekday}}: the three things that matter today.' },
    { title: 'Yearly goals', path: 'Yearly goals.md', tags: ['plans', 'photo'], text: 'Read 24 books and shoot one complete Milky Way arch.' },
    { title: 'Dark-sky sites', path: 'Travel/Dark-sky sites.md', tags: ['travel', 'stars'], text: 'Bortle class one and two reserves, good for shooting the Milky Way.' },
  ],

  // The sample vault in the page's Nolora window.
  notebook: {
    ui: {
      library: 'Sample vault', words: n => `${n} words`, source: 'Source', preview: 'Preview',
      readOnly: 'Read-only sample', closeTab: name => `Close ${name}`, close: 'Close current tab', minimize: 'Minimize',
      zoom: 'Zoom window', unzoom: 'Restore window', sidebar: 'Show or hide sidebar', empty: 'No note open',
      emptyHint: 'Pick one from the sidebar.', clearFilter: 'Clear tag filter', hint: 'Pick a note on the left to see how it renders',
      hintNarrow: 'Tap the sidebar button to see every note', restore: 'Click to restore the window', root: 'Vault',
      kinds: { text: 'Text', math: 'Math', board: 'Canvas', mind: 'Mind map', flow: 'Flowchart', data: 'Data view', code: 'Code', daily: 'Daily' },
    },
    folders: { writing: 'Writing', math: 'Math', board: 'Canvas', mind: 'Mind maps', flow: 'Flowcharts', data: 'Data views', code: 'Code', daily: 'Daily' },
    names: {
      welcome: 'Welcome', trip: 'Stargazing trip', quotes: 'Reading notes', lensing: 'Gravitational lensing', orbits: 'Orbit cheat sheet',
      route: 'Stargazing night', method: 'How I take notes', review: 'Weekly review', books: 'Reading list', release: 'Release board',
      snippets: 'Code snippets', today: '2026-11-29',
    },
    tags: {
      index: 'index', travel: 'travel', stars: 'stars', reading: 'reading', astronomy: 'astronomy',
      method: 'method', review: 'review', project: 'project', dev: 'dev', daily: 'daily',
    },
    board: {
      window: 'Best window 21:30 – 22:40', camp: 'Camp 19:00', drive: 'Drive up, 40 min', sky: 'Cloud < 30%?',
      peak: 'Summit 21:30 · Milky Way', kit: 'Red headlamp\nSpare batteries ×2\nThermos', moon: 'Moonrise at 22:40,\na one-hour window',
      yes: 'yes', no: 'no, another night',
    },
    mind: {
      root: 'Second brain',
      collect: 'Capture', collectItems: ['Quick notes', 'Web clips', 'Daily template'],
      organize: 'Organize', organizeItems: ['Folders', 'Nested tags', 'Favorites'],
      link: 'Link', linkItems: ['Wikilinks [[ ]]', 'Backlinks', 'Star map'],
      review: 'Review', reviewItems: ['Weekly review', 'Version history'],
    },
    flow: {
      start: 'Sunday evening', open: "Open this week's dailies", check: 'Unlinked mentions?', link: 'Link them from Backlinks',
      write: 'Write three lines', end: 'Done', yes: 'yes', no: 'no',
    },
    books: {
      fields: { title: 'Title', author: 'Author', status: 'Status', rating: 'Rating', finished: 'Finished' },
      status: { want: 'To read', reading: 'Reading', done: 'Finished' },
      views: { grid: 'Table', kanban: 'Kanban', gallery: 'Gallery', calendar: 'Calendar' },
      items: [
        ['Pale Blue Dot', 'Carl Sagan'],
        ['A Brief History of Time', 'Stephen Hawking'],
        ['Astrophysics for People in a Hurry', 'Neil deGrasse Tyson'],
        ['A Short History of Nearly Everything', 'Bill Bryson'],
        ['Cosmos', 'Carl Sagan'],
        ['The Three-Body Problem', 'Liu Cixin'],
      ],
    },
    release: {
      fields: { title: 'Item', stage: 'Stage', area: 'Area' },
      stages: { todo: 'To do', doing: 'In progress', shipped: 'Shipped' },
      views: { kanban: 'Kanban', grid: 'Table' },
      items: [
        ['Local view for the star map', 'Graph'],
        ['PDF export headers', 'Export'],
        ['Canvas alignment guides', 'Canvas'],
        ['Seven interface languages', 'i18n'],
        ['Scheduled backups', 'Storage'],
        ['Reading on mobile', 'Platform'],
      ],
    },
    // Note bodies in Markdown. `blk` is the serialised block for notes that hold one.
    bodies: {
      welcome: N => `# Welcome to the sample vault

Each folder on the left holds one kind of note. Open one to see how Nolora sets it. **Source** in the bottom right shows what it looks like on disk: a plain \`.md\` file.

- [[${N.route}]] Canvas: sticky notes, shapes, connectors and ink
- [[${N.method}]] Mind map, spread both ways
- [[${N.lensing}]] Inline and block LaTeX
- [[${N.review}]] Flowchart
- [[${N.books}]] One table, four views
- [[${N.snippets}]] Code highlighting
`,
      trip: N => `# Stargazing trip

Read [[${N.lensing}]] first, then go over the [[${N.route}|route]] with **Mei**.

- [x] Book the dark-sky campsite
- [ ] Pack the tripod and spare batteries
- [ ] Download an offline star map

> The Milky Way peaks after ten, and the moon doesn't rise until 22:40.

| Time | Plan |
| --- | --- |
| 19:00 | Reach camp, pitch the tent |
| 21:30 | Summit, start shooting |
| 23:30 | Head down |
`,
      quotes: N => `# Reading notes

> From this distant vantage point, the Earth might not seem of any particular interest.
>
> That's here. That's home. That's us.

Copied while reading *Pale Blue Dot*. The thought goes on the "Review" branch of [[${N.method}]].

---

1. Writing it down is how you finish a thought
2. Links are closer to memory than folders
3. Every reread is a different book
`,
      lensing: () => `# Gravitational lensing

Massive bodies bend passing light. When source, lens and observer line up, the image stretches into a ring whose angular radius is the Einstein angle:

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

Off the line, the lens equation gives where the images appear:

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

Math works inline too: light grazing the Sun bends by about $\\alpha \\approx 1.75''$, and $E = mc^2$.
`,
      orbits: () => `# Orbit cheat sheet

| Quantity | Formula |
| --- | --- |
| Schwarzschild radius | $r_s = \\dfrac{2GM}{c^2}$ |
| Escape velocity | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| Kepler's third law | $T^2 \\propto a^3$ |

The period of an orbit with semi-major axis $a$ around a mass $M$:

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# Stargazing night

The whole evening on one canvas: sticky notes, shapes, connectors and ink, all inside a single note.

${blk}
`,
      method: (N, blk) => `# How I take notes

${blk}

Every branch can fold, change colour, or switch to one-sided, top-down or fishbone layouts.
`,
      review: (N, blk) => `# Weekly review

Ten minutes every Sunday evening to tie the week's notes together.

${blk}
`,
      books: (N, blk) => `# Reading list

One set of records, shown as a table, a kanban, a gallery and a calendar.

${blk}
`,
      release: (N, blk) => `# Release board

${blk}
`,
      snippets: () => `# Code snippets

Count the wikilinks in a note:

${fence}rust
/// Counts the [[wikilinks]] in a note
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

Find every backlink to a note:

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# Saturday, 29 November

## Three things that matter today

- [x] Tidy up the [[${N.trip}]]
- [x] Add the formulas to [[${N.lensing}]]
- [ ] Run the [[${N.review}]]

## Scratchpad

The clouds cleared earlier than forecast. Tomorrow night should show the Milky Way.
`,
    },
  },
};
