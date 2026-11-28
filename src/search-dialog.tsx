import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, LoaderCircle } from 'lucide-react';
import { desktop } from './desktop';
import { exampleDocument, exampleSession } from './examples';
import { CloseIcon, NoteIcon, SearchIcon, TagIcon } from './icons';
import { useSlidingIndicator } from './motion';
import type { Match, Note, Preferences, SearchScope } from './types';
import { folderName, noteName, problem } from './types';
import { Dialog, IconButton } from './ui';

const modes = { all: '全部', name: '标题', body: '正文', tag: '标签' } as const;
const placeholders = { all: '搜索标题、标签或正文…', name: '搜索标题或文件名…', body: '搜索笔记正文…', tag: '搜索标签…' } as const;
// In 全部 the title and tag groups are a first look; their own tabs list every match.
const nameLimit = 30, tagLimit = 12;
type Item = Match & { group: 'recent' | 'name' | 'tag' | 'body'; tag?: string };
const fold = (text: string) => text.normalize('NFC').toLowerCase();

/** The matching line with the hit emphasised. Body search ignores case, so the lookup does too. */
function Snippet({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}

/** Title, file-name and tag matches from the catalog in memory: exact names first, then prefixes, then the rest. */
function localMatches(index: { note: Note; name: string; title: string; tags: string[] }[], term: string) {
  const needle = fold(term), label = needle.replace(/^#/, '');
  const names: { item: Item; rank: number }[] = [];
  const tags: Item[] = [];
  for (const { note, name, title, tags: labels } of index) {
    const rank = name === needle || title === needle ? 0 : name.startsWith(needle) || title.startsWith(needle) ? 1
      : name.includes(needle) || title.includes(needle) ? 2 : -1;
    if (rank >= 0) names.push({ item: { path: note.path, line: null, group: 'name' }, rank });
    else if (label) {
      const at = labels.findIndex(tag => tag.includes(label));
      if (at >= 0) tags.push({ path: note.path, line: null, group: 'tag', tag: note.tags[at] });
    }
  }
  // The sort is stable, so equally good matches stay newest first, as the catalog is.
  return { names: names.sort((a, b) => a.rank - b.rank).map(entry => entry.item), tags };
}

export function SearchDialog({ open, onOpenChange, session, notes, preferences, initialMode, onSelect, indexing }: {
  open: boolean; onOpenChange: (value: boolean) => void; session: string; notes: Note[]; preferences: Preferences;
  initialMode: SearchScope; onSelect: (match: Match, query: string) => void; indexing: boolean;
}) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState(initialMode);
  const [results, setResults] = useState<Match[]>([]);
  const [position, setPosition] = useState(0);
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const starts = useRef(Promise.resolve());
  const resultsRef = useRef<HTMLDivElement>(null);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const input = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const tabIndicator = useSlidingIndicator(tabsRef, 'button[aria-pressed="true"]', [mode, open]);
  const byPath = useMemo(() => new Map(notes.map(note => [note.path, note])), [notes]);
  const term = query.trim().normalize('NFC');
  const localTerm = useDeferredValue(open && mode === 'all' ? term : '');
  // Folded once per catalog, and only when 全部 is first searched.
  const folded = useMemo(() => localTerm ? notes.map(note => ({ note, name: fold(noteName(note.path)), title: fold(note.title), tags: note.tags.map(fold) })) : null,
    [notes, !localTerm]);
  const local = useMemo(() => folded && localTerm ? localMatches(folded, localTerm) : null, [folded, localTerm]);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setQuery('');
    setPosition(0);
  }, [open, initialMode]);

  useEffect(() => {
    setResults([]);
    setStatus('');
    setPosition(0);
    setRunning(open && !!term);
    if (!open || !term) return;
    let live = true;
    const id = crypto.randomUUID();
    // 全部 streams the body matches; its titles and tags come from the catalog.
    const hostMode = mode === 'all' ? 'body' : mode;
    const timer = window.setTimeout(async () => {
      try {
        if (session === exampleSession) {
          const list = notesRef.current.flatMap<Match>(note => {
            const needle = term.toLowerCase();
            if (mode === 'tag' && note.tags.some(tag => tag.toLowerCase().includes(needle.replace(/^#/, '')))) return [{ path: note.path, line: null }];
            if (mode === 'name' && (noteName(note.path).toLowerCase().includes(needle) || note.title.toLowerCase().includes(needle))) return [{ path: note.path, line: null }];
            if (hostMode !== 'body') return [];
            return exampleDocument(note.path).text.split('\n').flatMap((text, index) => text.normalize('NFC').toLowerCase().includes(needle)
              ? [{ path: note.path, line: index + 1, text: text.trim().slice(0, 200) }] : []);
          });
          if (live) { setResults(list); setRunning(false); }
          return;
        }
        const request = starts.current.then(() =>
          live ? desktop.startSearch(session, id, hostMode, mode === 'tag' ? term.replace(/^#/, '') : term) : undefined);
        starts.current = request.catch(() => {});
        await request;
        if (!live) { void desktop.cancelSearch(session, id).catch(() => {}); return; }
        while (live) {
          const batch = await desktop.nextMatches(session, id);
          if (!live || batch.queryId !== id) break;
          setResults(current => [...current, ...batch.matches]);
          if (batch.status !== 'running') {
            if (batch.status === 'limit') setStatus(mode === 'all' ? '正文已显示前 500 条' : '已显示前 500 条');
            if (batch.status === 'indexing') setStatus('正在读取标签');
            if (batch.skipped) setStatus(previous => [previous, batch.skipped + ' 个文件未能读取'].filter(Boolean).join(' · '));
            setRunning(false);
            break;
          }
        }
      } catch (error) {
        if (live) { setStatus(problem(error).message); setRunning(false); }
      }
    }, 85);
    return () => {
      live = false;
      window.clearTimeout(timer);
      if (session !== exampleSession) void desktop.cancelSearch(session, id).catch(() => {});
    };
  }, [mode, open, term, session, indexing]);

  const recents = useMemo(() => [...new Set([...preferences.recent, ...preferences.favorites, ...notes.slice(0, 6).map(note => note.path)])]
    .filter(path => byPath.has(path)).slice(0, 8).map((path): Item => ({ path, line: null, group: 'recent' })), [byPath, notes, preferences]);
  const items = useMemo((): Item[] => {
    if (!term) return recents;
    const found = results.map((match): Item => ({ ...match, group: mode === 'all' ? 'body' : mode }));
    return mode === 'all' && local ? [...local.names.slice(0, nameLimit), ...local.tags.slice(0, tagLimit), ...found] : found;
  }, [term, recents, results, mode, local]);
  const total = mode === 'all' && local ? local.names.length + local.tags.length + results.length : results.length;
  const current = Math.min(position, Math.max(0, items.length - 1));

  function heading(group: Item['group']) {
    if (group === 'recent') return '最近笔记';
    if (mode !== 'all') return '';
    const cut = (name: string, shown: number, all: number) => all > shown ? `${name} · 前 ${shown} 条，共 ${all} 条` : name;
    return group === 'name' ? cut('标题', nameLimit, local?.names.length ?? 0)
      : group === 'tag' ? cut('标签', tagLimit, local?.tags.length ?? 0) : '正文';
  }

  function choose(match: Item) {
    onOpenChange(false);
    onSelect(match, match.group === 'body' ? term : '');
  }

  function keydown(event: KeyboardEvent) {
    if (event.target !== input.current && !(event.target instanceof Element && event.target.closest('[role="option"]'))) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? (current + 1) % items.length : (current + items.length - 1) % items.length;
      setPosition(next);
      resultsRef.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[current] ?? items[0]);
    }
  }

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className="modal search-dialog" aria-describedby={undefined}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }} onKeyDown={keydown}>
        <Dialog.Title className="sr-only">搜索笔记</Dialog.Title>
        <div className="search-input-row">
          <SearchIcon size={22} />
          <input ref={input} aria-label="搜索笔记" role="combobox" autoComplete="off" maxLength={240}
            aria-controls="note-search-results" aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={items[current] ? 'search-option-' + current : undefined}
            placeholder={placeholders[mode]}
            value={query} onChange={event => setQuery(event.target.value)} />
          {query && <IconButton label="清空搜索" onClick={() => { setQuery(''); input.current?.focus(); }}><CloseIcon size={17} /></IconButton>}
          <Dialog.Close asChild><button type="button" className="key-close" aria-label="关闭搜索">Esc</button></Dialog.Close>
        </div>
        <div className="search-tabs sliding-indicator-track" aria-label="搜索范围" ref={tabsRef}
          data-indicator-ready={tabIndicator.ready || undefined}>
          <span className="sliding-indicator search-tab-pill" aria-hidden="true"
            data-ready={tabIndicator.ready || undefined} data-animated={tabIndicator.animated || undefined}
            style={tabIndicator.style} />
          {(Object.keys(modes) as SearchScope[]).map(value => <button type="button" key={value} aria-pressed={mode === value}
            onClick={() => { setMode(value); input.current?.focus(); }}>{modes[value]}</button>)}
        </div>
        <div id="note-search-results" className="search-results" role="listbox" aria-label="搜索结果" ref={resultsRef}>
          {items.map((match, index) => {
            const filename = noteName(match.path);
            const title = byPath.get(match.path)?.title || filename;
            const group = match.group !== items[index - 1]?.group ? heading(match.group) : '';
            return <Fragment key={match.group + ':' + match.path + ':' + (match.line ?? '')}>
              {group && <div className="search-group" role="presentation">{group}</div>}
              <div role="option" aria-selected={current === index}
                id={'search-option-' + index} className={'search-result' + (current === index ? ' current' : '')}
                onMouseMove={() => setPosition(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(match)}>
                <span className="result-icon">{match.group === 'tag' && mode === 'all' ? <TagIcon size={17} /> : <NoteIcon size={17} />}</span>
                <span className="result-text" title={match.path}>
                  <strong>{title}</strong>
                  {match.text ? <small className="result-snippet"><Snippet text={match.text} query={term} /></small>
                    : <small>{match.tag ? '#' + match.tag + ' · ' : ''}{title === filename ? folderName(match.path) || '根目录' : match.path}</small>}
                </span>
                {match.line ? <span className="result-line">第 {match.line} 行</span> : current === index && <CornerDownLeft size={15} />}
              </div>
            </Fragment>;
          })}
          {!items.length && <div className="search-empty">{running ? <><LoaderCircle size={14} className="spin" /><span>正在搜索…</span></> : term ? '没有找到匹配的笔记' : '输入关键词开始搜索'}</div>}
        </div>
        <div className="search-footer">
          <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd> 选择</span>
          <span><kbd><CornerDownLeft size={11} /></kbd> 打开</span>
          <span className="search-total" aria-live="polite">
            {running && <><LoaderCircle size={12} className="spin" /> 正在搜索…</>}
            {!running && (status || (term ? total + ' 条结果' : ''))}
          </span>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
