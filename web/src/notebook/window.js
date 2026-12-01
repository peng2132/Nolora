import { renderNote, renderSource, countWords } from './render.js';
import { showcase, noteFolder, noteName } from './showcase.js';

/*
 * A Nolora window in the page, in reading mode: a sample vault where each folder holds one kind of
 * note. Visitors click through notes, tabs, tags and links to see how Nolora renders them; ⌘E or
 * the Source button shows the plain Markdown file behind each one.
 */

const icons = {
  sidebar: '<svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M7.75 4v12" stroke="currentColor" stroke-width="1.4"/></svg>',
  x: '<svg viewBox="0 0 20 20" width="12" height="12" aria-hidden="true"><path d="m5.5 5.5 9 9m0-9-9 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  chevron: '<svg class="nb-chevron" viewBox="0 0 20 20" width="12" height="12" aria-hidden="true"><path d="m7.5 5 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  folder: '<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M2.75 6.25a1.5 1.5 0 0 1 1.5-1.5h3.4l1.6 1.75h6.5a1.5 1.5 0 0 1 1.5 1.5v6.75a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/></svg>',
  code: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M5.5 15.5h9a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5h-9A1.5 1.5 0 0 0 4 6v8a1.5 1.5 0 0 0 1.5 1.5z" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8.5 8 6.5 10l2 2m3-4 2 2-2 2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
// One glyph per kind of note, so the tree doubles as a legend.
const kindIcons = {
  text: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M5.25 2.75h6.5l3.5 3.5v10a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-12.5a1 1 0 0 1 1-1zM11.5 3v3.5H15M7 10h6M7 13h4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>',
  daily: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><rect x="3" y="4" width="14" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 8h14M7 2.5v3M13 2.5v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  math: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M14.5 4.5h-9l5 5.5-5 5.5h9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  board: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="5.5" y="6.5" width="4" height="4" rx=".6" fill="currentColor" opacity=".55"/><path d="M11 13.5c1.2-2.4 2.4-2.6 3.5-1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  mind: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><circle cx="10" cy="10" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M12.2 10c1.5 0 1.5-4 3.3-4M12.2 10c1.5 0 1.5 4 3.3 4M7.8 10c-1.5 0-1.5-4-3.3-4M7.8 10c-1.5 0-1.5 4-3.3 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  flow: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><rect x="6.5" y="2.5" width="7" height="4" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M10 6.5v2.5M10 9 13 11.5 10 14 7 11.5zM10 14v1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  data: '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><rect x="3" y="4" width="14" height="12" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M3 8h14M3 12h14M8 8v8" stroke="currentColor" stroke-width="1.3"/></svg>',
  code: icons.code,
};

const escape = text => String(text).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const tagsOf = source => {
  const line = source.match(/^tags:\s*\[(.*)\]\s*$/m);
  return line ? line[1].split(',').map(tag => tag.trim()).filter(Boolean) : [];
};

export function mountNotebook({ root, lang, content }) {
  const t = content.ui;
  const vault = showcase(lang, content);
  const narrow = matchMedia('(max-width: 760px)');
  const paths = Object.keys(vault.notes);

  let tabs = [...vault.open];
  let active = tabs[0];
  let tagFilter = null;
  let source = false;
  const collapsed = new Set();
  const lifetime = new AbortController();
  const listeners = { signal: lifetime.signal };

  root.classList.remove('is-minimized', 'is-zoomed', 'is-side-hidden', 'is-side-open');
  root.innerHTML = `
    <div class="win-bar">
      <div class="lights">
        <button type="button" class="light light-close" data-act="close" aria-label="${t.close}"></button>
        <button type="button" class="light light-min" data-act="minimize" aria-label="${t.minimize}"></button>
        <button type="button" class="light light-zoom" data-act="zoom" aria-label="${t.zoom}"></button>
      </div>
      <button type="button" class="win-icon" data-act="sidebar" aria-label="${t.sidebar}">${icons.sidebar}</button>
      <div class="win-tabs" role="tablist"></div>
    </div>
    <div class="win-fold"><div class="win-inner">
      <div class="win-body">
        <aside class="win-side"></aside>
        <div class="win-doc">
          <div class="nb-crumb"></div>
          <div class="nb-scroll"><article class="nb-prose"></article><pre class="nb-source" hidden></pre></div>
          <div class="nb-empty" hidden><p class="nb-empty-title">${t.empty}</p><p>${t.emptyHint}</p></div>
          <p class="nb-hint">${narrow.matches ? t.hintNarrow : t.hint}</p>
        </div>
      </div>
      <footer class="win-status">
        <span class="save-state"><i aria-hidden="true"></i><span>${t.readOnly}</span></span>
        <span class="status-tools">
          <span class="doc-kind"></span>
          <span class="doc-count"></span>
          <button type="button" class="status-btn" data-act="source" aria-pressed="false">${icons.code}<span class="source-label">${t.source}</span><kbd>⌘E</kbd></button>
        </span>
      </footer>
    </div></div>`;

  const $ = selector => root.querySelector(selector);
  const tabsEl = $('.win-tabs'), sideEl = $('.win-side'), crumbEl = $('.nb-crumb');
  const scrollEl = $('.nb-scroll'), proseEl = $('.nb-prose'), sourceEl = $('.nb-source');
  const emptyEl = $('.nb-empty'), hintEl = $('.nb-hint');
  const kindEl = $('.doc-kind'), countEl = $('.doc-count'), sourceBtn = $('[data-act="source"]');

  function renderTabs() {
    tabsEl.innerHTML = tabs.map(path => {
      const on = path === active;
      return `<div class="win-tab${on ? ' is-active' : ''}" role="presentation">
        <button type="button" role="tab" aria-selected="${on}" data-tab="${escape(path)}" title="${escape(path)}">${kindIcons[vault.kinds[path]] ?? kindIcons.text}<span>${escape(noteName(path))}</span></button>
        <button type="button" class="tab-close" data-close="${escape(path)}" aria-label="${escape(t.closeTab(noteName(path)))}">${icons.x}</button>
      </div>`;
    }).join('');
    // Bring the active tab into view by scrolling the strip only; scrollIntoView would move the page.
    const current = tabsEl.querySelector('.is-active');
    if (current) {
      const strip = tabsEl.getBoundingClientRect(), tab = current.getBoundingClientRect();
      if (tab.left < strip.left) tabsEl.scrollLeft -= strip.left - tab.left + 8;
      else if (tab.right > strip.right) tabsEl.scrollLeft += tab.right - strip.right + 8;
    }
  }

  const noteRow = path => `<li><button type="button" class="nb-row nb-note${path === active ? ' is-active' : ''}" data-open="${escape(path)}" title="${escape(t.kinds[vault.kinds[path]] ?? '')}">${kindIcons[vault.kinds[path]] ?? kindIcons.text}<span>${escape(noteName(path))}</span></button></li>`;

  function renderSide() {
    const visible = paths.filter(path => !tagFilter || tagsOf(vault.notes[path]).includes(tagFilter));
    sideEl.innerHTML = `
      <p class="side-label">${t.library}</p>
      ${tagFilter ? `<button type="button" class="nb-filter" data-act="clear-filter" aria-label="${t.clearFilter}">#${escape(tagFilter)}${icons.x}</button>` : ''}
      <ul class="nb-tree">
        ${visible.filter(path => !noteFolder(path)).map(noteRow).join('')}
        ${vault.folders.map(folder => {
          const notes = visible.filter(path => noteFolder(path) === folder);
          if (!notes.length) return '';
          const open = tagFilter || !collapsed.has(folder);
          return `<li class="nb-folder-item${open ? ' is-open' : ''}">
            <button type="button" class="nb-row nb-folder" data-folder="${escape(folder)}" aria-expanded="${!!open}">${icons.chevron}${icons.folder}<span>${escape(folder)}</span><small>${notes.length}</small></button>
            <ul class="nb-sub">${notes.map(noteRow).join('')}</ul>
          </li>`;
        }).join('')}
      </ul>`;
  }

  function renderDoc() {
    const has = !!active;
    scrollEl.hidden = !has;
    crumbEl.hidden = !has;
    emptyEl.hidden = has;
    if (!has) { kindEl.textContent = ''; countEl.textContent = ''; return; }
    const text = vault.notes[active];
    const folder = noteFolder(active);
    crumbEl.innerHTML = `<span>${escape(folder || t.root)}</span><i>/</i><b>${escape(noteName(active))}.md</b>`;
    proseEl.innerHTML = renderNote(text, lang);
    sourceEl.innerHTML = renderSource(text);
    proseEl.hidden = source;
    sourceEl.hidden = !source;
    kindEl.textContent = t.kinds[vault.kinds[active]] ?? '';
    countEl.textContent = t.words(countWords(text, lang));
    scrollEl.scrollTop = 0;
    proseEl.classList.remove('is-entering');
    void proseEl.offsetWidth;
    proseEl.classList.add('is-entering');
  }

  function render() { renderTabs(); renderSide(); renderDoc(); }

  function open(path) {
    if (!path || !(path in vault.notes)) return;
    if (!tabs.includes(path)) {
      tabs.push(path);
      if (tabs.length > 6) tabs.splice(tabs.findIndex(p => p !== path), 1);
    }
    active = path;
    collapsed.delete(noteFolder(path));
    render();
    if (narrow.matches) root.classList.remove('is-side-open');
  }

  function closeTab(path) {
    const index = tabs.indexOf(path);
    if (index < 0) return;
    tabs.splice(index, 1);
    if (path === active) active = tabs[Math.min(index, tabs.length - 1)] ?? null;
    render();
  }

  function toggleSource() {
    source = !source;
    sourceBtn.setAttribute('aria-pressed', String(source));
    sourceBtn.querySelector('.source-label').textContent = source ? t.preview : t.source;
    proseEl.hidden = source;
    sourceEl.hidden = !source;
  }

  const resolve = target => {
    const name = target.split('#')[0].trim().toLowerCase();
    return paths.find(path => noteName(path).toLowerCase() === name);
  };

  const withTransition = change => {
    if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.startViewTransition(() => { if (!lifetime.signal.aborted) change(); });
    }
    else change();
  };

  root.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const act = target.closest('[data-act]')?.dataset.act;
    if (root.classList.contains('is-minimized') && act !== 'minimize' && target.closest('.win-bar')) {
      root.classList.remove('is-minimized');
      return;
    }
    if (target.closest('.win-side, .win-tabs')) hintEl.classList.add('is-gone');
    switch (act) {
      case 'close': if (active) closeTab(active); return;
      case 'minimize':
        root.classList.toggle('is-minimized');
        $('.win-bar').title = root.classList.contains('is-minimized') ? t.restore : '';
        return;
      case 'zoom': {
        withTransition(() => root.classList.toggle('is-zoomed'));
        target.closest('[data-act]').setAttribute('aria-label', root.classList.contains('is-zoomed') ? t.unzoom : t.zoom);
        return;
      }
      case 'sidebar':
        hintEl.classList.add('is-gone');
        target.closest('[data-act]').classList.remove('is-callout');
        if (narrow.matches) root.classList.toggle('is-side-open');
        else withTransition(() => root.classList.toggle('is-side-hidden'));
        return;
      case 'source': toggleSource(); return;
      case 'clear-filter': tagFilter = null; renderSide(); return;
    }
    const closer = target.closest('[data-close]');
    if (closer) { closeTab(closer.dataset.close); return; }
    const tab = target.closest('[data-tab]');
    if (tab) { open(tab.dataset.tab); return; }
    const row = target.closest('[data-open]');
    if (row) { open(row.dataset.open); return; }
    const folder = target.closest('[data-folder]');
    if (folder) {
      const name = folder.dataset.folder;
      if (collapsed.has(name)) collapsed.delete(name); else collapsed.add(name);
      renderSide();
      return;
    }
    const link = target.closest('[data-link]');
    if (link) { event.preventDefault(); open(resolve(link.dataset.link)); return; }
    const tag = target.closest('[data-tag]');
    if (tag) {
      event.preventDefault();
      tagFilter = tagFilter === tag.dataset.tag ? null : tag.dataset.tag;
      renderSide();
      if (narrow.matches && tagFilter) root.classList.add('is-side-open');
      return;
    }
    const view = target.closest('[data-view]');
    if (view) {
      const figure = view.closest('.nb-data');
      figure.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('is-on', b === view); b.setAttribute('aria-pressed', String(b === view)); });
      figure.querySelectorAll('[data-pane]').forEach(pane => { pane.hidden = pane.dataset.pane !== view.dataset.view; });
    }
  }, listeners);

  // Middle-click a tab closes it, as in the app.
  tabsEl.addEventListener('auxclick', event => {
    const tab = event.target instanceof Element ? event.target.closest('[data-tab]') : null;
    if (tab && event.button === 1) { event.preventDefault(); closeTab(tab.dataset.tab); }
  }, listeners);

  // ⌘E toggles the source while the window has focus.
  root.tabIndex = -1;
  root.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'e') { event.preventDefault(); toggleSource(); }
  }, listeners);

  // Size the window to its tallest note (every data view included) and to the full sidebar,
  // so no note ever needs scrolling inside the window.
  let fitWidth = 0;
  function fitHeight(force = false) {
    if (lifetime.signal.aborted) return;
    const width = scrollEl.clientWidth;
    if (!width || (!force && width === fitWidth)) return;
    fitWidth = width;
    const probe = document.createElement('article');
    probe.className = 'nb-prose nb-probe';
    scrollEl.parentElement.appendChild(probe);
    let tallest = 0;
    for (const path of paths) {
      probe.innerHTML = renderNote(vault.notes[path], lang);
      const panes = [...probe.querySelectorAll('[data-pane]')];
      if (!panes.length) { tallest = Math.max(tallest, probe.offsetHeight); continue; }
      for (const pane of panes) {
        panes.forEach(other => { other.hidden = other !== pane; });
        tallest = Math.max(tallest, probe.offsetHeight);
      }
    }
    probe.remove();
    const crumb = crumbEl.offsetHeight || 28;
    const side = narrow.matches ? 0 : sideEl.scrollHeight;
    // A little headroom: notes slide in by 8px, which must not flash a scrollbar.
    const height = Math.ceil(Math.max(tallest + crumb + 14, side, 420));
    root.style.setProperty('--win-h', `${height}px`);
  }

  render();
  fitHeight(true);
  document.fonts?.ready.then(() => fitHeight(true));
  const resizer = new ResizeObserver(() => fitHeight());
  resizer.observe(scrollEl);
  // On phones the sidebar starts hidden, so its button glows until it is first opened.
  if (narrow.matches) $('[data-act="sidebar"]').classList.add('is-callout');

  return {
    destroy() {
      lifetime.abort();
      resizer.disconnect();
      root.style.removeProperty('--win-h');
      root.innerHTML = '';
    },
  };
}
