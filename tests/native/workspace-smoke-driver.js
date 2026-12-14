const editor = () => document.querySelector('.cm-content');
const search = () => document.querySelector('.sidebar:not([inert]) .sidebar-search');
const input = () => document.querySelector('.search-dialog [role="combobox"]');
const invoke = (...args) => window.__TAURI_INTERNALS__.invoke(...args);
const notePath = '写作/行前计划.md';
let sessionId;

function check(condition, message) {
  if (!condition) throw new Error(message);
}
async function waitFor(label, read, timeout = 12000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ' + label);
}
function key(element, name, modifiers = {}) {
  element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...modifiers }));
}
async function report(name, value) {
  await invoke('save_file_asset', new TextEncoder().encode(value), { headers: {
    'x-session-id': sessionId, 'x-note-path': encodeURIComponent(notePath), 'x-file-name': 'workspace-' + name + '.txt',
  } });
}
async function capture(name) {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  await report(name, 'ready');
  await waitFor(name + ' screenshot',
    () => invoke('asset_version', { sessionId, path: notePath, target: '../assets/ack-' + name + '.txt' }).catch(() => null),
    40000);
}
async function showSidebar() {
  if (!search()) {
    const toggle = await waitFor('sidebar toggle', () => [...document.querySelectorAll('.list-sidebar-toggle, .sidebar-reopen')]
      .find(button => button.getClientRects().length && !button.closest('[inert]')));
    toggle.click();
  }
  return waitFor('search button', search);
}
async function openSearch() {
  await waitFor('previous search to close', () => !input());
  const trigger = await showSidebar();
  trigger.click();
  return waitFor('focused search combobox', () => input() === document.activeElement && input());
}
const get = selector => document.querySelector(selector);
const view = () => editor()?.cmTile?.root.view;
const doc = () => view()?.state.doc.toString();
const active = () => get('.note-rows .note-row.active')?.title.split('\n').at(-1);
const highlighted = () => get('.search-result[aria-selected="true"]');
const trace = [];
function record(action) {
  const area = get('.note-rows');
  const row = get('.note-rows .note-row.active');
  trace.push([action, Math.round(performance.now()), area?.scrollTop, area?.scrollHeight, area?.clientHeight,
    area?.firstElementChild?.getBoundingClientRect().top, area?.getBoundingClientRect().top,
    get('.note-window-row')?.dataset.noteIndex, row?.closest('.note-window-row')?.dataset.noteIndex, active()]);
  if (trace.length > 32) trace.shift();
}
const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
Object.defineProperty(Element.prototype, 'scrollTop', {
  ...scroll,
  set(value) {
    scroll.set.call(this, value);
    if (this.matches('.note-rows')) record('set ' + value);
  },
});
document.addEventListener('scroll', event => {
  if (event.target.matches?.('.note-rows')) record('scroll');
}, true);

async function navigate(label) {
  await showSidebar();
  (await waitFor(label, () => [...document.querySelectorAll('.sidebar-nav-item')].find(el => el.textContent.trim() === label))).click();
  await waitFor('list ' + label, () => get('.list-title h2')?.textContent === label);
}

async function query(text, count) {
  const field = input() ?? await openSearch();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await waitFor('search for ' + text, () => {
    if (field.value !== text) {
      setter.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return highlighted()?.getAttribute('aria-setsize') === String(count) && get('.result-text mark');
  });
}

async function typeAndSave(text) {
  const v = view();
  const { from, to } = v.state.selection.main;
  check(document.activeElement === editor() && from === to, 'Expected a focused, collapsed caret');
  v.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
  await waitFor('changed note', () => get('.crumb-status.dirty, .crumb-status.saving'));
  await waitFor('confirmed autosave', () => get('.crumb-status.clean'));
}

async function run() {
  sessionId = (await invoke('restore_workspace')).vault?.sessionId;
  await waitFor('fixture', () => doc()?.includes('坐渡船回到码头') && !document.documentElement.dataset.intro, 25000);
  check(document.documentElement.lang === 'zh-CN', 'Expected Chinese locale');
  await navigate('全部笔记');
  await waitFor('current note', () => active() === notePath);
  await capture('01-workspace');
  const before = doc();
  get('.tag-add-button').click();
  const tag = await waitFor('tag input', () => get('.tag-add input'));
  key(tag, 'Backspace');
  await waitFor('selected tag', () => get('.tag-chip-name:focus')?.textContent.trim() === '计划');
  key(document.activeElement, 'Backspace', { repeat: true });
  key(document.activeElement, 'Escape');
  await waitFor('return to writing', () => document.activeElement === editor());
  check(doc() === before, 'Backspace changed tags');
  await navigate('已收藏');
  (await waitFor('empty favorites action', () => get('.list-empty button'))).click();
  await waitFor('restored note', () => active() === notePath && document.activeElement === get('.note-rows .note-row.active'));
  await navigate('已收藏');
  await query('山间日记', 30);
  await capture('02-search');
  get('.search-more').click();
  await waitFor('next 18 notes', () => highlighted()?.getAttribute('aria-setsize') === '48' &&
    highlighted().getAttribute('aria-posinset') === '31' && document.activeElement === input());
  await query('山间日记-42', 1);
  record('enter');
  key(input(), 'Enter');
  const path = '写作/山间日记-42.md';
  await waitFor('note visible outside favorites', () => !input() && get('.list-title h2')?.textContent === '全部笔记' &&
    active() === path && doc()?.startsWith('# 徒步札记 42') && document.activeElement === editor());
  get('.focus-button').click();
  await waitFor('focus mode', () => get('.app-shell.focus-mode') && document.activeElement === editor());
  check(view().state.selection.main.head === view().state.doc.length, 'Caret not at the end of a short note');
  await typeAndSave('回程观察');
  record('escape');
  key(editor(), 'Escape');
  await waitFor('exit focus mode', () => !get('.app-shell.focus-mode') && active() === path);
  await capture('03-resume');
  (await waitFor('create action', () => get('.sidebar-create .sidebar-shortcut, .list-actions .new-note'))).click();
  await waitFor('new title caret', () => doc() === '# \n\n' && editor() === document.activeElement && view().state.selection.main.head === 2);
  await typeAndSave('新的路线\n\n带上雨衣。');
  await capture('04-new-note');
  await query('山间日记-42', 1);
  key(input(), 'Enter');
  await waitFor('saved note reopened', () => !input() && doc()?.endsWith('回程观察') && active() === path);
  await report('pass', 'Passed tag protection, favorites, search expansion, cross-filter navigation, focus mode, editing, new note creation, autosave and reopen.');
}

run().catch(async error => {
  console.error(error);
  record('failed');
  if (sessionId) await report('fail', String(error) + '\n' + (error.stack ?? '') + '\n' + JSON.stringify({
    trace,
    focused: document.activeElement?.className, list: get('.list-title h2')?.textContent, note: active(),
    result: highlighted()?.textContent, total: get('.search-total')?.textContent, status: get('.crumb-status')?.textContent,
  }));
});
