import assert from 'node:assert/strict';
import test from 'node:test';
import { backlinksTo } from '../src/catalog.ts';
import { deferredView } from '../src/deferred-view.ts';
import { desktop } from '../src/desktop.ts';
import { ensureDailyNote } from '../src/new-note.ts';

test('MD08 · relative Markdown backlinks ignore query and heading suffixes', () => {
  const source = { path: 'D/A.md', links: [{ target: 'B.md?view=1#head', wiki: false }] };
  assert.deepEqual(backlinksTo([source, { path: 'D/B.md', links: [] }], 'D/B.md'), [source]);
});

test('SYS09 · the next optional-view load retries a rejected preload', async () => {
  const View = () => null;
  let attempts = 0;
  const deferred = deferredView(async () => {
    attempts++;
    if (attempts === 1) throw new Error('Transient load failure');
    return View;
  });
  await assert.rejects(deferred.preload(), /Transient load failure/);
  assert.equal(await deferred.preload(), View);
  assert.equal(await deferred.preload(), View);
  assert.equal(attempts, 2);
});

test('SYS20 · daily-note template and filename share the pre-read local date', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 2, 23, 59) });
  const save = context.mock.method(desktop, 'save', async () => ({ id: 'commit' }));
  context.mock.method(desktop, 'confirm', async () => {});
  const result = await ensureDailyNote('test', '', [], async () => {
    context.mock.timers.setTime(new Date(2026, 0, 3, 0, 0).getTime());
    return '{{title}}/{{date}}/{{time}}';
  });
  assert.equal(result.path, '2026-01-02.md');
  assert.equal(result.text, '2026-01-02/2026-01-02/23:59');
  assert.equal(save.mock.calls[0].arguments[1].text, result.text);
});
