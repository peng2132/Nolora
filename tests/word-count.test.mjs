import assert from 'node:assert/strict';
import test from 'node:test';
import { Text } from '@codemirror/state';
import { countWords } from '../src/word-count.ts';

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
