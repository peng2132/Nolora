import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForCall, withPage } from './fixture.mjs';

const board = {
  version: 1, kind: 'board',
  nodes: [{ id: 'Shape', x: 10, y: 10, label: 'Shape', shape: 'process' }], edges: [],
};
const boardText = '```nolora-block\n' + JSON.stringify(board) + '\n```\n';

test('Selecting the arrow cancels a temporary hand even while Space repeats', async () => {
  await withPage({ platform: 'Win32', documents: { 'Startup.md': boardText } }, async page => {
    await page.locator('.note-block-edit').click();
    const canvas = page.locator('.block-canvas');
    const arrow = page.getByRole('button', { name: 'Select', exact: true });
    const hand = page.getByRole('button', { name: 'Pan canvas', exact: true });
    const withTool = tool => page.locator(`.block-canvas[data-tool="${tool}"]`).waitFor();
    await hand.click();
    await withTool('hand');
    await arrow.click();
    await withTool('select');

    await page.keyboard.down('Space');
    await withTool('hand');
    await arrow.click();
    assert.equal(await canvas.getAttribute('data-tool'), 'select');
    await page.keyboard.down('Space');
    assert.equal(await canvas.getAttribute('data-tool'), 'select');
    assert.equal(await arrow.getAttribute('aria-pressed'), 'true');
    const shape = canvas.locator('.react-flow__node[data-id="Shape"]');
    await shape.click();
    await canvas.locator('.react-flow__node.selected[data-id="Shape"]').waitFor();

    await page.keyboard.up('Space');
    await page.keyboard.down('Space');
    await withTool('hand');
    assert.equal(await hand.getAttribute('aria-pressed'), 'true');
    await page.keyboard.up('Space');
    await withTool('select');
  });
});

test('A right-button pan stops when the right button is released during a mouse chord', async () => {
  await withPage({ platform: 'Win32', documents: { 'Startup.md': boardText } }, async page => {
    await page.locator('.note-block-edit').click();
    const pane = page.locator('.react-flow__pane');
    const viewport = page.locator('.react-flow__viewport');
    const transform = () => viewport.evaluate(element => element.style.transform);
    await pane.waitFor();
    const bounds = await pane.boundingBox();
    const x = bounds.x + bounds.width * 0.75;
    const y = bounds.y + bounds.height * 0.2;
    const initial = await transform();
    await page.mouse.move(x, y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(x + 40, y + 25);
    await page.locator('.block-canvas[data-right-pan="true"]').waitFor();
    const panned = await transform();
    assert.notEqual(panned, initial);

    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'right' });
    await page.mouse.move(x + 80, y + 50);
    await page.locator('.block-canvas[data-tool="select"]').waitFor();
    await page.mouse.up({ button: 'left' });
    assert.equal(await transform(), panned);
  });
});

test('Ctrl+Q in the Windows editor requests native close and saves through the close guard', async () => {
  await withPage({ platform: 'Win32' }, async page => {
    const editor = page.locator('.cm-content');
    await editor.click();
    await page.keyboard.insertText('synthetic change');
    await page.keyboard.press('Control+q');
    await waitForCall(page, 'finish_close');
    const calls = await page.evaluate(() => window.fixture.calls);
    const close = calls.findIndex(({ command }) => command === 'plugin:window|close');
    const ack = calls.findIndex(({ command }) => command === 'ack_close');
    const save = calls.findIndex(({ command }) => command === 'save_doc');
    const finish = calls.findIndex(({ command }) => command === 'finish_close');
    assert.equal(calls[close]?.args.label, 'main');
    assert.ok(close < ack && ack < save && save < finish);
    assert.match(calls[save].args.snapshot.text, /synthetic change/);
  });
});

test('The Windows caption follows the workspace theme and yields to forced colors', async () => {
  await withPage({ platform: 'Win32', storage: { 'nolora.theme': 'system' } }, async page => {
    const latest = () => page.evaluate(() => window.fixture.calls.filter(({ command }) => command === 'set_window_theme').at(-1).args);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('html[data-theme="dark"]').waitFor();
    assert.deepEqual(await latest(), { theme: null, captionTheme: 'dark' });

    await page.emulateMedia({ colorScheme: 'dark', forcedColors: 'active' });
    await waitForCall(page, 'set_window_theme', 'captionTheme', null);
    assert.deepEqual(await latest(), { theme: null, captionTheme: null });

    await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
    await page.locator('html[data-theme="light"]').waitFor();
    assert.deepEqual(await latest(), { theme: null, captionTheme: 'light' });
  });
});
