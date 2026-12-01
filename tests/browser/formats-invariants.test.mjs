import assert from 'node:assert/strict';
import test from 'node:test';
import { note, withPage } from './fixture.mjs';

const entry = note('Startup.md');
const docText = page => page.locator('.cm-content').evaluate(element => element.cmTile.root.view.state.doc.toString());

test('SYS06 · retrieved SVG bytes become decodable blobs with the correct media type', async () => {
  await withPage({}, async page => {
    const results = await page.evaluate(async () => {
      const { imageMime } = await import('/src/desktop.ts');
      const samples = [
        '<?xml version="1.0"?><!-- label --><svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>',
        '<!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>',
        '<s:svg xmlns:s="http://www.w3.org/2000/svg" width="2" height="2"/>',
        '<svg width="2" height="2"/>',
        '<svg xmlns="http://www.w3.org/2000/svg">&missing;</svg>',
      ];
      return Promise.all(samples.map(async source => {
        const bytes = new TextEncoder().encode(source);
        const type = imageMime(bytes);
        if (type !== 'image/svg+xml') return false;
        const url = URL.createObjectURL(new Blob([bytes], { type }));
        try {
          const image = new Image();
          image.src = url;
          await image.decode();
          return image.naturalWidth === 2 && image.naturalHeight === 2;
        } finally {
          URL.revokeObjectURL(url);
        }
      }));
    });
    assert.deepEqual(results, [true, true, true, false, false]);
  });
});

const headings = '## Alpha-2\n\n## Alpha\n\n## Alpha\n\n[Jump](#alpha-2)';

test('DOC28 · reading and HTML export keep independent heading anchors', async () => {
  await withPage({ documents: { [entry.path]: headings } }, async page => {
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (name, args) => name === 'render_preview'
        ? Promise.resolve({ path: args.path, editSeq: args.editSeq, html: '<h2>Alpha-2</h2><h2>Alpha</h2><h2>Alpha</h2><a href="#" data-link="#alpha-2">Jump</a>' })
        : invoke(name, args);
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) {
        if (this.matches('h2')) window.auditHeading = this.id;
        return original.apply(this, args);
      };
    });
    await page.locator('.mode-toggle').click();
    const sections = page.locator('.preview-scroller .prose h2');
    await sections.first().waitFor();
    const ids = await sections.evaluateAll(elements => elements.map(element => element.id));
    assert.deepEqual(ids, ['alpha-2', 'alpha', 'alpha-3']);
    await page.evaluate(() => window.fixture.emit('menu-action', 'outline'));
    await page.locator('button[data-heading-id=alpha-3]').click();
    assert.equal(await page.evaluate(() => window.auditHeading), 'alpha-3');
    const exported = await page.evaluate(async text => {
      const { renderNoteExport } = await import('/src/note-export.ts');
      const { blob } = await renderNoteExport({ format: 'html', path: 'Toy.md', text });
      return Array.from(new DOMParser().parseFromString(await blob.text(), 'text/html').querySelectorAll('h2'), heading => heading.id);
    }, headings);
    assert.deepEqual(exported, ids);
  });
});

test('DOC29 and DOC30 · adding a tag preserves quoted and long YAML front matter', async () => {
  const docs = ['---\ntags: ["two, words", keep]\ntitle: Test\n---\n\nBody',
    '---\ndescription: ' + 'a'.repeat(8200) + '\n---\n\nSynthetic body'];
  for (const text of docs) {
    await withPage({ documents: { [entry.path]: text } }, async page => {
      await page.locator('.tag-add-button').click();
      const input = page.getByRole('combobox', { name: 'Add tag' });
      await input.fill('fresh');
      await input.press('Enter');
      const edited = await docText(page);
      const expected = text.includes('two, words') ? text.replace('keep]', 'keep, fresh]')
        : text.replace('\n---\n', '\ntags: [fresh]\n---\n');
      assert.equal(edited, expected);
    });
  }
});

test('DOC23 · deleting an endpoint keeps its locked connector and node', async () => {
  const node = (id, x, y) => ({ id, x, y, label: id, shape: 'process' });
  const board = { version: 1, kind: 'board', nodes: [node('Left', 10, 10), node('Right', 300, 10)], edges: [
    { id: 'Connector', source: 'Left', target: 'Right', locked: true },
  ] };
  const markdown = '\x60\x60\x60nolora-block\n' + JSON.stringify(board, null, 2) + '\n\x60\x60\x60';
  const text = '# Sample\n\n' + markdown + '\n';
  await withPage({ documents: { [entry.path]: text } }, async page => {
    await page.locator('.note-block-edit').click();
    const left = page.locator('.react-flow__node[data-id="Left"]');
    const connector = page.locator('.react-flow__edge[data-id="Connector"]');
    await connector.waitFor();
    await left.click();
    await page.keyboard.press('Delete');
    await page.getByText('Locked items were kept.', { exact: true }).waitFor();
    assert.equal(await left.count(), 1);
    assert.equal(await connector.count(), 1);
    assert.equal(await docText(page), text);
  });
});

test('DOC31 · reading the same table after midnight renders the new TODAY value', async () => {
  const view = { id: 'v', name: 'Grid', type: 'grid', filters: [], sorts: [], match: 'all', hidden: [], widths: {}, summary: {} };
  const table = { kind: 'data', version: 2, fields: [{ id: 'r', name: 'Record', type: 'text' }, { id: 'd', name: 'Day', type: 'formula', formula: 'TODAY()' }], records: [{ id: 'row', values: { r: 'Synthetic' } }], views: [view], active: 'v' };
  const fence = '\x60\x60\x60nolora-block\n' + JSON.stringify(table) + '\n\x60\x60\x60';
  await withPage({ documents: { [entry.path]: fence } }, async page => {
    await page.evaluate(table => {
      window.auditPreviewCalls = 0;
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (name, args) => {
        if (name !== 'render_preview') return invoke(name, args);
        window.auditPreviewCalls++;
        return Promise.resolve({ path: args.path, editSeq: args.editSeq, html: '<pre><code class="language-nolora-block">' + JSON.stringify(table) + '</code></pre>' });
      };
    }, table);
    const mode = page.locator('.mode-toggle');
    const prose = page.locator('.preview-scroller .prose');
    await page.clock.setFixedTime(new Date(2026, 2, 1, 12));
    await mode.click();
    await prose.getByText('2026-03-01', { exact: true }).waitFor();
    await mode.click();
    await prose.waitFor({ state: 'detached' });
    await page.clock.setFixedTime(new Date(2026, 2, 2, 12));
    await mode.click();
    await prose.getByText('2026-03-02', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.auditPreviewCalls), 2);
  });
});

test('DOC44 · cancellation during Blob serialization stops the write command', async () => {
  await withPage({}, async page => {
    const outcome = await page.evaluate(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      let writes = 0;
      window.__TAURI_INTERNALS__.invoke = (name, args) => {
        if (name === 'pick_export_target') return Promise.resolve({ token: 'toy', path: '/fixture/Export.md' });
        if (name === 'write_export_file') { writes++; return Promise.resolve('/fixture/Export.md'); }
        return invoke(name, args);
      };
      const original = Blob.prototype.arrayBuffer;
      let begin, unblock;
      const copying = new Promise(resolve => { begin = resolve; });
      const blocked = new Promise(resolve => { unblock = resolve; });
      Blob.prototype.arrayBuffer = async function (...args) {
        if (this.type.startsWith('text/markdown')) { begin(); await blocked; }
        return original.apply(this, args);
      };
      const controller = new AbortController();
      try {
        const { exportNote } = await import('/src/note-export.ts');
        const request = { format: 'md', path: 'Toy.md', text: 'Synthetic export' };
        const result = exportNote({ ...request, signal: controller.signal });
        await copying;
        controller.abort();
        unblock();
        const cancelled = (await result).savedPath;
        const cancelledWrites = writes;
        const progress = [];
        const finished = await exportNote({ ...request, onProgress: (_text, cancellable) => progress.push(cancellable ?? true) });
        return { cancelled, cancelledWrites, saved: finished.savedPath, progress, writes };
      } finally {
        Blob.prototype.arrayBuffer = original;
      }
    });
    assert.deepEqual(outcome, { cancelled: null, cancelledWrites: 0, saved: '/fixture/Export.md', progress: [true, false], writes: 1 });
  });
});
