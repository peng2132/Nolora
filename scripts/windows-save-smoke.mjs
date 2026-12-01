import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from 'playwright';

const [mode, executable, state] = process.argv.slice(2);
const appData = join(process.env.APPDATA, 'app.nolora.desktop');
const settings = join(appData, 'libraries.json');
const recoveryPath = join(state, 'fixture.json');
const debugPort = '39147';
const endpoint = 'http://127.0.0.1:' + debugPort;
const recoveredText = 'Synthetic edit held in the v0.1.2 draft';
const freshText = 'Synthetic note created and saved on Windows';
const note = '未命名.md';

async function waitFor(description, check, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  let error;
  do {
    try {
      const value = await check();
      if (value) return value;
    } catch (failure) {
      error = failure;
    }
    await pause(200);
  } while (Date.now() < until);
  throw new Error('Timed out waiting for ' + description, { cause: error });
}

async function seedLibrary(directory) {
  await mkdir(directory, { recursive: true });
  const canonical = await realpath(directory);
  const identity = ('\\\\?\\' + canonical).toLowerCase();
  const id = randomUUID();
  await mkdir(appData, { recursive: true });
  await writeFile(settings, JSON.stringify({ active: id, locations: [{ id, identity, path: canonical }] }));
  return { id, directory };
}

const assertText = async (directory, marker) => {
  const text = await readFile(join(directory, note), 'utf8');
  assert.ok(text.includes(marker), JSON.stringify(text));
};
const draftFiles = async id => {
  try {
    return (await readdir(join(appData, 'libraries', id, 'drafts'))).filter(name => name.endsWith('.json'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
};

async function withApp(action) {
  await access(executable);
  const processHandle = spawn(executable, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + debugPort,
      WEBVIEW2_USER_DATA_FOLDER: join(state, 'webview'),
    },
    stdio: 'ignore',
  });
  const exited = once(processHandle, 'exit');
  let browser;
  try {
    await waitFor('Nolora WebView2 target', async () => {
      if (processHandle.exitCode !== null) throw new Error('Nolora exited: ' + processHandle.exitCode);
      const targets = await (await fetch(endpoint + '/json/list')).json();
      return targets.some(target => target.type === 'page');
    });
    browser = await chromium.connectOverCDP(endpoint);
    const page = browser.contexts().flatMap(context => context.pages()).find(item => /tauri\.localhost/.test(item.url()))
      ?? browser.contexts().flatMap(context => context.pages())[0];
    assert.ok(page, 'No desktop WebView2 page');
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke));
    await action(page);
    void page.evaluate(() => window.__TAURI_INTERNALS__.invoke('finish_close', {})).catch(() => {});
    await waitFor('normal app exit', () => processHandle.exitCode !== null);
    assert.equal(processHandle.exitCode, 0);
  } finally {
    if (processHandle.exitCode === null && !processHandle.killed) processHandle.kill();
    await exited;
    await browser?.close();
  }
}

const waitForEditorText = (page, marker) => page.locator('.cm-content').getByText(marker, { exact: true }).waitFor();
const typeAtEnd = async (page, marker) => {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(marker);
};
async function waitForSave(page, fixture, marker) {
  await waitFor('new note bytes on disk', async () => {
    await assertText(fixture.directory, marker);
    return true;
  });
  await page.locator('.save-status.clean').waitFor();
  await waitFor('save confirmation to clear the draft', async () => (await draftFiles(fixture.id)).length === 0);
}

await mkdir(state, { recursive: true });

if (mode === 'Old') {
  await withApp(async page => {
    await page.locator('.library-welcome button[aria-describedby]').waitFor();
    console.log('Installed v0.1.2 opened its first-launch folder prompt.');
    if (process.env.TEST_SOURCE === 'published') {
      const update = await page.evaluate(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const info = await invoke('update_info');
        if (!info) throw new Error('Installed app did not expose its updater.');
        const result = await invoke('plugin:updater|check', { target: info.target ?? undefined, timeout: 15000 });
        if (!result) throw new Error('The v0.1.2 app could not find a newer public version.');
        await invoke('plugin:resources|close', { rid: result.rid });
        return { installed: info.version, offered: result.version, target: info.target, manualInstall: info.manualInstall };
      });
      assert.equal(update.installed, '0.1.2');
      assert.equal(update.offered, process.env.TEST_VERSION);
      console.log('The installed v0.1.2 updater discovered the public v' + update.offered + '.');
    }
  });
  const fixture = await seedLibrary(join(state, 'upgrade-library'));
  await writeFile(recoveryPath, JSON.stringify(fixture));
  await withApp(async page => {
    const buttons = page.locator('.empty-document-actions button');
    await buttons.first().click();
    await page.locator('.toast').filter({ hasText: /os error 5/ }).waitFor();
    assert.equal(await readFile(join(fixture.directory, note), 'utf8'), '# \n\n');
    console.log('Reproduced the New Note toast (os error 5) after the file was written.');

    await buttons.nth(1).click();
    const search = page.locator('.search-dialog input');
    await search.fill('未命名');
    await page.getByRole('option', { name: /未命名/ }).first().click();
    await page.locator('.document-notice').filter({ hasText: /os error 5/ }).waitFor();
    await page.locator('.save-status.error').waitFor();
    console.log('Reproduced the note recovery banner and error status (os error 5).');

    await typeAtEnd(page, recoveredText);
    await waitFor('typed text in the recovery draft', async () => {
      const [name] = await draftFiles(fixture.id);
      const draft = JSON.parse(await readFile(join(appData, 'libraries', fixture.id, 'drafts', name), 'utf8'));
      return draft.text.includes(recoveredText) && draft.pending;
    });
    console.log('Preserved a real v0.1.2 draft with newer unsaved edits for upgrade.');
  });
} else {
  const fixture = JSON.parse(await readFile(recoveryPath, 'utf8'));
  await withApp(async page => {
    await waitForEditorText(page, recoveredText);
    assert.equal(await page.locator('.document-notice').filter({ hasText: /os error 5/ }).count(), 0);
    await page.keyboard.press('Control+s');
    await waitForSave(page, fixture, recoveredText);
    console.log('Reopened and saved the older app draft, clearing its pending record.');
  });
  await withApp(async page => {
    await waitForEditorText(page, recoveredText);
    assert.equal(await page.locator('.document-notice').count(), 0);
    await assertText(fixture.directory, recoveredText);
    console.log('Restarted and verified the recovered note from disk.');
  });

  const fresh = await seedLibrary(join(state, 'fresh-library'));
  await withApp(async page => {
    await page.locator('.empty-document-actions button').first().click();
    await page.locator('.cm-content').waitFor();
    assert.equal(await readFile(join(fresh.directory, note), 'utf8'), '# \n\n');
    await typeAtEnd(page, freshText);
    await waitForSave(page, fresh, freshText);
    console.log('Created a note in an empty library and verified its autosaved edit.');
  });
  await withApp(async page => {
    await waitForEditorText(page, freshText);
    await page.locator('.save-status.clean').waitFor();
    await assertText(fresh.directory, freshText);
    console.log('Restarted and reopened the newly created note.');
  });
}
