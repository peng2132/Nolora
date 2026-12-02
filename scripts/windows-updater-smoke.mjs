import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const { APPDATA, RUNNER_TEMP, NOLORA_SMOKE_APP, FROM_VERSION, TO_VERSION, INSTALLER, NOLORA_NEXT_MSI } = process.env;
const probe = process.argv[2] === '--check-install';
assert.ok(process.env.GITHUB_ACTIONS === 'true' && process.platform === 'win32' && APPDATA && RUNNER_TEMP && NOLORA_SMOKE_APP &&
  FROM_VERSION && (TO_VERSION || probe) && INSTALLER, 'Run on a disposable Windows release runner.');

const endpoint = 'http://127.0.0.1:39148';
const appData = join(APPDATA, 'app.nolora.desktop');
const vaultId = randomUUID();
const data = join(appData, 'libraries', vaultId);
const folder = join(RUNNER_TEMP, 'NoloraUpdateVault');
await mkdir(data, { recursive: true });
await mkdir(folder, { recursive: true });
const path = await realpath(folder);
const note = 'Smoke.md';
const paragraph = '用于测试升级的正文。';
const marker = 'Synthetic text entered before applying an update.';
const notePath = join(path, note);
const board = { version: 1, kind: 'board', nodes: [{ id: 'Plan', x: 0, y: 0, label: 'Plan', shape: 'process' }], edges: [] };
const checkBoard = INSTALLER === 'nsis' && (probe || !['0.1.2', '0.1.3', '0.1.4'].includes(TO_VERSION));
await writeFile(notePath, '# Windows update smoke\n\n' + paragraph + '\n\n' +
  (checkBoard ? '```nolora-block\n' + JSON.stringify(board) + '\n```\n\n' : ''));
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
  const page = await until('the attached Nolora page', 30_000, () =>
    browser.contexts().flatMap(context => context.pages()).find(page => /tauri\.localhost/.test(page.url())));
  page.setDefaultTimeout(12_000);
  await page.waitForFunction(() => typeof window.__TAURI_INTERNALS__?.invoke === 'function');
  return { browser, page };
}

async function info(page) {
  const results = await page.evaluate(() =>
    Promise.all(Array.from({ length: 4 }, () => window.__TAURI_INTERNALS__.invoke('update_info'))));
  for (const result of results.slice(1)) {
    assert.deepEqual(result, results[0], 'Overlapping update checks must identify the same installed package.');
  }
  return results[0];
}

const spawnApp = () => spawn(NOLORA_SMOKE_APP, [], { stdio: 'ignore', env: {
  ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=39148',
} });
const expectedTarget = INSTALLER === 'nsis' ? null : 'windows-x86_64-msi-' + INSTALLER;
const old = spawnApp();
const oldExit = new Promise((resolve, reject) => { old.once('exit', resolve); old.once('error', reject); });
let previous, updated, manuallyStarted;
try {
  previous = await openWebView();
  const installed = await info(previous.page);
  assert.equal(installed?.version, FROM_VERSION);
  const legacyMsi = !probe && INSTALLER !== 'nsis' && ['0.1.3', '0.1.4'].includes(FROM_VERSION);
  assert.equal(installed.manualInstall, legacyMsi, JSON.stringify(installed));
  if (!legacyMsi) assert.equal(installed.target, expectedTarget);
  if (probe) {
    console.log('Installed Nolora ' + installed.version + ' selected its automatic updater target ' + expectedTarget + '.');
    if (checkBoard) await checkWhiteboard(previous.page);
    void previous.page.evaluate(() => window.__TAURI_INTERNALS__.invoke('finish_close', {})).catch(() => {});
    await until('candidate to close', 15_000, () => old.exitCode !== null);
    assert.equal(await oldExit, 0);
  } else {
    await exerciseUpgrade(legacyMsi);
  }
} finally {
  if (old.exitCode === null && !old.killed) old.kill();
  if (manuallyStarted && manuallyStarted.exitCode === null) manuallyStarted.kill();
  await previous?.browser.close().catch(() => {});
  await updated?.browser.close().catch(() => {});
}

async function checkWhiteboard(page) {
  const directory = join(RUNNER_TEMP, 'nolora-windows-visuals');
  await mkdir(directory, { recursive: true });
  const open = page.locator('.note-block-edit');
  await open.waitFor();
  // Releases before the unified frame still use this workflow for public upgrade checks.
  if (probe || await page.locator('html.windows-native-root').count()) {
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await page.locator('html.windows-native-root[data-theme="' + theme + '"]').waitFor();
      const rail = page.locator('.sidebar:visible, .note-list:visible').first();
      const color = await rail.evaluate(el => getComputedStyle(el).backgroundColor);
      const toolbar = await page.locator('.work-area > .workspace-toolbar').evaluate(el => getComputedStyle(el).backgroundColor);
      assert.equal(toolbar, color);
      const { stdout } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-File', 'tests/installers/windows-workspace.ps1',
        '-OutputFile', join(directory, 'window-' + theme + '.png'), '-NavigationColor', color.match(/\d+/g).join(',')]);
      console.log(stdout.trim());
    }
    await page.emulateMedia({ colorScheme: null });
  }
  await page.screenshot({ path: join(directory, 'editor.png') });
  await open.click();
  const arrow = page.getByRole('button', { name: 'Select', exact: true });
  await page.getByRole('button', { name: 'Pan canvas', exact: true }).click();
  await page.locator('.block-canvas[data-tool="hand"]').waitFor();
  await arrow.click();
  await page.keyboard.down('Space');
  await page.locator('.block-canvas[data-tool="hand"]').waitFor();
  await arrow.click();
  await page.keyboard.down('Space');
  await page.locator('.block-canvas[data-tool="select"] .react-flow__node[data-id="Plan"]').click();
  await page.keyboard.up('Space');
  await page.locator('.react-flow__node.selected[data-id="Plan"]').waitFor();
  await page.screenshot({ path: join(directory, 'board.png') });
  await page.emulateMedia({ forcedColors: 'active' });
  await page.screenshot({ path: join(directory, 'board-high-contrast.png') });
  console.log('Selected a board item with the arrow after panning in the packaged Windows WebView2.');
}

async function exerciseUpgrade(legacyMsi) {
  const editor = previous.page.locator('.cm-content');
  await editor.getByText(paragraph, { exact: true }).click();
  assert.ok(await editor.evaluate(element => element.contains(document.activeElement)), 'The note must have keyboard focus before typing.');
  await previous.page.keyboard.press('End');
  await previous.page.keyboard.insertText(marker);

  const hasCard = !['0.1.1', '0.1.2', '0.1.3', '0.1.4'].includes(FROM_VERSION);
  const checkLater = hasCard && INSTALLER === 'zh-CN';
  let updateSurface;
  if (hasCard) {
    const card = previous.page.locator('.update-card:visible');
    await card.waitFor({ timeout: 45_000 });
    assert.ok(await editor.evaluate(element => element.contains(document.activeElement)), 'The update card must leave focus in the editor.');
    await card.getByRole('button', { name: 'Release notes', exact: true }).click();
    const notes = previous.page.getByRole('dialog', { name: 'Release notes', exact: true });
    await notes.locator('.update-notes-body li').first().waitFor();
    await previous.page.keyboard.press('Escape');
    await notes.waitFor({ state: 'hidden' });
    if (checkLater) {
      await card.getByRole('button', { name: 'Later', exact: true }).click();
      await card.waitFor({ state: 'hidden' });
      await editor.getByText(marker, { exact: false }).click();
      await previous.page.keyboard.press('End');
      await previous.page.keyboard.insertText(' Continued after Later.');
    } else {
      updateSurface = card;
    }
  }
  if (!updateSurface) {
    await previous.page.keyboard.press('Control+Comma');
    updateSurface = previous.page.getByRole('dialog', { name: 'Settings', exact: true });
    await updateSurface.getByRole('button', { name: 'Software update', exact: true }).click();
  }
  const found = updateSurface.getByText('Nolora ' + TO_VERSION + ' is available.', { exact: true });
  await found.waitFor({ timeout: 30_000 });
  if (legacyMsi) {
    await updateSurface.getByRole('button', { name: 'View release on GitHub', exact: true }).waitFor();
    await updateSurface.getByText('Download the MSI in the same language as your current installation.', { exact: true }).waitFor();
    await until('the edit to reach disk before manual setup', 20_000, async () => (await readFile(notePath, 'utf8')).includes(marker));
    void previous.page.evaluate(() => window.__TAURI_INTERNALS__.invoke('finish_close', {})).catch(() => {});
  } else {
    await updateSurface.getByRole('button', { name: 'Install and restart', exact: true }).click();
  }
  await until('the old app to exit for its installer', 180_000, () => old.exitCode !== null);
  assert.equal(await oldExit, 0);
  await previous.browser.close().catch(() => {});
  previous = null;

  if (legacyMsi) {
    assert.ok(NOLORA_NEXT_MSI, 'Missing the matching, checksum-verified release MSI');
    await promisify(execFile)('msiexec.exe', ['/i', NOLORA_NEXT_MSI, '/qn', '/norestart'], { timeout: 120_000 });
    manuallyStarted = spawnApp();
  }
  updated = await openWebView();
  const next = await info(updated.page);
  assert.equal(next?.version, TO_VERSION);
  if (!legacyMsi || !['0.1.3', '0.1.4'].includes(TO_VERSION)) {
    assert.equal(next.manualInstall, false);
    assert.equal(next.target, expectedTarget);
  }
  await updated.page.waitForFunction(text => document.querySelector('.cm-content')?.textContent.includes(text), marker,
    { timeout: 15_000 });
  assert.ok((await readFile(notePath, 'utf8')).includes(marker));
  if (checkLater) {
    assert.ok((await readFile(notePath, 'utf8')).includes('Continued after Later.'));
  }
  if (checkBoard) await checkWhiteboard(updated.page);
  console.log('Nolora ' + FROM_VERSION + (legacyMsi ? ' migrated via its matching MSI to ' : ' updated in-app and restarted into ') +
    TO_VERSION + ' and reopened the edited note.');
  void updated.page.evaluate(() => window.__TAURI_INTERNALS__.invoke('finish_close', {})).catch(() => {});
}
