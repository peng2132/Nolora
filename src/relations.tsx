import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, FileText, LocateFixed, Network, Search, SlidersHorizontal, X } from 'lucide-react';
import { desktop } from './desktop';
import { RelationCanvas } from './relation-canvas';
import { initialPositions, neighborLists, relationDefaults, relationPlot, sameRelations, type RelationPlot } from './relation-model';
import LayoutWorker from './relation-layout.worker?worker&inline';
import { fileName, folderName, problem, type Note, type Relations } from './types';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';
import './relations.css';

export function RelationWorkspace({ session, catalog, indexing, center, activePath, inert, onCenter, onExit, onOpen }: {
  session: string; catalog: Note[]; indexing: boolean; center: string | null; activePath?: string; inert: boolean;
  onCenter: (path: string | null) => void; onExit: () => void; onOpen: (path: string) => void;
}) {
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

  useEffect(() => {
    if (indexing) return;
    let valid = true;
    setError('');
    void desktop.relations(session).then(next => {
      if (valid) setData(previous => sameRelations(previous, next) ? previous : next);
    }).catch(reason => { if (valid) setError(problem(reason).message); });
    return () => { valid = false; };
  }, [session, catalog, indexing, retry]);

  const neighbors = useMemo(() => data && neighborLists(data), [data]);
  const plot = useMemo(() => data && neighbors && relationPlot(data, neighbors, center, depth, isolated),
    [data, neighbors, center, depth, isolated]);

  useEffect(() => {
    if (!plot?.nodes.length) return;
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
  }, [plot]);

  const matchQuery = query.trim().normalize('NFC').toLowerCase();
  const matches = useMemo(() => {
    if (!plot || !matchQuery) return [];
    const matches = [];
    for (const note of plot.nodes) {
      if (!note.search.includes(matchQuery)) continue;
      matches.push(note);
      if (matches.length === 8) break;
    }
    return matches;
  }, [plot, matchQuery]);
  const ready = layout && layout.plot === plot ? layout : null;
  const selected = plot?.nodes.findIndex(note => note.path === selectedPath) ?? -1;
  const note = selected >= 0 ? plot?.nodes[selected] : undefined;
  const searchOpen = searchFocused && !!matchQuery;

  function focusPath(path: string) {
    setSelectedPath(path);
    setLocate({ path });
    setQuery('');
  }

  function selectScope(path: string | null) {
    setSelectedPath(path);
    setLocate(null);
    setQuery('');
    onCenter(path);
  }

  return <section className="relations-workspace" aria-label="关系图谱" inert={inert}>
    <header className="workspace-toolbar relations-header" data-tauri-drag-region="deep">
      <div className="relations-heading">
        <Network aria-hidden="true" />
        <h1>关系图谱</h1>
      </div>
      <div className="relations-actions">
        <div className="relations-scope" role="group" aria-label="图谱范围">
          <button type="button" aria-pressed={center === null} onClick={() => selectScope(null)}>全库</button>
          <button type="button" aria-pressed={center !== null} disabled={!center && !activePath}
            onClick={() => selectScope(center ?? activePath ?? null)}>局部</button>
        </div>
        <IconButton label="关闭图谱" onClick={onExit}><X /></IconButton>
      </div>
    </header>
    <div className="relation-stage" data-layout-engine={ready?.engine}>
      {ready && <RelationCanvas plot={ready.plot} positions={ready.positions} selected={selected} locate={locate}
        arrows={arrows} onSelect={index => { setSelectedPath(ready.plot.nodes[index]?.path ?? null); setLocate(null); }}
        onOpen={index => onOpen(ready.plot.nodes[index].path)} />}
      <div className="relation-tools">
        <div className="relation-search" onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setSearchFocused(false);
        }}>
          <label className="relation-search-field">
            <Search size={16} />
            <input aria-label="在图谱中查找笔记" type="text" value={query} placeholder="在图谱中查找笔记"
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
          </label>
          {searchOpen && <div id="relation-results" className="relation-results" role="listbox" aria-label="匹配的笔记">
            {matches.map((entry, index) => <div id={'relation-result-' + index} key={entry.path} role="option"
              aria-selected={index === Math.min(searchIndex, matches.length - 1)}
              onMouseDown={event => event.preventDefault()} onClick={() => focusPath(entry.path)}>
              <FileText size={15} /><span><strong>{entry.title}</strong><small>{entry.path}</small></span>
            </div>)}
            {!matches.length && <p>没有匹配的笔记</p>}
          </div>}
        </div>
        <Menu.Root>
          <Menu.Trigger asChild><IconButton className="relation-options" label="图谱显示选项"><SlidersHorizontal /></IconButton></Menu.Trigger>
          <MenuContent>
            {center === null ? <MenuItem selected={isolated} onSelect={() => setIsolated(value => !value)}>显示无链接笔记</MenuItem> : <>
              {[1, 2, 3].map(value => <MenuItem key={value} selected={depth === value} onSelect={() => setDepth(value)}>关联 {value} 层</MenuItem>)}
              <Menu.Separator className="menu-separator" />
            </>}
            <MenuItem selected={arrows} onSelect={() => setArrows(value => !value)}>显示链接方向</MenuItem>
          </MenuContent>
        </Menu.Root>
      </div>
      {!ready && <div className="relation-feedback" role="status">
        {error ? <>{error}<button className="button" onClick={() => setRetry(value => value + 1)}>重试</button></>
          : !data || plot?.nodes.length ? '正在整理笔记关系…'
          : !data.nodes.length ? '笔记库还没有笔记'
          : center !== null ? '找不到选中的笔记' : '笔记之间还没有链接'}
      </div>}
      {ready && note && <div className="relation-selection">
        <span className="relation-note-icon"><FileText size={17} /></span>
        <div className="relation-note-text">
          <strong title={note.title}>{note.title}</strong>
          <small title={note.path}>{folderName(note.path) || fileName(note.path)} · {ready.plot.connected[selected].size} 篇关联笔记</small>
        </div>
        {center !== note.path && <IconButton label="查看这篇笔记的局部图谱" onClick={() => selectScope(note.path)}><LocateFixed /></IconButton>}
        <IconButton label="打开笔记" onClick={() => onOpen(note.path)}><ArrowUpRight /></IconButton>
      </div>}
      {ready && !note && <span className="relation-count">{ready.plot.nodes.length.toLocaleString('zh-CN')} 篇笔记 <span>·</span> {ready.plot.edges.length.toLocaleString('zh-CN')} 条链接</span>}
    </div>
  </section>;
}
