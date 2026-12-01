import type { Text } from '@codemirror/state';
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';
import type { TextEdit } from './relink';

const startLine = /^---[ \t]*$/;
const endLine = /^(?:---|\.\.\.)[ \t]*$/;
const ends = new WeakMap<Text, number>();

function bounds(source: string) {
  const opening = /^---[ \t]*\r?\n/.exec(source);
  if (!opening) return null;
  const closing = /^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/gm;
  closing.lastIndex = opening[0].length;
  const end = closing.exec(source);
  return end && { from: opening[0].length, to: end.index, end: end.index + end[0].length };
}

/** The first body position after the metadata and its following blank lines. */
export function frontmatterEnd(source: string | Text): number {
  if (typeof source === 'string') {
    const metadata = bounds(source);
    if (!metadata) return 0;
    const blankLines = /(?:[ \t]*\r?\n)*/y;
    blankLines.lastIndex = metadata.end;
    blankLines.exec(source);
    return blankLines.lastIndex;
  }
  const cached = ends.get(source);
  if (cached !== undefined) return cached;
  if (source.lines < 2 || !startLine.test(source.line(1).text)) return 0;
  let from = source.line(1).to + 1, end = 0;
  for (const lines = source.iterLines(2); !lines.next().done;) {
    if (end && !/^[ \t]*$/.test(lines.value)) break;
    from = Math.min(source.length, from + lines.value.length + 1);
    if (end || endLine.test(lines.value)) end = from;
  }
  ends.set(source, end);
  return end;
}

function quote(tag: string) {
  // The plain value must remain a string when YAML reads it again.
  return /^[\p{L}_][\w\p{L}\p{N}/_-]*$/u.test(tag) && !/^(?:true|false|null|yes|no|on|off)$/i.test(tag) ? tag : JSON.stringify(tag);
}

function locate(text: string) {
  const range = bounds(text);
  if (!range) return null;
  const doc = parseDocument(text.slice(range.from, range.to));
  const entry = doc.get('tags', true);
  const value = isAlias(entry) ? entry.resolve(doc) : entry;
  const parts = isSeq(value) ? value.items : [value];
  const tags = parts.flatMap(item => isScalar(item) && typeof item.value === 'string' ? [item.value] : []);
  return { ...range, entry: isNode(entry) ? entry : null, tags,
    writable: !doc.errors.length && (!doc.contents || isMap(doc.contents))
      && parts.every(item => item == null || (isScalar(item) && (item.value == null || typeof item.value === 'string'))),
  };
}

/** The tags the front matter lists, decoded as YAML strings. */
export function frontMatterTags(text: string): string[] {
  const found = locate(text);
  return found?.writable ? found.tags : [];
}

/** Replaces the tag value while keeping the surrounding YAML and the note body intact. */
export function setFrontMatterTags(text: string, tags: string[]): TextEdit | null {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const inline = '[' + tags.map(quote).join(', ') + ']';
  const found = locate(text);
  if (!found) return { from: 0, to: 0, insert: '---' + newline + 'tags: ' + inline + newline + '---' + newline + (text.startsWith('\n') ? '' : newline) };
  if (!found.writable) return null;
  const entry = found.entry;
  if (!entry?.range) return { from: found.to, to: found.to, insert: 'tags: ' + inline + newline };
  const from = found.from + entry.range[0], to = found.from + entry.range[1];
  if (isSeq(entry) && !entry.flow) {
    const indent = text.slice(text.lastIndexOf('\n', from - 1) + 1, from);
    const trailing = /\r?\n$/.test(text.slice(from, to)) ? newline : '';
    const insert = tags.map(tag => '- ' + quote(tag)).join(newline + indent);
    return { from, to, insert: insert + trailing };
  }
  const trailing = /\r?\n$/.test(text.slice(from, to)) ? newline : '';
  return { from, to, insert: (from === to ? ' ' : '') + inline + trailing };
}
