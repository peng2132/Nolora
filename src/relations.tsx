import { formatMessage, t } from './i18n';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, LocateFixed, SlidersHorizontal, Sparkles } from 'lucide-react';
import { desktop, modifier } from './desktop';
import { CloseIcon, GraphIcon, NoteIcon, SearchIcon, TagIcon } from './icons';
import { usePresence, useSlidingIndicator } from './motion';
import { RelationCanvas } from './relation-canvas';
import { relationJobs } from './relation-jobs';
import { initialPositions, neighborLists, relationDefaults, relationPlot, sameRelations, type RelationPlot } from './relation-model';
import { StarCanvas, type LinkBurst, type StarCanvasHandle } from './star-canvas';
import { addedLinks, starMap, type StarMap } from './star-map';
import { fileName, folderName, problem, type Note, type Relations } from './types';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';
import './relations.css';

const viewPreference = 'nolora.relations.view';
const searchKey = (text: string) => text.trim().normalize('NFC').toLowerCase();
/** Skies up to this size are laid out in place (a few ms); larger ones go to the worker. */
const inlineStars = 1200;
export type RelationHistory = { session: string; data: Relations };

export function RelationWorkspace({ session, catalog, indexing, history, center, activePath, inert, onCenter, onExit, onOpen }: {
  session: string; catalog: Note[]; indexing: boolean; center: string | null; activePath?: string; inert: boolean;
  history: RefObject<RelationHistory | null>;
  onCenter: (path: string | null) => void; onExit: () => void; onOpen: (path: string) => void;
}) {
  const [space, setSpace] = useState(() => localStorage.getItem(viewPreference) !== 'classic');
  const [fresh, setFresh] = useState<LinkBurst | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [data, setData] = useState<Relations | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [isolated, setIsolated] = useState(true);
  const [arrows, setArrows] = useState(relationDefaults.arrows);
  const [depth, setDepth] = useState(1);
  const [selectedPath, setSelectedPath] = useState<string | null>(center);
  const [locate, setLocate] = useState<{ path: string } | null>(null);
  const [layout, setLayout] = useState<{ plot: RelationPlot; positions: Float32Array; engine: 'worker' | 'fallback' } | null>(null);
  const [stars, setStars] = useState<{ plot: RelationPlot; map: StarMap } | null>(null);
  const jobs = useRef<ReturnType<typeof relationJobs> | null>(null);
  const loaded = useRef(false);
  const retained = useRef({ layout, stars });
  retained.current = { layout, stars };
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchIndex, setSearchIndex] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const starCanvas = useRef<StarCanvasHandle>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  const scopeIndicator = useSlidingIndicator(scopeRef, 'button[aria-pressed="true"]', [center !== null]);

  useEffect(() => () => { jobs.current?.dispose(); jobs.current = null; }, []);

  useEffect(() => {
    if (indexing) return;
    let valid = true;
    // The catalog is replaced after every save and window focus: collapse a burst into one round trip.
    const timer = window.setTimeout(() => {
      setError('');
      void desktop.relations(session).then(next => {
        if (!valid) return;
        loaded.current = true;
        const previous = history.current?.session === session ? history.current.data : null;
        if (!sameRelations(previous, next)) {
          const links = addedLinks(previous, next).slice(0, 6);
          if (links.length) setFresh({ at: performance.now(), links });
          history.current = { session, data: next };
        }
        setData(current => sameRelations(current, next) ? current : next);
      }).catch(reason => { if (valid) setError(problem(reason).message); });
    }, loaded.current ? 600 : 0);
    return () => { valid = false; window.clearTimeout(timer); };
  }, [session, catalog, indexing, retry, history]);

  const neighbors = useMemo(() => data && neighborLists(data), [data]);
  const plot = useMemo(() => data && neighbors && relationPlot(data, neighbors, center, depth, isolated),
    [data, neighbors, center, depth, isolated]);

  // Both layouts run on one worker. A result is kept with its plot, so switching views and back reuses it.
  // A layout that is no longer wanted is cancelled, so the one for the scope now on screen does not queue behind it.
  useEffect(() => {
    if (space || !plot?.nodes.length || retained.current.layout?.plot === plot) return;
    const stale = new AbortController();
    const apply = (positions: Float32Array, engine: 'worker' | 'fallback') => { if (!stale.signal.aborted) setLayout({ plot, positions, engine }); };
    (jobs.current ??= relationJobs()).run<Float32Array>({ kind: 'layout', layout: plot.layout }, stale.signal)
      .then(positions => apply(positions, 'worker'), () => apply(initialPositions(plot.nodes.length), 'fallback'));
    return () => stale.abort();
  }, [plot, space]);

  const inlineMap = useMemo(() => space && plot?.nodes.length && plot.nodes.length <= inlineStars ? starMap(plot) : null, [plot, space]);
  useEffect(() => {
    if (!space || !plot || plot.nodes.length <= inlineStars) {
      if (plot && plot.nodes.length <= inlineStars && retained.current.stars) setStars(null);
      return;
    }
    if (retained.current.stars?.plot === plot) return;
    const stale = new AbortController();
    const apply = (map: StarMap) => { if (!stale.signal.aborted) setStars({ plot, map }); };
    (jobs.current ??= relationJobs()).run<StarMap>({ kind: 'stars',
      plot: { nodes: plot.nodes.map(({ path }) => ({ path })), connected: plot.connected, incoming: plot.incoming } }, stale.signal)
      .then(apply, () => { if (!stale.signal.aborted) apply(starMap(plot)); });
    return () => stale.abort();
  }, [plot, space]);

  // While a new layout is on its way, the previous one for the same scope stays on screen instead of a blank stage.
  const sameScope = (shown: RelationPlot) => (shown.nodes[shown.layout.center]?.path ?? null) === center;
  const current = <T extends { plot: RelationPlot }>(kept: T | null) => kept && (kept.plot === plot || sameScope(kept.plot)) ? kept : null;
  const starView = !space || !plot?.nodes.length ? null : inlineMap ? { plot, map: inlineMap } : current(stars);
  const classic = space || !plot?.nodes.length ? null : current(layout);
  const map = starView?.map ?? null;
  const starPlot = starView?.plot;
  // Everything addressed by node index below reads the plot that is actually on screen.
  const shown = starPlot ?? classic?.plot ?? null;

  const matchQuery = searchKey(query);
  const noteTags = useMemo(() => new Map(catalog.map(note => [note.path, note.tags])), [catalog]);
  const tags = useMemo(() => {
    const result = new Map<string, Set<number>>();
    if (starPlot) for (const [index, note] of starPlot.nodes.entries()) {
      for (const value of noteTags.get(note.path) ?? []) {
        const members = result.get(value);
        if (members) members.add(index);
        else result.set(value, new Set([index]));
      }
    }
    return result;
  }, [starPlot, noteTags]);
  const tagNames = useMemo(() => [...tags.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN')), [tags]);
  const tagged = tag === null ? undefined : tags.get(tag);
  const matches = useMemo(() => {
    if (!shown || !matchQuery) return [];
    const matches = [];
    const onlyTag = space && matchQuery.startsWith('#');
    const tagQuery = onlyTag ? matchQuery.slice(1).trim() : matchQuery;
    for (const note of shown.nodes) {
      const titleMatches = !onlyTag && note.search.includes(matchQuery);
      const tagMatches = space && !!tagQuery && noteTags.get(note.path)?.some(value => searchKey(value).includes(tagQuery));
      if (!titleMatches && !tagMatches) continue;
      matches.push(note);
      if (matches.length === 8) break;
    }
    return matches;
  }, [shown, matchQuery, noteTags, space]);
  const ready = !!shown;
  const selected = shown?.nodes.findIndex(note => note.path === selectedPath) ?? -1;
  const note = selected >= 0 ? shown?.nodes[selected] : undefined;
  const selectionPresence = usePresence(!!(shown && note), 140);
  const lastSelection = useRef<{ title: string; path: string; connections: number } | null>(null);
  if (shown && note && selected >= 0) {
    lastSelection.current = { title: note.title, path: note.path, connections: shown.connected[selected].size };
  }
  const activeSelection = shown && note && selected >= 0
    ? { title: note.title, path: note.path, connections: shown.connected[selected].size }
    : lastSelection.current;
  const localPath = center ?? (space ? note?.path : undefined) ?? activePath ?? null;
  const searchOpen = searchFocused && !!matchQuery;
  const sparse = !!shown && center === null && shown.nodes.length < 60 && shown.edges.length < Math.max(3, shown.nodes.length * .6);
  const activeMatch = searchOpen ? matches[Math.min(searchIndex, matches.length - 1)] : undefined;
  const preview = activeMatch ? map?.ids.get(activeMatch.path) ?? -1 : -1;

  useEffect(() => {
    if (!space || inert) return;
    function searchStars(event: KeyboardEvent) {
      const field = searchField.current;
      if (!field || field.disabled || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k'
        || (event.target instanceof Element && event.target.closest('[role="dialog"],[role="menu"]'))) return;
      event.preventDefault();
      event.stopPropagation();
      field.focus();
      field.select();
    }
    window.addEventListener('keydown', searchStars, true);
    return () => window.removeEventListener('keydown', searchStars, true);
  }, [space, inert]);

  function focusPath(path: string) {
    setSelectedPath(path);
    setLocate({ path });
    setQuery('');
    if (space) starCanvas.current?.focus();
  }

  function selectScope(path: string | null) {
    setSelectedPath(path);
    setLocate(null);
    setQuery('');
    if (space && center === path) starCanvas.current?.fit();
    onCenter(path);
  }

  function toggleSpace() {
    localStorage.setItem(viewPreference, space ? 'classic' : 'stars');
    setLocate(selectedPath ? { path: selectedPath } : null);
    setSpace(!space);
  }

  function selectNode(index: number) {
    setSelectedPath(shown?.nodes[index]?.path ?? null);
    setLocate(null);
  }

  const searchLabel = space ? t('relations.searchNotesOrTags') : t('relations.findNotesInGraph');
  return <section className={'relations-workspace' + (space ? ' relation-space' : '')}
    aria-label={t('relations.title')} data-view={space ? 'stars' : 'classic'} inert={inert}>
    <header className="workspace-toolbar relations-header" data-tauri-drag-region="deep">
      <div className="relations-heading">
        {space ? <Sparkles aria-hidden="true" /> : <GraphIcon aria-hidden="true" />}
        <h1>{t('relations.title')}</h1>
      </div>
      <div className="relations-actions">
        <div className="relations-scope sliding-indicator-track" role="group" aria-label={t('relations.graphScope')} ref={scopeRef}
          data-indicator-ready={scopeIndicator.ready || undefined}>
          <span className="sliding-indicator relations-scope-pill" aria-hidden="true"
            data-ready={scopeIndicator.ready || undefined} data-animated={scopeIndicator.animated || undefined}
            style={scopeIndicator.style} />
          <button type="button" aria-pressed={center === null} onClick={() => selectScope(null)}>{t('relations.entireLibrary')}</button>
          <button type="button" aria-pressed={center !== null} disabled={!localPath} onClick={() => selectScope(localPath)}>{t('relations.local')}</button>
        </div>
        <button type="button" className="relation-mode" onClick={toggleSpace}
          aria-label={space ? t('relations.turnOffStarMap') : t('relations.turnOnStarMap')}>
          <Sparkles aria-hidden="true" />{space ? t('relations.hideStarMap') : t('relations.showStarMap')}
        </button>
        <IconButton label={t('relations.closeGraph')} onClick={onExit}><CloseIcon /></IconButton>
      </div>
    </header>
    <div className="relation-stage" data-layout-engine={map ? 'stars' : classic?.engine}>
      {starView && <StarCanvas ref={starCanvas} plot={starView.plot} map={starView.map} depth={depth} locate={locate} preview={preview} fresh={fresh} tagged={tagged}
        noteTags={noteTags} arrows={arrows} onSelect={selectNode} onOpen={index => onOpen(starView.plot.nodes[index].path)} />}
      {classic && <RelationCanvas plot={classic.plot} positions={classic.positions} selected={selected} locate={locate}
        arrows={arrows} onSelect={selectNode} onOpen={index => onOpen(classic.plot.nodes[index].path)} />}
      <div className="relation-tools">
        <div className="relation-search" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSearchFocused(false);
        }}>
          <label className="relation-search-field">
            <SearchIcon size={16} />
            <input ref={searchField} aria-label={searchLabel} type="text" value={query} placeholder={searchLabel}
              disabled={!shown?.nodes.length} role="combobox" aria-autocomplete="list" aria-expanded={searchOpen}
              aria-controls={searchOpen ? 'relation-results' : undefined}
              aria-activedescendant={searchOpen && matches.length ? 'relation-result-' + Math.min(searchIndex, matches.length - 1) : undefined}
              onFocus={() => setSearchFocused(true)} onChange={event => { setQuery(event.target.value); setSearchIndex(0); setSearchFocused(true); }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape' && searchOpen) { setQuery(''); event.stopPropagation(); return; }
                if (!searchOpen || !matches.length) return;
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  const step = event.key === 'ArrowDown' ? 1 : -1;
                  setSearchIndex(index => (Math.min(index, matches.length - 1) + step + matches.length) % matches.length);
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  focusPath(matches[Math.min(searchIndex, matches.length - 1)].path);
                }
              }} />
            {query && <IconButton label={t('relations.clearFind')} onMouseDown={event => event.preventDefault()} onClick={() => setQuery('')}><CloseIcon /></IconButton>}
            {space && !query && <kbd aria-hidden="true">{modifier} K</kbd>}
          </label>
          {searchOpen && <div id="relation-results" className="relation-results" role="listbox" aria-label={t('relations.matchingNotes')}>
            {matches.map((entry, index) => <div id={'relation-result-' + index} key={entry.path} role="option"
              aria-selected={index === Math.min(searchIndex, matches.length - 1)}
              onMouseMove={space ? () => setSearchIndex(index) : undefined}
              onMouseDown={event => event.preventDefault()} onClick={() => focusPath(entry.path)}>
              <NoteIcon size={15} /><span><strong>{entry.title}</strong><small>{entry.path}</small></span>
            </div>)}
            {!matches.length && <p>{t('relations.noMatchingNotes')}</p>}
          </div>}
        </div>
        <div className="relation-tools-actions">
          {space && tagNames.length > 0 && <Menu.Root>
            <Menu.Trigger asChild>
              <button type="button" className="relation-tags" aria-label={tagged ? t('relations.tag', { value: tag }) : t('common.tags')}>
                <TagIcon aria-hidden="true" /><span>{tagged ? '#' + tag : t('common.tags')}</span>
              </button>
            </Menu.Trigger>
            <MenuContent className="star-menu star-tag-menu">
              {tagged && <><MenuItem onSelect={() => setTag(null)}>{t('relations.clearTag')}</MenuItem><Menu.Separator className="menu-separator" /></>}
              {tagNames.map(value => <MenuItem key={value} selected={value === tag}
                onSelect={() => setTag(value === tag ? null : value)}>{value}</MenuItem>)}
            </MenuContent>
          </Menu.Root>}
          <Menu.Root>
            <Menu.Trigger asChild><IconButton className="relation-options" label={t('relations.graphDisplayOptions')}><SlidersHorizontal /></IconButton></Menu.Trigger>
            <MenuContent className={space ? 'star-menu' : undefined}>
              {center === null ? <MenuItem selected={isolated} onSelect={() => setIsolated(value => !value)}>{t('relations.showNotesWithoutLinks')}</MenuItem> : <>
                {[1, 2, 3].map(value => <MenuItem key={value} selected={depth === value} onSelect={() => setDepth(value)}>{t('relations.depth', { count: value })}</MenuItem>)}
                <Menu.Separator className="menu-separator" />
              </>}
              <MenuItem selected={arrows} onSelect={() => setArrows(value => !value)}>{t('relations.showLinkDirection')}</MenuItem>
            </MenuContent>
          </Menu.Root>
        </div>
      </div>
      {!ready && <div className="relation-feedback" role="status">
        {error ? <>{error}<button className="button" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</button></>
          : !data || plot?.nodes.length ? t('relations.loadingNoteGraph')
          : !data.nodes.length ? t('relations.thereNoNotesInLibraryYet')
          : center !== null ? t('relations.selectedNoteCouldNotBeFound') : t('relations.thereNoLinksBetweenNotesYet')}
      </div>}
      {selectionPresence.mounted && activeSelection && <div className="relation-selection" aria-live="polite"
        data-state={selectionPresence.state} inert={selectionPresence.state === 'closed'}>
        <span className="relation-note-icon"><NoteIcon size={17} /></span>
        <div className="relation-note-text">
          <strong title={activeSelection.title}>{activeSelection.title}</strong>
          <small title={activeSelection.path}>{folderName(activeSelection.path) || fileName(activeSelection.path)} · {t('relations.connectedCount', { count: activeSelection.connections })}</small>
        </div>
        {center !== activeSelection.path && <IconButton label={t('relations.showNoteLocalGraph')} onClick={() => selectScope(activeSelection.path)}><LocateFixed /></IconButton>}
        <IconButton label={t('relations.openNote')} onClick={() => onOpen(activeSelection.path)}><ArrowUpRight /></IconButton>
      </div>}
      {shown && !note && <div className="relation-count">
        <span>{t('note.count', { count: shown.nodes.length })} <span>·</span> {t('relations.linkCount', { count: shown.edges.length })}</span>
        {sparse && <p>{formatMessage(shown.edges.length ? 'relations.keepLinking' : 'relations.startLinking', {
          example: <code key="example">{t('relations.wikiExample')}</code>,
        })}</p>}
      </div>}
      {ready && error && <div className="relation-notice" role="status">
        <span>{t('relations.updateFailed', { detail: error })}</span>
        <button type="button" onClick={() => setRetry(value => value + 1)}>{t('common.retry')}</button>
      </div>}
    </div>
  </section>;
}
