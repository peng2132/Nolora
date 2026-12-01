import assert from 'node:assert/strict';
import test from 'node:test';
import { Text } from '@codemirror/state';
import { evaluate, fieldReference, parseFormula, references } from '../src/data-formula.ts';
import { fromTSV, groupRecords, isFormulaError, materialize, newView, parseCell, passesFilters, prefillValues, readDataBlock, removeField, renameFormulaReferences, toTSV, validDate, viewRecords } from '../src/data-model.ts';
import { frontMatterTags, frontmatterEnd, setFrontMatterTags } from '../src/front-matter-tags.ts';
import { rotate } from '../src/graph-geometry.ts';
import { inkHit, strokePath } from '../src/graph-ink.ts';
import { lineDiff } from '../src/line-diff.ts';
import { scanMathRanges } from '../src/math-render.ts';
import { graphBounds, layoutGraph, mindToMarkdown, parseMarkdownTopics, setFoldDepth } from '../src/mind-map.ts';
import { blockSource, maxBlockSource, readBlock, readBlockSource } from '../src/note-blocks.ts';
import { renderDocxBlob, renderNoteExport, safeFileName } from '../src/note-export.ts';
import { headingIds } from '../src/outline.ts';
import { applyEdits, relinkEdits } from '../src/relink.ts';
import { inboundEdits, linkedPath, relinkContext } from '../src/relink-notes.ts';

const field = (id, type = 'text', extra = {}) => ({ id, name: id, type, ...extra });
const row = (id, values) => ({ id, values });
const table = (fields, records) => {
  const view = newView('grid', fields);
  return { version: 2, kind: 'data', fields, records, views: [view], active: view.id };
};
const graph = (kind, nodes, edges = []) => ({ version: 1, kind, nodes, edges });
const node = (id, data) => ({ id, label: id, shape: 'process', x: 0, y: 0, ...data });

test('DOC06 · migrating v1 gives duplicate rows and fields separate identities', () => {
  const stored = { version: 1, kind: 'data', view: 'grid', fields: [{ id: 'v', name: 'One' }, { id: 'v', name: 'Two' }], records: [
    { id: 'same', title: 'First', cover: '', status: 'todo', values: { v: 'alpha' } },
    { id: 'same', title: 'Second', cover: '', status: 'doing', values: { v: 'beta' } },
  ] };
  const block = readBlock(JSON.stringify(stored));
  assert.deepEqual(block.records.map(record => record.id), ['same', 'same-2']);
  const columns = block.fields.slice(2);
  assert.notEqual(columns[0].id, columns[1].id);
  assert.deepEqual(block.records.map(record => columns.map(column => record.values[column.id])), [['alpha', 'alpha'], ['beta', 'beta']]);
  assert.deepEqual(readBlockSource(blockSource(block)), block);
});

test('DOC08 and DOC09 · imported view targets and option keys are normalized', () => {
  const options = [{ id: 'open', name: 'Open', color: 'blue' }, { id: 'open', name: 'Backlog', color: 'gray' }, { id: '', name: 'Empty', color: 'gray' }];
  const block = table([field('title'), field('status', 'select', { options })], [row('x', { status: 'open' })]);
  Object.assign(block.views[0], { type: 'kanban', stack: 'status', cover: 'title', date: 'title' });
  const read = readDataBlock(block);
  assert.deepEqual(read.fields[1].options.map(item => [item.id, item.name]), [['open', 'Open'], ['open-2', 'Backlog'], ['option', 'Empty']]);
  assert.deepEqual(read.records, block.records);
  assert.equal(read.views[0].stack, 'status');
  assert.equal(read.views[0].cover, undefined);
  assert.equal(read.views[0].date, undefined);
  assert.deepEqual(groupRecords(block.fields[1], block.records).map(group => [group.key, group.records.length]), [['open', 1], ['', 0]]);
});

test('DOC11 · prefilled typed equality uses the same rating and progress as filtering', () => {
  const block = table([field('Stars', 'rating', { max: 5 }), field('Work', 'progress')], []);
  const view = { ...block.views[0], filters: [
    { field: 'Stars', operator: 'is', value: '10' }, { field: 'Work', operator: 'is', value: '150%' },
  ] };
  const record = row('x', prefillValues(block, view));
  assert.deepEqual(record.values, { Stars: 5, Work: 1 });
  assert.equal(passesFilters(block, view, record), true);
  assert.equal(passesFilters(block, { ...view, filters: [{ field: 'Stars', operator: 'gt', value: '10' }] }, record), false);
});

test('DOC12 · TSV preserves trailing one-cell empty rows and quoted line endings', () => {
  const alphabet = ['', 'x', '"\t\r\n'];
  for (let width = 1; width <= 2; width++) for (let height = 1; height <= 3; height++) {
    for (let n = 0; n < alphabet.length ** (width * height); n++) {
      const cells = Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => alphabet[Math.floor(n / alphabet.length ** (y * width + x)) % alphabet.length]));
      assert.deepEqual(fromTSV(toTSV(cells)), cells);
    }
  }
  assert.deepEqual(fromTSV('a\r\n'), [['a']]);
  assert.deepEqual(fromTSV('a\r\n""\r\n'), [['a'], ['']]);
});

test('DOC13 · mixed formula sort is independent of record permutation', () => {
  const block = materialize(table([field('Index', 'number'), field('Result', 'formula', { formula: 'IF([Index]=1,-10,IF([Index]=2,-2,"-3"))' })],
    [row('A', { Index: 1 }), row('B', { Index: 2 }), row('C', { Index: 3 })]));
  const view = { ...block.views[0], sorts: [{ field: 'Result' }] };
  for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0], [2, 1, 0]]) {
    assert.deepEqual(viewRecords({ ...block, records: order.map(i => block.records[i]) }, view).map(record => record.id), ['A', 'B', 'C']);
  }
});

test('DOC14 · removing a field clears saved widths and summaries for it alone', () => {
  const block = table([field('A'), field('B')], [row('r', { A: 'one', B: 'two' })]);
  Object.assign(block.views[0], { widths: { A: 100, B: 150 }, summary: { A: 'filled', B: 'empty' } });
  const next = removeField(block, 'B');
  assert.deepEqual(next.views[0].widths, { A: 100 });
  assert.deepEqual(next.views[0].summary, { A: 'filled' });
  assert.deepEqual(next.records[0].values, { A: 'one' });
});

test('DOC16 and DOC17 · quoted formula names and strict calendar inputs round-trip', () => {
  for (const name of [' A ', 'A]}', 'A]"}\\', '件名', 'A]']) {
    assert.deepEqual([...references(parseFormula(fieldReference(name)))], [name]);
  }
  const fields = renameFormulaReferences([field('A'), field('B', 'formula', { formula: '[A] + 1' })], 'A', 'A', 'A]}');
  assert.equal(evaluate(parseFormula(fields[1].formula), name => name === 'A]}' ? 2 : null), 3);
  assert.equal(validDate('2026-02-30'), false);
  assert.equal(validDate('0099-01-01'), true);
  assert.equal(validDate('2028-02-29'), true);
  assert.throws(() => evaluate(parseFormula('DATEADD("2026-02-30", 0)'), () => null));
  assert.equal(evaluate(parseFormula('DATEADD("0099-01-01", 1)'), () => null), '0099-01-02');
  assert.equal(parseCell(field('Day', 'date'), '2026-12-123').invalid, true);
  assert.equal(parseCell(field('Day', 'date'), '2026-12-01T10:30:00+08:00').value, '2026-12-01');
});

test('DOC18 · a 12k formula dependency chain computes and cycles still stay errors', () => {
  const depth = 12_000;
  const fields = Array.from({ length: depth }, (_, index) => field('f' + index, 'formula', { formula: index + 1 === depth ? '1' : '[f' + (index + 1) + '] + 1' }));
  const block = readBlockSource(blockSource(table(fields, [row('r', {})])));
  assert.equal(materialize(block).records[0].values.f0, depth);
  const cycles = materialize(table([field('A', 'formula', { formula: '[B]' }), field('B', 'formula', { formula: '[A]' }), field('C', 'formula', { formula: '[A]' })], [row('r', {})]));
  assert.ok(Object.values(cycles.records[0].values).every(isFormulaError));
});

test('DOC22 and DOC25 · geometry stays finite and layout handles a deep mind map', () => {
  const huge = readBlockSource(blockSource(graph('board', [node('a', { rotation: 1e308 })])));
  assert.ok(Object.values(rotate({ x: 1, y: 0 }, 1e308)).every(Number.isFinite));
  assert.ok(Object.values(graphBounds(huge)).every(Number.isFinite));
  assert.equal(readBlockSource(blockSource(graph('board', [node('a', { x: 1e308 })]))), null);
  const depth = 12_000;
  const deep = graph('mind', Array.from({ length: depth }, (_, index) => node(String(index))),
    Array.from({ length: depth - 1 }, (_, index) => ({ source: String(index), target: String(index + 1) })));
  const result = layoutGraph(readBlockSource(blockSource(deep)));
  assert.equal(result.nodes.length, depth);
  assert.equal(result.nodes[0].topicView.descendants, depth - 1);
  assert.equal(result.nodes.at(-1).topicView.depth, depth - 1);
  assert.equal(result.edges.length, depth - 1);
  assert.equal(layoutGraph(setFoldDepth(deep, 1)).nodes.length, 2);
});

test('DOC26 · Markdown mind-map import retains exported root tasks and notes', () => {
  const topic = { todo: 'done', tags: ['tag'], note: 'Details\nline', link: 'https://example.invalid', boundary: { label: 'Group' }, summary: 'End -->' };
  const block = graph('mind', [node('Root', { topic }), node('Child', { topic: { todo: 'open' } })], [{ source: 'Root', target: 'Child' }]);
  const text = mindToMarkdown(block);
  assert.match(text, /^# \[x\] Root\n/);
  const restored = parseMarkdownTopics(text);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].todo, 'done');
  assert.deepEqual(restored[0].topic, topic);
  assert.deepEqual(restored[0].children.map(item => [item.label, item.todo]), [['Child', 'open']]);
  assert.equal(parseMarkdownTopics(text.replace('# [x] Root', '# [x] Revised'))[0].label, 'Revised');
});

test('DOC28 to DOC30 · anchor uniqueness and YAML tag edits preserve independent values', () => {
  assert.deepEqual(headingIds(['Alpha-2', 'Alpha', 'Alpha', 'Alpha-3']), ['alpha-2', 'alpha', 'alpha-4', 'alpha-3']);
  const source = ['---', 'description: ' + 'a'.repeat(8200), 'tags: ["two, words", \'it\'\'s fine\'] # comment', 'title: Test', '---', '', 'Body'].join('\r\n');
  assert.equal(frontmatterEnd(source), source.indexOf('Body'));
  assert.equal(frontmatterEnd(Text.of(source.split('\r\n'))), source.replaceAll('\r\n', '\n').indexOf('Body'));
  const tags = frontMatterTags(source);
  assert.deepEqual(tags, ['two, words', "it's fine"]);
  const edited = applyEdits(source, [setFrontMatterTags(source, [...tags, 'true'])]);
  assert.deepEqual(frontMatterTags(edited), [...tags, 'true']);
  assert.equal(edited.slice(0, edited.indexOf('tags:')), source.slice(0, source.indexOf('tags:')));
  assert.equal(edited.slice(edited.indexOf(' # comment')), source.slice(source.indexOf(' # comment')));
  assert.equal(setFrontMatterTags('---\ntitle: [unclosed\n---\nBody', ['new']), null);
  const block = '---\ntags:\n- One\n- Two\ntitle: Message\n---\nBody';
  assert.equal(applyEdits(block, [setFrontMatterTags(block, ['Two'])]), block.replace('- One\n', ''));
});

test('DOC33, DOC36 and DOC37 · protected math, large differences and valid fence variants', () => {
  const code = '\x60code\x60';
  const math = '$a ' + code + ' b$\n\n$$ a ' + code + ' b $$\n\n$ok$';
  const skip = [...math.matchAll(new RegExp(code, 'g'))].map(match => ({ from: match.index, to: match.index + match[0].length }));
  assert.deepEqual(scanMathRanges(math, 0, math.length, skip).map(match => match.tex), ['ok']);
  const before = ['removed', ...Array(150_000).fill('x')].join('\n');
  const after = ['one', 'two', ...Array(45).fill('b')].join('\n');
  const difference = lineDiff(before, after);
  assert.ok(difference.approximate);
  assert.equal(difference.lines.length, 150_048);
  assert.equal(lineDiff('a\n' + before, 'b\n' + before).lines.length, 150_003);
  const source = blockSource(graph('board', []));
  const fence = '\x60'.repeat(3);
  assert.ok(readBlockSource(source.replaceAll(fence, '~~~').replaceAll('\n', '\r\n')));
  assert.ok(readBlockSource(source.replaceAll(fence, fence + '\x60')));
  assert.equal(readBlockSource(source.replace(fence, '~~~~')), null);
});

test('DOC39 and DOC40 · Markdown exports count embedded local pictures and filenames avoid devices', async () => {
  const board = blockSource(graph('board', [node('picture', { shape: 'image', image: 'media/p.png' })]));
  const grid = blockSource(table([field('Picture', 'image')], [row('x', { Picture: ['media/q.png', 'https://example.invalid/q'] })]));
  const text = [board, grid, '![A](local.png)'].join('\n\n');
  const result = await renderNoteExport({ format: 'md', path: 'Note.md', text });
  assert.equal(await result.blob.text(), text);
  assert.equal(result.skippedImages, 3);
  assert.equal(safeFileName('NUL.with-suffix', 'Note'), '_NUL.with-suffix');
  assert.equal(safeFileName('COM1.note', 'Note'), '_COM1.note');
  assert.equal(safeFileName('document.nul', 'Note'), 'document.nul');
});

test('DOC41 to DOC43 · relinking preserves delimiters, exact case and readable large blocks', () => {
  const source = '[link](Old.md#topic)\n[[Old#topic]]\n[wrapped](<Old.md#heading>)';
  const before = [{ path: 'Old.md' }, { path: 'Reference.md' }];
  const context = relinkContext(before, new Map([['Old.md', 'New#Name.md']]));
  const rewritten = applyEdits(source, inboundEdits(source, 'Reference.md', context));
  assert.equal(rewritten, '[link](New%23Name.md#topic)\n[[New%23Name#topic]]\n[wrapped](<New%23Name.md#heading>)');
  assert.equal(linkedPath('Reference.md', 'New%23Name.md#topic'), 'New#Name.md');
  const cased = relinkContext([...before, { path: 'old.md' }], new Map([['old.md', 'Other.md']]));
  assert.equal(applyEdits('[A](Old.md) [B](old.md)', inboundEdits('[A](Old.md) [B](old.md)', 'Reference.md', cased)), '[A](Old.md) [B](Other.md)');
  const picture = graph('board', [node('picture', { shape: 'image', image: 'a.png' })]);
  picture.nodes[0].label += 'x'.repeat(maxBlockSource - blockSource(picture).length - 3);
  const almost = blockSource(picture);
  const moved = applyEdits(almost, relinkEdits(almost, 'Start.md', 'A/B/C/D/E/F/G/H/Start.md'));
  assert.equal(readBlockSource(moved).nodes[0].image, '../../../../../../../../a.png');
  assert.ok(moved.length <= maxBlockSource);
});

test('DOC45 · repeated Word pictures share a ZIP entry even at the old overflow count', async () => {
  const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j+qwAAAAASUVORK5CYII=', 'base64'));
  const picture = { type: 'image', alt: '', image: { bytes, width: 1, height: 1, mime: 'image/png', ext: 'png' } };
  const blob = renderDocxBlob('Synthetic', '', Array(65_530).fill(picture));
  const end = new DataView(await blob.slice(-22).arrayBuffer());
  assert.equal(end.getUint32(0, true), 0x06054b50);
  assert.equal(end.getUint16(10, true), 7);
  const distinct = Array.from({ length: 65_529 }, () => ({ ...picture, image: { ...picture.image } }));
  assert.throws(() => renderDocxBlob('Synthetic', '', distinct));
});

test('MOD05 · eraser hits the painted quadratic and not its off-curve control point', () => {
  const path = strokePath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
  const ink = node('stroke', { shape: 'ink', ink: { width: 100, height: 100, path } });
  assert.equal(inkHit(ink, { x: 100, y: 0 }, 10.3), false);
  assert.equal(inkHit(ink, { x: 75, y: 12.5 }, 2), true);
  assert.equal(inkHit(ink, { x: 101, y: 65 }, 2), true);
  assert.equal(inkHit(ink, { x: 103, y: 65 }, 2), false);
});
