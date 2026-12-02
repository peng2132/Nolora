import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCall, withPage } from './fixture.mjs';

const updater = { version: '0.1.1', target: null, manualInstall: false, restartAfterInstall: true };
const updateNotes = "## 更新内容\n\n- 改进打开笔记的速度。\n\n## What's new\n\n- **Faster note opening.**";

async function openUpdates(page) {
  await page.locator('.sidebar-settings').click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Software update', exact: true }).click();
  return settings;
}

async function checkInSettings(page) {
  const settings = await openUpdates(page);
  await settings.getByRole('button', { name: 'Check for updates' }).click();
  await settings.getByText('Nolora 0.1.2 is available.').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 1);
  return settings;
}

test('U16 · the bottom-left update card preserves editor focus and opens notes on request', async () => {
  await withPage({ updater, updateNotes }, async page => {
    const editor = page.locator('.cm-content');
    await editor.focus();
    const card = page.locator('.sidebar .update-card');
    await card.waitFor({ timeout: 10_000 });
    assert.match(await card.innerText(), /0\.1\.2/);
    assert.equal(await page.getByText('Faster note opening.').count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.locator('.toast').count(), 0);
    assert.ok(await editor.evaluate(node => document.activeElement === node));
    const sidebar = await page.locator('.sidebar').boundingBox();
    const position = await card.boundingBox();
    assert.ok(sidebar && position && position.x - sidebar.x < 24);
    assert.ok(sidebar.y + sidebar.height - (position.y + position.height) < 64);

    const notesButton = card.getByRole('button', { name: 'Release notes', exact: true });
    await notesButton.click();
    const details = page.getByRole('dialog', { name: 'Release notes', exact: true });
    await details.locator('strong').getByText('Faster note opening.').waitFor();
    assert.equal(await details.getByText('改进打开笔记的速度。').count(), 0);
    await page.keyboard.press('Escape');
    await details.waitFor({ state: 'detached' });
    await page.waitForFunction(button => document.activeElement === button, await notesButton.elementHandle(), { timeout: 3000 });
    await page.keyboard.press('Enter');
    await details.getByRole('button', { name: 'Later', exact: true }).click();
    await card.waitFor({ state: 'detached' });
    await details.waitFor({ state: 'detached' });
    const calls = () => page.evaluate(() => window.fixture.calls);
    assert.equal((await calls()).some(call => call.command === 'plugin:updater|download'), false);

    await editor.click();
    await page.keyboard.insertText('Update test edit');
    const updateSettings = await checkInSettings(page);
    await updateSettings.getByRole('button', { name: 'Release notes', exact: true }).click();
    await details.getByText('Faster note opening.').waitFor();
    await details.getByRole('button', { name: 'Install and restart' }).click();
    await waitForCall(page, 'finish_close', 'restart', true);
    const recorded = await calls();
    const saved = recorded.findIndex(call => call.command === 'save_doc' && call.args.snapshot.text.includes('Update test edit'));
    const installed = recorded.findIndex(call => call.command === 'plugin:updater|install');
    assert.ok(saved >= 0 && saved < installed);
  });
});

test('U16 · long release notes scroll independently of the keyboard-accessible actions', async () => {
  const longNotes = Array.from({ length: 45 }, (_, i) => '- Change ' + (i + 1)).join('\n');
  await withPage({ updater, updateNotes: longNotes, platform: 'Win32' }, async page => {
    await page.setViewportSize({ width: 700, height: 488 });
    const card = page.locator('.update-card:visible');
    await card.getByRole('button', { name: 'Release notes', exact: true }).click({ timeout: 10000 });
    const dialog = page.getByRole('dialog', { name: 'Release notes', exact: true });
    const region = dialog.getByRole('region', { name: 'Release notes', exact: true });
    await region.getByText('Change 45', { exact: true }).waitFor({ state: 'attached' });
    assert.deepEqual(await dialog.locator('.update-actions button').allTextContents(), ['Later', 'Install and restart']);
    const install = dialog.getByRole('button', { name: 'Install and restart' });
    const initial = await install.boundingBox();
    assert.ok(initial && initial.y + initial.height <= 488);
    await region.focus();
    await page.keyboard.press('End');
    await page.waitForFunction(node => node.scrollTop + node.clientHeight >= node.scrollHeight - 1, await region.elementHandle());
    assert.deepEqual(await install.boundingBox(), initial);
    await page.keyboard.press('Tab');
    assert.ok(await dialog.getByRole('button', { name: 'Later' }).evaluate(node => node === document.activeElement));
    await page.keyboard.press('Tab');
    assert.ok(await install.evaluate(node => node === document.activeElement));
  });
});

test('U17 · a failed save blocks the installer, and a retry reuses the verified download', async () => {
  await withPage({ updater, updateSaveError: true }, async page => {
    await page.locator('.cm-content').click();
    await page.keyboard.insertText('Keep this draft');
    const settings = await checkInSettings(page);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    const card = page.locator('.update-card');
    await card.getByRole('button', { name: 'Install and restart' }).click();
    await card.getByRole('alert').getByText(/Update failed/).waitFor();
    assert.equal(await page.locator('.toast').count(), 0);
    const commands = await page.evaluate(() => window.fixture.calls.map(call => call.command));
    assert.ok(commands.includes('save_doc'));
    assert.ok(!commands.includes('plugin:updater|install'));
    assert.ok(!commands.includes('finish_close'));

    await page.evaluate(() => window.fixture.allowSave());
    await card.getByRole('button', { name: 'Install and restart' }).click();
    await waitForCall(page, 'finish_close', 'restart', true);
    const after = await page.evaluate(() => window.fixture.calls.map(call => call.command));
    assert.equal(after.filter(command => command === 'plugin:updater|download').length, 1);
    assert.ok(after.indexOf('confirm_save') < after.indexOf('plugin:updater|install'));
  });
});

test('U18 · an MSI of unknown language opens the release for a manual upgrade', async () => {
  await withPage({ updater: { ...updater, target: 'windows-x86_64-msi-en-US', manualInstall: true, restartAfterInstall: false } }, async page => {
    const settings = await checkInSettings(page);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    const card = page.locator('.update-card');
    assert.equal(await card.getByRole('button', { name: 'Install and restart' }).count(), 0);
    await card.getByRole('button', { name: 'Release notes' }).click();
    const details = page.getByRole('dialog', { name: 'Release notes', exact: true });
    await details.getByText('This release does not include notes.').waitFor();
    await details.getByRole('button', { name: 'View release on GitHub' }).click();
    await waitForCall(page, 'open_external', 'url', 'https://github.com/peng2132/Nolora/releases/tag/v0.1.2');
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.command === 'plugin:updater|download')), false);
  });
});

test('U20 · signed Windows targets download, save and give restart to the installer', async t => {
  for (const [name, target] of [
    ['NSIS', null], ['English MSI', 'windows-x86_64-msi-en-US'], ['Simplified Chinese MSI', 'windows-x86_64-msi-zh-CN'],
  ]) await t.test(name, async () => {
    await withPage({ updater: { ...updater, target, restartAfterInstall: false }, holdUpdateDownload: true }, async page => {
      const settings = await checkInSettings(page);
      await settings.getByRole('button', { name: 'Close', exact: true }).click();
      const card = page.locator('.update-card');
      await card.getByRole('button', { name: 'Install and restart' }).click();
      await waitForCall(page, 'plugin:updater|download');
      await page.evaluate(() => {
        const { onEvent } = window.fixture.calls.find(call => call.command === 'plugin:updater|download').args;
        onEvent.onmessage({ event: 'Started', data: { contentLength: 100 } });
        onEvent.onmessage({ event: 'Progress', data: { chunkLength: 40 } });
      });
      const progress = card.getByRole('progressbar');
      await progress.waitFor();
      assert.equal(await progress.getAttribute('value'), '40');
      const editor = page.locator('.cm-content');
      await editor.click();
      await page.keyboard.insertText('typed while downloading');
      await page.evaluate(() => window.fixture.finish('plugin:updater|download', 'update', 82));
      await waitForCall(page, 'plugin:updater|install', 'restartAfterInstall', true);
      const calls = await page.evaluate(() => window.fixture.calls);
      assert.equal(calls.find(call => call.command === 'plugin:updater|check').args.target, target ?? undefined);
      const saved = calls.findIndex(call => call.command === 'save_doc' && call.args.snapshot.text.includes('typed while downloading'));
      const confirmed = calls.findIndex(call => call.command === 'confirm_save');
      const installed = calls.findIndex(call => call.command === 'plugin:updater|install');
      assert.ok(saved >= 0 && saved < confirmed && confirmed < installed);
      assert.equal(calls.filter(call => call.command === 'plugin:updater|download').length, 1);
      assert.ok(!calls.some(call => call.command === 'finish_close'));
    });
  });
});

test('U21 · release notes select the Chinese section and never load embedded images', async () => {
  const request = 'https://example.invalid/update-image.png';
  const notes = updateNotes.replace('的速度。', '的速度。\n\n![Image](' + request + ')');
  await withPage({ locale: 'zh-CN', updater, updateNotes: notes }, async (page, requests) => {
    await page.locator('.sidebar-settings').click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: '软件更新', exact: true }).click();
    await settings.getByRole('button', { name: '检查更新', exact: true }).click();
    await settings.getByText('Nolora 0.1.2 已发布。').waitFor();
    await settings.getByRole('button', { name: '发行说明', exact: true }).click();
    const details = page.getByRole('dialog', { name: '发行说明', exact: true });
    await details.getByText('改进打开笔记的速度。').waitFor();
    assert.equal(await details.getByText('Faster note opening.').count(), 0);
    assert.equal(await details.getByRole('region', { name: '发行说明' }).locator('img').count(), 0);
    assert.ok(!requests.includes(request));
  });
});

test('U22 · a rejected package download does not reach the installer and stays retryable', async () => {
  await withPage({ updater }, async page => {
    await page.evaluate(() => {
      const host = window.__TAURI_INTERNALS__;
      const invoke = host.invoke;
      let first = true;
      host.invoke = (command, args, options) => {
        if (command === 'plugin:updater|download' && first) {
          first = false;
          window.fixture.calls.push({ command, args });
          return Promise.reject(new Error('Fixture updater package rejected'));
        }
        return invoke(command, args, options);
      };
    });
    const settings = await checkInSettings(page);
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    const card = page.locator('.update-card');
    const install = card.getByRole('button', { name: 'Install and restart' });
    await install.click();
    await card.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.command === 'plugin:updater|install')), false);
    await install.click();
    await waitForCall(page, 'plugin:updater|install');
    assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.command === 'plugin:updater|download').length), 2);
  });
});

test('U23 · the update reminder leaves the whole editor visible in a narrow Windows window', async () => {
  await withPage({ updater, updateNotes, platform: 'Win32' }, async page => {
    await page.setViewportSize({ width: 700, height: 488 });
    await page.locator('.note-list').getByText('Startup', { exact: true }).click();
    const editor = page.locator('.work-area');
    const card = page.locator('.update-card:visible');
    await card.waitFor({ timeout: 10_000 });
    const [editorBounds, cardBounds] = await Promise.all([editor.boundingBox(), card.boundingBox()]);
    assert.ok(cardBounds.y >= editorBounds.y + editorBounds.height);
    assert.ok(cardBounds.y + cardBounds.height <= 488);

    await card.getByRole('button', { name: 'Release notes', exact: true }).click();
    await page.getByRole('dialog', { name: 'Release notes', exact: true }).getByText('Faster note opening.').waitFor();
    await page.keyboard.press('Escape');
    await card.getByRole('button', { name: 'Later', exact: true }).click();
    assert.equal((await editor.boundingBox()).height, 488);
  });
});

test('U19 · software update settings link local builds to release downloads', async () => {
  await withPage({}, async page => {
    const settings = await openUpdates(page);
    assert.equal(await settings.getByRole('button', { name: 'GitHub repository', exact: true }).count(), 0);
    await settings.getByRole('button', { name: 'View release on GitHub', exact: true }).click();
    await waitForCall(page, 'open_external', 'url', 'https://github.com/peng2132/Nolora/releases');
    assert.equal(await page.getByRole('dialog').count(), 1);
  });
});
