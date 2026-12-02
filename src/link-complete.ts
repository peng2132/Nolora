import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { t } from './i18n';
import fileText from 'lucide-static/icons/file-text.svg?raw';
import hash from 'lucide-static/icons/hash.svg?raw';
import headingIcon from 'lucide-static/icons/heading.svg?raw';
import { desktop } from './desktop';
import { frontmatterEnd } from './live-markdown';
import { scanOutline } from './outline';
import { folderName, noteName, type Note } from './types';

/** What the completions draw on; read when a completion opens, so it is always current. */
export interface CompletionCatalog {
  notes: Note[];
  /** Recently opened paths, most recent first. */
  recent: string[];
  /** The note being edited. */
  path: string;
  /** The headings of another note. */
  headings(path: string): Promise<string[]>;
}

const fold = (text: string) => text.normalize('NFC').toLowerCase();
const limit = 60;

/** 0 exact, 1 prefix, 2 contained, 3 the letters in order; -1 no match. Works per character, so for Chinese too. */
export function fuzzyScore(query: string, text: string) {
  if (!query) return 2;
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  if (text.includes(query)) return 2;
  let at = 0;
  for (const char of text) if (char === query[at] && ++at === query.length) return 3;
  return -1;
}

function inCode(state: EditorState, at: number) {
  if (at < 8192 && at < frontmatterEnd(state.sliceDoc(0, 8192))) return true;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, -1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode' || node.name === 'URL') return true;
  }
  return false;
}

// Per catalog array: names that more than one note has, and every tag with how many notes carry it.
const names = new WeakMap<Note[], Map<string, number>>();
export function nameCounts(notes: Note[]) {
  let counts = names.get(notes);
  if (!counts) {
    counts = new Map();
    for (const note of notes) {
      const name = fold(noteName(note.path));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    names.set(notes, counts);
  }
  return counts;
}
const tagCache = new WeakMap<Note[], [string, number][]>();
export function tagCounts(notes: Note[]) {
  let tags = tagCache.get(notes);
  if (!tags) {
    const counts = new Map<string, number>();
    for (const note of notes) for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    tags = [...counts];
    tagCache.set(notes, tags);
  }
  return tags;
}

/** How a wiki link names a note: by name, or by its path when another note has the same name. */
export function wikiName(notes: Note[], path: string) {
  const name = noteName(path);
  return (nameCounts(notes).get(fold(name)) ?? 0) > 1 ? path.replace(/\.md$/i, '') : name;
}

function findNote(notes: Note[], written: string) {
  const target = fold(written.trim().replace(/\.md$/i, ''));
  return notes.find(note => fold(note.path.replace(/\.md$/i, '')) === target)
    ?? notes.find(note => fold(noteName(note.path)) === target);
}

function replaceLink(view: EditorView, from: number, to: number, text: string) {
  // Closing brackets typed already, or added by the editor, are taken over rather than doubled.
  const end = view.state.sliceDoc(to, to + 2) === ']]' ? to + 2 : to;
  view.dispatch({ changes: { from, to: end, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.complete' });
}

/** `[[` offers notes; `[[笔记#` offers that note's headings. */
export function linkCompletion(catalog: () => CompletionCatalog | null): CompletionSource {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    if (context.state.readOnly || context.view?.composing) return null;
    const typed = context.matchBefore(/\[\[[^\[\]\n|]{0,80}/);
    if (!typed || inCode(context.state, typed.from)) return null;
    const data = catalog();
    if (!data) return null;
    const query = typed.text.slice(2);
    const start = typed.from;
    const hashAt = query.indexOf('#');
    if (hashAt >= 0) {
      const written = query.slice(0, hashAt);
      const note = written ? findNote(data.notes, written) : undefined;
      if (written && !note) return null;
      const self = !written || note!.path === data.path;
      const headings = self && context.view
        ? scanOutline(context.state.doc.iterLines(), frontmatterEnd(context.state.sliceDoc(0, 8192))).map(item => item.text)
        : await data.headings(note!.path).catch(() => [] as string[]);
      if (context.aborted) return null;
      const term = fold(query.slice(hashAt + 1));
      const options = [...new Set(headings)].flatMap((text, index): (Completion & { rank: number })[] => {
        const score = fuzzyScore(term, fold(text));
        return score < 0 ? [] : [{
          label: text, rank: score * 1000 + index, icon: headingIcon,
          apply: (view, _completion, _from, to) => replaceLink(view, start, to, '[[' + written + '#' + text + ']]'),
        } as Completion & { rank: number }];
      }).sort((a, b) => a.rank - b.rank).slice(0, limit);
      return options.length ? { from: typed.from + 3 + hashAt, options, filter: false } : null;
    }
    const term = fold(query);
    const recent = new Map(data.recent.map((path, index) => [path, index]));
    const ranked: { note: Note; score: number }[] = [];
    for (const note of data.notes) {
      if (note.path === data.path) continue;
      const byName = [fuzzyScore(term, fold(noteName(note.path))), fuzzyScore(term, fold(note.title))].filter(value => value >= 0);
      const score = byName.length ? Math.min(...byName) : fuzzyScore(term, fold(note.path)) >= 0 ? 4 : -1;
      if (score >= 0) ranked.push({ note, score });
    }
    // Recently opened notes first among equally good matches (with nothing typed, recent notes, then the newest).
    ranked.sort((a, b) => a.score - b.score || (recent.get(a.note.path) ?? 1e6) - (recent.get(b.note.path) ?? 1e6));
    const options = ranked.slice(0, limit).map(({ note }): Completion => {
      const name = wikiName(data.notes, note.path);
      return {
        label: note.title || noteName(note.path), detail: folderName(note.path) || undefined, icon: fileText,
        subtitle: note.title && note.title !== noteName(note.path) ? noteName(note.path) : undefined,
        apply: (view, _completion, _from, to) => replaceLink(view, start, to, '[[' + name + ']]'),
      } as Completion;
    });
    return options.length ? { from: typed.from + 2, options, filter: false } : null;
  };
}

/** `#` after a space or at the start of a line offers the library's tags. */
export function tagCompletion(catalog: () => CompletionCatalog | null): CompletionSource {
  return context => {
    if (context.state.readOnly || context.view?.composing) return null;
    const typed = context.matchBefore(/#[^\s#\[\]()（）,，.。;；:："'“”!！?？]{0,60}/u);
    if (!typed) return null;
    const line = context.state.doc.lineAt(typed.from);
    const before = context.state.sliceDoc(line.from, typed.from);
    if (before && !/\s$/.test(before)) return null;
    // At the start of a line a bare "#" is usually a heading on its way.
    if (!before && typed.text.length < 2) return null;
    if (/^\s{0,3}#{1,6}\s/.test(line.text) || inCode(context.state, typed.from)) return null;
    const data = catalog();
    if (!data) return null;
    const term = fold(typed.text.slice(1));
    const options = tagCounts(data.notes).flatMap(([tag, count]) => {
      const score = fuzzyScore(term, fold(tag));
      return score < 0 || fold(tag) === term ? [] : [{ tag, count, score }];
    }).sort((a, b) => a.score - b.score || b.count - a.count).slice(0, limit)
      .map(({ tag, count }): Completion => ({ label: '#' + tag, detail: t('note.count', { count }), icon: hash, apply: '#' + tag } as Completion));
    return options.length ? { from: typed.from, options, filter: false } : null;
  };
}

/** The headings of a note that is not open, read from disk. */
export async function readHeadings(session: string, path: string) {
  const { text } = await desktop.read(session, path, undefined, true);
  return scanOutline(text.split('\n'), frontmatterEnd(text)).map(heading => heading.text);
}
