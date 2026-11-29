import { t } from './i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { backlinksTo } from './catalog';
import { desktop } from './desktop';
import { exampleDocument, exampleSession } from './examples';
import { wikiName } from './link-complete';
import { editStoredNote } from './note-edits';
import { linkedPath } from './relink-notes';
import { noteName, problem, type Match, type Note } from './types';

interface Mention { line: number; text: string }
// Lines around the links, per note revision: reopening the panel does not read the notes again.
const contexts = new Map<string, Mention[]>();
const fold = (text: string) => text.normalize('NFC').toLowerCase();

async function readText(session: string, path: string) {
  return session === exampleSession ? exampleDocument(path).text : (await desktop.read(session, path, undefined, true)).text;
}

/** The lines of `text` (the note at `source`) that link to `target`. */
function linkingLines(text: string, source: string, target: string, unique: boolean): Mention[] {
  const plain = fold(target), bare = plain.replace(/\.md$/, ''), name = fold(noteName(target));
  const found: Mention[] = [];
  text.split('\n').forEach((line, index) => {
    if (found.length >= 5) return;
    const wiki = [...line.matchAll(/\[\[([^\[\]\n|#]+)/g)].some(match => {
      const written = fold(match[1].trim().replace(/\.md$/i, ''));
      return written === bare || (unique && !written.includes('/') && written === name);
    });
    const markdown = wiki || [...line.matchAll(/\]\((<[^>]+>|[^)\s]+)/g)].some(match => {
      const resolved = linkedPath(source, match[1]);
      return !!resolved && (fold(resolved) === plain || fold(resolved) === bare);
    });
    if (markdown) found.push({ line: index + 1, text: line.trim().slice(0, 220) });
  });
  return found;
}

/** Wraps the first unlinked mention of `term` on `line` in a wiki link to `name`. */
function linkMention(text: string, line: number, term: string, name: string) {
  const lines = text.split('\n');
  const row = lines[line - 1];
  if (row === undefined) return null;
  const linked = [...row.matchAll(/\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)/g)].map(match => [match.index ?? 0, (match.index ?? 0) + match[0].length]);
  const lower = fold(row), needle = fold(term);
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
    if (linked.some(([from, to]) => at >= from && at < to)) continue;
    const mention = row.slice(at, at + term.length);
    lines[line - 1] = row.slice(0, at) + '[[' + (fold(mention) === fold(name) ? mention : name + '|' + mention) + ']]' + row.slice(at + term.length);
    return lines.join('\n');
  }
  return null;
}

/** Notes that link here, each with the lines that do, and notes that name this one without linking to it. */
export function BacklinksPanel({ session, path, notes, title, writable, onOpen, notify }: {
  session: string; path: string; notes: Note[]; title: string; writable: boolean;
  onOpen: (path: string, line?: number) => void; notify: (message: string) => void;
}) {
  const linking = useMemo(() => backlinksTo(notes, path), [notes, path]);
  const [lines, setLines] = useState<Record<string, Mention[]>>({});
  const [mentions, setMentions] = useState<Match[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [shown, setShown] = useState(30);
  const term = (title || noteName(path)).trim();

  useEffect(() => {
    let live = true;
    const unique = notes.filter(note => fold(noteName(note.path)) === fold(noteName(path))).length === 1;
    void (async () => {
      for (const note of linking.slice(0, shown)) {
        const key = session + '\0' + note.path + '\0' + (note.revision ?? '') + '\0' + path;
        let found = contexts.get(key);
        if (!found) {
          try { found = linkingLines(await readText(session, note.path), note.path, path, unique); }
          catch { found = []; }
          contexts.set(key, found);
          if (contexts.size > 400) contexts.delete(contexts.keys().next().value!);
        }
        if (!live) return;
        const value = found;
        setLines(previous => previous[note.path] === value ? previous : { ...previous, [note.path]: value });
      }
    })();
    return () => { live = false; };
  }, [session, path, linking, shown, notes]);

  const linkingPaths = useMemo(() => new Set(linking.map(note => note.path)), [linking]);
  const searchId = useRef('');
  async function findMentions() {
    if (term.length < 2) { setMentions([]); return; }
    const id = searchId.current = crypto.randomUUID();
    setSearching(true);
    setMentions([]);
    const keep = (match: Match) => match.path !== path && !linkingPaths.has(match.path)
      && !!match.text && !new RegExp('\\[\\[[^\\]]*' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(match.text);
    try {
      if (session === exampleSession) {
        const found = notes.flatMap(note => note.path === path ? [] : exampleDocument(note.path).text.split('\n').flatMap((text, index) =>
          fold(text).includes(fold(term)) ? [{ path: note.path, line: index + 1, text: text.trim() }] : []));
        setMentions(found.filter(keep).slice(0, 50));
        return;
      }
      await desktop.startSearch(session, id, 'body', term);
      for (;;) {
        const batch = await desktop.nextMatches(session, id);
        if (searchId.current !== id) return;
        setMentions(previous => [...previous ?? [], ...batch.matches.filter(keep)].slice(0, 50));
        if (batch.status !== 'running') break;
      }
    } catch (error) { notify(problem(error).message); }
    finally { if (searchId.current === id) setSearching(false); }
  }
  useEffect(() => () => {
    if (searchId.current && session !== exampleSession) void desktop.cancelSearch(session, searchId.current).catch(() => {});
    searchId.current = '';
  }, [session, path]);
  useEffect(() => { setMentions(null); setShown(30); }, [path]);

  async function link(match: Match) {
    if (!match.line) return;
    const name = wikiName(notes, path);
    try {
      const result = await editStoredNote(session, match.path, text => linkMention(text, match.line!, term, name));
      if (result === 'draft') { notify(t('backlinks.noteHasPendingDraftOpenNoteResolveLabel')); return; }
      setMentions(previous => previous?.filter(item => item !== match) ?? null);
      notify(result === 'saved' ? t('backlinks.linkAdded') : t('backlinks.mentionOnLineAlreadyLinked'));
    } catch (error) { notify(problem(error).message); }
  }

  const titleOf = (target: string) => notes.find(note => note.path === target)?.title || noteName(target);
  return <>
    <div className="panel-section">{t('backlinks.count', { count: linking.length })}</div>
    {linking.length ? linking.slice(0, shown).map(note => <div key={note.path} className="backlink">
      <button type="button" className="backlink-title" onClick={() => onOpen(note.path, lines[note.path]?.[0]?.line)}>{titleOf(note.path)}</button>
      {lines[note.path]?.map(item => <button type="button" key={item.line} className="backlink-line"
        onClick={() => onOpen(note.path, item.line)}>{item.text}</button>)}
    </div>) : <p>{t('backlinks.noOtherNotesLinkNoteYet')}</p>}
    {linking.length > shown && <button type="button" className="text-button" onClick={() => setShown(shown + 30)}>{t('common.showMore')}</button>}
    <div className="panel-section">{mentions?.length
      ? t('backlinks.mentionCount', { count: mentions.length }) : t('backlinks.mentions')}</div>
    {mentions === null ? <button type="button" className="text-button panel-action" onClick={() => void findMentions()}>
      {t('backlinks.findMentions', { title: term })}</button>
      : mentions.length ? mentions.map(match => <div key={match.path + ':' + match.line} className="backlink">
        <button type="button" className="backlink-title" onClick={() => onOpen(match.path, match.line ?? undefined)}>{titleOf(match.path)}</button>
        <div className="backlink-mention">
          <button type="button" className="backlink-line" onClick={() => onOpen(match.path, match.line ?? undefined)}>{match.text}</button>
          {writable && <button type="button" className="text-button" onClick={() => void link(match)}>{t('common.link')}</button>}
        </div>
      </div>) : <p>{searching ? t('backlinks.searching') : t('backlinks.noUnlinkedMentionsFound')}</p>}
  </>;
}
