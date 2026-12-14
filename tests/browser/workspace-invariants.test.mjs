import assert from 'node:assert/strict';
import test from 'node:test';
import { note, waitForCall, withPage } from './fixture.mjs';

const editor = page => page.locator('.cm-content');
const shell = (page, command) => page.evaluate(action => window.fixture.emit('menu-action', action), command);
const docText = page => editor(page).evaluate(element => element.cmTile.root.view.state.doc.toString());
const calls = (page, command) => page.evaluate(command => window.fixture.calls.filter(item => item.command === command), command);
const layoutTick = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const tab = (page, path) => page.locator('.tab[title="' + path + '"]');
const tabs = (...paths) => ({ 'nolora.tabs.fixture': JSON.stringify(paths.map(path => ({ path, pinned: true }))) });
const secondSession = 'second-session';

test('Workspace keeps room for writing and respects the list choice when resizing', async () => {
  const path = 'Notes/Trips/Spring.md';
  await withPage({ platform: 'MacIntel', locale: 'zh-CN', folders: ['Notes', 'Notes/Trips'], notes: [note(path)],
    storage: { 'nolora.sidebar-width': '420', 'nolora.list-width': '480' } }, async page => {
    const list = page.locator('.note-list');
    const sidebar = page.locator('#library-navigation');
    await page.getByRole('button', { name: '全部笔记' }).click();
    for (const width of [1100, 820, 1440]) {
      await page.setViewportSize({ width, height: 640 });
      await layoutTick(page);
      assert.ok((await page.locator('.work-area').boundingBox()).width >= 480);
      assert.equal(await sidebar.isVisible(), width === 1440);
      assert.ok(await page.locator('.format-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.ok(await list.locator('h2').evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    assert.equal((await list.boundingBox()).width, 480);
    assert.match(await list.locator('.note-location').innerText(), /Trips/);
    await list.getByRole('button', { name: '关闭列表' }).click();
    await page.setViewportSize({ width: 990, height: 640 });
    await layoutTick(page);
    assert.ok(await sidebar.isVisible());
    assert.ok(!await list.isVisible());
  });
});

test('Workspace keeps new note beside search when toggling the list and reachable with the sidebar hidden', async () => {
  await withPage({ platform: 'MacIntel', locale: 'zh-CN' }, async page => {
    const sidebar = page.locator('.sidebar');
    const create = page.getByRole('button', { name: '新建笔记', exact: true });
    const top = await sidebar.locator('.sidebar-top').boundingBox();
    const row = await create.boundingBox();
    const search = await sidebar.locator('.sidebar-search').boundingBox();
    assert.ok(row.y >= top.y + top.height && row.y + row.height <= search.y);
    assert.equal(row.x, search.x);
    assert.equal(row.width, search.width);
    assert.equal(await create.locator('span').innerText(), '新建笔记');
    await sidebar.getByRole('button', { name: '全部笔记' }).click();
    await page.locator('.note-list').waitFor();
    assert.equal(await create.count(), 1);
    assert.deepEqual(await create.boundingBox(), row);
    await sidebar.getByRole('button', { name: '收起侧边栏' }).click();
    await page.locator('.list-header').getByRole('button', { name: '新建笔记', exact: true }).click();
    await page.locator('.cm-content:focus .cm-title-placeholder').waitFor();
  });
});

test('Workspace keeps the title and template controls clear of window controls in a narrow Mac list', async () => {
  await withPage({ platform: 'MacIntel', locale: 'fr', notes: [note('Journal.md'), note('模板/Lecture.md')],
    storage: { 'nolora.list-width': '200' } }, async page => {
    await page.getByRole('button', { name: 'Toutes les notes', exact: true }).click();
    await page.getByRole('button', { name: 'Masquer la barre latérale' }).click();
    const bar = page.locator('.list-header');
    const title = bar.getByRole('heading', { name: 'Toutes les notes' });
    const toggle = await bar.locator('.list-sidebar-toggle').boundingBox();
    const create = await bar.locator('.new-note').boundingBox();
    assert.ok(toggle.x >= 88 && create.y >= toggle.y + toggle.height);
    assert.ok(await title.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth));
    const height = (await bar.boundingBox()).height;
    await page.locator('.note-rows .note-row').last().click({ modifiers: ['Shift'] });
    assert.ok(await bar.locator('.selection-bar').isVisible());
    assert.equal((await bar.boundingBox()).height, height);
    assert.ok(await bar.locator('.selection-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
  });
});

test('Workspace offers templates from the sidebar without opening the list', async () => {
  const template = '模板/读书卡.md';
  await withPage({ platform: 'MacIntel', locale: 'zh-CN', motion: true, storage: { 'nolora.intro': 'seen' },
    notes: [note('随笔.md'), note(template)],
    folders: ['模板'], documents: { [template]: '# {{title}}\n\n摘录与读后感' } }, async page => {
    const sidebar = page.locator('.sidebar');
    const menu = sidebar.getByRole('button', { name: '从模板新建…' });
    assert.ok(await menu.isVisible());
    await page.locator('.pane-resizer-sidebar').press('Home');
    await layoutTick(page);
    const label = sidebar.getByRole('button', { name: '新建笔记', exact: true }).locator('span');
    assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth));
    await menu.press('Enter');
    const item = page.getByRole('menuitem', { name: '读书卡' });
    await item.press('Escape');
    await sidebar.locator('.new-note-more:focus').waitFor();
    await menu.click();
    await item.click();
    await page.locator('.menu').waitFor({ state: 'detached' });
    await layoutTick(page);
    await page.locator('.cm-content:focus', { hasText: '摘录与读后感' }).waitFor();
    await page.keyboard.insertText('写下感想');
    assert.match(await docText(page), /写下感想/);
    assert.equal((await calls(page, 'save_doc')).length, 1);
  });
});

test('Navigation keeps the list open when following a folder and lets arrows traverse nested folders', async () => {
  const path = 'Work/Notes/Walk.md';
  await withPage({ platform: 'MacIntel', folders: ['Work', 'Work/Notes'], notes: [note('Today.md'), note(path)] }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const tree = page.locator('.folder-tree');
    const root = tree.getByRole('button', { name: 'Work', exact: true });
    const child = tree.getByRole('button', { name: 'Notes', exact: true });
    const row = tree.locator('.note-row[title="' + path + '"]');
    await root.press('ArrowRight');
    assert.equal(await root.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('ArrowRight');
    assert.ok(await child.evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.ok(await row.evaluate(el => el === document.activeElement));
    await row.click();
    await page.locator('.current-crumb', { hasText: 'Walk' }).waitFor();
    assert.ok(await page.locator('.note-rows .note-row.active[title="' + path + '"]').isVisible());
    await row.press('ArrowLeft');
    assert.ok(await child.evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowLeft');
    assert.equal(await child.getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('ArrowLeft');
    assert.ok(await root.evaluate(el => el === document.activeElement));
    await page.getByRole('button', { name: 'Close list' }).click();
    await tree.locator('.note-row[title="Today.md"]').click();
    assert.ok(!await page.locator('.note-list').isVisible());
  });
});

test('Navigation enters the editor on Return or double-click and keeps single clicks available for browsing', async () => {
  const tagged = '---\ntags: [阅读]\n---\n\n# 读书\n\n抄在扉页。\n';
  await withPage({ platform: 'Win32', notes: [note('A.md'), note('B.md'), note('读书.md')],
    documents: { 'A.md': '# A\n\nTest body', 'B.md': '# B\n\nSecond', '读书.md': tagged } }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const second = page.locator('.note-rows .note-row[title="B.md"]');
    await second.click();
    await page.locator('.current-crumb', { hasText: 'B' }).waitFor();
    assert.ok(await second.evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.locator('.note-rows .note-row:focus').getAttribute('title'), 'A.md');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('.cm-content:focus').waitFor();
    await page.keyboard.insertText(' note');
    assert.equal(await docText(page), '# B\n\nSecond note');
    await page.keyboard.press('ArrowLeft');
    await page.locator('.note-rows .note-row[title="A.md"]').dblclick();
    await page.locator('.cm-content:focus', { hasText: 'Test body' }).waitFor();
    await page.keyboard.insertText('!');
    assert.equal(await docText(page), '# A\n\nTest body!');
    await second.press('Enter');
    await page.locator('.cm-content:focus', { hasText: 'Second note' }).waitFor();
    await page.keyboard.insertText('!');
    assert.equal(await docText(page), '# B\n\nSecond not!e');
    await page.locator('.note-rows .note-row[title="读书.md"]').press('Enter');
    await page.locator('.cm-content:focus', { hasText: '抄在扉页。' }).waitFor();
    await page.keyboard.insertText('有空再读。');
    assert.equal(await docText(page), tagged + '有空再读。');
  });
});

test('Navigation selects a range from the open note without shifting rows or retaining a hidden selection', async () => {
  const paths = ['A.md', 'B.md', 'C.md', 'D.md', 'E.md', 'F.md'];
  await withPage({ notes: paths.map(path => note(path)) }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const rows = page.locator('.note-rows .note-row');
    const chosen = () => page.locator('.note-rows [aria-pressed="true"]').evaluateAll(items => items.map(el => el.title));
    const top = (await rows.first().boundingBox()).y;
    await rows.nth(4).click({ modifiers: ['Shift'] });
    assert.deepEqual(await chosen(), paths.slice(0, 5));
    assert.equal((await rows.first().boundingBox()).y, top);
    await rows.nth(2).click({ modifiers: ['ControlOrMeta'] });
    assert.deepEqual(await chosen(), ['A.md', 'B.md', 'D.md', 'E.md']);
    await page.keyboard.press('Escape');
    assert.deepEqual(await chosen(), []);
    await rows.nth(2).click({ modifiers: ['Shift'] });
    assert.deepEqual(await chosen(), paths.slice(0, 3));
    await page.keyboard.press('Shift+ArrowUp');
    assert.deepEqual(await chosen(), paths.slice(0, 2));
    await page.getByRole('button', { name: 'Clear selection' }).press('Enter');
    assert.ok(await rows.first().evaluate(el => el === document.activeElement));
    await page.keyboard.press('Shift+ArrowDown');
    assert.deepEqual(await chosen(), paths.slice(0, 2));
    await shell(page, 'focus-mode');
    await page.locator('.note-list').waitFor({ state: 'detached' });
    await shell(page, 'focus-mode');
    await rows.first().waitFor();
    assert.deepEqual(await chosen(), []);
    assert.equal((await rows.first().boundingBox()).y, top);
  });
});

test('Navigation keeps a single-pane list open when the next note cannot be read', async () => {
  await withPage({ notes: [note('A.md'), note('B.md')] }, async page => {
    await page.setViewportSize({ width: 760, height: 540 });
    await intercept(page, [{ command: 'read_doc', where: { path: 'B.md' }, error: 'Unavailable' }]);
    const other = page.locator('.note-rows .note-row[title="B.md"]');
    await other.press('Enter');
    await waitForCall(page, 'read_doc', 'path', 'B.md');
    await layoutTick(page);
    assert.ok(await other.evaluate(el => el === document.activeElement));
    assert.ok(await page.locator('.note-rows .note-row.active[title="A.md"]').isVisible());
  });
});

test('Navigation reveals an offscreen search hit, follows history and leaves manual scrolling alone', async () => {
  const notes = Array.from({ length: 130 }, (_, index) => note('Entry-' + String(index).padStart(3, '0') + '.md'));
  await withPage({ platform: 'MacIntel', notes }, async page => {
    await page.getByRole('button', { name: 'Favorites', exact: true }).click();
    await page.locator('.list-empty').waitFor();
    const rows = page.locator('.note-rows');
    const visible = async path => {
      const row = rows.locator('.note-row.active[title="' + path + '"]');
      await row.waitFor();
      const bounds = await rows.boundingBox(), box = await row.boundingBox();
      assert.ok(box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height);
      assert.ok(await rows.locator('.note-row').count() < 40);
    };
    await page.locator('.sidebar-search').click();
    const input = page.getByRole('combobox');
    await input.fill('Entry-123');
    await page.getByRole('option', { name: /Entry-123/ }).waitFor();
    await input.press('Enter');
    await page.locator('.cm-content:focus').waitFor();
    await visible('Entry-123.md');
    await rows.evaluate(el => { el.scrollTop = 0; });
    await layoutTick(page);
    await page.keyboard.insertText('Typing');
    await layoutTick(page);
    assert.equal(await rows.evaluate(el => el.scrollTop), 0);
    await shell(page, 'back');
    await visible('Entry-000.md');
    await shell(page, 'forward');
    await visible('Entry-123.md');
  });
});

test('A saved note moves into its own row without crossing other titles', async () => {
  const notes = ['A.md', 'B.md', 'C.md'].map(path => note(path));
  await withPage({ notes, motion: true, storage: { 'nolora.intro': 'seen' } }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const rows = page.locator('.note-rows');
    await rows.locator('.note-row[title="C.md"]').click();
    await rows.locator('.note-row.active[title="C.md"]').waitFor();
    await layoutTick(page);
    await page.evaluate(note => window.fixture.emit('note-changed', {
      sessionId: 'regression-vault', generation: 2, index: 0, note: { ...note, modified: 100 },
    }), notes[2]);
    await rows.locator('[data-note-index="0"] .note-row.active').waitFor();
    assert.ok(await rows.evaluate(area => area.querySelector('[data-note-index="0"]').getBoundingClientRect().bottom
      <= area.querySelector('[data-note-index="1"]').getBoundingClientRect().top));
  });
});

test('A delayed save reorders the active row after focus mode without overriding manual scrolling', async () => {
  const notes = Array.from({ length: 50 }, (_, index) => note('Entry-' + String(index).padStart(2, '0') + '.md'));
  await withPage({ notes }, async page => {
    const rows = page.locator('.note-rows');
    const active = rows.locator('.note-row.active[title="Entry-49.md"]');
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    await rows.locator('.note-row').first().press('End');
    await page.keyboard.press('Enter');
    await active.waitFor();
    await shell(page, 'focus-mode');
    await page.locator('.focus-mode').waitFor();
    await page.keyboard.press('Escape');
    await active.waitFor();
    const reorder = (generation, index, modified) => page.evaluate(update => window.fixture.emit('note-changed', update), {
      sessionId: 'regression-vault', generation, index, note: { ...notes[49], modified },
    });
    await reorder(2, 0, 100);
    await rows.locator('[data-note-index="0"] .note-row.active').waitFor();
    const box = await active.boundingBox(), bounds = await rows.boundingBox();
    assert.ok(box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height);
    await rows.evaluate(el => { el.scrollTop = 750; });
    await layoutTick(page);
    await reorder(3, 49, 1);
    await rows.locator('[data-note-index="15"] .note-row[title="Entry-15.md"]').waitFor();
    assert.equal(await rows.evaluate(el => el.scrollTop), 750);
  });
});

test('Navigation returns a single-pane keyboard user to the same note and keeps the next row reachable', async () => {
  const notes = Array.from({ length: 100 }, (_, i) => note('Walk-' + i + '.md'));
  await withPage({ platform: 'MacIntel', notes }, async page => {
    await page.setViewportSize({ width: 760, height: 540 });
    const rows = page.locator('.note-rows');
    await rows.locator('.note-row').first().press('End');
    const last = await rows.locator('.note-row:focus').getAttribute('title');
    await page.keyboard.press('Enter');
    await page.locator('.cm-content:focus').waitFor();
    await page.locator('.back-to-list').press('Enter');
    await rows.locator('.note-row:focus').waitFor();
    assert.equal(await rows.locator('.note-row:focus').getAttribute('title'), last);
    await page.keyboard.press('ArrowUp');
    assert.notEqual(await rows.locator('.note-row:focus').getAttribute('title'), last);
  });
});

test('Navigation shows a new note outside a favorites filter without changing its metadata', async () => {
  await withPage({ platform: 'MacIntel', locale: 'zh-CN' }, async page => {
    await page.getByRole('button', { name: '已收藏' }).click();
    await page.locator('.sidebar').getByRole('button', { name: '新建笔记', exact: true }).click();
    await page.locator('.cm-content:focus .cm-title-placeholder').waitFor();
    assert.equal(await page.locator('.list-title h2').innerText(), '全部笔记');
    assert.ok(await page.locator('.note-rows .note-row.active[title="未命名.md"]').isVisible());
    assert.equal((await calls(page, 'save_doc'))[0].args.snapshot.text, '# \n\n');
    assert.equal((await calls(page, 'toggle_favorite')).length, 0);
  });
});

test('Empty favorites lets the keyboard return to the selected note without changing the document', async () => {
  await withPage({ platform: 'MacIntel', notes: [note('A.md'), note('B.md')] }, async page => {
    await page.locator('.sidebar').getByRole('button', { name: 'All notes', exact: true }).click();
    await page.locator('.note-rows .note-row[title="B.md"]').click();
    await page.locator('.note-rows .note-row.active[title="B.md"]').waitFor();
    const text = await docText(page);
    await page.locator('.sidebar').getByRole('button', { name: 'Favorites', exact: true }).click();
    const empty = page.locator('.list-empty');
    await empty.waitFor();
    assert.equal(await empty.getByRole('button').count(), 1);
    await empty.getByRole('button', { name: 'Show all notes' }).press('Enter');
    await page.locator('.note-rows .note-row.active:focus[title="B.md"]').waitFor();
    assert.equal(await docText(page), text);
    assert.equal((await calls(page, 'toggle_favorite')).length, 0);
  });
});

test('Search opens an out-of-scope hit in context and continues after its body, preserving a matching filter', async () => {
  const path = 'Trips/River.md';
  const text = '---\ntags: [walk]\n---\n\n# River\n\nA quiet morning.';
  await withPage({ platform: 'MacIntel', notes: [note('A.md'), { ...note(path), tags: ['walk'] }],
    folders: ['Trips'], documents: { [path]: text } }, async page => {
    const openResult = async () => {
      await page.locator('.sidebar-search').click();
      const input = page.getByRole('combobox');
      await input.fill('River');
      await page.getByRole('option', { name: /River/ }).waitFor();
      await input.press('Enter');
      await input.waitFor({ state: 'detached' });
      await page.locator('.cm-content:focus').waitFor();
    };
    await page.locator('.sidebar').getByRole('button', { name: 'Favorites', exact: true }).click();
    await openResult();
    await page.keyboard.insertText(' Calm.');
    assert.equal(await docText(page), text + ' Calm.');
    assert.equal(await page.locator('.list-title h2').innerText(), 'All notes');
    assert.equal(await page.locator('.note-rows .note-row.active').getAttribute('title'), path);
    await page.locator('.sidebar .tag-row', { hasText: 'walk' }).click();
    await openResult();
    assert.equal(await page.locator('.list-title h2').innerText(), '#walk');
    assert.equal((await calls(page, 'toggle_favorite')).length, 0);
  });
});

test('Startup continues an existing short note without overwriting the heading or front matter', async () => {
  const text = '---\ntags: [walk]\n---\n\n# Morning\n\nOne step';
  await withPage({ platform: 'MacIntel', documents: { 'Startup.md': text } }, async page => {
    await page.locator('.cm-content:focus').waitFor();
    await page.keyboard.insertText(' forward');
    assert.equal(await docText(page), text + ' forward');
  });
});

test('Focus mode gives the editor a working caret when entered from the list and retains it after Escape', async () => {
  const text = '# Morning\n\nOne step';
  await withPage({ platform: 'Win32', notes: [note('A.md'), note('Morning.md')], documents: { 'Morning.md': text } }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    await page.locator('.note-rows .note-row[title="Morning.md"]').click();
    await page.locator('.note-rows .note-row.active[title="Morning.md"]').waitFor();
    await page.getByRole('button', { name: 'Focus mode', exact: true }).click();
    assert.ok(await editor(page).evaluate(el => el === document.activeElement));
    await page.keyboard.insertText(' forward');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await page.locator('.note-list').waitFor();
    await page.keyboard.insertText('!');
    assert.equal(await docText(page), text + ' forwar!d');
  });
});

test('Long notes open at the beginning from search and entering focus mode preserves a reading position', async () => {
  const text = '# Hiking\n\n' + Array.from({ length: 190 }, (_, i) => 'Route ' + i).join('\n');
  await withPage({ platform: 'MacIntel', notes: [note('Home.md'), note('Start.md'), note('Hiking.md')],
    documents: { 'Hiking.md': text, 'Start.md': text.replace('Hiking', 'Start') } }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    await page.locator('.note-rows .note-row[title="Start.md"]').click();
    await page.locator('.note-rows .note-row.active[title="Start.md"]').waitFor();
    const scroller = page.locator('.editor-mount .cm-scroller');
    await scroller.evaluate(el => { el.scrollTop = 1870; });
    await layoutTick(page);
    const before = await scroller.evaluate(el => el.scrollTop);
    assert.ok(before > 1000);
    await shell(page, 'focus-mode');
    await layoutTick(page);
    assert.ok(Math.abs(await scroller.evaluate(el => el.scrollTop) - before) < 40, 'focus mode moved away from the paragraph');
    await shell(page, 'focus-mode');
    await page.locator('.sidebar-search').click();
    const input = page.getByRole('combobox');
    await input.fill('Hiking');
    await page.getByRole('option', { name: /Hiking/ }).waitFor();
    await input.press('Enter');
    await input.waitFor({ state: 'detached' });
    await page.locator('.cm-content:focus').waitFor();
    await layoutTick(page);
    assert.ok(await scroller.evaluate(el => el.scrollTop < 40), 'search skipped the title');
    await page.keyboard.insertText('Map');
    assert.match(await docText(page), /^# Hiking\nMap/);
  });
});

test('Opening a note in a single pane keeps typing out of a populated title', async () => {
  const text = '# Morning\n\nOne step';
  await withPage({ platform: 'MacIntel', notes: [note('A.md'), note('Morning.md')], documents: { 'Morning.md': text } }, async page => {
    await page.setViewportSize({ width: 680, height: 520 });
    await page.locator('.note-rows .note-row[title="Morning.md"]').click();
    await page.locator('.cm-content:focus', { hasText: 'One step' }).waitFor();
    await page.keyboard.insertText(' forward');
    assert.equal(await docText(page), text + ' forward');
  });
});

test('Breadcrumbs leave room for a long note name and keep every folder in its path reachable', async () => {
  const folders = ['内容与设计', '内容与设计/项目手记', '内容与设计/项目手记/秋日行走计划', '内容与设计/项目手记/秋日行走计划/路线与物资'];
  const path = folders.at(-1) + '/从北坡走到芦苇荡的路线与补给清单.md';
  await withPage({ platform: 'MacIntel', locale: 'zh-CN', folders, notes: [note(path)] }, async page => {
    await page.getByRole('button', { name: '全部笔记' }).click();
    const bar = page.locator('.workspace-toolbar');
    const row = page.locator('.note-rows .note-row.active');
    assert.match(await row.locator('.note-location').innerText(), /路线与物资/);
    assert.equal(await row.getAttribute('title'), path);
    for (const width of [1160, 960, 700]) {
      await page.setViewportSize({ width, height: 540 });
      await layoutTick(page);
      if (width === 700) await row.click();
      assert.equal(await bar.locator('.crumb-folder').count(), 1);
      assert.ok((await bar.locator('.current-crumb').boundingBox()).width >= 90);
      assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth));
      assert.ok(await bar.getByRole('button', { name: '路线与物资', exact: true }).isVisible());
      assert.ok(await bar.locator('.crumb-folder button').evaluate(el => el.scrollWidth <= el.clientWidth));
      if (width === 700) assert.ok(!await bar.locator('.history-buttons').isVisible());
    }
    await bar.locator('.crumb-parents').press('Enter');
    await page.getByRole('menuitem', { name: '项目手记', exact: true }).click();
    await page.getByRole('region', { name: '项目手记' }).waitFor();
    assert.equal((await calls(page, 'change_folder')).length, 0);
  });
});

test('A wrapped Chinese title does not leave a single character by itself in a narrow writing column', async () => {
  const title = '从北坡走到芦苇荡的路线与补给清单';
  await withPage({ platform: 'Win32', locale: 'zh-CN', documents: { 'Startup.md': '# ' + title + '\n\n正文' },
    storage: { 'nolora.sidebar-width': '232', 'nolora.list-width': '244' } }, async page => {
    await page.setViewportSize({ width: 1030, height: 615 });
    await page.getByRole('button', { name: '全部笔记', exact: true }).click();
    await layoutTick(page);
    const widths = await page.locator('.cm-note-title .md-h1').evaluate(el => Array.from(el.getClientRects(), r => r.width));
    assert.ok(widths.at(-1) >= widths[0] / 2, 'title line widths: ' + widths);
    await page.locator('.cm-note-title').click();
    await page.keyboard.press('End');
    await page.keyboard.insertText('（更新）');
    assert.equal(await docText(page), '# ' + title + '（更新）\n\n正文');
  });
});

test('Tab navigation handles Home and End, protects IME and keeps keyboard focus when a tab closes', async () => {
  const paths = ['One.md', 'Two.md', 'Three.md'];
  await withPage({ notes: paths.map(path => note(path)), storage: tabs(...paths) }, async page => {
    const active = page.getByRole('tab', { selected: true });
    await active.focus();
    await active.dispatchEvent('keydown', { key: 'End', isComposing: true });
    assert.equal(await active.getAttribute('title'), paths[0]);
    await active.press('End');
    await layoutTick(page);
    assert.equal(await active.getAttribute('title'), paths[2]);
    assert.equal(await active.getAttribute('aria-label'), 'Three');
    await active.press('Home');
    await layoutTick(page);
    assert.equal(await active.getAttribute('title'), paths[0]);
    await active.locator('.tab-close').press('Enter');
    await tab(page, paths[0]).waitFor({ state: 'detached' });
    assert.ok(await active.evaluate(el => el === document.activeElement));
    await active.press('ArrowRight');
    await layoutTick(page);
    assert.equal(await active.getAttribute('title'), paths[2]);
  });
});

test('Search highlights matching names and tags, reveals the next result without another search, and resets on input', async () => {
  const notes = Array.from({ length: 48 }, (_, i) => ({
    ...note('River/River ' + String(i + 1).padStart(2, '0') + '.md'), tags: ['journey'],
  }));
  await withPage({ notes: [...notes, { ...note('Walk.md', 'Footpaths'), tags: ['Café'] }] }, async page => {
    await page.locator('.sidebar-search').click();
    const field = page.getByRole('combobox');
    const first = page.getByRole('option').first();
    const more = page.locator('.search-footer').getByRole('button');
    await field.fill('river');
    await page.getByRole('option', { name: /River 01/ }).waitFor();
    await page.locator('.search-group', { hasText: '48' }).waitFor();
    assert.equal(await first.getAttribute('aria-setsize'), '30');
    assert.deepEqual(await first.locator('strong mark').allTextContents(), ['River']);
    assert.equal(await first.locator('small mark').count(), 0);
    assert.ok(await more.isVisible());
    await more.press('Enter');
    assert.ok(await field.evaluate(el => el === document.activeElement));
    assert.equal(await first.getAttribute('aria-setsize'), '48');
    assert.equal(await more.count(), 0);
    assert.equal((await calls(page, 'start_search')).length, 1);
    const selected = page.getByRole('option', { selected: true });
    assert.match(await selected.innerText(), /River 31/);
    await field.press('ArrowDown');
    assert.match(await selected.innerText(), /River 32/);
    assert.ok(await page.getByRole('option').count() < 30);
    await field.fill('#journey');
    await more.waitFor();
    await more.click();
    assert.match(await selected.innerText(), /River 13/);
    await field.fill('#Cafe\u0301');
    await page.getByRole('option', { name: /Walk/ }).waitFor();
    assert.deepEqual(await first.locator('small mark').allTextContents(), ['Café']);
    await field.fill('walk');
    await page.locator('.result-text small mark', { hasText: 'Walk' }).waitFor();
    assert.equal(await first.locator('strong').innerText(), 'Footpaths');
    await field.fill('river');
    await page.locator('.search-group', { hasText: '48' }).waitFor();
    assert.equal(await first.getAttribute('aria-setsize'), '30');
  });
});

test('Workspace starts an empty library with a single writing action and keeps editing after creation', async () => {
  await withPage({ notes: [], platform: 'MacIntel' }, async page => {
    const empty = page.locator('.empty-document');
    assert.equal(await empty.getByRole('heading').innerText(), 'There are no notes here yet.');
    assert.equal(await empty.getByRole('button').count(), 1);
    await empty.getByRole('button', { name: 'New note' }).click();
    await page.locator('.cm-content:focus').waitFor();
    await page.keyboard.insertText('Spring');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('A short walk.');
    await page.locator('.sidebar').getByRole('button', { name: 'New note' }).click();
    await page.locator('.cm-content:focus .cm-title-placeholder').waitFor();
    const saves = (await calls(page, 'save_doc')).map(call => call.args.snapshot);
    assert.ok(saves.some(s => s.text.startsWith('# Spring\n\nA short walk.')));
    assert.notEqual(saves[0].path, saves.at(-1).path);
  });
});

test('Workspace keeps the page usable when resizing columns with the outline open', async () => {
  await withPage({ platform: 'MacIntel', storage: { 'nolora.note-panel-width': '420' } }, async page => {
    await page.setViewportSize({ width: 1150, height: 680 });
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    await shell(page, 'outline');
    const outline = page.locator('.note-side-panel');
    const writing = page.locator('.editor-shell');
    await outline.waitFor();
    assert.ok((await writing.boundingBox()).width >= 480);
    await page.locator('.pane-resizer-list').press('End');
    await layoutTick(page);
    assert.ok(await page.locator('.sidebar').isVisible());
    assert.ok((await writing.boundingBox()).width >= 480);
    await page.setViewportSize({ width: 990, height: 680 });
    await layoutTick(page);
    assert.ok((await writing.boundingBox()).width >= 480);
    assert.ok(await outline.isVisible());
    await shell(page, 'focus-mode');
    await outline.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await outline.waitFor();
  });
});

test('Workspace returns keyboard focus on search dismissal and when closing the folder drawer', async () => {
  await withPage({ platform: 'Win32' }, async page => {
    const box = page.getByRole('combobox');
    await editor(page).focus();
    await page.keyboard.press('Control+k');
    await box.press('Escape');
    await page.locator('.cm-content:focus').waitFor();
    await page.locator('.sidebar-search').click();
    await box.press('Escape');
    await page.locator('.sidebar-search:focus').waitFor();
    await page.setViewportSize({ width: 760, height: 560 });
    await page.locator('.list-sidebar-toggle').click();
    await page.locator('.sidebar-search:focus').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.list-sidebar-toggle:focus').waitFor();
  });
});

test('Workspace lets the user keep typing after opening a title result, including the current note', async () => {
  await withPage({ platform: 'Win32', notes: [note('First.md'), note('Spring.md')],
    documents: { 'Spring.md': '# Spring\n' } }, async page => {
    const input = page.getByRole('combobox');
    for (const word of [' trip', ' notes']) {
      await page.locator('.sidebar-search').click();
      await input.fill('Spring');
      await page.getByRole('option', { name: /Spring/ }).waitFor();
      await input.press('Enter');
      await input.waitFor({ state: 'detached' });
      await page.locator('.cm-content:focus').waitFor();
      await page.keyboard.insertText(word);
    }
    assert.equal(await docText(page), '# Spring trip notes\n');
  });
});

test('Workspace returns to the previous edit mode after reading, for both button and shortcut', async () => {
  await withPage({ platform: 'Win32' }, async page => {
    await shell(page, 'toggle-source');
    await page.locator('.editor-mount:not(.live-editor)').waitFor();
    for (const method of ['button', 'shortcut']) {
      await shell(page, 'read-mode');
      await page.locator('.preview-layout').waitFor();
      if (method === 'button') await page.locator('.mode-toggle').click();
      else await page.keyboard.press('Control+Shift+r');
      await editor(page).waitFor();
      assert.equal(await page.locator('.live-editor').count(), 0);
    }
  });
});

test('Workspace focus mode yields to folder navigation and closes with the last note', async () => {
  await withPage({ notes: [note('Trips/Spring.md')], folders: ['Trips'] }, async page => {
    await page.getByRole('button', { name: 'Focus mode', exact: true }).click();
    await shell(page, 'search');
    await page.getByRole('combobox').press('Escape');
    await page.locator('.search-dialog').waitFor({ state: 'detached' });
    assert.equal(await page.locator('.format-bar').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('.format-bar').waitFor();
    await shell(page, 'focus-mode');
    await page.locator('.crumb-folder button').click();
    await page.getByRole('region', { name: 'Trips' }).waitFor();
    await shell(page, 'focus-mode');
    await page.locator('.focus-mode').waitFor();
    await shell(page, 'close-tab');
    await page.locator('.empty-document').waitFor();
    assert.ok(await page.locator('.sidebar').isVisible());
  });
});

test('Workspace keeps the title in place with hidden frontmatter and preserves it during edits', async () => {
  const plain = '# Spring\n\nWalk';
  const tagged = '---\ntags: [trip]\n---\n\n' + plain;
  await withPage({ notes: [note('Plain.md'), { ...note('Tagged.md'), tags: ['trip'] }],
    documents: { 'Plain.md': plain, 'Tagged.md': tagged } }, async page => {
    const titleOffset = () => page.locator('.cm-note-title').evaluate(el =>
      el.getBoundingClientRect().top - el.closest('.cm-content').getBoundingClientRect().top);
    await layoutTick(page);
    const before = await titleOffset();
    await page.locator('.folder-tree .note-row[title="Tagged.md"]').click();
    await waitingForText(page, tagged);
    await layoutTick(page);
    assert.equal(await titleOffset(), before);
    // The first input can arrive before the browser fires selectionchange.
    const caret = await editor(page).evaluate(element => {
      element.focus();
      const selection = document.getSelection();
      return element.cmTile.root.view.posAtDOM(selection.focusNode, selection.focusOffset);
    });
    assert.equal(caret, tagged.indexOf('\n\nWalk'));
    await page.keyboard.insertText(' trip');
    await shell(page, 'toggle-source');
    assert.equal(await docText(page), tagged.replace('Spring', 'Spring trip'));
  });
});

test('Clicks below wrapped tags land on the requested character and the blank page stays writable', async () => {
  const tags = Array.from({ length: 20 }, (_, i) => 'destination-' + i);
  const text = '---\ntags: [' + tags.join(', ') + ']\n---\n\n# Spring\n\nWalk';
  await withPage({ platform: 'MacIntel', notes: [note('Plain.md'), { ...note('Tagged.md'), tags }],
    documents: { 'Tagged.md': text } }, async page => {
    await page.locator('.folder-tree .note-row[title="Tagged.md"]').click();
    await waitingForText(page, text);
    await page.locator('.tag-chip-name').last().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await layoutTick(page);
    const point = await editor(page).evaluate(element => {
      const view = element.cmTile.root.view;
      const rect = view.coordsAtPos(view.state.doc.length - 2);
      return { x: rect.left, y: (rect.top + rect.bottom) / 2 };
    });
    await page.mouse.click(point.x, point.y);
    await page.keyboard.insertText('中文');
    const edited = text.replace('Walk', 'Wa中文lk');
    assert.equal(await docText(page), edited);
    const bounds = await page.locator('.editor-mount .cm-scroller').boundingBox();
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height - 40);
    await page.keyboard.insertText('!');
    assert.equal(await docText(page), edited + '!');
  });
});

test('Workspace keeps the active editor when resizing mid-sentence', async () => {
  await withPage({ documents: { 'Startup.md': '# Spring\n' } }, async page => {
    await editor(page).focus();
    await page.keyboard.insertText(' trip');
    await page.setViewportSize({ width: 760, height: 600 });
    await layoutTick(page);
    assert.ok(await editor(page).isVisible());
    await page.keyboard.insertText(' notes');
    assert.equal(await docText(page), '# Spring trip notes\n');
    await page.locator('.back-to-list').click();
    await page.locator('.note-list').waitFor();
  });
});

test('Workspace matches the writing and reading columns at every page width', async () => {
  for (const width of ['compact', 'standard', 'wide']) {
    await withPage({ storage: { 'nolora.document-width': width }, documents: { 'Startup.md': '# Spring\n\nWalk' } }, async page => {
      await layoutTick(page);
      await page.locator('.document-view').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      const writing = await page.locator('.cm-note-title').boundingBox();
      await shell(page, 'read-mode');
      await page.locator('.document-title').waitFor();
      const firstFrame = await page.locator('.preview-scroller').evaluate(el => {
        const animations = el.getAnimations();
        for (const animation of animations) animation.currentTime = 0;
        const top = el.querySelector('.document-title').getBoundingClientRect().top;
        for (const animation of animations) animation.finish();
        return top;
      });
      assert.equal(Math.round(firstFrame), Math.round(writing.y), width);
      await layoutTick(page);
      const reading = await page.locator('.document-title').boundingBox();
      assert.equal(Math.round(writing.x), Math.round(reading.x), width);
      assert.equal(Math.round(writing.width), Math.round(reading.width), width);
      assert.equal(Math.round(writing.y), Math.round(reading.y), width);
    });
  }
});

function documentAt(path, text, revision = 'initial') {
  return {
    path, text, draftId: revision + '-' + path, editSeq: 0, baseRevision: revision,
    format: { bom: false, lineEnding: 'lf' }, writable: true, recovered: false, problem: null,
  };
}

function secondWorkspace(path = 'Welcome.md', text = '# Second welcome') {
  return {
    vault: {
      vaultId: 'second', sessionId: secondSession, name: 'Second', path: '/second', writable: true,
      preferences: { recent: [], favorites: [], folderOrder: [], lastPath: path, draftId: null },
    },
    document: documentAt(path, text, 'second-rev'), notice: null,
  };
}

/** Overrides a few IPC responses after startup, leaving all application code and other calls live. */
async function intercept(page, routes) {
  await page.evaluate(routes => {
    const host = window.__TAURI_INTERNALS__, original = host.invoke;
    const waiting = [];
    host.invoke = (command, args, options) => {
      const route = routes.find(route => command === route.command
        && (!route.where || Object.entries(route.where).every(([key, value]) => args?.[key] === value)));
      if (!route) return original(command, args, options);
      window.fixture.calls.push({ command, args: options?.headers ?? args });
      if (route.hold) return new Promise((resolve, reject) => { waiting.push({ command, resolve, reject }); });
      if (route.error) return Promise.reject(new Error(route.error));
      return Promise.resolve(route.result);
    };
    window.settleIpc = (command, result, error) => {
      const position = waiting.findIndex(item => item.command === command);
      if (position < 0) throw new Error('No pending ' + command);
      const [match] = waiting.splice(position, 1);
      if (error) match.reject(new Error(error));
      else match.resolve(result);
    };
  }, routes);
}

const settle = (page, command, result, error) => page.evaluate(
  ([command, result, error]) => window.settleIpc(command, result, error), [command, result, error],
);
const waitingForText = (page, text) => page.waitForFunction(
  text => document.querySelector('.cm-content')?.cmTile.root.view.state.doc.toString() === text, text,
);
const edit = (page, text) => editor(page).evaluate((element, text) => {
  const view = element.cmTile.root.view;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text } });
}, text);

test('UI05 · upload completion during a note switch copies the saved file link', async () => {
  const initial = '# A\n\nOriginal A';
  await withPage({ notes: [note('A.md'), note('B.md')], storage: tabs('A.md', 'B.md'), documents: { 'A.md': initial } }, async page => {
    await intercept(page, [
      { command: 'save_file_asset', hold: true },
      { command: 'read_doc', where: { path: 'B.md' }, hold: true },
      { command: 'plugin:clipboard-manager|write_text' },
    ]);
    await editor(page).evaluate(element => {
      const data = new DataTransfer();
      data.items.add(new File(['synthetic'], 'probe.txt', { type: 'text/plain' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await waitForCall(page, 'save_file_asset');
    await tab(page, 'B.md').click();
    await waitForCall(page, 'read_doc', 'path', 'B.md');
    await settle(page, 'save_file_asset', 'assets/probe.txt');
    await waitForCall(page, 'plugin:clipboard-manager|write_text', 'text', '[probe.txt](assets/probe.txt)');
    assert.equal(await docText(page), initial);
    await settle(page, 'read_doc', documentAt('B.md', '# B'));
    await waitingForText(page, '# B');
    await tab(page, 'A.md').click();
    await waitingForText(page, initial);
  });
});

test('UI06 · overlapping file checks apply the newest disk result', async () => {
  await withPage({ documents: { 'Startup.md': '# Initial' } }, async page => {
    await intercept(page, [{ command: 'disk_revision', result: 'external' }, { command: 'read_doc', hold: true }]);
    const update = () => page.evaluate(() => window.fixture.emit('library-changed', 'regression-vault'));
    await update();
    await waitForCall(page, 'read_doc');
    await update();
    await page.waitForFunction(() => window.fixture.calls.filter(item => item.command === 'read_doc').length === 2);
    await settle(page, 'read_doc', documentAt('Startup.md', '# Older', 'earlier'));
    await settle(page, 'read_doc', documentAt('Startup.md', '# Newer', 'external'));
    await waitingForText(page, '# Newer');
  });
});

test('UI06 · a disk check cannot reload an earlier revision after a local commit', async () => {
  const initial = '# Startup';
  await withPage({ documents: { 'Startup.md': initial } }, async page => {
    await intercept(page, [{ command: 'disk_revision', result: 'external' }, { command: 'read_doc', hold: true }]);
    await page.evaluate(() => window.fixture.emit('library-changed', 'regression-vault'));
    await waitForCall(page, 'read_doc');
    await edit(page, '\n\nlocal edit');
    await shell(page, 'save');
    await waitForCall(page, 'confirm_save');
    await page.locator('.crumb-status.clean').waitFor();
    await settle(page, 'read_doc', documentAt('Startup.md', '# Old snapshot', 'external'));
    await layoutTick(page);
    assert.equal(await docText(page), initial + '\n\nlocal edit');
  });
});

test('UI08, UI12 and UI42 · old library results cannot open notes after a switch', async t => {
  for (const scenario of ['draft list', 'queued tab', 'resolved link']) await t.test(scenario, async () => {
    await withPage({ notes: [note('Startup.md'), note('Shared.md')], storage: tabs('Startup.md', 'Shared.md') }, async page => {
      await intercept(page, [
        { command: 'list_drafts', hold: true },
        { command: 'open_vault', hold: true },
        { command: 'resolve_link', hold: true },
        { command: 'read_doc', where: { sessionId: secondSession }, result: documentAt('Shared.md', '# Wrong vault') },
        { command: 'render_preview', result: { html: '<p><a href="#" data-link="Shared.md">Internal link</a></p>' } },
      ]);
      if (scenario === 'draft list') {
        await page.locator('.workspace-trigger').click();
        await page.getByRole('menuitem', { name: 'Recover drafts' }).click();
        await waitForCall(page, 'list_drafts');
      } else if (scenario === 'resolved link') {
        await shell(page, 'read-mode');
        await page.getByRole('link', { name: 'Internal link' }).click();
        await waitForCall(page, 'resolve_link');
      }
      await shell(page, 'open-vault');
      await waitForCall(page, 'open_vault');
      if (scenario === 'queued tab') await tab(page, 'Shared.md').click();
      await settle(page, 'open_vault', secondWorkspace());
      await waitingForText(page, '# Second welcome');
      if (scenario === 'draft list') await settle(page, 'list_drafts', [{ path: 'Shared.md', id: 'old-draft' }]);
      if (scenario === 'resolved link') await settle(page, 'resolve_link', 'Shared.md');
      await layoutTick(page);
      assert.equal(await page.getByRole('dialog', { name: 'Recover drafts' }).count(), 0);
      assert.deepEqual((await calls(page, 'read_doc')).filter(item => item.args.sessionId === secondSession), []);
      assert.equal(await docText(page), '# Second welcome');
    });
  });
});

test('UI11 · a failed save leaves the active tab in place when close is cancelled', async () => {
  await withPage({ notes: [note('A.md'), note('B.md')], storage: tabs('A.md', 'B.md'), updateSaveError: true }, async page => {
    await edit(page, 'unsaved text');
    await tab(page, 'A.md').locator('.tab-close').click();
    await page.getByRole('button', { name: 'Continue editing' }).click();
    assert.match(await docText(page), /unsaved text/);
    assert.equal(await tab(page, 'A.md').getAttribute('aria-selected'), 'true');
    assert.equal(await tab(page, 'B.md').getAttribute('aria-selected'), 'false');
  });
});

test('UI11 · a tab closes after the user elects to keep the pending draft', async () => {
  await withPage({ notes: [note('A.md'), note('B.md')], storage: tabs('A.md', 'B.md'), updateSaveError: true }, async page => {
    await edit(page, 'keep this edit');
    await tab(page, 'A.md').locator('.tab-close').click();
    await page.getByRole('button', { name: 'Keep draft and continue' }).click();
    await waitForCall(page, 'read_doc', 'path', 'B.md');
    const checkpoint = (await calls(page, 'checkpoint_draft'))[0];
    assert.equal(checkpoint.args.snapshot.path, 'A.md');
    assert.match(checkpoint.args.snapshot.text, /keep this edit/);
    await tab(page, 'A.md').waitFor({ state: 'detached' });
    assert.equal(await tab(page, 'B.md').getAttribute('aria-selected'), 'true');
  });
});

test('Notifications remain available while a keyboard user is interacting with them', async () => {
  await withPage({}, async page => {
    await intercept(page, [{ command: 'plugin:clipboard-manager|write_text' }]);
    await page.clock.install();
    const more = page.getByRole('button', { name: 'More note actions' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Copy Markdown link' }).click();
    await page.waitForFunction(button => document.activeElement === button, await more.elementHandle());
    const toast = page.locator('.toast');
    await toast.getByRole('button').focus();
    await page.clock.fastForward(20000);
    assert.ok(await toast.isVisible());
    await editor(page).focus();
    await page.clock.fastForward(4000);
    await toast.waitFor({ state: 'detached' });
  });
});

test('UI13 · renaming a note saves its explicit self-link under the new name', async () => {
  const source = '# A\n\n[Back here](A.md#title) and [same](A#title)';
  await withPage({ notes: [{ ...note('A.md'), links: [{ wiki: false, target: 'A.md#title' }] }],
    documents: { 'A.md': source } }, async page => {
    await intercept(page, [{ command: 'rename_doc', result: {
      ...documentAt('Renamed.md', source), moveNotice: { code: 'io', message: 'Synthetic metadata write failure' },
    } }]);
    await page.locator('.current-crumb').click();
    await page.locator('#item-name').fill('Renamed');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForCall(page, 'save_doc');
    const expected = '# A\n\n[Back here](Renamed.md#title) and [same](Renamed#title)';
    assert.equal((await calls(page, 'save_doc'))[0].args.snapshot.text, expected);
    await waitingForText(page, expected);
    await page.getByText('Synthetic metadata write failure', { exact: true }).waitFor();
  });
});

test('UI13 · a renamed folder keeps links that leave and re-enter its subtree', async () => {
  const source = '# Note\n\n[Back here](../../Old/Nested/Note.md#title)';
  const path = 'Old/Nested/Note.md';
  await withPage({ notes: [note(path)], folders: ['Old', 'Old/Nested'], documents: { [path]: source } }, async page => {
    await page.locator('[data-folder-path="Old"] > .folder-row .folder-link').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
    await page.locator('#item-name').fill('New');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForCall(page, 'save_doc');
    const snapshot = (await calls(page, 'save_doc'))[0].args.snapshot;
    assert.equal(snapshot.path, 'New/Nested/Note.md');
    assert.equal(snapshot.text, '# Note\n\n[Back here](Note.md#title)');
  });
});

test('UI16 · a revision-only update preserves ties after changing sort', async () => {
  const first = note('Folder/A.md'), second = note('Folder/B.md');
  await withPage({ folders: ['Folder'], notes: [first, second] }, async page => {
    await page.locator('[data-folder-path="Folder"] > .folder-row .folder-link').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Show in list', exact: true }).click();
    const rows = page.locator('.note-rows .note-row');
    const order = ['Folder/A.md', 'Folder/B.md'];
    await rows.nth(1).waitFor();
    const readOrder = () => rows.evaluateAll(items => items.map(item => item.title));
    assert.deepEqual(await readOrder(), order);
    await page.evaluate(second => window.fixture.emit('note-changed', {
      sessionId: 'regression-vault', generation: 2, index: 1, note: { ...second, revision: 'new' },
    }), second);
    await layoutTick(page);
    const sort = page.locator('.list-header').getByRole('button', { name: /^(Sort|List options)$/ });
    for (const label of ['By note name', 'By last modified']) {
      await sort.click();
      await page.getByRole('menuitem', { name: label }).click();
    }
    assert.deepEqual(await readOrder(), order);
  });
});

test('UI20 and UI22 · All keeps body prose and handles failed metadata independently', async t => {
  for (const metadataFails of [false, true]) await t.test(metadataFails ? 'metadata fails' : 'metadata ready', async () => {
    const term = 'rare-token';
    const prose = 'title page containing ' + term;
    await withPage({ notes: [note('Notebook.md')], matches: { [term]: [
      { path: 'Notebook.md', line: 2, text: 'keywords: ' + term, frontMatter: true },
      { path: 'Notebook.md', line: 6, text: prose },
    ] } }, async page => {
      if (metadataFails) await intercept(page, [{ command: 'search_notes', error: 'synthetic metadata failure' }]);
      await shell(page, 'search');
      await page.getByRole('combobox').fill(term);
      const row = page.getByRole('option');
      await row.waitFor();
      assert.equal(await row.count(), 1);
      assert.ok((await row.innerText()).includes(prose));
    });
  });
});

test('IDX20 · NFC and Unicode case matching highlight original text and selection', async t => {
  for (const [query, match] of [['Café', 'Cafe\u0301'], ['Σ.', 'ς.']]) await t.test(query, async () => {
    const prose = 'leading ' + match;
    await withPage({ notes: [note('Notebook.md')], documents: { 'Notebook.md': '# Notebook\n\n' + prose },
      matches: { [query]: [{ path: 'Notebook.md', line: 3, text: prose }] } }, async page => {
      await shell(page, 'search-body');
      await page.getByRole('combobox').fill(query);
      const result = page.getByRole('option');
      assert.equal(await result.locator('mark').textContent(), match);
      await result.click();
      await page.getByRole('combobox').waitFor({ state: 'detached' });
      const selected = await editor(page).evaluate(element => {
        const { state } = element.cmTile.root.view;
        return state.sliceDoc(state.selection.main.from, state.selection.main.to);
      });
      assert.equal(selected, match);
    });
  });
});

const stats = path => ({ path, assetsDir: path + '/assets', notes: 1, folders: 0, images: 1, orphanImages: 1, totalBytes: 10 });
const openStorage = async page => {
  await page.locator('.sidebar-settings').click();
  await page.getByRole('button', { name: 'Storage & backup' }).click();
};

test('Ctrl+K finds available actions, leaves IME confirmation alone and opens the chosen dialog', async () => {
  await withPage({ platform: 'Win32', locale: 'zh-CN' }, async page => {
    await intercept(page, [{ command: 'list_versions', result: [] }]);
    await page.keyboard.press('Control+k');
    const box = page.getByRole('combobox');
    const palette = page.locator('.search-dialog');
    await palette.getByRole('button', { name: '全部', pressed: true }).waitFor();
    await box.fill('＞导出');
    assert.deepEqual(await palette.getByRole('option').allInnerTexts(), ['导出为 PDF', '导出为 HTML']);
    await box.press('ArrowDown');
    assert.equal(await palette.getByRole('option', { selected: true }).textContent(), '导出为 HTML');
    await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await palette.isVisible(), true);
    await box.fill('>历史');
    await box.press('Enter');
    await page.getByRole('dialog', { name: '历史版本' }).waitFor();
    assert.equal((await calls(page, 'start_search')).length, 0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await palette.getByRole('button', { name: '全部', pressed: true }).waitFor();
    await palette.getByRole('button', { name: '操作' }).click();
    await palette.getByRole('option', { name: /今天的日记/ }).getByText('Ctrl+Shift+D').waitFor();
    await box.fill('nothing matches this');
    await palette.getByText('没有匹配的操作').waitFor();
    await box.fill('Startup');
    await palette.getByRole('button', { name: '标题', exact: true }).click();
    await palette.getByRole('option', { name: /Startup/ }).click();
    assert.ok(await editor(page).isVisible());
  });
});

test('An empty library offers only applicable commands and reaching settings works from the keyboard', async () => {
  await withPage({ platform: 'Win32', notes: [] }, async page => {
    await page.keyboard.press('Control+k');
    const box = page.getByRole('combobox');
    await box.fill('>');
    await page.getByRole('option', { name: /New note/ }).waitFor();
    assert.equal(await page.getByRole('option', { name: /export|history/i }).count(), 0);
    await box.fill('>settings');
    await box.press('Enter');
    await page.locator('.settings-modal').waitFor();
  });
});

test('History previews exact restore counts, waits for a selected version and restores in one undo', async () => {
  const current = '# River\nToday\nEnd', earlier = '# River\nMorning\nEvening\nEnd';
  await withPage({ platform: 'Win32', documents: { 'Startup.md': current } }, async page => {
    await intercept(page, [
      { command: 'list_versions', result: ['current', 'earlier'].map((id, i) => ({ id, time: 1796000000000 - i * 80000, kind: 'save', bytes: 40 })) },
      { command: 'read_version', where: { id: 'current' }, result: current },
      { command: 'read_version', where: { id: 'earlier' }, hold: true },
    ]);
    await shell(page, 'history');
    const modal = page.locator('.history-modal');
    const action = modal.getByRole('button', { name: 'Restore this version' });
    await modal.getByText('Identical to current content').waitFor();
    assert.equal(await action.isDisabled(), true);
    await modal.getByRole('option').last().click();
    assert.equal(await action.isDisabled(), true);
    await settle(page, 'read_version', earlier);
    await modal.getByText('Restoring adds 2 lines and removes 1 line.').waitFor();
    await action.click();
    await waitingForText(page, earlier);
    await waitForCall(page, 'save_doc');
    assert.equal((await calls(page, 'save_doc')).at(-1).args.snapshot.text, earlier);
    await editor(page).press('Control+z');
    await waitingForText(page, current);
  });
});

test('Grouped version differences explain the replacement without claiming precise line counts', async () => {
  const lines = word => Array.from({ length: 2020 }, (_, i) => word + i).join('\n');
  await withPage({ documents: { 'Startup.md': lines('before') } }, async page => {
    await intercept(page, [{ command: 'list_versions', result: [{ id: 'v', time: 42, kind: 'save', bytes: 20000 }] },
      { command: 'read_version', result: lines('after') }]);
    await shell(page, 'history');
    await page.getByText('Restoring replaces the highlighted passages below.').waitFor();
    assert.equal(await page.locator('.history-modal .diff-add').count(), 2020);
  });
});

test('Restored path confirmation follows successful clipboard writes, handles retries and keeps its width', async () => {
  await withPage({ notes: [] }, async page => {
    const path = 'D:\\Notes\\Restored', command = 'plugin:clipboard-manager|write_text';
    await intercept(page, [{ command: 'vault_stats', result: stats('/fixture') }, { command: 'restore_backup', result: { path, files: 4 } }, { command, hold: true }]);
    await openStorage(page);
    await page.getByRole('button', { name: 'Restore from backup…' }).click();
    const button = page.locator('.settings-confirm').getByRole('button', { name: 'Copy path' });
    const before = (await button.boundingBox()).width;
    await button.click();
    await waitForCall(page, command, 'text', path);
    assert.equal(await page.getByRole('button', { name: 'Copied' }).count(), 0);
    await settle(page, command, null, 'Clipboard busy');
    await page.locator('.settings-storage-status').getByText(/Clipboard busy/).waitFor();
    await button.click();
    await settle(page, command);
    const copied = page.getByRole('button', { name: 'Copied', exact: true });
    await copied.waitFor();
    assert.equal((await copied.boundingBox()).width, before);
    assert.equal(await page.locator('.settings-storage-status').count(), 0);
    await button.waitFor();
  });
});

test('UI28 · a stale orphan scan cannot become a confirmation in a different library', async () => {
  await withPage({}, async page => {
    await intercept(page, [
      { command: 'vault_stats', where: { sessionId: secondSession }, result: stats('/second') },
      { command: 'vault_stats', result: stats('/fixture') },
      { command: 'orphan_images', hold: true },
      { command: 'open_vault', result: secondWorkspace() },
      { command: 'clean_orphan_images', result: 1 },
    ]);
    await openStorage(page);
    const review = page.getByRole('button', { name: 'Clean up…' });
    await review.click();
    await waitForCall(page, 'orphan_images', 'sessionId', 'regression-vault');
    await page.getByRole('button', { name: 'Change folder' }).click();
    await page.getByText('/second', { exact: true }).waitFor();
    await settle(page, 'orphan_images', ['assets/shared.png']);
    await layoutTick(page);
    const confirm = page.getByRole('alertdialog', { name: 'Move this image to the trash?' });
    assert.equal(await confirm.count(), 0);
    await review.click();
    await waitForCall(page, 'orphan_images', 'sessionId', secondSession);
    await settle(page, 'orphan_images', ['assets/current.png']);
    await confirm.getByText('assets/current.png', { exact: true }).waitFor();
    await confirm.getByRole('button', { name: 'Move to Trash' }).click();
    await waitForCall(page, 'clean_orphan_images', 'sessionId', secondSession);
    assert.deepEqual((await calls(page, 'clean_orphan_images'))[0].args.paths, ['assets/current.png']);
  });
});

test('UI29 · manual backup waits for the running backup and reports its failure', async () => {
  const storage = { 'nolora.backup.fixture': JSON.stringify({ enabled: true, dir: '/fixture-backup', last: 0 }) };
  await withPage({ storage }, async page => {
    await intercept(page, [{ command: 'backup_vault_to', hold: true }, { command: 'vault_stats', result: stats('/fixture') }]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await waitForCall(page, 'backup_vault_to');
    await openStorage(page);
    await page.getByRole('button', { name: 'Back up now' }).click();
    await layoutTick(page);
    assert.equal(await page.getByText('Backup complete.', { exact: true }).count(), 0);
    await settle(page, 'backup_vault_to', null, 'synthetic backup failure');
    await page.locator('.settings-storage-status').getByText(/synthetic backup failure/).waitFor();
    assert.equal((await calls(page, 'backup_vault_to')).length, 1);
  });
});

test('UI30 · a successful disk backup reports an unsaved editor buffer', async () => {
  const storage = { 'nolora.backup.fixture': JSON.stringify({ dir: '/fixture-backup' }) };
  await withPage({ storage, updateSaveError: true }, async page => {
    await intercept(page, [
      { command: 'backup_vault_to', result: { path: '/fixture-backup/notes.zip' } },
      { command: 'vault_stats', result: stats('/fixture') },
    ]);
    await edit(page, 'unsaved changes');
    await openStorage(page);
    await page.getByRole('button', { name: 'Back up now' }).click();
    const status = await page.locator('.settings-storage-status').textContent();
    assert.match(status, /Current edits could not be saved/);
    assert.match(status, /notes.zip/);
  });
});

test('UI31 · an indexed empty library clears obsolete inactive tabs', async () => {
  await withPage({ notes: [note('A.md'), note('B.md')], storage: tabs('A.md', 'B.md') }, async page => {
    await tab(page, 'B.md').waitFor();
    await intercept(page, [{ command: 'catalog', result: { notes: [], folders: [], generation: 2, indexing: false, skipped: 0 } }]);
    await page.evaluate(() => window.fixture.emit('library-changed', 'regression-vault'));
    await tab(page, 'B.md').waitFor({ state: 'detached' });
    assert.equal(await tab(page, 'A.md').getAttribute('aria-selected'), 'true');
  });
});

test('UI33 · a delayed relink offer is discarded after changing libraries', async () => {
  const peer = { ...note('Peer.md'), links: [{ target: 'A.md', wiki: false }] };
  await withPage({ notes: [note('A.md'), peer] }, async page => {
    const secondText = '# Peer in second\n\n[reference](A.md)';
    await intercept(page, [
      { command: 'rename_doc', result: documentAt('Renamed.md', '# A') },
      { command: 'read_doc', where: { path: 'Peer.md', peek: true }, hold: true },
      { command: 'open_vault', result: secondWorkspace('Peer.md', secondText) },
    ]);
    await page.locator('.current-crumb').click();
    await page.locator('#item-name').fill('Renamed');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await waitForCall(page, 'read_doc', 'path', 'Peer.md');
    await page.locator('#item-name').waitFor({ state: 'detached' });
    await shell(page, 'open-vault');
    await waitingForText(page, secondText);
    await settle(page, 'read_doc', documentAt('Peer.md', '[reference](A.md)'));
    await layoutTick(page);
    assert.equal(await page.getByRole('dialog', { name: 'Update links' }).count(), 0);
    assert.equal(await docText(page), secondText);
    assert.deepEqual((await calls(page, 'save_doc')).filter(item => item.args.sessionId === secondSession), []);
  });
});

test('MOD07 · recreated paths do not inherit previous multi-selection', async () => {
  await withPage({ notes: [note('A.md'), note('B.md')] }, async page => {
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const row = page.locator('.note-rows .note-row[title="B.md"]');
    await row.click({ modifiers: ['ControlOrMeta'] });
    assert.equal(await row.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => window.fixture.emit('catalog-patch', {
      sessionId: 'regression-vault', generation: 2, removed: ['B.md'], updated: [],
    }));
    await row.waitFor({ state: 'detached' });
    await page.evaluate(second => window.fixture.emit('catalog-patch', {
      sessionId: 'regression-vault', generation: 3, removed: [],
      updated: [{ index: 1, note: { ...second, revision: 'replacement' } }],
    }), note('B.md'));
    await row.waitFor();
    assert.notEqual(await row.getAttribute('aria-pressed'), 'true');
  });
});

test('Moving notes searches full paths and commits only the chosen destination', async () => {
  const from = 'Inbox/Weekly.md', to = 'Work/Archive/Weekly.md', other = 'Work/Archive/Other.md', text = '# Weekly\n';
  await withPage({ platform: 'Win32', folders: ['Inbox', 'Home', 'Home/Archive', 'Work', 'Work/Archive'],
    notes: [note(from), note('Inbox/Other.md')], documents: { [from]: text } }, async page => {
    await intercept(page, [
      { command: 'move_doc', where: { to }, result: documentAt(to, text) },
      { command: 'move_doc', where: { to: other }, result: documentAt(other, 'Test body\n') },
    ]);
    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    const rows = page.locator('.note-rows');
    await rows.getByRole('button', { name: /Weekly/ }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to…' }).click();
    const search = page.getByRole('combobox', { name: 'Search folders' });
    assert.ok(await search.evaluate(el => el === document.activeElement));
    assert.ok(await page.getByRole('option', { name: 'Inbox', exact: true }).isDisabled());
    await search.fill('archive');
    assert.equal(await page.getByRole('option').count(), 2);
    await search.press('ArrowDown');
    assert.equal(await page.getByRole('option', { selected: true }).getAttribute('aria-label'), 'Work/Archive');
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal((await calls(page, 'move_doc')).length, 0);
    await search.press('Enter');
    await waitForCall(page, 'move_doc', 'to', to);
    await search.waitFor({ state: 'hidden' });
    assert.equal(await docText(page), text);

    await rows.locator('.note-row[title="Inbox/Other.md"]').click({ modifiers: ['Shift'] });
    const moveSelection = page.locator('.selection-bar').getByRole('button', { name: 'Move to…' });
    await moveSelection.click();
    await page.getByRole('dialog', { name: 'Choose a folder for 2 notes' }).waitFor();
    await search.fill('missing folder');
    await page.getByText('No matching folders').waitFor();
    await search.press('Escape');
    assert.equal((await calls(page, 'move_doc')).length, 1);
    await moveSelection.click();
    await search.fill('Work\\Archive');
    await search.press('Enter');
    await waitForCall(page, 'move_doc', 'to', other);
    assert.deepEqual((await calls(page, 'move_doc')).map(call => call.args.to), [to, other]);
  });
});

test('The folder picker excludes descendants and disables collisions', async () => {
  await withPage({ platform: 'Win32', folders: ['Source', 'Source/Inner', 'Full', 'Full/Source', 'Empty'] }, async page => {
    await page.locator('[data-folder-path="Source"] > .folder-row .folder-link').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to', exact: true }).click();
    assert.equal(await page.getByRole('option', { name: 'Source/Inner' }).count(), 0);
    assert.ok(await page.getByRole('option', { name: 'Full', exact: true }).isDisabled());
    await page.getByRole('combobox').fill('Empty');
    await page.getByRole('option', { name: 'Empty', exact: true }).click();
    await waitForCall(page, 'change_folder', 'to', 'Empty/Source');
  });
});

test('Large folder pickers keep the active option mounted through scrolling, filtering and keyboard wrap', async () => {
  const paths = Array.from({ length: 3000 }, (_, i) => 'Destinations/D' + String(i).padStart(4, '0'));
  const last = paths.at(-1);
  await withPage({ platform: 'Win32', folders: ['Source', 'Destinations', ...paths] }, async page => {
    await page.locator('[data-folder-path="Source"] > .folder-row .folder-link').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Move to', exact: true }).click();
    const field = page.getByRole('combobox');
    const list = page.locator('.folder-choices');
    const selected = list.locator('[aria-selected="true"]');
    assert.ok(await list.getByRole('option').count() < 100);
    await field.press('ArrowUp');
    await page.waitForFunction(path => {
      const field = document.querySelector('.folder-search input');
      const item = document.getElementById(field.getAttribute('aria-activedescendant'));
      const bounds = document.querySelector('.folder-choices').getBoundingClientRect();
      return item?.getAttribute('aria-label') === path && item.getBoundingClientRect().bottom <= bounds.bottom + 1;
    }, last);
    assert.equal(await selected.getAttribute('aria-posinset'), await selected.getAttribute('aria-setsize'));
    await field.press('ArrowDown');
    assert.equal(await selected.getAttribute('aria-label'), 'Destinations');
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await list.getByRole('option', { name: last, exact: true }).waitFor();
    assert.ok(await list.getByRole('option').count() < 100);
    await field.fill('D2999');
    assert.equal(await selected.getAttribute('aria-setsize'), '1');
    await field.press('Enter');
    await waitForCall(page, 'change_folder', 'to', last + '/Source');
    const branch = page.locator('[data-folder-path="Destinations/D2998"] > .folder-row');
    const more = branch.locator('.folder-more');
    await more.focus();
    await page.waitForFunction(() => document.activeElement?.matches('[data-folder-path="Destinations/D2998"] .folder-more'));
    await page.keyboard.press('ArrowDown');
    await page.getByRole('menuitem', { name: 'Rename' }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.matches('[data-folder-path="Destinations/D2998"] .folder-more'));
    await branch.locator('.folder-link').press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Move to', exact: true }).click();
    await page.getByRole('combobox').waitFor();
    await page.keyboard.press('Escape');
    const touchMore = page.locator('[data-folder-path="Destinations/D2997"] > .folder-row .folder-more');
    await touchMore.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 });
    await page.getByRole('menuitem', { name: 'Rename' }).waitFor();
    await page.keyboard.press('Escape');
  });
});

test('Automatic backup only turns on after a directory is chosen, including legacy settings', async () => {
  await withPage({ notes: [], storage: { 'nolora.backup.fixture': JSON.stringify({ enabled: true, dir: '' }) } }, async page => {
    await intercept(page, [{ command: 'vault_stats', result: stats('/fixture') }, { command: 'pick_backup_dir', hold: true }]);
    await openStorage(page);
    const toggle = page.getByRole('switch', { name: /ZIP on a schedule/ });
    assert.equal(await toggle.isChecked(), false);
    await page.getByText('ZIP on a schedule', { exact: false }).click();
    await waitForCall(page, 'pick_backup_dir');
    assert.equal(await toggle.isChecked(), false);
    await settle(page, 'pick_backup_dir', null);
    await page.getByRole('switch', { name: /ZIP on a schedule/, disabled: false }).waitFor();
    assert.equal(await toggle.isChecked(), false);
    await toggle.press('Space');
    await page.waitForFunction(() => window.fixture.calls.filter(v => v.command === 'pick_backup_dir').length === 2);
    await settle(page, 'pick_backup_dir', '/fixture/Backups');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('nolora.backup.fixture')).dir === '/fixture/Backups');
    assert.ok(await toggle.isChecked());
    await toggle.press('Space');
    assert.equal(await toggle.isChecked(), false);
  });
});

test('Image hosting identifies the invalid field before sending a test upload', async () => {
  await withPage({}, async page => {
    await page.locator('.sidebar-settings').click();
    await page.getByRole('button', { name: 'Image hosting', exact: true }).click();
    await page.getByRole('radio', { name: /GitHub repository/ }).click();
    const repo = page.getByPlaceholder('username/note-images');
    await repo.fill('incomplete');
    await repo.press('Tab');
    await page.getByText('Enter the GitHub repository as owner/repo.').waitFor();
    assert.equal(await repo.getAttribute('aria-invalid'), 'true');
    await repo.fill('studio/notes');
    assert.equal(await repo.getAttribute('aria-invalid'), null);
    await page.getByRole('radio', { name: /Custom API/ }).click();
    await page.locator('#host-input-endpoint').fill('https://example.invalid/upload');
    const headers = page.locator('#host-input-headersJson');
    await headers.fill('{');
    await page.getByRole('button', { name: 'Test upload' }).click();
    assert.ok(await headers.evaluate(el => el === document.activeElement && !!document.getElementById(el.getAttribute('aria-describedby'))));
    await headers.fill('{}');
    assert.equal(await headers.getAttribute('aria-invalid'), null);
    await page.getByRole('radio', { name: /S3-compatible storage/ }).click();
    const endpoint = page.locator('#host-input-endpoint');
    await endpoint.fill('https://');
    await endpoint.press('Tab');
    await page.getByText('The S3 endpoint is invalid.').waitFor();
    await endpoint.fill('ftp://storage.example');
    assert.equal(await endpoint.getAttribute('aria-invalid'), 'true');
    await endpoint.fill('storage.example:9000/images');
    assert.equal(await endpoint.getAttribute('aria-invalid'), null);
  });
});
