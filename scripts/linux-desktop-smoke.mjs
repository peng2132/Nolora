import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const [app, library, previous, next] = process.argv.slice(2);
const endpoint = 'http://127.0.0.1:39148';
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';

async function request(method, route, data) {
  const response = await fetch(endpoint + route, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(40_000),
  });
  const { value } = await response.json();
  if (!response.ok || value?.error) throw new Error(JSON.stringify(value));
  return value;
}

async function waitFor(description, action) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const result = await action();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await pause(200);
  }
  throw new Error('Timed out waiting for ' + description, { cause: lastError });
}

await waitFor('WebKitWebDriver', () => request('GET', '/status'));
const session = await request('POST', '/session', {
  capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: app, args: [] } }, firstMatch: [{}] },
});
const base = '/session/' + session.sessionId;
const find = (selector) => waitFor(selector, async () =>
  (await request('POST', base + '/element', { using: 'css selector', value: selector }))[elementKey]);
const evaluate = (script, args = []) => request('POST', base + '/execute/sync', { script, args });
const disk = () => readFile(join(library, '未命名.md'), 'utf8');

try {
  await find(previous ? '.cm-content' : '.empty-document-actions button');
  await waitFor('the first-launch animation to finish', () => evaluate('return !document.documentElement.dataset.intro;'));
  if (!previous) {
    await evaluate("document.querySelector('.empty-document-actions button').click();");
  }
  const editor = await find('.cm-content');
  if (previous) {
    assert.ok((await request('GET', base + '/element/' + editor + '/text')).includes(previous));
    assert.ok((await disk()).includes(previous));
  }
  assert.ok(await evaluate(`
    const editor = document.querySelector('.cm-content');
    editor.focus();
    const lines = editor.querySelectorAll('.cm-line');
    const range = document.createRange();
    range.selectNodeContents(lines[lines.length - 1]);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand('insertText', false, arguments[0]);
  `, [next]));
  const saved = await waitFor('the autosaved note', async () => {
    const text = await disk();
    return text.includes(next) && text;
  });
  if (previous) assert.ok(saved.includes(previous));
  await find('.save-status.clean');
  console.log('Verified that "' + next + '" was saved to the synthetic library.');
  await evaluate("void window.__TAURI_INTERNALS__.invoke('finish_close', { restart: false }); return true;")
    .catch(() => {});
} finally {
  await request('DELETE', base).catch(() => {});
}
