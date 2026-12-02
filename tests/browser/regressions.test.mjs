import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { check } from '../properties.mjs';
import { note, waitForCall, withPage } from './fixture.mjs';

const plain = note('Startup.md');
const editor = page => page.locator('.cm-content');
const shell = (page, action) => page.evaluate(action => window.fixture.emit('menu-action', action), action);
const docText = page => editor(page).evaluate(el => el.cmTile.root.view.state.doc.toString());

test('U01 · note list virtualization keeps keyboard focus and resets the scroll for same-named folders', { timeout: 60_000 }, async () => {
  const examples = [['工作', '生活', 960]];
  await check(fc.asyncProperty(fc.constantFrom('工作', 'Équipe'), fc.constantFrom('生活', '家庭'),
    fc.integer({ min: 82, max: 190 }), async (a, b, length) => {
      const folders = [a, a + '/周报', b, b + '/周报'];
      const notes = [plain, ...[a, b].flatMap(parent => Array.from({ length }, (_, index) =>
        note(`${parent}/周报/note-${String(index).padStart(3, '0')}.md`)))];
      await withPage({ notes, folders }, async page => {
        const branch = path => page.locator(`[data-folder-path="${path}"]`);
        const folder = path => branch(path).locator(':scope > .folder-row .folder-link');
        const show = path => branch(path).locator(':scope > .tree-children > .tree-more').click();
        const rows = page.locator('.note-rows');
        await folder(a).click();
        await folder(a + '/周报').click();
        await show(a + '/周报');
        await rows.locator('.note-row').first().focus();
        await page.keyboard.press('End');
        assert.equal(await rows.locator('.note-row:focus').getAttribute('title'), notes[length].path);
        assert.ok(await rows.evaluate(el => el.scrollTop) > 0);
        assert.ok(await rows.locator('.note-row').count() <= 35);
        await page.keyboard.press('ArrowUp');
        assert.equal(await rows.locator('.note-row:focus').getAttribute('title'), notes[length - 1].path);
        await page.keyboard.press('Home');
        assert.equal(await rows.locator('.note-row:focus').getAttribute('title'), notes[1].path);
        await page.keyboard.press('End');
        await folder(b).click();
        await folder(b + '/周报').click();
        await show(b + '/周报');
        assert.equal(await rows.evaluate(el => el.scrollTop), 0);
        assert.equal(await rows.locator('.note-row').first().getAttribute('title'), notes[length + 1].path);
      });
    }), { numRuns: 5, examples });
});

test('U02 and U03 · search focus, wrapping, virtualization and stale responses respect the current query', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 66, max: 260 }), fc.constantFrom('marker', '对照词'), async (total, term) => {
    const hits = Array.from({ length: total }, (_, i) => ({ path: plain.path, line: i + 2, text: term + ' ' + i }));
    const doc = ['# Startup', ...hits.map(item => item.text)].join('\n');
    await withPage({ documents: { [plain.path]: doc }, matches: { [term]: hits }, heldQueries: ['outdated'] }, async page => {
      await page.locator('.sidebar-search').click();
      const scope = page.locator('.search-tabs button').nth(2);
      const input = page.getByRole('combobox');
      await input.fill('outdated');
      await waitForCall(page, 'next_matches');
      const oldId = await page.evaluate(() => window.fixture.calls.find(call => call.command === 'start_search').args.queryId);
      await scope.focus();
      await page.keyboard.press('Enter');
      assert.equal(await scope.getAttribute('aria-pressed'), 'true');
      assert.equal(await input.isVisible(), true);
      await input.fill(term);
      await page.waitForFunction(count => document.querySelector('[role="option"]')?.getAttribute('aria-setsize') === String(count), total);
      await page.evaluate(({ oldId, path }) => window.fixture.finish('next_matches', 'outdated',
        { queryId: oldId, status: 'complete', skipped: 0, matches: [{ path, line: 1, text: 'stale-result' }] }), { oldId, path: plain.path });
      await page.setViewportSize({ width: 700, height: 488 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const palette = await page.locator('.search-dialog').boundingBox();
      const footer = await page.locator('.search-footer').boundingBox();
      assert.ok(footer.y + footer.height <= palette.y + palette.height, 'the search shortcuts must fit below the scrolling results');
      assert.equal(await page.getByText('stale-result').count(), 0);
      assert.equal(await page.getByRole('option').first().getAttribute('aria-setsize'), String(total));
      // At this point Enter would open an available match if it escaped the focused scope button.
      await scope.focus();
      await page.keyboard.press('Enter');
      const state = await page.evaluate(() => document.querySelector('.search-dialog')?.dataset.state);
      assert.equal(state, 'open', 'Enter on the scope must leave the search dialog open');
      await input.press('ArrowUp');
      const selected = page.getByRole('option', { selected: true });
      assert.equal(await selected.getAttribute('aria-posinset'), String(total));
      assert.ok(await page.getByRole('option').count() <= 24);
      await input.press('ArrowDown');
      assert.equal(await selected.getAttribute('aria-posinset'), '1');
      await input.press('Enter');
      await input.waitFor({ state: 'hidden' });
      assert.equal(await editor(page).evaluate(el => el.cmTile.root.view.state.selection.main.from), '# Startup\n'.length);
    });
  }), { numRuns: 5, examples: [[233, '对照词']] });
});

test('U04 · PicGo edits cancel confirmation and ignore an old response in either delivery order', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.nat({ max: 500 }), fc.boolean(), async (id, lateOld) => {
    const previous = 'http://127.0.0.1:36677/old-' + id;
    const next = 'http://127.0.0.1:36677/new-' + id;
    const url = 'https://fixture.invalid/new-' + id + '.png';
    await withPage({}, async page => {
      await page.locator('.sidebar-settings').click();
      await page.getByRole('button', { name: 'Image hosting', exact: true }).click();
      await page.getByRole('radio', { name: /PicGo/ }).click();
      const endpoint = page.locator('.settings-image-bed input[type=url]');
      const upload = page.getByRole('button', { name: 'Test upload', exact: true });
      const reset = page.getByRole('button', { name: 'Restore defaults', exact: true });
      await endpoint.fill(previous);
      await reset.click();
      const confirm = page.getByRole('alertdialog');
      await confirm.waitFor();
      await endpoint.fill(previous + '/confirmed');
      await confirm.waitFor({ state: 'hidden' });
      await endpoint.fill(previous);
      await upload.click();
      await waitForCall(page, 'picgo_upload_temp', 'endpoint', previous);
      await endpoint.fill(next);
      await upload.click();
      await waitForCall(page, 'picgo_upload_temp', 'endpoint', next);
      const answer = (key, status, body) => page.evaluate(({ key, status, body }) =>
        window.fixture.finish('picgo_upload_temp', key, { status, body }), { key, status, body });
      if (!lateOld) await answer(previous, 500, 'failure from obsolete endpoint');
      await answer(next, 200, url);
      const result = page.locator('.settings-test-result.is-ok');
      await result.waitFor();
      if (lateOld) await answer(previous, 500, 'failure from obsolete endpoint');
      assert.match(await result.innerText(), new RegExp('new-' + id + '\\.png'));
      assert.equal(await page.locator('.settings-test-result.is-error').count(), 0);
    });
  }), { numRuns: 4, examples: [[1, false], [2, true]] });
});

test('U05 · switching writing, source and reading modes keeps the live word count and undo history', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 1, max: 14 }), fc.constantFrom('字', '한', '文'), async (count, char) => {
    const original = '# Start\n\n初稿';
    await withPage({ documents: { [plain.path]: original } }, async page => {
      await editor(page).evaluate((el, text) => {
        const view = el.cmTile.root.view;
        view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: 'input.type' });
      }, char.repeat(count));
      const expected = String(3 + count) + ' words';
      await shell(page, 'toggle-source');
      await page.locator('.editor-mount:not(.live-editor)').waitFor();
      await page.waitForFunction(text => document.querySelector('.status-bar span')?.textContent === text, expected);
      await shell(page, 'read-mode');
      await page.locator('.preview-scroller .prose').waitFor();
      assert.equal(await page.locator('.status-bar span').innerText(), expected);
      await shell(page, 'read-mode');
      await editor(page).waitFor({ state: 'visible' });
      assert.equal(await docText(page), original + char.repeat(count));
      assert.equal(await page.locator('.status-bar span').innerText(), expected);
      await editor(page).press('ControlOrMeta+z');
      assert.equal(await docText(page), original);
    });
  }), { numRuns: 5, examples: [[4, '字']] });
});

test('U06 · an ordinary note loads no math or highlight engine and rich notes render both on demand', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 1, max: 12 }), fc.constantFrom('js', 'javascript'), async (n, language) => {
    await withPage({ documents: { [plain.path]: '# Startup\n\nPlain text' } }, async (page, requests) => {
      const engine = /\/src\/(math-engine|code-languages)\.ts/;
      assert.deepEqual(requests.filter(url => engine.test(url)), []);
      const source = `# Startup\n\nFormula $x+${n}$ here\n\n\`\`\`${language}\nconst x = ${n}\n\`\`\`\n`;
      await editor(page).evaluate((el, text) => {
        const view = el.cmTile.root.view;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
      }, source);
      await page.locator('.cm-live-math-inline .katex, .cm-live-inline-math .katex, .cm-live-math .katex').first().waitFor({ state: 'attached' });
      await page.locator('.cm-editor .hljs-keyword').first().waitFor({ state: 'attached' });
      assert.deepEqual(new Set(requests.flatMap(url => [...url.matchAll(new RegExp(engine, 'g'))].map(match => match[1]))),
        new Set(['math-engine', 'code-languages']));
      assert.equal(await docText(page), source);
    });
  }), { numRuns: 3 });
});

test('U07 · large note search can discard prior work, count the latest input and replace exactly its matches', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 2200, max: 3300 }), fc.constantFrom('needle', '对照'), async (size, word) => {
    const filler = 'Mixed emoji 📝 accented café and several more filler words to exceed the worker budget.';
    const lines = Array.from({ length: size }, (_, i) => (i % 109 === 0 ? word + ' ' : '') + filler);
    await withPage({ documents: { [plain.path]: lines.join('\n') } }, async (page, requests) => {
      await shell(page, 'find');
      const search = page.locator('input[name=search]');
      await search.waitFor();
      await search.fill('filler');
      if (!requests.some(url => url.includes('search-count.worker'))) {
        await page.waitForRequest(request => request.url().includes('search-count.worker'));
      }
      await search.fill('missing');
      await search.fill(word);
      const expected = lines.filter(line => line.startsWith(word)).length;
      await page.waitForFunction(count => document.querySelector('.cm-search-count')?.textContent?.includes(String(count)), expected);
      await page.locator('input[name=replace]').fill('updated');
      await page.getByRole('button', { name: 'Replace all matches' }).click();
      assert.equal(await docText(page), lines.map(line => line.replace(word, 'updated')).join('\n'));
    });
  }), { numRuns: 3 });
});

test('U08 · reopening a rendered note reuses the preview until the underlying text changes', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.constantFrom('changed', '新内容', '変更 📝'), fc.integer({ min: 2, max: 4 }), async (marker, visits) => {
    await withPage({ documents: { [plain.path]: '# Startup\n\nOriginal preview' } }, async page => {
      const preview = page.locator('.preview-scroller .prose');
      const open = () => page.locator('.mode-toggle').click();
      const calls = () => page.evaluate(() => window.fixture.previewReads);
      for (let i = 0; i < visits; i++) {
        await open();
        await preview.waitFor();
        assert.match(await preview.innerText(), /Original preview/);
        assert.equal(await calls(), 1);
        await open();
        await editor(page).waitFor();
      }
      await editor(page).evaluate((el, text) => {
        const view = el.cmTile.root.view;
        view.dispatch({ changes: { from: view.state.doc.length, insert: '\n' + text } });
      }, marker);
      await open();
      await page.waitForFunction(text => document.querySelector('.preview-scroller .prose')?.textContent?.includes(text), marker);
      assert.equal(await calls(), 2);
    });
  }), { numRuns: 4 });
});

test('U09 · trusted folder drops respect nested targets and persist only the destination siblings', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.constantFrom('项目', 'café', 'Archives'), fc.boolean(), async (label, keyboardFirst) => {
    const source = 'B-' + label;
    const target = 'C-destination', sibling = 'A-control', child = target + '/Existing';
    const moved = target + '/' + source, pathname = source + '/Note.md';
    await withPage({ folders: [sibling, source, source + '/Subfolder', target, child],
      notes: [plain, note(pathname)], documents: { [pathname]: '# Note\n\n[Reference](../assets/Photo.png)' },
    }, async page => {
      const folder = path => page.locator(`[data-folder-path="${path}"] > .folder-row .folder-link`);
      const point = async (path, fraction) => {
        const rect = await folder(path).boundingBox();
        assert.ok(rect);
        return [rect.x + 48, rect.y + rect.height * fraction];
      };
      const drag = async (from, to, fraction, valid) => {
        await page.mouse.move(...await point(from, .5));
        await page.mouse.down();
        await page.mouse.move(...await point(to, fraction), { steps: 5 });
        const preview = page.locator('.folder-drag-preview');
        await preview.waitFor();
        assert.equal(await preview.getAttribute('data-available'), String(valid));
        if (valid) assert.match(await preview.locator('small').innerText(), /into C-destination/);
        await page.mouse.up();
        await preview.waitFor({ state: 'hidden' });
      };
      if (keyboardFirst) {
        await folder(source).press('Alt+ArrowUp');
        await waitForCall(page, 'set_folder_order');
        assert.deepEqual(await page.locator('.folder-tree > [data-folder-path]').evaluateAll(rows => rows.map(row => row.dataset.folderPath)),
          [source, sibling, target]);
      }
      await folder(source).click();
      await drag(source, source + '/Subfolder', .5, false);
      assert.equal(await page.evaluate(() => window.fixture.calls.filter(call => call.command === 'change_folder').length), 0);
      await drag(source, target, .5, true);
      await waitForCall(page, 'change_folder', 'to', moved);
      await folder(moved).waitFor();
      assert.equal(await folder(source).count(), 0);
      assert.deepEqual(await page.evaluate(() => window.fixture.calls.find(call => call.command === 'change_folder').args.moveOrder), [child, moved]);
      await waitForCall(page, 'save_doc');
      assert.equal(await page.evaluate(() => window.fixture.calls.find(call => call.command === 'save_doc').args.snapshot.text),
        '# Note\n\n[Reference](../../assets/Photo.png)');
    });
  }), { numRuns: 4, examples: [['项目', true]] });
});

test('U10 · startup falls back to English and the first supported locale wins on a later session', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.constantFrom('pt-BR', 'ru-RU', 'ar-EG'),
    fc.constantFrom(['zh-MO', 'zh-Hant'], ['fr-CA', 'fr'], ['de-CH', 'de']), async (unknown, [tag, locale]) => {
      await withPage({ locale: null, languages: [unknown] }, async page => {
        assert.equal(await page.locator('html').getAttribute('lang'), 'en');
        assert.equal(await page.locator('.sidebar-search').innerText().then(text => text.includes('Search notes')), true);
      });
      await withPage({ locale: null, languages: [unknown, tag, 'ja-JP'] }, async page => {
        assert.equal(await page.locator('html').getAttribute('lang'), locale);
      });
    }), { numRuns: 3 });
});

test('U14 · the first desktop launch waits for a folder and stays on the welcome screen after cancellation', async () => {
  await withPage({ firstLaunch: true, cancelFirstPick: true, locale: 'zh-CN' }, async page => {
    await page.setViewportSize({ width: 760, height: 560 });
    const welcome = page.getByRole('heading', { name: '从一个文件夹开始' });
    const picker = page.getByRole('button', { name: '打开文件夹' });
    await welcome.waitFor({ state: 'visible' });
    assert.equal(await editor(page).count(), 0);
    assert.equal(await page.locator('.sidebar').count(), 0);
    assert.equal(await picker.evaluate(button => document.activeElement === button), true);

    await page.keyboard.press('Enter');
    await waitForCall(page, 'open_vault');
    await page.waitForFunction(() => document.querySelector('.library-welcome button')?.disabled === false);
    assert.equal(await welcome.isVisible(), true);
    assert.equal(await editor(page).count(), 0);

    await page.setViewportSize({ width: 1440, height: 900 });
    await picker.click();
    await editor(page).waitFor({ state: 'visible' });
    assert.equal(await welcome.count(), 0);
    assert.equal(await docText(page), 'Test body\n');
  });
  const restoreNotice = { code: 'authorization', messageKey: 'error.lastLibraryUnavailable' };
  await withPage({ firstLaunch: true, restoreNotice }, async page => {
    await page.getByRole('heading', { name: 'Start with a folder' }).waitFor();
    await page.getByText('The last library is unavailable. Choose its folder again.', { exact: true }).waitFor();
    assert.equal(await editor(page).count(), 0);
  });
});

test('U15 · the intro plays once on a first launch, yields to a key press, and lands on the welcome screen', { timeout: 60_000 }, async () => {
  const played = page => page.evaluate(() => localStorage.getItem('nolora.intro'));
  await withPage({ firstLaunch: true, motion: true }, async page => {
    const intro = page.locator('.intro');
    const picker = page.getByRole('button', { name: 'Open folder' });
    await intro.waitFor();
    assert.equal(await played(page), 'seen');

    // The folder button waits under the stage. A key skips the intro; it must not also press the button.
    await page.keyboard.press('Enter');
    await intro.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.fixture.calls.some(call => call.command === 'open_vault')), false);
    assert.equal(await picker.evaluate(button => document.activeElement === button), true);
    await page.waitForFunction(() => !document.documentElement.dataset.intro);
    assert.deepEqual(await page.locator('.library-welcome-content > *')
      .evaluateAll(items => items.map(item => getComputedStyle(item).opacity)), ['1', '1', '1', '1']);

    await page.reload();
    await picker.waitFor();
    assert.equal(await intro.count(), 0);
  });
  await withPage({ firstLaunch: true, motion: true }, async page => {
    // Left alone, the mark comes to rest exactly on the icon of the welcome screen before the stage lets go.
    const offset = await page.waitForFunction(() => {
      const mark = document.querySelector('.intro-mark')?.getBoundingClientRect();
      const icon = document.querySelector('.library-welcome-content > img')?.getBoundingClientRect();
      return document.documentElement.dataset.intro === 'landed' && mark && icon
        && [mark.x - icon.x, mark.y - icon.y, mark.width - icon.width, mark.height - icon.height];
    }, null, { timeout: 10_000, polling: 'raf' });
    for (const distance of await offset.jsonValue()) assert.ok(Math.abs(distance) < 0.5, 'the mark lands ' + distance + 'px off the icon');
    await page.locator('.intro').waitFor({ state: 'detached' });
  });
  // An installation from before the intro has saved a theme; reduced motion goes straight to the app. Neither is asked again.
  for (const spec of [{ motion: true, storage: { 'nolora.theme': 'system' } }, {}]) {
    await withPage({ firstLaunch: true, ...spec }, async page => {
      assert.equal(await page.locator('.intro').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.intro), undefined);
      assert.equal(await played(page), 'seen');
    });
  }
});

test('N04 · the editor ignores stale native actions and treats composition and Return as distinct undo steps', { timeout: 60_000 }, async () => {
  const board = '\x60\x60\x60nolora-block\n{"version":1,"kind":"board","nodes":[],"edges":[]}\n\x60\x60\x60';
  await check(fc.asyncProperty(fc.constantFrom('中', '📝', 'e\u0301'), fc.constantFrom('拼音', '中文', '新 📝'),
    fc.integer({ min: 0, max: 40 }), async (selected, committed, padding) => {
      const before = '# Heading\n\n' + 'padding 🪶 '.repeat(padding) + '\n\nStart ';
      const source = before + selected + '尾部\n\n' + board;
      const from = before.length, to = from + selected.length;
      await withPage({ mac: true, documents: { [plain.path]: source } }, async page => {
        await page.locator('.cm-board-slot').first().waitFor();
        await editor(page).evaluate((el, [from, to]) => {
          const view = el.cmTile.root.view;
          view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
          view.focus();
        }, [from, to]);
        await page.waitForFunction(([from, to]) => window.fixture.input.some(message =>
          message.kind === 'context' && message.selection[0] === from && message.selection[1] === to), [from, to]);
        const context = await page.evaluate(() => window.fixture.input.findLast(message => message.kind === 'context'));
        assert.equal(context.text, source.slice(Math.max(0, from - 256), Math.min(source.length, to + 256)));
        assert.equal(context.from, Math.max(0, from - 256));
        const edit = { id: context.id, revision: context.revision, serial: 1, from, to, text: 'pin', selection: [from + 3, from + 3] };
        const act = changes => page.evaluate(action => window.__noloraNativeInput(action), { ...edit, ...changes });
        const expected = before + committed + source.slice(to);
        await act({ kind: 'mark' });
        assert.equal(await page.locator('.cm-ime-marked').textContent(), 'pin');
        assert.equal(await docText(page), source);
        await act({ kind: 'key', key: 'Enter', keyVersion: context.keyVersion + 1 });
        await act({ kind: 'insert', id: context.id + 1, serial: 5, text: 'wrong' });
        await act({ kind: 'insert', revision: context.revision - 1, serial: 5, text: 'wrong' });
        await act({ kind: 'insert', serial: 1, text: 'wrong' });
        assert.equal(await docText(page), source);
        await act({ kind: 'insert', serial: 2, text: committed, selection: [from + committed.length, from + committed.length] });
        assert.equal(await docText(page), expected);
        await act({ kind: 'key', key: 'Enter', keyVersion: context.keyVersion + 1 });
        assert.equal(await docText(page), before + committed + '\n' + source.slice(to));
        await editor(page).press('Meta+z');
        assert.equal(await docText(page), expected);
        await editor(page).press('Meta+z');
        assert.equal(await docText(page), source);
      });
    }), { numRuns: 5, examples: [['📝', '拼音', 0]] });
});

test('U11 · incremental edits recompute display math when unchanged delimiters move into and out of code', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.nat({ max: 99 }), fc.integer({ min: 1, max: 12 }), async (n, padding) => {
    const prefix = '# Startup\n\n' + 'paragraph 🪶\n'.repeat(padding) + '\n';
    const formula = '$$\nx+' + n + '\n$$';
    const source = prefix + formula + '\n\nEnd';
    const fence = '\x60\x60\x60';
    await withPage({ documents: { [plain.path]: source } }, async page => {
      const math = page.locator('.cm-live-math-block .katex');
      await math.waitFor({ state: 'attached' });
      await editor(page).evaluate((el, { start, length, fence }) => el.cmTile.root.view.dispatch({
        changes: [{ from: start, insert: fence + 'text\n' }, { from: start + length, insert: '\n' + fence }],
        selection: { anchor: 0 },
      }), { start: prefix.length, length: formula.length, fence });
      await math.waitFor({ state: 'detached' });
      const insideCode = prefix + fence + 'text\n' + formula + '\n' + fence + '\n\nEnd';
      assert.equal(await docText(page), insideCode);
      await editor(page).press('ControlOrMeta+z');
      await math.waitFor({ state: 'attached' });
      assert.equal(await docText(page), source);
    });
  }), { numRuns: 4 });
});

test('U12 · editing an active long code block does not read its entire body for a preview', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 1400, max: 2800 }), fc.constantFrom('js', 'python'), async (rows, language) => {
    const code = '    ' + 'very_long_identifier = 42; // content in a code block'.repeat(3) + '\n';
    const prefix = '# Startup\n\n\x60\x60\x60' + language + '\n';
    const source = prefix + code.repeat(rows) + '\x60\x60\x60\n\nEnd';
    await withPage({ documents: { [plain.path]: source } }, async page => {
      const at = prefix.length + 4;
      await editor(page).evaluate((el, at) => {
        const view = el.cmTile.root.view;
        view.dispatch({ selection: { anchor: at }, scrollIntoView: true });
        view.focus();
      }, at);
      await page.locator('.cm-code-edit-header').first().waitFor();
      await page.waitForFunction(length => {
        const view = document.querySelector('.cm-content')?.cmTile.root.view;
        return view?.hasFocus && view.viewport.to - view.viewport.from < length / 4;
      }, source.length);
      // Let the editor finish moving from the collapsed preview to the active viewport.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const largest = await editor(page).evaluate((el, at) => {
        const view = el.cmTile.root.view;
        const prototype = Object.getPrototypeOf(view.state);
        const slice = prototype.sliceDoc;
        let largest = 0;
        prototype.sliceDoc = function (from = 0, to = this.doc.length) {
          largest = Math.max(largest, to - from);
          return slice.call(this, from, to);
        };
        try {
          view.dispatch({ changes: { from: at, insert: '@' }, selection: { anchor: at + 1 }, userEvent: 'input.type' });
          return largest;
        } finally {
          prototype.sliceDoc = slice;
        }
      }, at);
      assert.ok(largest < source.length / 2, `editing requested ${largest} of ${source.length} code units`);
      assert.equal(await docText(page), source.slice(0, at) + '@' + source.slice(at));
    });
  }), { numRuns: 3 });
});

test('N05 · consecutive native heading keys preserve indentation and the surrounding Markdown', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 0, max: 3 }), async (level, spaces) => {
    const before = '# Heading\n\n' + ' '.repeat(spaces);
    const after = '\n\n**Unrelated text**\n';
    await withPage({ mac: true, documents: { [plain.path]: before + after } }, async page => {
      await editor(page).evaluate((el, at) => {
        const view = el.cmTile.root.view;
        view.dispatch({ selection: { anchor: at } });
        view.focus();
      }, before.length);
      const read = () => page.evaluate(() => window.__noloraReadInput());
      const key = async value => {
        const { id, keyVersion } = await read();
        await page.evaluate(action => window.__noloraNativeInput(action), { kind: 'key', id, keyVersion: keyVersion + 1, key: value });
      };
      assert.equal((await read()).hashes, 0);
      for (let i = 1; i <= level; i++) {
        await key('#');
        assert.equal((await read()).hashes, i);
        assert.equal(await docText(page), before + '#'.repeat(i) + after);
      }
      await key(' ');
      assert.equal((await read()).hashes, -1);
      await page.keyboard.insertText('标题');
      const expected = before + '#'.repeat(level) + ' 标题' + after;
      assert.equal(await docText(page), expected);
      await page.locator('.sidebar-search').focus();
      await page.waitForFunction(() => [...document.querySelectorAll('.cm-live-heading')].some(row => row.textContent.includes('标题')));
    });
  }), { numRuns: 5, examples: [[1, 0], [4, 3], [6, 0]] });
});

test('U13 · All search uses fresh title and tag results before the sidebar catalog updates', { timeout: 60_000 }, async () => {
  await check(fc.asyncProperty(fc.constantFrom('Marker', '周报', 'Café'), fc.nat({ max: 999 }), async (term, id) => {
    const original = note('Metadata.md', 'Old title');
    const tagNote = note('Tags.md', 'Tag-only note');
    const bodyNote = note('Body.md', 'Body-only note');
    const newest = { ...original, title: term + ' title ' + id };
    const tag = { ...tagNote, tags: ['records/' + term.toLowerCase()] };
    const termNfc = term.normalize('NFC');
    const hits = [
      { path: newest.path, line: 4, text: 'Duplicate body ' + term },
      { path: tag.path, line: 8, text: 'Duplicate tag body ' + term },
      { path: bodyNote.path, line: 9, text: 'Independent match ' + term },
    ];
    await withPage({ notes: [original, tagNote, bodyNote], metadata: [newest, tag, bodyNote], matches: { [termNfc]: hits } }, async page => {
      await page.locator('.sidebar-search').click();
      await page.getByRole('combobox').fill(term.normalize('NFD'));
      await waitForCall(page, 'search_notes', 'generation', 1);
      await page.waitForFunction(() => document.querySelector('[role="option"]')?.getAttribute('aria-setsize') === '3');
      const titles = await page.locator('.search-result strong').allTextContents();
      assert.deepEqual(titles, [newest.title, tag.title, bodyNote.title]);
      assert.equal(await page.getByText('Duplicate body', { exact: false }).count(), 0);
      assert.equal(await page.getByText('Duplicate tag body', { exact: false }).count(), 0);
    });
  }), { numRuns: 4 });
});
