import assert from 'node:assert/strict';
import test from 'node:test';
import { note, withPage } from './fixture.mjs';

test('U24 Windows keeps the folder tree at notebook widths and the editor reachable with wide saved panes', async () => {
  await withPage({ platform: 'Win32', storage: { 'nolora.sidebar-width': '420', 'nolora.list-width': '480' } }, async page => {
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

test('U25 Windows note tabs precede the document toolbar and keep their keyboard and pointer actions', async () => {
  const first = 'One.md', second = 'Two.md';
  await withPage({ platform: 'Win32', notes: [note(first), note(second)],
    storage: { 'nolora.tabs.fixture': JSON.stringify([{ path: first }, { path: second }]) } }, async page => {
    const tabs = page.getByRole('tablist');
    const toolbar = page.locator('.work-area > .workspace-toolbar');
    const strip = await tabs.boundingBox();
    assert.ok(strip.y + strip.height <= (await toolbar.boundingBox()).y);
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
