import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCall, withPage } from './fixture.mjs';

const updater = { version: '0.1.1', target: null, manualInstall: false, restartAfterInstall: true };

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

test('U16 · the update indicator leaves editor focus alone and installation waits for consent', async () => {
  await withPage({ updater }, async page => {
    const editor = page.locator('.cm-content');
    await editor.focus();
    const indicator = page.locator('.sidebar-settings[data-update-available]');
    await indicator.waitFor({ timeout: 10_000 });
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.locator('.toast').count(), 0);
    assert.ok(await editor.evaluate(node => document.activeElement === node));

    const settings = await openUpdates(page);
    await settings.getByText('Nolora 0.1.2 is available.').waitFor();
    await settings.getByRole('button', { name: 'Later', exact: true }).click();
    await settings.getByText('Nolora 0.1.2 is available.').waitFor();
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await indicator.waitFor({ state: 'detached' });
    const calls = () => page.evaluate(() => window.fixture.calls);
    assert.equal((await calls()).some(call => call.command === 'plugin:updater|download'), false);

    await editor.click();
    await page.keyboard.insertText('Update test edit');
    const updateSettings = await checkInSettings(page);
    await updateSettings.getByRole('button', { name: 'Release notes', exact: true }).click();
    await waitForCall(page, 'open_external', 'url', 'https://github.com/peng2132/Nolora/releases/tag/v0.1.2');
    await updateSettings.getByRole('button', { name: 'Install and restart' }).click();
    await waitForCall(page, 'finish_close', 'restart', true);
    const recorded = await calls();
    const saved = recorded.findIndex(call => call.command === 'save_doc' && call.args.snapshot.text.includes('Update test edit'));
    const installed = recorded.findIndex(call => call.command === 'plugin:updater|install');
    assert.ok(saved >= 0 && saved < installed);
  });
});

test('U17 · an update pauses when the active note cannot be saved', async () => {
  await withPage({ updater, updateSaveError: true }, async page => {
    await page.locator('.cm-content').click();
    await page.keyboard.insertText('Keep this draft');
    const settings = await checkInSettings(page);
    await settings.getByRole('button', { name: 'Install and restart' }).click();
    await settings.getByRole('alert').getByText(/Update failed/).waitFor();
    assert.equal(await page.locator('.toast').count(), 0);
    const commands = await page.evaluate(() => window.fixture.calls.map(call => call.command));
    assert.ok(commands.includes('save_doc'));
    assert.ok(!commands.includes('plugin:updater|install'));
    assert.ok(!commands.includes('finish_close'));
  });
});

test('U18 · an MSI of unknown language opens the release for a manual upgrade', async () => {
  await withPage({ updater: { ...updater, target: 'windows-x86_64-msi-en-US', manualInstall: true, restartAfterInstall: false } }, async page => {
    const settings = await checkInSettings(page);
    assert.equal(await settings.getByRole('button', { name: 'Install and restart' }).count(), 0);
    await settings.getByRole('button', { name: 'View release on GitHub' }).click();
    await waitForCall(page, 'open_external', 'url', 'https://github.com/peng2132/Nolora/releases/tag/v0.1.2');
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.command === 'plugin:updater|download')), false);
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
