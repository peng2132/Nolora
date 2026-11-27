import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, FileText, LocateFixed, Network, Search, SlidersHorizontal, Sparkles, Tags, X } from 'lucide-react';
import { desktop, modifier } from './desktop';
import { usePresence, useSlidingIndicator } from './motion';
import { RelationCanvas } from './relation-canvas';
import { initialPositions, neighborLists, relationDefaults, relationPlot, sameRelations, type RelationPlot } from './relation-model';
import LayoutWorker from './relation-layout.worker?worker&inline';
import { StarCanvas, type LinkBurst, type StarCanvasHandle } from './star-canvas';
import { addedLinks, starMap } from './star-map';
import { fileName, folderName, problem, type Note, type Relations } from './types';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';
import './relations.css';

const viewPreference = 'nolora.relations.view';
const searchKey = (text: string) => text.trim().normalize('NFC').toLowerCase();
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
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchIndex, setSearchIndex] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const starCanvas = useRef<StarCanvasHandle>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  const scopeIndicator = useSlidingIndicator(scopeRef, 'button[aria-pressed="true"]', [center !== null]);

  useEffect(() => {
    if (indexing) return;
    let valid = true;
    setError('');
    void desktop.relations(session).then(next => {
      if (!valid) return;
      const previous = history.current?.session === session ? history.current.data : null;
      if (!sameRelations(previous, next)) {
        const links = addedLinks(previous, next).slice(0, 6);
        if (links.length) setFresh({ at: performance.now(), links });
        history.current = { session, data: next };
      }
      setData(current => sameRelations(current, next) ? current : next);
    }).catch(reason => { if (valid) setError(problem(reason).message); });
    return () => { valid = false; };
  }, [session, catalog, indexing, retry, history]);

  const neighbors = useMemo(() => data && neighborLists(data), [data]);
  const plot = useMemo(() => data && neighbors && relationPlot(data, neighbors, center, depth, isolated),
    [data, neighbors, center, depth, isolated]);

  useEffect(() => {
    if (space || !plot?.nodes.length) return;
    let worker: Worker | undefined;
    let active = true;
    function fallback() {
      if (active && plot) setLayout({ plot, positions: initialPositions(plot.nodes.length), engine: 'fallback' });
    }
    try {
      worker = new LayoutWorker();
      worker.onmessage = (event: MessageEvent<Float32Array>) => {
        if (active) setLayout({ plot, positions: event.data, engine: 'worker' });
        worker?.terminate();
      };
      worker.onerror = () => { worker?.terminate(); fallback(); };
      worker.postMessage(plot.layout);
    } catch {
      worker?.terminate();
      fallback();
    }
    return () => { active = false; worker?.terminate(); };
  }, [plot, space]);

  const matchQuery = searchKey(query);
  const map = useMemo(() => space && plot?.nodes.length ? starMap(plot) : null, [plot, space]);
  const noteTags = useMemo(() => new Map(catalog.map(note => [note.path, note.tags])), [catalog]);
  const tags = useMemo(() => {
    const result = new Map<string, Set<number>>();
    if (space && plot) for (const [index, note] of plot.nodes.entries()) {
      for (const value of noteTags.get(note.path) ?? []) {
        const members = result.get(value);
        if (members) members.add(index);
        else result.set(value, new Set([index]));
      }
    }
    return result;
  }, [space, plot, noteTags]);
  const tagNames = useMemo(() => [...tags.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN')), [tags]);
  const tagged = tag === null ? undefined : tags.get(tag);
  const matches = useMemo(() => {
    if (!plot || !matchQuery) return [];
    const matches = [];
    const onlyTag = space && matchQuery.startsWith('#');
    const tagQuery = onlyTag ? matchQuery.slice(1).trim() : matchQuery;
    for (const note of plot.nodes) {
      const titleMatches = !onlyTag && note.search.includes(matchQuery);
      const tagMatches = space && !!tagQuery && noteTags.get(note.path)?.some(value => searchKey(value).includes(tagQuery));
      if (!titleMatches && !tagMatches) continue;
      matches.push(note);
      if (matches.length === 8) break;
    }
    return matches;
  }, [plot, matchQuery, noteTags, space]);
  const classic = !space && layout && layout.plot === plot ? layout : null;
  const ready = !!(map || classic);
  const selected = plot?.nodes.findIndex(note => note.path === selectedPath) ?? -1;
  const note = selected >= 0 ? plot?.nodes[selected] : undefined;
  const selectionPresence = usePresence(!!(ready && plot && note), 140);
  const lastSelection = useRef<{ title: string; path: string; connections: number } | null>(null);
  if (ready && plot && note && selected >= 0) {
    lastSelection.current = { title: note.title, path: note.path, connections: plot.connected[selected].size };
  }
  const activeSelection = plot && note && selected >= 0
    ? { title: note.title, path: note.path, connections: plot.connected[selected].size }
    : lastSelection.current;
  const localPath = center ?? (space ? note?.path : undefined) ?? activePath ?? null;
  const searchOpen = searchFocused && !!matchQuery;
  const sparse = !!plot && center === null && plot.nodes.length < 60 && plot.edges.length < Math.max(3, plot.nodes.length * .6);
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
    setSelectedPath(plot?.nodes[index]?.path ?? null);
    setLocate(null);
  }

  const searchLabel = space ? '搜索笔记或标签' : '在图谱中查找笔记';
  return <section className={'relations-workspace' + (space ? ' relation-space' : '')}
    aria-label="关系图谱" data-view={space ? 'stars' : 'classic'} inert={inert}>
    <header className="workspace-toolbar relations-header" data-tauri-drag-region="deep">
      <div className="relations-heading">
        {space ? <Sparkles aria-hidden="true" /> : <Network aria-hidden="true" />}
        <h1>关系图谱</h1>
      </div>
      <div className="relations-actions">
        <div className="relations-scope sliding-indicator-track" role="group" aria-label="图谱范围" ref={scopeRef}
          data-indicator-ready={scopeIndicator.ready || undefined}>
          <span className="sliding-indicator relations-scope-pill" aria-hidden="true"
            data-ready={scopeIndicator.ready || undefined} data-animated={scopeIndicator.animated || undefined}
            style={scopeIndicator.style} />
          <button type="button" aria-pressed={center === null} onClick={() => selectScope(null)}>全库</button>
          <button type="button" aria-pressed={center !== null} disabled={!localPath} onClick={() => selectScope(localPath)}>局部</button>
        </div>
        <button type="button" className="relation-mode" onClick={toggleSpace}
          aria-label={space ? '关闭星空效果' : '开启星空效果'}>
          <Sparkles aria-hidden="true" />{space ? '关闭星空' : '开启星空'}
        </button>
        <IconButton label="关闭图谱" onClick={onExit}><X /></IconButton>
      </div>
    </header>
    <div className="relation-stage" data-layout-engine={map ? 'stars' : classic?.engine}>
      {plot && map && <StarCanvas ref={starCanvas} plot={plot} map={map} depth={depth} locate={locate} preview={preview} fresh={fresh} tagged={tagged}
        noteTags={noteTags} arrows={arrows} onSelect={selectNode} onOpen={index => onOpen(plot.nodes[index].path)} />}
      {classic && <RelationCanvas plot={classic.plot} positions={classic.positions} selected={selected} locate={locate}
        arrows={arrows} onSelect={selectNode} onOpen={index => onOpen(classic.plot.nodes[index].path)} />}
      <div className="relation-tools">
        <div className="relation-search" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSearchFocused(false);
        }}>
          <label className="relation-search-field">
            <Search size={16} />
            <input ref={searchField} aria-label={searchLabel} type="text" value={query} placeholder={searchLabel}
              disabled={!plot?.nodes.length} role="combobox" aria-autocomplete="list" aria-expanded={searchOpen}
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
            {query && <IconButton label="清除查找" onMouseDown={event => event.preventDefault()} onClick={() => setQuery('')}><X /></IconButton>}
            {space && !query && <kbd aria-hidden="true">{modifier} K</kbd>}
          </label>
          {searchOpen && <div id="relation-results" className="relation-results" role="listbox" aria-label="匹配的笔记">
            {matches.map((entry, index) => <div id={'relation-result-' + index} key={entry.path} role="option"
              aria-selected={index === Math.min(searchIndex, matches.length - 1)}
              onMouseMove={space ? () => setSearchIndex(index) : undefined}
              onMouseDown={event => event.preventDefault()} onClick={() => focusPath(entry.path)}>
              <FileText size={15} /><span><strong>{entry.title}</strong><small>{entry.path}</small></span>
            </div>)}
            {!matches.length && <p>没有匹配的笔记</p>}
          </div>}
        </div>
        <div className="relation-tools-actions">
          {space && tagNames.length > 0 && <Menu.Root>
            <Menu.Trigger asChild>
              <button type="button" className="relation-tags" aria-label={tagged ? '标签：' + tag : '标签'}>
                <Tags aria-hidden="true" /><span>{tagged ? '#' + tag : '标签'}</span>
              </button>
            </Menu.Trigger>
            <MenuContent className="star-menu star-tag-menu">
              {tagged && <><MenuItem onSelect={() => setTag(null)}>清除标签</MenuItem><Menu.Separator className="menu-separator" /></>}
              {tagNames.map(value => <MenuItem key={value} selected={value === tag}
                onSelect={() => setTag(value === tag ? null : value)}>{value}</MenuItem>)}
            </MenuContent>
          </Menu.Root>}
          <Menu.Root>
            <Menu.Trigger asChild><IconButton className="relation-options" label="图谱显示选项"><SlidersHorizontal /></IconButton></Menu.Trigger>
            <MenuContent className={space ? 'star-menu' : undefined}>
              {center === null ? <MenuItem selected={isolated} onSelect={() => setIsolated(value => !value)}>显示无链接笔记</MenuItem> : <>
                {[1, 2, 3].map(value => <MenuItem key={value} selected={depth === value} onSelect={() => setDepth(value)}>关联 {value} 层</MenuItem>)}
                <Menu.Separator className="menu-separator" />
              </>}
              <MenuItem selected={arrows} onSelect={() => setArrows(value => !value)}>显示链接方向</MenuItem>
            </MenuContent>
          </Menu.Root>
        </div>
      </div>
      {!ready && <div className="relation-feedback" role="status">
        {error ? <>{error}<button className="button" onClick={() => setRetry(value => value + 1)}>重试</button></>
          : !data || plot?.nodes.length ? '正在整理笔记关系…'
          : !data.nodes.length ? '笔记库还没有笔记'
          : center !== null ? '找不到选中的笔记' : '笔记之间还没有链接'}
      </div>}
      {selectionPresence.mounted && activeSelection && <div className="relation-selection"
        data-state={selectionPresence.state} inert={selectionPresence.state === 'closed'}>
        <span className="relation-note-icon"><FileText size={17} /></span>
        <div className="relation-note-text">
          <strong title={activeSelection.title}>{activeSelection.title}</strong>
          <small title={activeSelection.path}>{folderName(activeSelection.path) || fileName(activeSelection.path)} · {activeSelection.connections} 篇关联笔记</small>
        </div>
        {center !== activeSelection.path && <IconButton label="查看这篇笔记的局部图谱" onClick={() => selectScope(activeSelection.path)}><LocateFixed /></IconButton>}
        <IconButton label="打开笔记" onClick={() => onOpen(activeSelection.path)}><ArrowUpRight /></IconButton>
      </div>}
      {ready && plot && !note && <div className="relation-count">
        <span>{plot.nodes.length.toLocaleString('zh-CN')} 篇笔记 <span>·</span> {plot.edges.length.toLocaleString('zh-CN')} 条链接</span>
        {sparse && <p>{plot.edges.length ? '继续用 ' : '在笔记里写 '}<code>[[笔记名]]</code>
          {plot.edges.length ? ' 链接笔记，星座会慢慢长出来' : ' 链接另一篇笔记，星星之间就会连成星座'}</p>}
      </div>}
    </div>
  </section>;
}
