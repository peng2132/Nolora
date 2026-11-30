import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import fc from 'fast-check';
import { applyCatalogPatch, moveCatalogNote, noteAt, placeNote, settleCatalog, shapeOf } from '../src/catalog.ts';
import { check } from './properties.mjs';

const names = ['a.md', 'Z.md', '记录/周报.md', '档案/周报.md', 'é.md', '\uE000.md', '📝.md'];
const time = fc.integer({ min: 0, max: 5 });
const note = (path, modified, revision = 'initial', title = path) => ({ path, title, modified, revision, tags: [], links: [] });
const order = notes => [...notes].sort((a, b) => b.modified - a.modified || Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
const catalog = (notes, generation = 0) => ({ notes: order(notes), generation, folders: ['记录', '档案'], skipped: 0, indexing: false });

test('C01 · one-note autosaves and rescans preserve each historical catalog lookup and reuse its shape', () => {
  const change = fc.tuple(fc.constantFrom(...names), time, fc.boolean());
  check(fc.property(fc.array(change, { minLength: 1, maxLength: 70 }), changes => {
    const initial = catalog(names.map(path => note(path, 0)));
    const state = new Map(initial.notes.map(item => [item.path, item]));
    const snapshots = [initial];
    let current = initial;
    for (const [path, modified, renameTitle] of changes) {
      const generation = current.generation + 1;
      const oldShape = shapeOf(current.notes);
      const next = note(path, modified, String(generation), renameTitle ? '新标题 ' + generation : state.get(path).title);
      state.set(path, next);
      const full = catalog(state.values(), generation);
      const index = full.notes.indexOf(next);
      current = placeNote(current, next, index, generation);
      assert.deepEqual(current, full);
      assert.equal(noteAt(current.notes, path), next);
      if (renameTitle) assert.equal(shapeOf(current.notes), current.notes);
      else assert.equal(shapeOf(current.notes), oldShape);
      snapshots.push(current);

      current = settleCatalog(current, full);
      assert.equal(current.folders, initial.folders);
      assert.equal(noteAt(current.notes, path), next);
    }
    for (const snapshot of snapshots) {
      for (const item of snapshot.notes) assert.equal(noteAt(snapshot.notes, item.path), item);
      assert.equal(noteAt(snapshot.notes, 'missing.md'), undefined);
    }
  }), { examples: [[[['📝.md', 1, false], ['\uE000.md', 1, false], ['📝.md', 0, true]]]] });
});

test('C02 · a host patch interleaved with a local move still converges to one sorted row per path', () => {
  const changes = fc.uniqueArray(fc.tuple(fc.constantFrom(...names.slice(2)), time), {
    selector: ([path]) => path, maxLength: 5,
  });
  check(fc.property(time, time, time, changes, fc.boolean(), fc.boolean(),
    (a, b, c, entries, optimisticMove, keepLocallyMoved) => {
      const from = 'a.md', to = '移入/a.md', localFrom = 'Z.md', localTo = '归档/Z.md';
      const initial = catalog([note(from, a), note(localFrom, b), ...names.slice(2).map(path => note(path, c))]);
      const moved = note(to, a, 'host');
      const changed = entries.map(([path, modified]) => note(path, modified, 'host'));
      const replacements = new Map([moved, ...changed].map(item => [item.path, item]));
      const host = catalog([moved, ...initial.notes.filter(item => item.path !== from).map(item => replacements.get(item.path) ?? item)], 1);
      const patch = {
        generation: 1, removed: [from],
        updated: host.notes.flatMap((item, index) => replacements.has(item.path) ? [{ index, note: item }] : []),
      };
      let current = optimisticMove ? moveCatalogNote(initial, from, to) : initial;
      if (keepLocallyMoved) current = moveCatalogNote(current, localFrom, localTo);
      current = applyCatalogPatch(current, patch);
      current = moveCatalogNote(current, from, to);
      const expected = keepLocallyMoved
        ? order(host.notes.map(item => item.path === localFrom ? { ...item, path: localTo } : item))
        : host.notes;
      assert.deepEqual(current.notes, expected);
      assert.equal(current.generation, 1);
      assert.equal(noteAt(current.notes, from), undefined);
      assert.equal(noteAt(current.notes, to), moved);
      assert.equal(noteAt(initial.notes, from).revision, 'initial');
    }), { examples: [[0, 0, 0, [['📝.md', 0], ['é.md', 2]], true, true]] });
});

test('C03 · keeping the latest catalog and its shape allows older save arrays to be collected', async () => {
  await check(fc.asyncProperty(fc.integer({ min: 4, max: 24 }), async count => {
    const initial = catalog(names.map(path => note(path, 0)));
    let current = initial;
    const prior = [];
    for (let revision = 1; revision <= count; revision++) {
      const path = names[revision % names.length];
      noteAt(current.notes, path);
      current = placeNote(current, note(path, revision, String(revision)), 0, revision);
      if (revision < count) prior.push(new WeakRef(current.notes));
    }
    // A WeakRef keeps its target alive for the turn in which it was created or read.
    await setImmediate();
    globalThis.gc();
    assert.ok(prior.every(ref => ref.deref() === undefined), 'a newer catalog retained a historical note array');
    assert.equal(shapeOf(current.notes), initial.notes);
    assert.equal(noteAt(current.notes, names[count % names.length]).revision, String(count));
  }), { numRuns: 8, examples: [[20]] });
});
