import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, ArrowUp, CornerDownLeft, FileText, LoaderCircle, Search, X } from 'lucide-react';
import { desktop } from './desktop';
import { exampleDocument, exampleSession } from './examples';
import { useSlidingIndicator } from './motion';
import type { Match, Note, Preferences, SearchMode } from './types';
import { folderName, noteName, problem } from './types';
import { Dialog, IconButton } from './ui';

const modes = { name: '文件名', body: '正文', tag: '标签' } as const;

export function SearchDialog({ open, onOpenChange, session, notes, preferences, initialMode, onSelect, indexing }: {
  open: boolean; onOpenChange: (value: boolean) => void; session: string; notes: Note[]; preferences: Preferences;
  initialMode: SearchMode; onSelect: (match: Match, query: string) => void; indexing: boolean;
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

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setQuery('');
    setPosition(0);
  }, [open, initialMode]);

  useEffect(() => {
    const term = query.trim().normalize('NFC');
    setResults([]);
    setStatus('');
    setPosition(0);
    setRunning(open && !!term);
    if (!open || !term) return;
    let live = true;
    const id = crypto.randomUUID();
    const timer = window.setTimeout(async () => {
      try {
        if (session === exampleSession) {
          const list = notesRef.current.flatMap<Match>(note => {
            if (mode === 'tag' && note.tags.includes(term.replace(/^#/, ''))) return [{ path: note.path, line: null }];
            if (mode === 'name' && noteName(note.path).toLowerCase().includes(term.toLowerCase())) return [{ path: note.path, line: null }];
            if (mode !== 'body') return [];
            return exampleDocument(note.path).text.split('\n').flatMap((text, index) => text.normalize('NFC').includes(term)
              ? [{ path: note.path, line: index + 1 }] : []);
          });
          if (live) { setResults(list); setRunning(false); }
          return;
        }
        const request = starts.current.then(() =>
          live ? desktop.startSearch(session, id, mode, mode === 'tag' ? term.replace(/^#/, '') : term) : undefined);
        starts.current = request.catch(() => {});
        await request;
        if (!live) { void desktop.cancelSearch(session, id).catch(() => {}); return; }
        while (live) {
          const batch = await desktop.nextMatches(session, id);
          if (!live || batch.queryId !== id) break;
          setResults(current => [...current, ...batch.matches]);
          if (batch.status !== 'running') {
            if (batch.status === 'limit') setStatus('已显示前 500 条');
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
  }, [mode, open, query, session, indexing]);

  const recents = useMemo(() => [...new Set([...preferences.recent, ...preferences.favorites, ...notes.slice(0, 6).map(note => note.path)])]
    .filter(path => byPath.has(path)).slice(0, 8).map(path => ({ path, line: null })), [byPath, notes, preferences]);
  const items = query.trim() ? results : recents;

  function choose(match: Match) {
    onOpenChange(false);
    onSelect(match, mode === 'body' ? query.trim() : '');
  }

  function keydown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? (position + 1) % items.length : (position + items.length - 1) % items.length;
      setPosition(next);
      resultsRef.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[position] ?? items[0]);
    }
  }

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className="modal search-dialog" aria-describedby={undefined}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }} onKeyDown={keydown}>
        <Dialog.Title className="sr-only">搜索笔记</Dialog.Title>
        <div className="search-input-row">
          <Search size={22} />
          <input ref={input} aria-label="搜索笔记" role="combobox" autoComplete="off" maxLength={240}
            aria-controls="note-search-results" aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={items[position] ? 'search-option-' + position : undefined}
            placeholder={mode === 'name' ? '搜索文件名…' : mode === 'body' ? '搜索笔记正文…' : '输入完整标签…'}
            value={query} onChange={event => setQuery(event.target.value)} />
          {query && <IconButton label="清空搜索" onClick={() => { setQuery(''); input.current?.focus(); }}><X size={17} /></IconButton>}
          <Dialog.Close asChild><button type="button" className="key-close" aria-label="关闭搜索">Esc</button></Dialog.Close>
        </div>
        <div className="search-tabs sliding-indicator-track" aria-label="搜索范围" ref={tabsRef}
          data-indicator-ready={tabIndicator.ready || undefined}>
          <span className="sliding-indicator search-tab-pill" aria-hidden="true"
            data-ready={tabIndicator.ready || undefined} data-animated={tabIndicator.animated || undefined}
            style={tabIndicator.style} />
          {(Object.keys(modes) as SearchMode[]).map(value => <button type="button" key={value} aria-pressed={mode === value}
            onClick={() => { setMode(value); input.current?.focus(); }}>{modes[value]}</button>)}
        </div>
        <div id="note-search-results" className="search-results" role="listbox" aria-label="搜索结果" ref={resultsRef}>
          {!query.trim() && items.length > 0 && <div className="search-group">最近笔记</div>}
          {items.map((match, index) => {
            const filename = noteName(match.path);
            const title = byPath.get(match.path)?.title || filename;
            return <div role="option" aria-selected={position === index} key={match.path + ':' + (match.line ?? '')}
              id={'search-option-' + index} className={'search-result' + (position === index ? ' current' : '')}
              onMouseMove={() => setPosition(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(match)}>
              <span className="result-icon"><FileText size={17} /></span>
              <span className="result-text" title={match.path}>
                <strong>{title}</strong>
                <small>{title === filename ? folderName(match.path) || '根目录' : match.path}</small>
              </span>
              {match.line ? <span className="result-line">第 {match.line} 行</span> : position === index && <CornerDownLeft size={15} />}
            </div>;
          })}
          {!items.length && <div className="search-empty">{running ? <><LoaderCircle size={14} className="spin" /><span>正在搜索…</span></> : query.trim() ? '没有找到匹配的笔记' : '输入关键词开始搜索'}</div>}
        </div>
        <div className="search-footer">
          <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd> 选择</span>
          <span><kbd><CornerDownLeft size={11} /></kbd> 打开</span>
          <span className="search-total" aria-live="polite">{status || (running ? <><LoaderCircle size={12} className="spin" /> 正在搜索…</> : query.trim() ? results.length + ' 条结果' : '')}</span>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

