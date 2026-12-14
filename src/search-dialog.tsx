import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, CalendarDays, ChevronDown, CornerDownLeft, FileCode, FolderOpen, History, ListTree, LoaderCircle, Printer, Settings2 } from 'lucide-react';
import { desktop } from './desktop';
import { exampleDocument, exampleSession } from './examples';
import { CloseIcon, NewNoteIcon, NoteIcon, SearchIcon, TagIcon } from './icons';
import { t, type MessageKey } from './i18n';
import { commandKeys, type ShellCommand } from './shell-commands';
import { frontmatterEnd } from './live-markdown';
import { useSlidingIndicator } from './motion';
import { literalSearch, searchRange } from './search-match';
import type { Match, Note, Preferences, SearchScope } from './types';
import { fileName, folderName, noteName, problem } from './types';
import { Dialog, IconButton } from './ui';

const modes = { all: 'search.all', name: 'search.title', body: 'search.body', tag: 'common.tags' } as const;
const placeholders = { all: 'search.allPlaceholder', name: 'search.titlePlaceholder', body: 'search.bodyPlaceholder', tag: 'search.tagsPlaceholder' } as const;
// In 全部 the title and tag groups are a first look; their own tabs list every match.
const namesPerPage = 30, tagsPerPage = 12;
const resultRowHeight = 44;
const viewportRows = 10; // The result pane is at most 400px high.
const overscanRows = 6; // Also covers the group headers above the viewport.
type Item = Match & { group: 'recent' | 'name' | 'tag' | 'body'; tag?: string; more?: number };

/**
 * 全部 lists each note once: a title match, else a tag match, else its first hit in the body (with the
 * count of the rest). Lines that are only metadata or the note's own title say nothing new and are left out;
 * the 正文 tab still lists every line.
 */
function mergeByNote(names: Item[], tags: Item[], body: Match[]) {
  const seen = new Set(names.map(item => item.path));
  const tagged = tags.filter(item => !seen.has(item.path) && (seen.add(item.path), true));
  const hits = new Map<string, Item>();
  for (const match of body) {
    if (seen.has(match.path) || match.frontMatter) continue;
    const first = hits.get(match.path);
    if (first) first.more = (first.more ?? 0) + 1;
    else hits.set(match.path, { ...match, group: 'body' });
  }
  return [...names, ...tagged, ...hits.values()];
}
const foldedNotes = new WeakMap<Note, { note: Note; name: string; title: string; tags: string[] }>();

function searchFields(note: Note) {
  let entry = foldedNotes.get(note);
  if (!entry) {
    entry = {
      note, name: noteName(note.path).normalize('NFC'), title: note.title.normalize('NFC'),
      tags: note.tags.map(tag => tag.normalize('NFC')),
    };
    foldedNotes.set(note, entry);
  }
  return entry;
}

/** The matching line with the hit emphasised. Body search ignores case, so the lookup does too. */
function Snippet({ text, query }: { text: string; query: string }) {
  const range = query ? searchRange(text, literalSearch(query)) : null;
  if (!range) return <>{text}</>;
  return <>{text.slice(0, range.from)}<mark>{text.slice(range.from, range.to)}</mark>{text.slice(range.to)}</>;
}

/** Title, file-name and tag matches from the catalog in memory: exact names first, then prefixes, then the rest. */
function localMatches(index: { note: Note; name: string; title: string; tags: string[] }[], term: string, pages: number) {
  const nameLimit = namesPerPage * pages, tagLimit = tagsPerPage * pages;
  const needle = literalSearch(term), label = term.replace(/^#/, '');
  const tagNeedle = label ? literalSearch(label) : null;
  const rankOf = (text: string) => {
    const match = needle.exec(text);
    return !match ? 3 : match.index > 0 ? 2 : match[0].length < text.length ? 1 : 0;
  };
  const ranks: Item[][] = [[], [], []];
  const tags: Item[] = [];
  let nameCount = 0, tagCount = 0;
  for (const { note, name, title, tags: labels } of index) {
    const rank = Math.min(rankOf(name), rankOf(title));
    if (rank < 3) {
      nameCount++;
      if (ranks[rank].length < nameLimit) ranks[rank].push({ path: note.path, line: null, group: 'name' });
    } else if (tagNeedle) {
      const at = labels.findIndex(tag => tagNeedle.test(tag));
      if (at >= 0) {
        tagCount++;
        if (tags.length < tagLimit) tags.push({ path: note.path, line: null, group: 'tag', tag: note.tags[at] });
      }
    }
  }
  // Each rank is filled in catalog order, with the same newest-first ties.
  return { names: ranks.flat().slice(0, nameLimit), tags, nameCount, tagCount };
}

export function SearchDialog({ open, onOpenChange, session, notes, preferences, initialMode, onSelect, indexing, generation, canCreate, hasDocument, canExport, onDismiss }: {
  open: boolean; onOpenChange: (value: boolean) => void; session: string; notes: Note[]; preferences: Preferences;
  canCreate: boolean; hasDocument: boolean; canExport: boolean; onDismiss: (action: ShellCommand | null) => void;
  initialMode: SearchScope; onSelect: (match: Match, query: string) => void; indexing: boolean; generation?: number;
}) {
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState(initialMode);
  const [actionTab, setActionTab] = useState(false);
  const pendingCommand = useRef<ShellCommand | null>(null);
  const [results, setResults] = useState<Match[]>([]);
  const [position, setPosition] = useState(0);
  const [pages, setPages] = useState(1);
  const [scrollRow, setScrollRow] = useState(0);
  const [status, setStatus] = useState<{ limit?: boolean; indexing?: boolean; skipped?: number; error?: unknown }>({});
  const [running, setRunning] = useState(false);
  const [verified, setVerified] = useState<{ session: string; term: string; source: Note[]; rows: Note[] | null } | null>(null);
  const starts = useRef(Promise.resolve());
  const resultsRef = useRef<HTMLDivElement>(null);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const generationRef = useRef(generation);
  generationRef.current = generation;
  const input = useRef<HTMLInputElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const prefixed = mode === 'all' && /^[>＞]/.test(query.trimStart());
  const actionMode = actionTab || prefixed;
  const actionTerm = query.trim().replace(/^[>＞]\s*/, '').normalize('NFC');
  const commands: [ShellCommand, MessageKey, typeof CalendarDays, boolean][] = [
    ['daily-note', 'shortcuts.openTodayNote', CalendarDays, canCreate], ['new-note', 'note.new', NewNoteIcon, canCreate],
    ['history', 'note.history', History, hasDocument && session !== exampleSession],
    ['export-pdf', 'search.exportPdf', Printer, canExport], ['export-html', 'search.exportHtml', FileCode, canExport],
    ['outline', 'editor.outline', ListTree, hasDocument], ['open-vault', 'library.openFolder', FolderOpen, true],
    ['settings', 'shortcuts.openSettings', Settings2, true],
  ];
  const actions = actionMode ? commands.filter(([, label, , available]) => available && t(label).toLowerCase().includes(actionTerm.toLowerCase())) : [];
  const tabIndicator = useSlidingIndicator(tabsRef, 'button[aria-pressed="true"]', [mode, actionMode, open]);
  const term = actionMode ? '' : query.trim().normalize('NFC');
  const tagTerm = term.replace(/^#/, '');
  const tagPattern = mode === 'tag' && tagTerm ? literalSearch(tagTerm) : null;
  const localTerm = useDeferredValue(mode === 'all' ? term : '');
  const localReady = session === exampleSession || verified?.session === session && verified.term === localTerm;
  const displayNotes = mode === 'all' && localReady && verified?.source === notes ? verified.rows ?? notes : notes;
  const byPath = useMemo(() => new Map(displayNotes.map(note => [note.path, note])), [displayNotes]);
  const folded = useMemo(() => localTerm && localReady ? displayNotes.map(searchFields) : null,
    [displayNotes, !!localTerm, localReady]);
  const local = useMemo(() => folded && localTerm ? localMatches(folded, localTerm, pages) : null, [folded, localTerm, pages]);
  const hasMore = mode === 'all' && term === localTerm && local && (local.names.length < local.nameCount || local.tags.length < local.tagCount);

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setActionTab(false);
    setQuery('');
    setPosition(0);
  }, [open, initialMode]);

  useEffect(() => {
    // Cancel the request on close, but keep its results in place until the exit animation ends.
    if (!open) return;
    setResults([]);
    setPages(1);
    setVerified(null);
    setStatus({});
    setPosition(0);
    setScrollRow(0);
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
    setRunning(!!term);
    if (!term) return;
    let live = true;
    const id = crypto.randomUUID();
    // 全部 uses the same live metadata view as the dedicated tabs, then streams body matches.
    const hostMode = mode === 'all' ? 'body' : mode;
    const timer = window.setTimeout(async () => {
      try {
        if (session === exampleSession) {
          const needle = literalSearch(term);
          const tag = literalSearch(term.replace(/^#/, ''));
          const list = notesRef.current.flatMap<Match>(note => {
            if (mode === 'tag' && note.tags.some(label => tag.test(label.normalize('NFC')))) return [{ path: note.path, line: null }];
            if (mode === 'name' && (needle.test(noteName(note.path).normalize('NFC')) || needle.test(note.title.normalize('NFC')))) return [{ path: note.path, line: null }];
            if (hostMode !== 'body') return [];
            const text = exampleDocument(note.path).text;
            const headerLines = text.slice(0, frontmatterEnd(text)).split('\n').length - 1;
            return text.split('\n').flatMap((line, index) => needle.test(line.normalize('NFC'))
              ? [{ path: note.path, line: index + 1, text: line.trim().slice(0, 200), frontMatter: index < headerLines }] : []);
          });
          if (live) { setResults(list); setRunning(false); }
          return;
        }
        const request = starts.current.then(() =>
          live ? desktop.startSearch(session, id, hostMode, mode === 'tag' ? term.replace(/^#/, '') : term) : undefined);
        starts.current = request.catch(() => {});
        await request;
        if (!live) { void desktop.cancelSearch(session, id).catch(() => {}); return; }
        if (mode === 'all') {
          const source = notesRef.current;
          try {
            const rows = await desktop.searchNotes(session, id, generationRef.current);
            if (live) setVerified({ session, term, source, rows });
          } catch (error) {
            if (live) setStatus({ error: problem(error) });
          }
        }
        while (live) {
          const batch = await desktop.nextMatches(session, id);
          if (!live || batch.queryId !== id) break;
          setResults(current => [...current, ...batch.matches]);
          if (batch.status !== 'running') {
            setStatus(previous => ({ ...previous, limit: batch.status === 'limit', indexing: batch.status === 'indexing', skipped: batch.skipped }));
            setRunning(false);
            break;
          }
        }
      } catch (error) {
        if (session !== exampleSession) void desktop.cancelSearch(session, id).catch(() => {});
        if (live) { setStatus({ error: problem(error) }); setRunning(false); }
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
    return mode === 'all'
      ? mergeByNote(local?.names ?? [], local?.tags ?? [], results)
      : results.map((match): Item => ({ ...match, group: mode }));
  }, [term, recents, results, mode, local]);
  const groups = useMemo(() => {
    const sections: { group: Item['group']; from: number; to: number }[] = [];
    items.forEach(({ group }, index) => {
      const last = sections.at(-1);
      if (last?.group === group) last.to = index + 1;
      else sections.push({ group, from: index, to: index + 1 });
    });
    return sections;
  }, [items]);
  const total = mode === 'all' ? items.length : results.length;
  const statusText = [
    status.error ? problem(status.error).message : '',
    status.limit ? t(mode === 'all' ? 'search.bodyLimit' : 'search.limit', { count: 500 }) : '',
    status.indexing ? t('search.indexingTags') : '',
    status.skipped ? t('search.skippedFiles', { count: status.skipped }) : '',
  ].filter(Boolean).join(' · ');
  const count = actionMode ? actions.length : items.length;
  const current = Math.min(position, Math.max(0, count - 1));
  const windowStart = Math.max(0, scrollRow - overscanRows);
  const windowEnd = scrollRow + viewportRows + overscanRows;

  function heading(group: Item['group']) {
    if (group === 'recent') return t('search.recentNotes');
    if (mode !== 'all') return '';
    const cut = (name: string, shown: number, all: number) => all > shown ? t('search.groupLimit', { name, shown, all }) : name;
    return group === 'name' ? cut(t('search.title'), local?.names.length ?? 0, local?.nameCount ?? 0)
      : group === 'tag' ? cut(t('common.tags'), local?.tags.length ?? 0, local?.tagCount ?? 0) : t('search.body');
  }

  function choose(match: Item) {
    onOpenChange(false);
    onSelect(match, match.group === 'body' ? term : '');
  }

  function chooseAction(id: ShellCommand) {
    pendingCommand.current = id;
    onOpenChange(false);
  }

  function showMore() {
    if (!local) return;
    const next = local.names.length + (local.names.length < local.nameCount ? 0 : local.tags.length);
    flushSync(() => {
      setPages(value => value + 1);
      setPosition(next);
    });
    input.current?.focus();
    document.getElementById('search-option-' + next)?.scrollIntoView({ block: 'center' });
  }

  function keydown(event: KeyboardEvent) {
    if (event.target !== input.current && !(event.target instanceof Element && event.target.closest('[role="option"]'))) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!count) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? (current + 1) % count : (current + count - 1) % count;
      // The active option stays mounted even when the arrow key jumps across the list.
      flushSync(() => setPosition(next));
      document.getElementById('search-option-' + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (actionMode) chooseAction(actions[current][0]);
      else choose(items[current]);
    }
  }

  function resultRow(index: number) {
    const match = items[index];
    const filename = noteName(match.path);
    const note = byPath.get(match.path);
    const title = (match.title ?? note?.title) || filename;
    const tag = match.tag ?? (tagPattern && note?.tags.find(label => tagPattern.test(label.normalize('NFC'))));
    const location = tag ? '#' + tag + ' · ' + match.path : title === filename ? folderName(match.path) || t('library.root') : match.path;
    return <div key={match.group + ':' + match.path + ':' + (match.line ?? '')} role="option" aria-selected={current === index}
      aria-label={!match.text ? title + ' ' + location : undefined}
      aria-posinset={index + 1} aria-setsize={items.length}
      id={'search-option-' + index} className={'search-result' + (current === index ? ' current' : '')}
      onMouseMove={() => setPosition(index)} onMouseDown={event => event.preventDefault()} onClick={() => choose(match)}>
      <span className="result-icon">{match.group === 'tag' ? <TagIcon size={17} /> : <NoteIcon size={17} />}</span>
      <span className="result-text" title={match.path}>
        <strong>{match.group === 'name' ? <Snippet text={title} query={term} /> : title}</strong>
        {match.text ? <small className="result-snippet"><Snippet text={match.text} query={term} /></small>
          : <small>{tag ? <Snippet text={location} query={tagTerm} />
            : match.group === 'name' && title !== filename
              ? <>{match.path.slice(0, match.path.lastIndexOf('/') + 1)}<Snippet text={fileName(match.path)} query={term} /></>
              : location}</small>}
      </span>
      {match.line ? <span className="result-line">{match.more
        ? t('search.lineWithMoreMatches', { line: match.line, count: match.more })
        : t('search.line', { line: match.line })}</span>
        : current === index && <CornerDownLeft size={15} />}
    </div>;
  }

  return <Dialog.Root open={open} onOpenChange={onOpenChange}>
    <Dialog.Portal><Dialog.Overlay className="modal-overlay" />
      <Dialog.Content className="modal search-dialog" aria-describedby={undefined}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const action = pendingCommand.current;
          pendingCommand.current = null;
          onDismiss(action);
        }}
        onEscapeKeyDown={event => { if (event.isComposing || event.keyCode === 229) event.preventDefault(); }}
        onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }} onKeyDown={keydown}>
        <Dialog.Title className="sr-only">{t(actionMode ? 'search.actions' : 'search.notes')}</Dialog.Title>
        <div className="search-input-row">
          <SearchIcon size={22} />
          <input ref={input} aria-label={t(actionMode ? 'search.actions' : 'search.notes')} role="combobox" autoComplete="off" maxLength={240}
            aria-controls="note-search-results" aria-expanded="true" aria-autocomplete="list"
            aria-activedescendant={count ? 'search-option-' + current : undefined}
            placeholder={t(actionMode ? 'search.actionPlaceholder' : placeholders[mode])}
            value={query} onChange={event => { setQuery(event.target.value); setPosition(0); }} />
          {query && <IconButton label={t('search.clear')} onClick={() => { setQuery(''); input.current?.focus(); }}><CloseIcon size={17} /></IconButton>}
          <Dialog.Close asChild><button type="button" className="key-close" aria-label={t('search.close')}>Esc</button></Dialog.Close>
        </div>
        <div className="search-tabs sliding-indicator-track" aria-label={t('search.scope')} ref={tabsRef}
          data-indicator-ready={tabIndicator.ready || undefined}>
          <span className="sliding-indicator search-tab-pill" aria-hidden="true"
            data-ready={tabIndicator.ready || undefined} data-animated={tabIndicator.animated || undefined}
            style={tabIndicator.style} />
          {(Object.keys(modes) as SearchScope[]).map(value => <button type="button" key={value} aria-pressed={!actionMode && mode === value}
            onClick={() => {
              if (actionMode) setQuery(actionTerm);
              setMode(value); setActionTab(false); setPosition(0); input.current?.focus();
            }}>{t(modes[value])}</button>)}
          <button type="button" aria-pressed={actionMode} onClick={() => { setActionTab(true); setPosition(0); input.current?.focus(); }}>
            {t('search.actions')}
          </button>
        </div>
        <div id="note-search-results" className="search-results" role="listbox" aria-label={t('search.results')} ref={resultsRef}
          onScroll={event => setScrollRow(Math.floor(event.currentTarget.scrollTop / resultRowHeight))}>
          {actionMode ? actions.map(([id, label, Icon], index) => <div key={id} role="option" aria-selected={current === index}
            id={'search-option-' + index} className={'search-result search-action' + (current === index ? ' current' : '')}
            onMouseMove={() => setPosition(index)} onMouseDown={event => event.preventDefault()} onClick={() => chooseAction(id)}>
            <span className="result-icon"><Icon size={17} /></span>
            <span className="result-text"><strong>{t(label)}</strong></span>
            {commandKeys(id) && <kbd>{commandKeys(id)}</kbd>}
          </div>) : groups.map(({ group, from, to }) => {
            const label = heading(group);
            const start = Math.max(from, windowStart), end = Math.min(to, windowEnd);
            const indices = Array.from({ length: Math.max(0, end - start) }, (_, i) => i + start);
            if (current >= from && current < to) {
              if (current < start) indices.unshift(current);
              else if (current >= end) indices.push(current);
            }
            let next = from;
            return <Fragment key={group}>
              {label && <div className="search-group" role="presentation">{label}</div>}
              {indices.map(index => {
                const gap = (index - next) * resultRowHeight;
                next = index + 1;
                return <Fragment key={index}>
                  {gap > 0 && <div aria-hidden="true" style={{ height: gap }} />}
                  {resultRow(index)}
                </Fragment>;
              })}
              {next < to && <div aria-hidden="true" style={{ height: (to - next) * resultRowHeight }} />}
            </Fragment>;
          })}
          {!count && <div className="search-empty">{actionMode ? t('search.noActions') : running ? <><LoaderCircle size={14} className="spin" /><span>{t('search.searching')}</span></> : term ? t('search.noMatchingNotes') : t('search.enterKeyword')}</div>}
        </div>
        <div className="search-footer">
          <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd> {t('common.select')}</span>
          <span><kbd><CornerDownLeft size={11} /></kbd> {t(actionMode ? 'search.runAction' : 'common.open')}</span>
          <span className="search-total" aria-live="polite">
            {!actionMode && running && <><LoaderCircle size={12} className="spin" /> {t('search.searching')}</>}
            {!actionMode && !running && (statusText || (term ? t(hasMore ? 'search.limit' : mode === 'all' ? 'note.count' : 'search.resultCount', { count: total }) : mode === 'all' && t('search.actionHint')))}
          </span>
          {hasMore && <button type="button" className="search-more" onClick={showMore}>{t('common.showMore')}<ChevronDown size={13} /></button>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
