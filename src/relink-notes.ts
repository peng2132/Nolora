import { markdownLanguage } from '@codemirror/lang-markdown';
import { applyEdits, type TextEdit } from './relink';
import { folderName, noteName, type Note } from './types';

/** Notes that moved or were renamed: old path → new path. */
export type Moves = Map<string, string>;

const fold = (text: string) => text.normalize('NFC').toLowerCase();
const fixed = /^(?:[a-z][a-z\d+.-]*:|\/\/|\/|#)/i;
const decode = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };

function relativeLinkPath(source: string, written: string): string | null {
  const raw = written.replace(/^<|>$/g, '').split(/[#?]/)[0];
  if (!raw || fixed.test(written.replace(/^</, ''))) return null;
  const parts = folderName(source).split('/').filter(Boolean);
  for (const part of raw.split('/')) {
    if (part === '..') { if (!parts.pop()) return null; } else if (part && part !== '.') parts.push(decode(part));
  }
  return parts.join('/');
}

/** The library path a relative link in the note at `source` points to, or null for addresses and anchors. */
export const linkedPath = (source: string, written: string) => relativeLinkPath(source, written)?.normalize('NFC') ?? null;

interface Context {
  /** An exact unmoved/ambiguous path blocks case-insensitive fallback. */
  paths: Map<string, string | null>;
  foldedPaths: Map<string, string | null>;
  /** Folded old name → new wiki name, for notes whose name changed and was unique. */
  names: Map<string, string>;
}

/** What links into the moved notes look like, worked out from the catalog as it was before the move. */
export function relinkContext(before: Note[], moves: Moves): Context {
  const count = (list: string[]) => list.reduce((map, name) => map.set(name, (map.get(name) ?? 0) + 1), new Map<string, number>());
  const oldNames = count(before.map(note => fold(noteName(note.path))));
  const newNames = count(before.map(note => fold(noteName(moves.get(note.path) ?? note.path))));
  const paths = new Map<string, string | null>();
  const foldedPaths = new Map<string, string | null>();
  const names = new Map<string, string>();
  const catalog = new Set([...before.map(note => note.path), ...moves.keys()]);
  const index = (map: Map<string, string | null>, from: string, to: string | null) =>
    map.set(from, map.has(from) ? null : to);
  for (const path of catalog) {
    const target = moves.get(path) ?? null;
    for (const [from, to] of [[path, target], [path.replace(/\.md$/i, ''), target?.replace(/\.md$/i, '') ?? null]] as const) {
      index(paths, from, to);
      index(foldedPaths, fold(from), to);
    }
  }
  for (const [from, to] of moves) {
    const oldName = fold(noteName(from)), newName = noteName(to);
    // `[[旧名]]` meant this note only while no other note had that name.
    if (oldName !== fold(newName) && oldNames.get(oldName) === 1) {
      names.set(oldName, newNames.get(fold(newName)) === 1 ? newName : to.replace(/\.md$/i, ''));
    }
  }
  return { paths, foldedPaths, names };
}

const movedPath = (target: string, context: Context) => context.paths.has(target)
  ? context.paths.get(target) : context.foldedPaths.get(fold(target));

function relative(source: string, target: string) {
  const from = folderName(source).split('/').filter(Boolean), to = target.split('/');
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
  return [...Array<string>(from.length - shared).fill('..'), ...to.slice(shared)];
}

function rewritePath(source: string, written: string, context: Context) {
  const target = relativeLinkPath(source, written);
  const moved = target && movedPath(target, context);
  if (!moved) return null;
  const wrapped = written.startsWith('<') && written.endsWith('>');
  const raw = wrapped ? written.slice(1, -1) : written;
  const cut = raw.search(/[#?]/);
  const tail = cut < 0 ? '' : raw.slice(cut);
  const encoded = /%[0-9a-f]{2}/i.test(raw);
  const parts = relative(source, moved).map(part => /[#?%<>]/.test(part) || (!wrapped && (encoded || /[\s()]/.test(part)))
    ? encodeURIComponent(part).replace(/[()]/g, char => char === '(' ? '%28' : '%29') : part);
  const next = parts.join('/') + tail;
  return wrapped ? '<' + next + '>' : next;
}

function rewriteWiki(written: string, context: Context) {
  const name = written.trim().split('/').map(decode).join('/');
  const changed = name.includes('/') ? movedPath(name.replace(/\.md$/i, ''), context) : context.names.get(fold(name));
  return changed?.replace(/[#?%[\]|]/g, char => encodeURIComponent(char)) ?? null;
}

/** The edits that point the links in `text` (the note at `source`) at the moved notes' new places. */
export function inboundEdits(text: string, source: string, context: Context, wikiOnly = false): TextEdit[] {
  const edits: TextEdit[] = [];
  const nonWiki: { from: number; to: number }[] = [];
  markdownLanguage.parser.parse(text).iterate({ enter(node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') {
      nonWiki.push({ from: node.from, to: node.to });
      return false;
    }
    if (node.name !== 'URL') return;
    nonWiki.push({ from: node.from, to: node.to });
    if (wikiOnly) return;
    const owner = node.node.parent?.name;
    if (owner !== 'Link' && owner !== 'LinkReference') return;
    const next = rewritePath(source, text.slice(node.from, node.to), context);
    if (next !== null) edits.push({ from: node.from, to: node.to, insert: next });
  } });
  for (const match of text.matchAll(/\[\[([^\[\]\n|#]+)((?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?)\]\]/g)) {
    const at = match.index ?? 0;
    if (nonWiki.some(span => at < span.to && at + match[0].length > span.from)) continue;
    const next = rewriteWiki(match[1], context);
    if (next !== null) edits.push({ from: at + 2, to: at + 2 + match[1].length, insert: next });
  }
  return edits;
}

/** Whether the catalog's record of a note's links says it links into the moved notes, so it is worth reading. */
export function linksInto(note: Note, context: Context) {
  return note.links.some(link => link.wiki ? rewriteWiki(link.target.split('#')[0], context) !== null
    : !!rewritePath(note.path, link.target, context));
}

export const relinkText = (text: string, source: string, context: Context) => {
  const edits = inboundEdits(text, source, context);
  return edits.length ? applyEdits(text, edits) : null;
};
