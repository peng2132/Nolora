import assert from 'node:assert/strict';
import test from 'node:test';
import { backlinksTo } from '../src/catalog.ts';
import { deferredView } from '../src/deferred-view.ts';
import { desktop } from '../src/desktop.ts';
import { ensureDailyNote } from '../src/new-note.ts';
import { neighborLists, relationPlot } from '../src/relation-model.ts';

test('MD08 · relative Markdown backlinks ignore query and heading suffixes', () => {
  const source = { path: 'D/A.md', links: [{ target: 'B.md?view=1#head', wiki: false }] };
  assert.deepEqual(backlinksTo([source, { path: 'D/B.md', links: [] }], 'D/B.md'), [source]);
});

test('Backlinks follow catalog order and disambiguate wiki titles after a catalog update', () => {
  const target = { path: 'D/B.md', links: [] };
  const direct = { path: 'D/A.md', links: [{ target: 'B.md', wiki: false }] };
  const wiki = { path: 'Z/C.md', links: [{ target: 'B', wiki: true }] };
  const notes = [wiki, target, direct];
  const initial = backlinksTo(notes, target.path);
  assert.deepEqual(initial, [wiki, direct]);
  initial.length = 0;
  assert.deepEqual(backlinksTo(notes, target.path), [wiki, direct]);
  assert.deepEqual(backlinksTo([...notes].reverse(), target.path), [direct, wiki]);
  assert.deepEqual(backlinksTo([...notes, { path: 'Other/B.md', links: [] }], target.path), [direct]);
});

test('Local relation plots preserve host order, incoming, duplicate and self links', () => {
  const nodes = ['Z/A.md', 'D/B.md', 'C.md', 'Z/D.md', 'E.md'].map(path => ({ path, title: '' }));
  const edges = [[3, 0], [1, 0], [2, 1], [0, 0], [3, 0], [0, 3]];
  const graph = { nodes, edges };
  const neighbors = neighborLists(graph);
  const local = relationPlot(graph, neighbors, nodes[0].path, 1, false);
  assert.deepEqual(local.nodes.map(n => n.path), [nodes[0].path, nodes[1].path, nodes[3].path]);
  assert.deepEqual(local.edges, [[2, 0], [1, 0], [0, 0], [2, 0], [0, 2]]);
  assert.deepEqual([...local.incoming], [4, 0, 1]);
  assert.deepEqual(local.layout.groups, [2, 1, 2]);
  assert.equal(local.layout.center, 0);
  assert.deepEqual(relationPlot(graph, neighbors, null, 1, true).edges, edges);
  assert.equal(relationPlot(graph, neighbors, 'missing.md', 1, true).nodes.length, 0);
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
