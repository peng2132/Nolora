import assert from 'node:assert/strict';
import test from 'node:test';
import { Text } from '@codemirror/state';
import fc from 'fast-check';
import { countWords } from '../src/word-count.ts';
import { check } from './properties.mjs';

const fence = '```';
const open = fence + 'nolora-block';

test('an empty block ends before the following prose and ordinary code', () => {
  const doc = Text.of([open, fence, '保留正文', fence + 'js', 'const alpha = 1', fence, '结尾']);
  assert.equal(countWords(doc), 10);
});

test('raw text from an unmounted editor counts identically for LF, CRLF and CR', () => {
  const lines = [open, '隐藏内容', fence, '正文', open, fence, '结尾'];
  for (const separator of ['\n', '\r\n', '\r']) {
    assert.equal(countWords(lines.join(separator)), 4);
  }
});

test('deleting the last line of block content preserves the counts of shared text', () => {
  const doc = Text.of([...Array(64).fill('甲'), open, '内部', fence, '乙', fence]);
  assert.equal(countWords(doc), 65);
  const content = doc.line(66);
  const emptyBlock = doc.replace(content.from, content.to + 1, Text.empty);
  assert.equal(countWords(emptyBlock), 65);
  assert.equal(countWords(doc), 65);
});

test('an unclosed block still counts the text being edited', () => {
  assert.equal(countWords(Text.of([open, '正文'])), 4);
});

test('Han characters count one each even when they touch Latin letters or digits', () => {
  assert.equal(countWords('2024年的计划'), 5);
  assert.equal(countWords('使用React框架开发'), 7);
  assert.equal(countWords('第3章 API设计v2'), 7);
  assert.equal(countWords('hello world'), 2);
});

test('kana and Hangul syllables count one each', () => {
  assert.equal(countWords('ひらがな'), 4);
  assert.equal(countWords('カタカナ'), 4);
  assert.equal(countWords('한국어 test'), 4);
});

test('a URL counts as one word, also when Chinese text follows it directly', () => {
  assert.equal(countWords('https://example.com/a/b?c=1&d=2#top'), 1);
  assert.equal(countWords('见 https://example.com/docs。然后继续'), 6);
  assert.equal(countWords('访问https://example.com查看'), 5);
  assert.equal(countWords('[官网](https://example.com/path)'), 3);
  assert.equal(countWords('www.example.com'), 1);
});

const words = fc.array(fc.constantFrom('字', 'ひ', 'カ', '한', 'a23', 'https://example.org/a?v=2'), { maxLength: 14 });
const rows = fc.array(words, { maxLength: 40 });

test('W01 and W02 · block boundaries, mixed scripts and line endings preserve the prose count', () => {
  check(fc.property(rows, rows, rows, words, fc.constantFrom('\n', '\r\n', '\r'),
    (before, hidden, after, code, separator) => {
      const prefix = before.map(row => row.join(' '));
      const suffix = after.map(row => row.join(' '));
      const middle = hidden.map(row => row.join(' '));
      const lines = [...prefix, open, ...middle, fence, ...suffix, fence + 'js', code.join(' '), fence];
      const visibleWords = [...before, ...after, code].reduce((sum, row) => sum + row.length, 1); // js
      const doc = Text.of(lines);
      assert.equal(countWords(doc), visibleWords);
      assert.equal(countWords(lines.join(separator)), visibleWords);

      const firstHidden = doc.line(prefix.length + 1).to + 1;
      const closing = doc.line(prefix.length + middle.length + 2);
      const emptyBlock = doc.replace(firstHidden, closing.from, Text.empty);
      assert.equal(countWords(emptyBlock), visibleWords);
      assert.equal(countWords(doc), visibleWords, 'shared text must retain the original count');

      const unclosed = Text.of([...prefix, open, ...middle]);
      assert.equal(countWords(unclosed), [...before, ...hidden].reduce((sum, row) => sum + row.length, 2));
    }), { examples: [
    [[], [], [['保', '留', '正', '文'], ['结', '尾']], ['const', 'alpha', '1'], '\n'],
    [[['甲']], [['内', '部']], [['乙']], [], '\r\n'],
    [[['甲']], [], [['乙']], [], '\r'],
  ] });
});

test('W03 · CJK characters next to numbers, Latin text and URLs keep their own counts', () => {
  const cjk = fc.array(fc.constantFrom('年', '文', 'ひ', 'カ', '한'), { minLength: 1, maxLength: 12 }).map(chars => chars.join(''));
  check(fc.property(cjk, cjk, fc.nat(), fc.constantFrom('http://', 'https://', 'www.'),
    (left, right, number, scheme) => {
      assert.equal(countWords(`${number}${left}React${right}`), left.length + right.length + 2);
      assert.equal(countWords(`${left}${scheme}example.com/${number}?a=1${right}。`), left.length + right.length + 1);
    }), { examples: [['年', '的计划', 2024, 'https://'], ['使用', '框架开发', 3, 'www.']] });
});
