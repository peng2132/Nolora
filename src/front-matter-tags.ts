import type { TextEdit } from './relink';

const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/;
const key = /^tags[ \t]*:[ \t]*(.*)$/im;

function unquote(value: string) {
  const text = value.trim();
  return /^(["']).*\1$/.test(text) ? text.slice(1, -1) : text;
}

function quote(tag: string) {
  return /^[\w\p{L}\p{N}/_-]+$/u.test(tag) ? tag : JSON.stringify(tag);
}

interface Found {
  /** The edits, in the text, that replace the tag list. */
  from: number;
  to: number;
  style: 'inline' | 'block' | 'scalar';
  indent: string;
  tags: string[];
}

/** Where the front matter's `tags:` list is and what it holds; `null` without front matter. */
function locate(text: string): { body: { from: number; to: number }; tags: Found | null } | null {
  const match = block.exec(text);
  if (!match) return null;
  const from = match[0].indexOf('\n') + 1;
  const body = { from, to: from + match[1].length };
  const content = match[1];
  const line = key.exec(content);
  if (!line) return { body, tags: null };
  const lineFrom = from + line.index;
  const value = line[1].trim();
  const valueFrom = lineFrom + line[0].length - line[1].length + (line[1].length - line[1].trimStart().length);
  if (value.startsWith('[')) {
    const close = value.lastIndexOf(']');
    const inner = value.slice(1, close < 0 ? undefined : close);
    return { body, tags: { from: valueFrom, to: valueFrom + value.length, style: 'inline', indent: '',
      tags: inner.split(',').map(unquote).filter(Boolean) } };
  }
  if (value) {
    return { body, tags: { from: valueFrom, to: valueFrom + value.length, style: 'scalar', indent: '',
      tags: value.split(/[,\s]+/).map(unquote).filter(Boolean) } };
  }
  // A block list: the `- item` lines under the key.
  const rest = content.slice(line.index + line[0].length);
  const items = /^(?:\r?\n([ \t]*)-[ \t]*(.*))+/.exec(rest);
  const listFrom = lineFrom + line[0].length;
  if (!items) return { body, tags: { from: listFrom, to: listFrom, style: 'block', indent: '  ', tags: [] } };
  const tags = items[0].split(/\r?\n/).slice(1).map(item => unquote(item.replace(/^[ \t]*-[ \t]*/, ''))).filter(Boolean);
  return { body, tags: { from: listFrom, to: listFrom + items[0].length, style: 'block', indent: items[1] ?? '  ', tags } };
}

/** The tags the front matter lists. */
export function frontMatterTags(text: string): string[] {
  return locate(text)?.tags?.tags ?? [];
}

/**
 * The edit that makes the front matter list `tags`, in the style it already uses (an inline
 * `[a, b]` list or a block of `- a` lines). Adds the key, or the whole front matter, when missing.
 */
export function setFrontMatterTags(text: string, tags: string[]): TextEdit {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const inline = '[' + tags.map(quote).join(', ') + ']';
  const found = locate(text);
  if (!found) return { from: 0, to: 0, insert: '---' + newline + 'tags: ' + inline + newline + '---' + newline + (text.startsWith('\n') ? '' : newline) };
  const list = found.tags;
  if (!list) {
    const at = found.body.to;
    return found.body.from === at ? { from: at, to: at, insert: 'tags: ' + inline + newline }
      : { from: at, to: at, insert: newline + 'tags: ' + inline };
  }
  if (list.style === 'block') {
    return { from: list.from, to: list.to, insert: tags.map(tag => newline + list.indent + '- ' + quote(tag)).join('') };
  }
  return { from: list.from, to: list.to, insert: inline };
}
