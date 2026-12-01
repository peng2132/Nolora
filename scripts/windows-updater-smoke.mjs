import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const { APPDATA, RUNNER_TEMP, NOLORA_SMOKE_APP, FROM_VERSION, TO_VERSION, INSTALLER } = process.env;
assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32' && APPDATA && RUNNER_TEMP && NOLORA_SMOKE_APP &&
  FROM_VERSION && TO_VERSION && INSTALLER, 'Run with the Windows in-app update smoke workflow.');

const endpoint = 'http://127.0.0.1:39148';
const appData = join(APPDATA, 'app.nolora.desktop');
const vaultId = randomUUID();
const data = join(appData, 'libraries', vaultId);
const folder = join(RUNNER_TEMP, 'NoloraUpdateVault');
await mkdir(data, { recursive: true });
await mkdir(folder, { recursive: true });
const path = await realpath(folder);
const note = 'Smoke.md';
const marker = 'Synthetic text entered before applying an update.';
const notePath = join(path, note);
await writeFile(notePath, '# Windows update smoke\n\n');
await writeFile(join(appData, 'language.json'), JSON.stringify('en'));
await writeFile(join(appData, 'libraries.json'), JSON.stringify({
  active: vaultId,
  locations: [{ id: vaultId, identity: win32.toNamespacedPath(path).toLowerCase(), path }],
}));
await writeFile(join(data, 'preferences.json'), JSON.stringify({
  recent: [note], favorites: [], lastPath: note, draftId: null,
}));

async function until(description, timeout, check) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) { lastError = error; }
    await delay(350);
  }
  throw new Error('Timed out waiting for ' + description, { cause: lastError });
}

async function openWebView() {
  await until('Nolora WebView2', 90_000, async () => {
    const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1500) });
    return (await response.json()).some(target => target.type === 'page' && /tauri\.localhost/.test(target.url));
  });
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 10_000 });
  const page = browser.contexts().flatMap(context => context.pages()).find(page => /tauri\.localhost/.test(page.url()));
  assert.ok(page, 'No Nolora page in WebView2');
  page.setDefaultTimeout(12_000);
  await page.waitForFunction(() => typeof window.__TAURI_INTERNALS__?.invoke === 'function');
  return { browser, page };
}

async function info(page) {
  return page.evaluate(() => window.__TAURI_INTERNALS__.invoke('update_info'));
}

const old = spawn(NOLORA_SMOKE_APP, [], { stdio: 'ignore' });
const oldExit = new Promise((resolve, reject) => { old.once('exit', resolve); old.once('error', reject); });
let previous, updated;
try {
  previous = await openWebView();
  const installed = await info(previous.page);
  assert.equal(installed?.version, FROM_VERSION);
  assert.equal(installed.manualInstall, false, 'Installed package must support an in-app update');
  assert.equal(installed.target, INSTALLER === 'nsis' ? null : 'windows-x86_64-msi-' + INSTALLER);
  await previous.page.locator('.cm-content').click();
  await previous.page.keyboard.press('Control+End');
  await previous.page.keyboard.insertText(marker);

  await previous.page.locator('.sidebar-settings').click();
  const settings = previous.page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Software update', exact: true }).click();
  const found = settings.getByText('Nolora ' + TO_VERSION + ' is available.', { exact: true });
  await found.waitFor({ timeout: 30_000 });
  await settings.getByRole('button', { name: 'Install and restart', exact: true }).click();
  await until('the old app to exit for its installer', 180_000, () => old.exitCode !== null);
  assert.equal(await oldExit, 0);
  await previous.browser.close().catch(() => {});
  previous = null;

  updated = await openWebView();
  assert.equal((await info(updated.page))?.version, TO_VERSION);
  await updated.page.locator('.cm-content').getByText(marker, { exact: true }).waitFor();
  assert.ok((await readFile(notePath, 'utf8')).includes(marker));
  console.log('Nolora ' + FROM_VERSION + ' updated in place to ' + TO_VERSION + ' and reopened the edited note.');
  void updated.page.evaluate(() => window.__TAURI_INTERNALS__.invoke('finish_close', {})).catch(() => {});
} finally {
  if (old.exitCode === null && !old.killed) old.kill();
  await previous?.browser.close().catch(() => {});
  await updated?.browser.close().catch(() => {});
}
