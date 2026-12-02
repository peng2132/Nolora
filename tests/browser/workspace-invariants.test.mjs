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
