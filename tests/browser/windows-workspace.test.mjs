import assert from 'node:assert/strict';
import test from 'node:test';
import { note, withPage } from './fixture.mjs';

test('U24 Windows keeps the folder tree at notebook widths and the editor reachable with wide saved panes', async () => {
  await withPage({ platform: 'Win32', storage: { 'nolora.sidebar-width': '420', 'nolora.list-width': '480' } }, async page => {
    await page.setViewportSize({ width: 1048, height: 780 });
    const sidebar = page.locator('#library-navigation');
    await sidebar.waitFor();
    const header = sidebar.locator('header');
    await header.getByRole('button', { name: 'Search notes' }).click();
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
