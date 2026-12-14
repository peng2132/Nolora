import assert from 'node:assert/strict';
import test from 'node:test';
import { note, withPage } from './fixture.mjs';

const entry = note('Startup.md');
const docText = page => page.locator('.cm-content').evaluate(element => element.cmTile.root.view.state.doc.toString());

test('The format bar follows nested Markdown, backwards selections, and literal code', async () => {
  const text = '# Note\n\n***River*** and __stone__ and `**literal**`.';
  await withPage({ platform: 'Win32', documents: { [entry.path]: text } }, async page => {
    const bold = page.getByRole('button', { name: 'Bold', exact: true });
    const italic = page.getByRole('button', { name: 'Italic', exact: true });
    const select = (anchor, head = anchor) => page.locator('.cm-content').evaluate((element, selection) => {
      const view = element.cmTile.root.view;
      view.focus();
      view.dispatch({ selection });
    }, { anchor, head });
    const at = text.indexOf('River') + 2;
    await select(at);
    assert.equal(await bold.getAttribute('aria-pressed'), 'true');
    assert.equal(await italic.getAttribute('aria-pressed'), 'true');
    await bold.click();
    assert.equal(await docText(page), text.replace('***River***', '*River*'));
    assert.equal(await bold.getAttribute('aria-pressed'), 'false');
    assert.equal(await italic.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Control+z');
    assert.equal(await docText(page), text);
    const stone = text.indexOf('stone');
    await select(stone + 5, stone);
    assert.equal(await bold.getAttribute('aria-pressed'), 'true');
    await bold.click();
    assert.equal(await docText(page), text.replace('__stone__', 'stone'));
    const range = await page.locator('.cm-content').evaluate(el => el.cmTile.root.view.state.selection.main.toJSON());
    assert.deepEqual(range, { anchor: stone + 3, head: stone - 2 });
    await select((await docText(page)).indexOf('literal') + 2);
    assert.equal(await bold.getAttribute('aria-pressed'), 'false');
    assert.equal(await italic.getAttribute('aria-pressed'), 'false');
  });
});

test('Toggling a word keeps the surrounding emphasis and empty pairs respond before typing', async () => {
  const text = '# One\n\n***oak pine ash***\n\n**old [north bend](trail.md) later**\n\nEnd ';
  await withPage({ platform: 'Win32', documents: { [entry.path]: text } }, async page => {
    const content = page.locator('.cm-content');
    const select = (anchor, head = anchor) => content.evaluate((el, selection) => {
      const view = el.cmTile.root.view;
      view.focus();
      view.dispatch({ selection });
    }, { anchor, head });
    const at = text.indexOf('pine');
    const italic = page.getByRole('button', { name: 'Italic', exact: true });
    const bold = page.getByRole('button', { name: 'Bold', exact: true });
    await select(at, at + 4);
    await italic.click();
    assert.equal(await docText(page), text.replace('***oak pine ash***', '***oak* pine *ash***'));
    assert.equal(await italic.getAttribute('aria-pressed'), 'false');
    assert.equal(await bold.getAttribute('aria-pressed'), 'true');
    await content.press('Control+z');
    assert.equal(await docText(page), text);
    const north = text.indexOf('north');
    await select(north, north + 5);
    await bold.click();
    assert.equal(await docText(page), text.replace('**old [north bend](trail.md) later**', '**old** [north bend](trail.md) **later**'));
    await content.press('Control+z');
    assert.equal(await docText(page), text);
    await select(text.length);
    await bold.click();
    assert.equal(await bold.getAttribute('aria-pressed'), 'true');
    await italic.click();
    assert.equal(await bold.getAttribute('aria-pressed'), 'true');
    assert.equal(await italic.getAttribute('aria-pressed'), 'true');
    await page.keyboard.insertText('拾音');
    assert.equal(await docText(page), text + '***拾音***');
    assert.equal(await italic.getAttribute('aria-pressed'), 'true');
    await select(0);
    assert.equal(await bold.getAttribute('aria-pressed'), 'false');
    assert.equal(await italic.getAttribute('aria-pressed'), 'false');
  });
});

test('Filter chips, totals and monthly drill-down use the same rows', async () => {
  const fields = [{ id: 'r', name: 'Record', type: 'text' }, { id: 's', name: 'Stage', type: 'select',
    options: [{ id: 'raw-id', name: 'Ready', color: 'blue' }] }, { id: 'd', name: 'Written', type: 'date' },
    { id: 'later', name: 'Reviewed', type: 'date' }];
  const records = [
    ['a', 'River', '2026-01-31', 'raw-id'], ['b', 'Bridge', '2025-12-31', 'raw-id'],
    ['c', 'Station', '2026-01-02', ''], ['d', 'Garden', '', 'raw-id'],
  ].map(([id, r, d, s]) => ({ id, values: { r, d, s, later: '2026-02-01' } }));
  const filters = [{ field: 's', operator: 'is', value: 'raw-id' }, { field: 'd', operator: 'filled' }];
  const view = { id: 'v', name: 'Grid', type: 'grid', filters, sorts: [], match: 'all', hidden: [], widths: {}, summary: {} };
  const table = { kind: 'data', version: 2, fields, records, views: [view], active: 'v' };
  const fence = '\x60\x60\x60nolora-block\n' + JSON.stringify(table) + '\n\x60\x60\x60';
  await withPage({ platform: 'Win32', documents: { [entry.path]: fence } }, async page => {
    await page.locator('.note-block-edit').click();
    const summary = page.locator('.data-filter-summary');
    const count = summary.getByRole('status');
    assert.equal(await count.textContent(), 'Showing 2 of 4');
    assert.equal(await summary.locator('.filter-join').textContent(), 'And');
    await page.getByRole('button', { name: /^Filter 2/ }).click();
    await page.getByRole('combobox', { name: 'Match conditions' }).selectOption('any');
    await page.keyboard.press('Escape');
    assert.equal(await summary.locator('.filter-join').textContent(), 'Or');
    assert.equal(await count.textContent(), 'Showing 4 of 4');
    await summary.getByRole('button', { name: /Written/ }).click();
    assert.equal(await count.textContent(), 'Showing 3 of 4');
    assert.match(await summary.getByRole('button').getAttribute('aria-label'), /Stage Equals Ready/);
    const report = page.getByRole('button', { name: 'Monthly summary' });
    await report.click();
    const panel = page.getByRole('dialog', { name: 'Monthly summary' });
    const buckets = panel.locator('.monthly-bucket');
    assert.deepEqual(await buckets.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))),
      ['Jan 2026, 1 record', 'Dec 2025, 1 record', 'No date scheduled, 1 record']);
    await panel.getByRole('combobox').selectOption('later');
    await panel.getByRole('button', { name: 'Feb 2026, 3 records' }).click();
    await panel.getByRole('button', { name: /River/ }).press('Enter');
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.record-title').inputValue(), 'River');
    await page.waitForFunction(() => document.activeElement?.classList.contains('record-title'));
    await page.locator('.record-drawer').getByRole('button', { name: /Close/ }).click();
    const search = page.getByRole('textbox', { name: 'Search records' });
    await search.fill('unknown');
    await count.getByText('Showing 0 of 4').waitFor();
    await report.click();
    await panel.getByText('No matching records').waitFor();
    await page.keyboard.press('Escape');
    await search.fill('');
    await summary.getByRole('button').click();
    await summary.waitFor({ state: 'hidden' });
    await page.locator('.block-return').click();
    await page.locator('.block-return').waitFor({ state: 'hidden' });
    const stored = JSON.parse((await docText(page)).trimEnd().split('\n').slice(1, -1).join('\n'));
    assert.deepEqual(stored.records, records);
    assert.deepEqual(stored.views, [{ ...view, filters: [], match: 'any' }]);
  });
});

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

test('PDF prose keeps Chinese opening and closing punctuation with the adjacent character', async () => {
  await withPage({ platform: 'Win32' }, async page => {
    const lines = await page.evaluate(async () => {
      const { renderNoteExport } = await import('/src/note-export.ts');
      const rendered = [], paint = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
        rendered.push(text);
        return paint.call(this, text, ...args);
      };
      try {
        const paragraphs = Array.from({ length: 16 }, (_, i) => '山'.repeat(36 + i) + '「河岸」。');
        await renderNoteExport({ format: 'pdf', path: 'River.md', title: 'River', text: paragraphs.join('\n\n'),
          tags: [], host: document.documentElement, loadImage: async () => '' });
        return rendered.filter(text => /[山河岸「」。]/.test(text));
      } finally { CanvasRenderingContext2D.prototype.fillText = paint; }
    });
    assert.ok(lines.length > 16);
    assert.ok(lines.every(line => !/^[」。]|「$/.test(line)), JSON.stringify(lines));
  });
});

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

test('Backspace in an empty tag field selects the last tag before removing it and ignores repeats', async () => {
  const text = '---\ntags: [river, walk]\n---\n\n# Notes\n\nBody';
  await withPage({ notes: [entry], documents: { [entry.path]: text } }, async page => {
    await page.locator('.tag-add-button').click();
    const input = page.getByRole('combobox', { name: 'Add tag' });
    await input.fill('a');
    await input.press('Backspace');
    await input.dispatchEvent('keydown', { key: 'Backspace', repeat: true });
    assert.equal(await docText(page), text);
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await input.press('Backspace');
    const last = page.locator('.tag-chip-name', { hasText: 'walk' });
    assert.ok(await last.evaluate(el => el === document.activeElement));
    await last.dispatchEvent('keydown', { key: 'Backspace', repeat: true });
    await last.dispatchEvent('keydown', { key: 'Backspace', isComposing: true });
    assert.equal(await docText(page), text);
    await last.press('Backspace');
    assert.deepEqual(await page.locator('.tag-chip-name').allTextContents(), ['river']);
    assert.ok(await page.locator('.tag-chip-name:focus').isVisible());
    await page.keyboard.press('Escape');
    assert.ok(await page.locator('.cm-content:focus').isVisible());
  });
});

test('Tag suggestions use the highlighted match and explicitly offer a new tag', async () => {
  await withPage({ notes: [entry, { ...note('Walk.md'), tags: ['散步/河岸'] }], documents: { [entry.path]: '# Notes\n' } }, async page => {
    await page.locator('.tag-add-button').click();
    const input = page.getByRole('combobox', { name: 'Add tag' });
    await input.fill('河岸');
    const existing = page.getByRole('option', { name: /散步\/河岸/ });
    const create = page.getByRole('option', { name: 'Create “河岸”' });
    assert.ok(await create.isVisible());
    assert.equal(await input.getAttribute('aria-activedescendant'), await existing.getAttribute('id'));
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    assert.equal(await docText(page), '# Notes\n');
    await input.press('Enter');
    await page.locator('.tag-chip-name').getByText('散步/河岸').waitFor();
    assert.match(await docText(page), /散步\/河岸/);
    await input.fill('河岸');
    await create.click();
    await input.press('Escape');
    const chips = page.locator('.tag-chip-name');
    assert.equal(await chips.count(), 2);
    await chips.first().press('ArrowRight');
    assert.equal(await chips.last().evaluate(el => el === document.activeElement), true);
    await chips.last().press('Delete');
    assert.equal(await chips.count(), 1);
    await page.locator('.tag-add-button').click();
    await input.fill('partial');
    await input.press('Tab');
    assert.doesNotMatch(await docText(page), /partial/);
  });
});

test('Table option colors are chosen directly and saved only with the field', async () => {
  const field = { id: 's', name: 'Status', type: 'select', options: [{ id: 'open', name: 'Open', color: 'blue' }] };
  const table = { kind: 'data', version: 2, fields: [{ id: 'r', name: 'Record', type: 'text' }, field],
    records: [{ id: 'row', values: { r: 'Sample', s: 'open' } }],
    views: [{ id: 'v', name: 'Grid', type: 'grid', filters: [], sorts: [], match: 'all', hidden: [], widths: {}, summary: {} }], active: 'v' };
  const fence = '\x60\x60\x60nolora-block\n' + JSON.stringify(table) + '\n\x60\x60\x60';
  await withPage({ documents: { [entry.path]: fence } }, async page => {
    await page.locator('.note-block-edit').click();
    const editField = async () => {
      await page.getByRole('columnheader', { name: /Status/ }).locator('.grid-head-button').click();
      await page.getByRole('menuitem', { name: 'Edit field' }).click();
    };
    assert.equal(await page.getByRole('button', { name: 'Monthly summary' }).count(), 0);
    await editField();
    const trigger = page.locator('.field-color-trigger');
    await trigger.click();
    const palette = page.locator('.field-color-palette');
    assert.equal(await palette.getByRole('button').count(), 9);
    assert.ok(await palette.getByRole('button', { name: 'Blue', pressed: true }).evaluate(el => el === document.activeElement));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await palette.waitFor({ state: 'hidden' });
    assert.ok(await trigger.isVisible());
    await trigger.click();
    await palette.getByRole('button', { name: 'Teal' }).click();
    assert.match(await trigger.getAttribute('aria-label'), /Teal/);
    await page.locator('.field-editor').getByRole('button', { name: 'Cancel' }).click();
    await editField();
    assert.match(await trigger.getAttribute('aria-label'), /Blue/);
    await trigger.click();
    await palette.getByRole('button', { name: 'Purple' }).click();
    await page.locator('.field-editor button[type=submit]').click();
    await editField();
    assert.match(await trigger.getAttribute('aria-label'), /Purple/);
  });
});
