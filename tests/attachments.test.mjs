import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { attachmentUrl, clearAttachmentCache, onAssetChange, refreshAttachments } from '../src/attachment.ts';
import { desktop } from '../src/desktop.ts';
import { check } from './properties.mjs';

test('A01 · version checks and watcher events invalidate replaced images, including percent spellings', async t => {
  const session = 'asset-tests', note = '目录/笔记.md';
  let state;
  t.mock.method(desktop, 'assetVersion', async (_session, _note, target) => target === state.target ? state.version : 'side');
  t.mock.method(desktop, 'asset', async (_session, _note, target) => {
    if (target !== state.target) return new Blob(['other']);
    if (state.pending) {
      state.pending = false;
      return state.pendingAsset;
    }
    return new Blob([state.body]);
  });
  const read = async url => (await fetch(url)).text();
  await check(fc.asyncProperty(
    fc.constantFrom(['折扣%图 1', '折扣%图%201'], ['100% 图', '100%25%20图'], ['É 🖼', 'É%20%F0%9F%96%BC'], ['图%FF', '图%FF']),
    fc.nat(), fc.constantFrom('', '#preview', '?size=large'), async ([name, written], id, suffix) => {
      const target = '../assets/' + written + id + '.png' + suffix;
      const changedPath = 'assets/' + name + id + '.png';
      const side = '../assets/other.png';
      state = { target, version: '1', body: 'before' };
      let watcher;
      const unlisten = onAssetChange(changed => { watcher = changed; });
      try {
        const before = await attachmentUrl(session, note, target);
        const other = await attachmentUrl(session, note, side);
        assert.equal(await read(before), 'before');
        assert.equal(await attachmentUrl(session, note, target), before);

        state.version = '2';
        state.body = 'new version';
        assert.equal(await read(await attachmentUrl(session, note, target)), 'new version');
        await assert.rejects(fetch(before));

        // Another replacement can retain size and timestamp, so the event itself must invalidate it.
        state.body = 'same stamp!';
        refreshAttachments(session, [changedPath]);
        assert.equal(watcher(target), true);
        assert.equal(watcher(side), false);
        assert.equal(watcher('https://example.invalid/' + name + id + '.png'), false);
        assert.equal(await read(await attachmentUrl(session, note, target)), 'same stamp!');
        assert.equal(await attachmentUrl(session, note, side), other);

        const oldAsset = Promise.withResolvers();
        state.pendingAsset = oldAsset.promise;
        state.pending = true;
        state.version = '3';
        const stale = assert.rejects(attachmentUrl(session, note, target), Error);
        // Wait until the old Tauri request has passed the version check and is reading bytes.
        await Promise.resolve();
        assert.equal(state.pending, false);
        refreshAttachments(session, [changedPath]);
        state.version = '4';
        state.body = 'last version';
        assert.equal(await read(await attachmentUrl(session, note, target)), 'last version');
        oldAsset.resolve(new Blob(['late old bytes']));
        await stale;
        assert.equal(await read(await attachmentUrl(session, note, target)), 'last version');
      } finally {
        unlisten();
        clearAttachmentCache(session);
      }
    }), { numRuns: 30, examples: [[['折扣%图 1', '折扣%图%201'], 0, '']] });
});

test('UI39 · a full attachment refresh invalidates same-stamp bytes only in its library', async t => {
  const target = 'assets/fixture.png';
  let contents = 'one';
  t.mock.method(desktop, 'assetVersion', async () => 'same-time:same-size');
  t.mock.method(desktop, 'asset', async () => new Blob([contents]));
  try {
    const previous = await attachmentUrl('first', 'A.md', target);
    const other = await attachmentUrl('second', 'A.md', target);
    contents = 'two';
    refreshAttachments('first', []);
    assert.equal(await (await fetch(await attachmentUrl('first', 'A.md', target))).text(), 'two');
    assert.equal(await attachmentUrl('second', 'A.md', target), other);
    await assert.rejects(fetch(previous));
  } finally {
    clearAttachmentCache('first');
    clearAttachmentCache('second');
  }
});
