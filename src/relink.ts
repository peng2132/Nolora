import { markdownLanguage } from '@codemirror/lang-markdown';
import { blockLanguage, blockSource, maxBlockSource, readBlockSource, type NoteBlock } from './note-blocks';
import { t } from './i18n';
import { fileName, folderName } from './types';

// Addresses that do not depend on where the note lives.
const fixed = /^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i;
const folders = (path: string) => folderName(path).split('/').filter(Boolean);
const same = (a: string, b: string) => a.normalize('NFC') === b.normalize('NFC');

type FolderMove = { from: string; to: string };

/**
 * A link target written relative to the note at `from`, rewritten so it names the same file once
 * the note lives at `to`. The way the target was written (percent-encoding, `<…>`, `#heading`) is kept.
 */
export function relinkTarget(target: string, from: string, to: string, move?: FolderMove, noteLink = true): string {
  const wrapped = target.startsWith('<') && target.endsWith('>');
  const raw = wrapped ? target.slice(1, -1) : target;
  if (!raw || fixed.test(raw)) return target;
  const cut = raw.search(/[#?]/);
  const path = cut < 0 ? raw : raw.slice(0, cut), tail = cut < 0 ? '' : raw.slice(cut);
  if (!path) return target;
  const decode = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };
  // Folder names added on the way are written the way the rest of the target is: percent-encoded
  // if it is, and always when a name holds a character that would end the target.
  const encoded = /%[0-9a-f]{2}/i.test(raw);
  const write = (name: string) => /[#?%<>]/.test(name) || (!wrapped && (encoded || /[\s()]/.test(name)))
    ? encodeURIComponent(name).replace(/[()]/g, char => char === '(' ? '%28' : '%29') : name;
  const segment = (name: string) => ({ name, text: write(name) });
  function resolve(source: string) {
    const parts = folders(source).map(segment);
    for (const part of path.split('/')) {
      if (!part || part === '.') continue;
      // A target that climbs out of the library is not ours to rewrite.
      if (part === '..') { if (!parts.pop()) return null; } else parts.push({ name: decode(part), text: part });
    }
    return parts;
  }
  const parts = resolve(from);
  if (!parts?.length) return target;
  const names = (segments: typeof parts) => segments.map(part => part.name).join('/');
  if (move) {
    const prefix = move.from.split('/');
    if (prefix.every((name, index) => index < parts.length && same(parts[index].name, name))) {
      const newPrefix = move.to.split('/');
      parts.splice(0, prefix.length, ...newPrefix.map(segment));
    }
    const current = resolve(to);
    if (current && same(names(current), names(parts))) return target;
  } else {
    // The note linking to itself keeps doing so.
    const target = names(parts);
    const extensionless = noteLink && same(target, from.replace(/\.md$/i, ''));
    if (extensionless || same(target, from)) {
      const name = extensionless ? fileName(to).replace(/\.md$/i, '') : fileName(to);
      return (wrapped ? '<' : '') + write(name) + tail + (wrapped ? '>' : '');
    }
    if (same(folderName(from), folderName(to))) return target;
  }
  const base = folders(to);
  let shared = 0;
  while (shared < base.length && shared < parts.length - 1 && same(base[shared], parts[shared].name)) shared++;
  const next = [...Array<string>(base.length - shared).fill('..'), ...parts.slice(shared).map(part => part.text)].join('/') + tail;
  return wrapped ? '<' + next + '>' : next;
}

function relinkBlock(block: NoteBlock, from: string, to: string, folderMove?: FolderMove): NoteBlock {
  let changed = false;
  const move = (target: string) => {
    const next = relinkTarget(target, from, to, folderMove, false);
    changed ||= next !== target;
    return next;
  };
  if (block.kind !== 'data') {
    const nodes = block.nodes.map(node => node.image ? { ...node, image: move(node.image) } : node);
    return changed ? { ...block, nodes } : block;
  }
  const images = block.fields.filter(field => field.type === 'image').map(field => field.id);
  if (!images.length) return block;
  const records = block.records.map(record => {
    const values = { ...record.values };
    for (const id of images) {
      const value = values[id];
      if (Array.isArray(value)) values[id] = value.map(move);
    }
    return { ...record, values };
  });
  return changed ? { ...block, records } : block;
}

export type TextEdit = { from: number; to: number; insert: string };

/**
 * The edits that keep a note's relative links and images working when it moves from `from` to `to`:
 * Markdown links, images, reference definitions, and image paths stored inside embedded blocks.
 * Wiki links are found by name and need no change.
 */
export function relinkEdits(text: string, from: string, to: string, folderMove?: FolderMove): TextEdit[] {
  const edits: TextEdit[] = [];
  if (same(from, to)) return edits;
  markdownLanguage.parser.parse(text).iterate({ enter(node) {
    if (node.name === 'FencedCode') {
      const info = node.node.getChild('CodeInfo');
      if (info && text.slice(info.from, info.to).trim() === blockLanguage) {
        const block = readBlockSource(text.slice(node.from, node.to));
        const next = block && relinkBlock(block, from, to, folderMove);
        if (block && next && next !== block) {
          const insert = blockSource(next);
          if (insert.length > maxBlockSource) throw new Error(t('editor.blockHasReachedItsSizeLimitRemove'));
          edits.push({ from: node.from, to: node.to, insert });
        }
      }
      return false;
    }
    if (node.name !== 'URL') return;
    const owner = node.node.parent?.name;
    if (owner !== 'Link' && owner !== 'Image' && owner !== 'LinkReference') return;
    const target = text.slice(node.from, node.to);
    const next = relinkTarget(target, from, to, folderMove, owner !== 'Image');
    if (next !== target) edits.push({ from: node.from, to: node.to, insert: next });
  } });
  return edits;
}

export function applyEdits(text: string, edits: TextEdit[]): string {
  let result = '', at = 0;
  for (const edit of [...edits].sort((a, b) => a.from - b.from)) {
    result += text.slice(at, edit.from) + edit.insert;
    at = edit.to;
  }
  return result + text.slice(at);
}
