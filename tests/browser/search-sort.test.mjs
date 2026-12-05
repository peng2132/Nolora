import assert from 'node:assert/strict';
import test from 'node:test';
import { note, withPage } from './fixture.mjs';

const search = page => page.locator('.sidebar-search');
const editor = page => page.locator('.cm-content');
const folder = (page, path) => page.locator('[data-folder-path="' + path + '"] > .folder-row .folder-link');

test('All search expands a note in place and jumps to each additional match', async () => {
  const first = note('Work/Draft.md'), second = note('Work/Outline.md');
  const source = '# Draft\n\nFirst marker.\n\nSecond marker.\n\nThird marker.\n';
  const matches = source.split('\n').flatMap((text, index) =>
    text.includes('marker') ? [{ path: first.path, line: index + 1, text }] : []);
  const spec = { notes: [first, second], folders: ['Work'], documents: { [first.path]: source },
    matches: { marker: [...matches, { path: second.path, line: 2, text: 'Different note marker.' }],
      other: [{ path: second.path, line: 4, text: 'One other match.' }] } };

  await withPage(spec, async page => {
    const input = page.getByRole('combobox');
    const results = page.locator('.search-results');
    const more = results.getByRole('button', { name: '2 more matches', exact: true });
    const activeLine = () => editor(page).evaluate(el => {
      const state = el.cmTile.root.view.state;
      return state.doc.lineAt(state.selection.main.from).number;
    });
    const query = async () => {
      await search(page).click();
      await input.fill('marker');
      await more.waitFor();
    };

    await query();
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
    assert.equal(await results.getByText('Second marker.').count(), 0);
    await more.click();
    assert.equal(await results.getByRole('button', { name: 'Collapse matches' }).getAttribute('aria-expanded'), 'true');
    assert.equal(await results.locator('.search-result').count(), 4);
    assert.equal(await page.locator('.search-total').textContent(), '2 notes');
    await input.press('ArrowDown');
    await input.press('Enter');
    await input.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const state = document.querySelector('.cm-content').cmTile.root.view.state;
      return state.doc.lineAt(state.selection.main.from).number === 5;
    });
    assert.equal(await activeLine(), 5);

    await query();
    for (let i = 0; i < 10 && !(await more.evaluate(el => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    assert.ok(await more.evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    await results.getByText('Third marker.').click();
    await input.waitFor({ state: 'hidden' });
    assert.equal(await activeLine(), 7);

    await query();
    await more.click();
    await results.getByRole('button', { name: 'Collapse matches' }).click();
    assert.equal(await results.getByText('Second marker.').count(), 0);
    await more.click();
    await input.fill('other');
    await results.getByText('One other match.').waitFor();
    await input.fill('marker');
    await more.waitFor();
    assert.equal(await more.getAttribute('aria-expanded'), 'false');
  });
});

test('Escape returns focus to the search button, the editor caret, and the compact drawer', async () => {
  await withPage({ platform: 'Win32' }, async page => {
    const input = page.getByRole('combobox');
    const dismiss = async () => {
      await input.press('Escape');
      await input.waitFor({ state: 'hidden' });
    };
    await search(page).click();
    await dismiss();
    await page.locator('.sidebar-search:focus').waitFor();

    await editor(page).focus();
    await editor(page).press('End');
    const caret = await editor(page).evaluate(el => el.cmTile.root.view.state.selection.main.head);
    await page.keyboard.press('Control+k');
    await input.waitFor();
    await dismiss();
    await page.locator('.cm-content:focus').waitFor();
    assert.equal(await editor(page).evaluate(el => el.cmTile.root.view.state.selection.main.head), caret);

    await page.setViewportSize({ width: 850, height: 700 });
    await page.getByRole('button', { name: 'Show sidebar' }).filter({ visible: true }).first().click();
    await search(page).click();
    await dismiss();
    await page.locator('.sidebar-search:focus').waitFor();
    assert.equal(await search(page).isVisible(), true);
  });
});

test('Folders inherit global sorting and keep independent overrides after reload and rename', async () => {
  const folders = ['Work', 'Home', 'Work/Archive', 'Home/Archive'];
  const notes = [note('Start.md'), ...folders.slice(2).flatMap(path => [
    { ...note(path + '/Zebra.md'), modified: 80 },
    { ...note(path + '/Apricot.md'), modified: 40 },
  ])];

  await withPage({ platform: 'Win32', folders, notes }, async page => {
    const sort = page.locator('.list-header').getByRole('button', { name: 'List options' });
    async function choose(label) {
      await sort.click();
      await page.getByRole('menuitemradio', { name: label, exact: true }).click();
    }
    async function show(path) {
      const parent = path.split('/')[0];
      if ((await folder(page, parent).getAttribute('aria-expanded')) !== 'true') await folder(page, parent).click();
      await folder(page, path).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Show in list' }).click();
      await expectFirst(path + '/Apricot.md', path + '/Zebra.md');
    }
    const rows = page.locator('.note-rows .note-row');
    async function expectFirst(...paths) {
      await rows.first().waitFor();
      assert.ok(paths.includes(await rows.first().getAttribute('title')));
    }

    await page.getByRole('button', { name: 'All notes', exact: true }).click();
    await choose('By note name');
    await show('Work/Archive');
    await expectFirst('Work/Archive/Apricot.md');
    await choose('By last modified');
    await expectFirst('Work/Archive/Zebra.md');
    await show('Home/Archive');
    await expectFirst('Home/Archive/Apricot.md');
    await sort.click();
    assert.equal(await page.getByRole('menuitemradio', { name: 'Follow global sort' }).getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Escape');

    await page.reload();
    await editor(page).waitFor();
    await show('Work/Archive');
    await expectFirst('Work/Archive/Zebra.md');
    await folder(page, 'Work/Archive').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Rename/ }).click();
    const rename = page.getByRole('dialog').getByRole('textbox');
    await rename.fill('Saved');
    await rename.press('Enter');
    await page.getByRole('heading', { name: 'Saved', exact: true }).waitFor();
    await expectFirst('Work/Saved/Zebra.md');
    await choose('Follow global sort');
    await expectFirst('Work/Saved/Apricot.md');
  });
});
