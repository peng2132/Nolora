import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CloseIcon, LinkIcon, OutlineIcon } from './icons';
import { backlinksTo } from './catalog';
import { desktop } from './desktop';
import { exampleDocument, exampleSession } from './examples';
import { wikiName } from './link-complete';
import { editStoredNote } from './note-edits';
import { linkedPath } from './relink-notes';
import { IconButton } from './ui';
import { noteName, problem, type Match, type Note } from './types';

export type PanelKind = 'outline' | 'backlinks';
export const isPanel = (value: unknown): value is PanelKind | '' => value === 'outline' || value === 'backlinks' || value === '';

/** The heading of the side panel: its two tabs and a close button. */
export function PanelTabs({ kind, onKind }: { kind: PanelKind; onKind: (kind: PanelKind | '') => void }) {
  return <div className="outline-heading panel-tabs" role="tablist" aria-label="侧栏">
    {([['outline', '大纲', OutlineIcon], ['backlinks', '反向链接', LinkIcon]] as const).map(([value, label, Icon]) =>
      <button type="button" role="tab" key={value} aria-selected={kind === value} onClick={() => onKind(value)}>
        <Icon size={14} />{label}
      </button>)}
    <IconButton label="关闭侧栏" onClick={() => onKind('')}><CloseIcon size={15} /></IconButton>
  </div>;
}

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
export function BacklinksPanel({ session, path, notes, title, writable, header, onOpen, notify }: {
  session: string; path: string; notes: Note[]; title: string; writable: boolean; header: ReactNode;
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
      if (result === 'draft') { notify('这篇笔记有待处理的草稿，请先打开它处理'); return; }
      setMentions(previous => previous?.filter(item => item !== match) ?? null);
      notify(result === 'saved' ? '已添加链接' : '这一行里的提及已经是链接了');
    } catch (error) { notify(problem(error).message); }
  }

  const titleOf = (target: string) => notes.find(note => note.path === target)?.title || noteName(target);
  return <aside className="outline-panel side-panel" aria-label="反向链接">
    {header}
    <div className="panel-section">链接到这里 · {linking.length}</div>
    {linking.length ? linking.slice(0, shown).map(note => <div key={note.path} className="backlink">
      <button type="button" className="backlink-title" onClick={() => onOpen(note.path, lines[note.path]?.[0]?.line)}>{titleOf(note.path)}</button>
      {lines[note.path]?.map(item => <button type="button" key={item.line} className="backlink-line"
        onClick={() => onOpen(note.path, item.line)}>{item.text}</button>)}
    </div>) : <p>还没有其他笔记链接到这里。</p>}
    {linking.length > shown && <button type="button" className="text-button" onClick={() => setShown(shown + 30)}>显示更多</button>}
    <div className="panel-section">未链接的提及{mentions && mentions.length ? ' · ' + mentions.length : ''}</div>
    {mentions === null ? <button type="button" className="text-button panel-action" onClick={() => void findMentions()}>
      查找提到「{term}」的笔记</button>
      : mentions.length ? mentions.map(match => <div key={match.path + ':' + match.line} className="backlink">
        <button type="button" className="backlink-title" onClick={() => onOpen(match.path, match.line ?? undefined)}>{titleOf(match.path)}</button>
        <div className="backlink-mention">
          <button type="button" className="backlink-line" onClick={() => onOpen(match.path, match.line ?? undefined)}>{match.text}</button>
          {writable && <button type="button" className="text-button" onClick={() => void link(match)}>链接</button>}
        </div>
      </div>) : <p>{searching ? '正在查找…' : '没有找到未链接的提及。'}</p>}
  </aside>;
}
