import assert from 'node:assert/strict';
import { posix } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { lineDiff } from '../src/line-diff.ts';
import { scanMathRanges } from '../src/math-render.ts';
import { blockSource, readBlockSource } from '../src/note-blocks.ts';
import { scanOutline, sectionAt } from '../src/outline.ts';
import { applyEdits, relinkEdits, relinkTarget } from '../src/relink.ts';
import { inboundEdits, relinkContext } from '../src/relink-notes.ts';
import { check } from './properties.mjs';

const filePart = fc.constantFrom('年报', 'café', '周 报', '100%', 'a(1)', '📝');
const folderName = fc.constantFrom('组', '记录', '归档 2026', '100%', '音楽', 'café');
const plain = fc.array(fc.constantFrom('甲', 'beta', 'é', '📝', ''), { maxLength: 20 });
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

test('M01 · note and folder moves preserve the actual destinations of relative references', () => {
  check(fc.property(folderName, folderName, filePart, fc.boolean(), fc.boolean(), (left, right, filename, wrapped, folderMove) => {
    const from = `库/${left}/专题/说明.md`, to = `历史/${right}/专题/说明.md`;
    const asset = `库/${left}/资料/${filename}.png`;
    const fragment = '?mode=full#第2节';
    const move = folderMove ? { from: `库/${left}`, to: `历史/${right}` } : undefined;
    const relative = encodePath(posix.relative(posix.dirname(from), asset)) + fragment;
    const target = wrapped ? '<' + relative + '>' : relative;
    const moved = relinkTarget(target, from, to, move);
    const raw = wrapped ? moved.slice(1, -1) : moved;
    const pathname = raw.slice(0, -fragment.length);
    assert.equal(raw.slice(-fragment.length), fragment);
    assert.equal(moved.startsWith('<') && moved.endsWith('>'), wrapped);
    const expected = folderMove ? `历史/${right}/资料/${filename}.png` : asset;
    assert.equal(posix.normalize(posix.join(posix.dirname(to), decodeURIComponent(pathname))).normalize('NFC'), expected);
    for (const fixed of ['#标题', 'https://example.invalid/a', '/home/notes.md', '../../../../outside.md']) {
      assert.equal(relinkTarget(fixed, from, to, move), fixed);
    }
    assert.equal(relinkTarget('说明.md#section', from, to.replace('说明', '索引')), '索引.md#section');
  }), { examples: [['记录', '归档 2026', '100%', false, true], ['组', '100%', '周 报', true, false]] });
});

test('M02 · Markdown image, reference and canvas paths move while code examples stay byte-for-byte', () => {
  check(fc.property(filePart, fc.boolean(), (name, inFolder) => {
    const target = '../媒体/' + encodeURIComponent(name) + '.png';
    const expected = (inFolder ? '../媒体/' : '../../现有/媒体/') + name + '.png';
    const from = '现有/笔记/文档.md', to = '新/笔记/文档.md';
    const node = { id: 'n', x: 0, y: 0, label: '图', shape: 'image', image: target };
    const block = { version: 1, kind: 'board', nodes: [node], edges: [] };
    const fence = '```';
    const literal = [fence + 'markdown', `![code](${target})`, fence].join('\n');
    const text = [`![image](${target})`, '', `[ref]: ${target}`, '', literal, '', blockSource(block)].join('\n');
    const move = inFolder ? { from: '现有', to: '新' } : undefined;
    const rewritten = applyEdits(text, relinkEdits(text, from, to, move));
    const [image, , reference] = rewritten.split('\n');
    assert.equal(decodeURIComponent(image.slice('![image]('.length, -1)), expected);
    assert.equal(decodeURIComponent(reference.slice('[ref]: '.length)), expected);
    assert.ok(rewritten.includes('\n' + literal + '\n'));
    const result = readBlockSource(rewritten.slice(rewritten.indexOf(fence + 'nolora-block')));
    assert.equal(decodeURIComponent(result.nodes[0].image), expected);
    assert.deepEqual({ ...result, nodes: [{ ...result.nodes[0], image: target }] }, block);
  }), { examples: [['100%', true], ['周 报', false]] });
});

test('M03 · inbound link rewrites respect wiki ambiguity, code and source fragments', () => {
  check(fc.property(fc.nat(), fc.boolean(), fc.boolean(), (id, ambiguousOld, ambiguousNew) => {
    const previous = '旧/旧名' + id + '.md', renamed = '新/新名' + id + '.md';
    const oldName = posix.basename(previous, '.md'), newName = posix.basename(renamed, '.md');
    const other = [
      ...(ambiguousOld ? [{ path: '别处/' + oldName + '.md' }] : []),
      ...(ambiguousNew ? [{ path: '别处/' + newName + '.md' }] : []),
    ];
    const context = relinkContext([{ path: previous }, ...other], new Map([[previous, renamed]]));
    const wiki = `[[${oldName}#段落|显示]]`;
    const url = `[标题](../${previous}#段落)`;
    const code = '`' + wiki + '`';
    const expectedWiki = ambiguousOld ? wiki : `[[${ambiguousNew ? '新/' : ''}${newName}#段落|显示]]`;
    const text = [wiki, url, code].join('\n\n');
    assert.equal(applyEdits(text, inboundEdits(text, '来源/引用.md', context)),
      [expectedWiki, `[标题](../${renamed}#段落)`, code].join('\n\n'));
    assert.equal(applyEdits(text, inboundEdits(text, '来源/引用.md', context, true)), [expectedWiki, url, code].join('\n\n'));
  }));
});

test('M04 · math ranges ignore code and escaped dollars and keep exact Unicode offsets', () => {
  check(fc.property(plain, fc.constantFrom('x+y', 'a_1', 'α+β', String.raw`\frac{x}{2}`), fc.boolean(), (head, tex, display) => {
    const literal = '`$doNotRender$`';
    const before = head.join(' ') + '\n' + literal + '\n' + String.raw`\$5` + '\n\n';
    const delimiter = display ? '$$' : '$';
    const math = delimiter + tex + delimiter;
    const source = before + math + '\n\n';
    const skipFrom = source.indexOf(literal);
    const skip = [{ from: skipFrom, to: skipFrom + literal.length }];
    assert.deepEqual(scanMathRanges(source, 0, source.length, skip), [
      { from: before.length, to: before.length + math.length, display, tex },
    ]);
    assert.deepEqual(scanMathRanges(source, 0, before.length, skip), []);
  }));
});

test('M05 · version diff replays both documents and keeps duplicate and empty lines', () => {
  assert.deepEqual(lineDiff('', 'one').lines, [{ kind: 'add', text: 'one' }]);
  assert.deepEqual(lineDiff('one', '').lines, [{ kind: 'remove', text: 'one' }]);
  check(fc.property(plain, plain, plain, plain, (prefix, a, b, suffix) => {
    const before = [...prefix, ...a, ...suffix].join('\n');
    const after = [...prefix, ...b, ...suffix].join('\n');
    const { lines } = lineDiff(before, after);
    assert.equal(lines.filter(line => line.kind !== 'add').map(line => line.text).join('\n'), before);
    assert.equal(lines.filter(line => line.kind !== 'remove').map(line => line.text).join('\n'), after);
    assert.ok(lineDiff(before, before).lines.every(line => line.kind === 'same'));
  }));
});

test('M06 · the outline chooses by heading offset even when many headings share one title', () => {
  check(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 6 }), plain), { minLength: 1, maxLength: 100 }), entries => {
    const lines = ['前言', ''];
    const starts = [];
    for (const [level, body] of entries) {
      starts.push(lines.join('\n').length + 1);
      lines.push('#'.repeat(level) + ' 重复', '', ...body, '', '```md', '# 假标题', '```', '');
    }
    const headings = scanOutline(lines);
    assert.equal(headings.length, starts.length);
    assert.deepEqual(headings.map(h => h.from), starts);
    for (const [index, from] of starts.entries()) {
      assert.equal(sectionAt(headings, from), index);
      assert.equal(sectionAt(headings, (starts[index + 1] ?? lines.join('\n').length) - 1), index);
    }
  }));
});
