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
const click = (element) => request('POST', base + '/element/' + element + '/click', {});
const disk = () => readFile(join(library, '未命名.md'), 'utf8');

try {
  await find(previous ? '.cm-content' : '.empty-document-actions button');
  await waitFor('the first-launch animation to finish', () =>
    request('POST', base + '/execute/sync', {
      script: 'return !document.documentElement.dataset.intro;',
      args: [],
    }));
  if (!previous) {
    await click(await find('.empty-document-actions button'));
  }
  const editor = await find('.cm-content');
  if (previous) {
    assert.ok((await request('GET', base + '/element/' + editor + '/text')).includes(previous));
    assert.ok((await disk()).includes(previous));
  }
  await click(editor);
  await request('POST', base + '/element/' + editor + '/value', { text: '\uE010' + next, value: Array.from('\uE010' + next) });
  const saved = await waitFor('the autosaved note', async () => {
    const text = await disk();
    return text.includes(next) && text;
  });
  if (previous) assert.ok(saved.includes(previous));
  await find('.save-status.clean');
  console.log('Verified that "' + next + '" was saved to the synthetic library.');
} finally {
  await request('DELETE', base);
}
