import { useRef } from 'react';
import { folderName, noteName, type Catalog, type Note, type Scope } from './types';

// An autosave changes one note's `modified` and `revision` and nothing else. The catalog array is
// replaced each time, so what is derived from titles, paths, tags and links (the folder tree, tag
// counts, duplicate titles, backlinks) is keyed by the array's "shape" instead: an array that keeps
// its identity for as long as none of those changed.
const shapes = new WeakMap<Note[], Note[]>();
/** How an array came from the one before it, when all that happened is one note's metadata changing. */
const deltas = new WeakMap<Note[], { from: Note[]; old: Note; note: Note }>();
const indexes = new WeakMap<Note[], { base: Map<string, Note>; fresh: Map<string, Note> | null }>();

/**
 * The notes as of the last change to a title, path, tag or link. Its `modified` and `revision`
 * can be out of date: look a note up with `noteAt` before acting on those.
 */
export const shapeOf = (notes: Note[]) => shapes.get(notes) ?? notes;

function sameShape(a: Note, b: Note) {
  return a.path === b.path && a.title === b.title
    && a.tags.length === b.tags.length && a.tags.every((tag, index) => tag === b.tags[index])
    && a.links.length === b.links.length
    && a.links.every((link, index) => link.target === b.links[index].target && link.wiki === b.links[index].wiki);
}

function follow(from: Note[], next: Note[], old: Note, note: Note) {
  shapes.set(next, shapeOf(from));
  deltas.set(next, { from, old, note });
  return next;
}

/** Puts a note the host reported as changed at its new place in the newest-first catalog. */
export function placeNote(previous: Catalog, note: Note, index: number, generation: number): Catalog {
  const at = previous.notes.findIndex(item => item.path === note.path);
  const notes = previous.notes.slice();
  if (at >= 0) notes.splice(at, 1);
  notes.splice(Math.min(index, notes.length), 0, note);
  const old = previous.notes[at];
  if (old && sameShape(old, note)) follow(previous.notes, notes, old, note);
  return { ...previous, notes, generation };
}

/** The note at `path`, current even where the shape array is not. */
export function noteAt(notes: Note[], path: string): Note | undefined {
  let index = indexes.get(notes);
  if (!index) {
    const delta = deltas.get(notes);
    const before = delta && indexes.get(delta.from);
    // One more entry on a small overlay instead of a new map of every note; the overlay is copied,
    // never changed, so an older array still answers with its own notes.
    index = delta && before && (before.fresh?.size ?? 0) < 48
      ? { base: before.base, fresh: new Map(before.fresh ?? []).set(delta.note.path, delta.note) }
      : { base: new Map(notes.map(note => [note.path, note])), fresh: null };
    indexes.set(notes, index);
  }
  return index.fresh?.get(path) ?? index.base.get(path);
}

/**
 * A freshly scanned catalog usually says what the last one did. Keeping the old folder array and
 * shape then spares the folder tree and every row a re-render after each rescan.
 */
export function settleCatalog(previous: Catalog, next: Catalog): Catalog {
  const folders = previous.folders.length === next.folders.length
    && previous.folders.every((folder, index) => folder === next.folders[index]) ? previous.folders : next.folders;
  const shape = shapeOf(previous.notes);
  if (shape.length === next.notes.length && shape !== next.notes && next.notes.every(note => {
    const old = noteAt(shape, note.path);
    return !!old && sameShape(old, note);
  })) shapes.set(next.notes, shape);
  return folders === next.folders ? next : { ...next, folders };
}

function scoped(notes: Note[], scope: Scope, favorites: string[], recent: string[]) {
  if (scope.kind === 'folder') return notes.filter(note => folderName(note.path) === scope.value);
  // A tag holds the notes of the tags nested under it (`项目` holds `项目/客户A`).
  if (scope.kind === 'tag') return notes.filter(note => note.tags.some(tag => tag === scope.value || tag.startsWith(scope.value + '/')));
  if (scope.kind === 'favorites') return favorites.flatMap(path => noteAt(notes, path) ?? []);
  if (scope.kind === 'recent') return recent.flatMap(path => noteAt(notes, path) ?? []);
  return notes;
}

/** The notes of a scope. After an autosave the previous answer is patched, or returned as it is. */
export function useScopedNotes(notes: Note[], scope: Scope, favorites: string[], recent: string[]): Note[] {
  const cache = useRef<{ notes: Note[]; scope: Scope; favorites: string[]; recent: string[]; shown: Note[] } | null>(null);
  const last = cache.current;
  const sameView = !!last && last.scope === scope && last.favorites === favorites && last.recent === recent;
  if (last && sameView && last.notes === notes) return last.shown;
  const delta = deltas.get(notes);
  let shown: Note[];
  if (scope.kind === 'all' || !last || !sameView || delta?.from !== last.notes) {
    shown = scoped(notes, scope, favorites, recent);
  } else {
    // Membership depends on the path and the tags only, and those did not change.
    const at = last.shown.indexOf(delta.old);
    shown = last.shown;
    if (at >= 0) {
      shown = last.shown.slice();
      if (scope.kind === 'favorites' || scope.kind === 'recent') {
        shown[at] = delta.note;
      } else {
        shown.splice(at, 1);
        let to = 0;
        while (to < shown.length && shown[to].modified > delta.note.modified) to++;
        shown.splice(to, 0, delta.note);
      }
      follow(last.shown, shown, delta.old, delta.note);
    }
  }
  cache.current = { notes, scope, favorites, recent, shown };
  return shown;
}

/** Rows in list order. A note whose metadata alone changed is moved to its new row; nothing is sorted again. */
export function useSortedNotes(notes: Note[], sort: 'date' | 'name', keepOrder: boolean, compare: (a: Note, b: Note) => number): Note[] {
  const cache = useRef<{ notes: Note[]; sort: string; keepOrder: boolean; sorted: Note[] } | null>(null);
  const last = cache.current;
  const sameView = !!last && last.sort === sort && last.keepOrder === keepOrder;
  if (last && sameView && last.notes === notes) return last.sorted;
  const delta = deltas.get(notes);
  const at = last && sameView && delta?.from === last.notes ? last.sorted.indexOf(delta.old) : -1;
  let sorted: Note[];
  if (sort === 'date' && keepOrder) {
    sorted = notes;
  } else if (last && delta && at >= 0) {
    sorted = last.sorted.slice();
    if (sort === 'name' || delta.old.modified === delta.note.modified) {
      sorted[at] = delta.note;
    } else {
      sorted.splice(at, 1);
      let low = 0, high = sorted.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle].modified > delta.note.modified) low = middle + 1;
        else high = middle;
      }
      sorted.splice(low, 0, delta.note);
    }
  } else {
    sorted = sort === 'name' ? [...notes].sort(compare) : [...notes].sort((a, b) => b.modified - a.modified);
  }
  cache.current = { notes, sort, keepOrder, sorted };
  return sorted;
}

/** Notes that link to `path`, by relative Markdown link or by a wiki link to its unique name. */
export function backlinksTo(notes: Note[], path: string): Note[] {
  const title = noteName(path).normalize('NFC');
  const target = path.normalize('NFC');
  const unique = notes.filter(note => noteName(note.path).normalize('NFC') === title).length === 1;
  return notes.filter(note => note.path !== path && note.links.some(link => {
    try {
      const raw = decodeURIComponent(link.target.split('#')[0]);
      if (!raw || /^(https?:|mailto:)/i.test(raw)) return false;
      const parts = folderName(note.path).split('/').filter(Boolean);
      for (const part of raw.split('/')) {
        if (part === '..') parts.pop();
        else if (part !== '.') parts.push(part);
      }
      const relative = parts.join('/').normalize('NFC');
      return relative === target || relative + '.md' === target ||
        (link.wiki && unique && !raw.includes('/') && noteName(raw).normalize('NFC') === title);
    } catch { return false; }
  }));
}
