const editor = () => document.querySelector('.cm-content');
const search = () => document.querySelector('.sidebar:not([inert]) .sidebar-search');
const input = () => document.querySelector('.search-dialog [role="combobox"]');
const invoke = (...args) => window.__TAURI_INTERNALS__.invoke(...args);
const notePath = '写作/Zebra.md';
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
function selectedLine() {
  const { doc, selection } = editor().cmTile.root.view.state;
  return doc.lineAt(selection.main.from).number;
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
async function setQuery(value) {
  const field = await openSearch();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  return waitFor('collapsed body matches', () => {
    if (field.value !== value) {
      setValue.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return document.querySelector('.search-more[aria-expanded="false"]');
  });
}
const menu = (role, label) => [...document.querySelectorAll('[role="' + role + '"]')]
  .find(item => item.textContent.trim() === label && item.closest('[data-state="open"]'));
async function openSort() {
  const trigger = await waitFor('sort trigger', () => document.querySelector('.list-actions button[aria-haspopup="menu"]'));
  trigger.focus();
  key(trigger, 'Enter');
  await waitFor('sort menu', () => menu('menuitemradio', '按最近修改'));
}
async function sort(label) {
  await openSort();
  const choice = await waitFor(label, () => menu('menuitemradio', label));
  choice.click();
  await waitFor('sort menu closing', () => !menu('menuitemradio', label));
}
async function folder(name) {
  await showSidebar();
  const row = await waitFor(name, () => document.querySelector('[data-folder-path="' + name + '"] .folder-link'));
  const rect = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true, clientX: rect.x + 10, clientY: rect.bottom }));
  (await waitFor('folder menu', () => menu('menuitem', '在列表中查看'))).click();
  await waitFor(name + ' note list', () => document.querySelector('.list-header h2')?.textContent === name);
}
async function firstNote(path) {
  await waitFor('first note: ' + path, () => document.querySelector('.note-rows .note-row')?.title.split('\n').at(-1) === path);
}

async function run() {
  sessionId = (await invoke('restore_workspace')).vault?.sessionId;
  await waitFor('fixture opened', () => editor()?.textContent.includes('第一处标记') && !document.documentElement.dataset.intro, 25000);
  check(document.documentElement.lang === 'zh-CN', 'Chinese locale was not loaded');
  const more = await setQuery('标记');
  check(more.textContent.trim() === '另有 2 处', 'Real search should group three distinct lines');
  more.click();
  await waitFor('three matching rows', () => document.querySelectorAll('.search-result').length === 3);
  await capture('01-expanded');
  key(input(), 'ArrowDown');
  key(input(), 'Enter');
  await waitFor('second line and editor focus', () => selectedLine() === 5 && editor() === document.activeElement);

  (await setQuery('标记')).click();
  (await waitFor('third match', () => [...document.querySelectorAll('.search-result-extra')]
    .find(row => row.textContent.includes('第三处')))).click();
  await waitFor('third line and editor focus', () => selectedLine() === 7 && editor() === document.activeElement);

  const field = await openSearch();
  key(field, 'Escape');
  await waitFor('focus return to sidebar', () => document.activeElement === search());
  document.querySelector('.sidebar.sidebar-open [aria-label="收起侧边栏"]')?.click();
  await waitFor('editor interaction', () => !editor()?.closest('[inert]'));
  editor().focus();
  key(editor(), 'k', navigator.platform.includes('Mac') ? { metaKey: true } : { ctrlKey: true });
  key(await waitFor('shortcut search', input), 'Escape');
  await waitFor('focus return to editor', () => document.activeElement === editor() && selectedLine() === 7);

  await showSidebar();
  (await waitFor('all notes', () => [...document.querySelectorAll('.sidebar-nav-item')]
    .find(button => button.textContent.trim() === '全部笔记'))).click();
  await sort('按笔记名称');
  await folder('写作');
  await firstNote('写作/Apricot.md');
  await sort('按最近修改');
  await firstNote(notePath);
  await openSort();
  check(menu('menuitemradio', '按最近修改')?.getAttribute('aria-checked') === 'true', 'Folder override should be selected');
  await capture('02-folder-sort');
  key(document.activeElement, 'Escape');
  await waitFor('folder sort menu closing', () => !menu('menuitemradio', '按最近修改'));
  await folder('资料');
  await firstNote('资料/Apricot.md');
  await openSort();
  check(menu('menuitemradio', '跟随全局')?.getAttribute('aria-checked') === 'true', 'Other folder should inherit global sort');
  await capture('03-inherited-sort');
  key(document.activeElement, 'Escape');
  await waitFor('folder sort menu closing', () => !menu('menuitemradio', '按最近修改'));
  await folder('写作');
  await firstNote(notePath);
  await sort('跟随全局');
  await firstNote('写作/Apricot.md');
  await report('pass', 'Expanded results jumped to lines 5 and 7. Escape returned to both origins. Folders honored their own or global sorting.');
}

run().catch(async error => {
  console.error(error);
  if (sessionId) await report('fail', String(error) + '\n' + (error.stack ?? JSON.stringify(error)));
});
