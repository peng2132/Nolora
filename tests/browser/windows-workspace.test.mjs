import assert from 'node:assert/strict';
import test from 'node:test';
import { note, waitForCall, withPage } from './fixture.mjs';

test('U24 Windows keeps the folder tree at notebook widths and the editor reachable with wide saved panes', async () => {
  await withPage({ platform: 'Win32', storage: { 'nolora.sidebar-width': '420', 'nolora.list-width': '480' } }, async page => {
    assert.equal(await page.locator('.cm-scroller').evaluate(el => getComputedStyle(el).fontSize), '17px');
    await page.setViewportSize({ width: 1048, height: 780 });
    const sidebar = page.locator('#library-navigation');
    await sidebar.waitFor();
    await sidebar.getByRole('button', { name: 'Search notes' }).click();
    await page.locator('.search-dialog input').waitFor();
    await page.keyboard.press('Escape');
    await sidebar.getByRole('button', { name: 'All notes', exact: true }).click();
    await sidebar.waitFor({ state: 'hidden' });
    const editor = page.locator('.work-area');
    assert.ok((await editor.boundingBox()).width >= 420);
    await page.setViewportSize({ width: 1440, height: 820 });
    await sidebar.waitFor();
    assert.ok((await editor.boundingBox()).width >= 420);
    await page.setViewportSize({ width: 800, height: 530 });
    await sidebar.waitFor({ state: 'hidden' });
    await page.locator('.list-sidebar-toggle:visible, .sidebar-reopen:visible').first().click();
    await sidebar.waitFor();
    await page.keyboard.press('Escape');
    await sidebar.waitFor({ state: 'hidden' });
  });
});

for (const [locale, searchLabel] of [['zh-CN', '搜索笔记'], ['fr', 'Rechercher des notes']]) {
  test(`Sidebar search reserves a row and fits the ${locale} label at the minimum width`, () => withPage({ platform: 'Win32', locale }, async page => {
    const sidebar = page.locator('#library-navigation');
    const search = sidebar.getByRole('button', { name: searchLabel, exact: true });
    const tools = sidebar.locator('.sidebar-top-actions');
    const shortcut = search.locator('kbd');
    const label = search.locator('span');
    for (const key of ['Home', 'End']) {
      await page.locator('.pane-resizer-sidebar').press(key);
      await page.waitForFunction(width => document.querySelector('#library-navigation').getBoundingClientRect().width === width,
        key === 'Home' ? 184 : 420);
      const actions = await tools.boundingBox();
      const field = await search.boundingBox();
      assert.ok(field.y >= actions.y + actions.height, 'the actions must leave a full row for search');
      assert.ok(await label.evaluate(el => el.scrollWidth <= el.clientWidth), 'the whole label must fit');
      const text = await label.boundingBox();
      assert.ok(text.y >= field.y && text.y + text.height <= field.y + field.height, 'wrapped text must fit inside the button');
      assert.equal(await shortcut.isVisible(), key === 'End');
    }
    await search.click();
    await page.getByRole('combobox').waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox').waitFor();
  }));
}

test('The insert menu opens from a plus icon and returns focus to the editor', async () => {
  await withPage({ platform: 'Win32', locale: 'zh-CN' }, async page => {
    const insert = page.locator('#markdown-format-toolbar button[aria-haspopup="dialog"]').first();
    assert.equal((await insert.innerText()).trim(), '');
    assert.equal(await insert.getAttribute('aria-label'), '插入内容');
    await insert.hover();
    await page.getByRole('tooltip', { name: '插入内容' }).waitFor();
    await insert.focus();
    await page.keyboard.press('Enter');
    await page.locator('.insert-menu input').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.matches('.cm-content'));
  });
});

test('Ctrl+K can reopen search while its focused input is animating out', async () => {
  await withPage({ platform: 'Win32', motion: true, storage: { 'nolora.intro': 'seen' } }, async page => {
    await page.addStyleTag({ content: '.search-dialog[data-state="closed"] { animation-duration: 2s; }' });
    await page.locator('.sidebar-search').click();
    const input = page.locator('.search-dialog input');
    await input.fill('Start');
    await page.getByRole('option', { name: /Startup/ }).waitFor();
    await input.press('Escape');
    await page.locator('.search-dialog[data-state="closed"] input').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.search-dialog .search-result').count(), 1);
    await page.keyboard.press('Control+k');
    await page.locator('.search-dialog[data-state="open"] input').waitFor();
    await page.waitForFunction(() => document.activeElement?.matches('.search-dialog input') && !document.activeElement.value);
    await page.keyboard.press('Control+k');
    await page.locator('.search-dialog[data-state="closed"]').waitFor({ state: 'attached' });
  });
});

test('Windows notebook and list menus open from the header and closing the list keeps the note open', async () => {
  await withPage({ platform: 'Win32', locale: 'zh-CN', vaultName: '山野手记', cancelFirstPick: true,
    notes: [{ ...note('Bravo.md'), modified: 2 }, { ...note('Alpha.md'), modified: 1 }],
    documents: { 'Bravo.md': '山路上的观察记录' } }, async page => {
    const library = page.getByRole('button', { name: '山野手记', exact: true });
    await page.locator('.pane-resizer-sidebar').press('Home');
    await page.waitForFunction(() => document.querySelector('.sidebar').offsetWidth === 184);
    assert.ok(await library.locator('.library-name').evaluate(el => el.scrollWidth <= el.clientWidth));
    await library.press('Enter');
    await page.getByRole('menuitem', { name: '打开笔记库…' }).click();
    await waitForCall(page, 'open_vault');

    const all = page.getByRole('button', { name: '全部笔记', exact: true });
    await all.click();
    const options = page.getByRole('button', { name: '列表选项' });
    const rows = page.locator('.note-rows .note-title');
    for (const [sort, expected] of [['按笔记名称', ['Alpha', 'Bravo']], ['按最近修改', ['Bravo', 'Alpha']]]) {
      await options.press('Enter');
      await page.getByRole('menuitem', { name: sort }).press('Enter');
      assert.deepEqual(await rows.allTextContents(), expected);
    }
    await options.press('Enter');
    await page.getByRole('menu').press('Escape');
    assert.ok(await options.evaluate(el => el === document.activeElement));
    await options.click();
    await page.getByRole('menuitem', { name: '关闭列表' }).click();
    await page.locator('.note-list').waitFor({ state: 'hidden' });
    assert.match(await page.locator('.cm-content').innerText(), /山路上的观察记录/);
    await all.click();
    await page.locator('.note-rows .note-row.active[title="Bravo.md"]').waitFor();
  });
});

test('Windows creates the first note directly from the list header', async () => {
  await withPage({ platform: 'Win32', locale: 'zh-CN', notes: [] }, async page => {
    await page.getByRole('button', { name: '全部笔记', exact: true }).click();
    const create = page.locator('.list-header').getByRole('button', { name: '新建笔记', exact: true });
    assert.equal(await create.innerText(), '新建');
    await create.click();
    await page.locator('.cm-content').waitFor();
    await page.locator('.note-rows .note-row.active[title="未命名.md"]').waitFor();
    assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.command === 'save_doc').length), 1);
  });
});

test('Windows keeps template creation and the list title usable at minimum width with the sidebar hidden', async () => {
  const template = '模板/读书卡.md';
  await withPage({ platform: 'Win32', locale: 'zh-CN', notes: [note('随笔.md'), note(template)],
    folders: ['模板'], documents: { [template]: '# {{title}}\n\n摘录与读后感' } }, async page => {
    await page.getByRole('button', { name: '全部笔记', exact: true }).click();
    await page.locator('.pane-resizer-list').press('Home');
    await page.waitForFunction(() => document.querySelector('.note-list').offsetWidth === 200);
    await page.locator('.sidebar-top-actions').getByRole('button', { name: '收起侧边栏' }).click();
    const bar = page.locator('.list-header');
    await bar.locator('.list-sidebar-toggle').waitFor();
    assert.ok(await bar.getByRole('heading', { name: '全部笔记' }).evaluate(el => el.scrollWidth <= el.clientWidth));
    const create = bar.getByRole('button', { name: '新建笔记', exact: true });
    const templates = bar.getByRole('button', { name: '从模板新建…' });
    assert.ok(await create.isVisible());
    await templates.press('Enter');
    await page.getByRole('menuitem', { name: '读书卡' }).press('Enter');
    await page.locator('.note-rows .note-row.active[title="未命名.md"]').waitFor();
    assert.match(await page.locator('.cm-content').innerText(), /摘录与读后感/);
  });
});

test('U25 Windows note tabs precede the document toolbar and keep their keyboard and pointer actions', async () => {
  const first = 'One.md', second = 'Two.md';
  await withPage({ platform: 'Win32', notes: [note(first), note(second)],
    storage: { 'nolora.tabs.fixture': JSON.stringify([{ path: first }, { path: second }]) } }, async page => {
    const tabs = page.getByRole('tablist');
    const toolbar = page.locator('.work-area > .workspace-toolbar');
    const strip = await tabs.boundingBox();
    assert.ok(strip.y + strip.height <= (await toolbar.boundingBox()).y);
    // Restoring the tab strip changes the toolbar color on the next paint.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const background = el => getComputedStyle(el).backgroundColor;
    assert.equal(await tabs.evaluate(background), await page.locator('.sidebar').evaluate(background));
    assert.equal(await toolbar.evaluate(background), await page.locator('.cm-editor').evaluate(background));
    await tabs.getByRole('tab', { selected: true }).focus();
    await page.keyboard.press('ArrowRight');
    await tabs.locator('[aria-selected="true"][title="Two.md"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.title), second);
    await page.keyboard.press('ArrowRight');
    await tabs.locator('[aria-selected="true"][title="One.md"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.title), first);
    await tabs.locator('[title="Two.md"]').getByRole('button').click();
    await tabs.waitFor({ state: 'hidden' });
    await page.locator('.cm-content').waitFor();
  });
});

test('Windows keeps long library names clear of the actions and distinguishes the writing surface in both themes', async () => {
  const vaultName = '城市自然观察与步行路线记录手册';
  await withPage({ platform: 'Win32', locale: 'zh-CN', vaultName, storage: { 'nolora.font-size': '19', 'nolora.theme': 'system' } }, async page => {
    await page.locator('.pane-resizer-sidebar').press('Home');
    await page.waitForFunction(() => document.querySelector('#library-navigation').getBoundingClientRect().width === 184);
    const library = page.getByRole('button', { name: vaultName });
    const name = await library.boundingBox();
    const actions = await page.locator('.sidebar-top-actions').boundingBox();
    assert.ok(name.x + name.width <= actions.x);
    await library.press('Enter');
    await page.getByRole('menu').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '全部笔记', exact: true }).click();
    const frames = [];
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await page.locator('html[data-theme="' + colorScheme + '"]').waitFor();
      const [sidebar, toolbar, navigation, notes, editor] = await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return ['.sidebar', '.workspace-toolbar', '.sidebar-scroll', '.note-rows', '.cm-editor']
          .map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor);
      });
      assert.equal(sidebar, toolbar);
      assert.notEqual(navigation, notes);
      assert.notEqual(notes, editor);
      frames.push(sidebar);
      assert.equal(await page.locator('.cm-scroller').evaluate(el => getComputedStyle(el).fontSize), '19px');
      assert.match(await library.evaluate(el => getComputedStyle(el).fontFamily), /Segoe UI Variable/);
    }
    assert.notEqual(frames[0], frames[1]);
    await page.emulateMedia({ forcedColors: 'active' });
    const selected = page.locator('.note-rows .note-row.active');
    assert.equal(await selected.evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
    await page.emulateMedia({ forcedColors: 'none', colorScheme: 'light' });
    await page.locator('.sidebar-settings').click();
    const themes = page.getByRole('radiogroup', { name: '显示模式' });
    await themes.getByText('深色', { exact: true }).click();
    await page.locator('html[data-theme="dark"]').waitFor();
    await themes.getByRole('radio', { name: '深色' }).press('ArrowRight');
    assert.ok(await themes.getByRole('radio', { name: '跟随系统' }).isChecked());
    await page.locator('html[data-theme="light"]').waitFor();
  });
});
