import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownAZ, ArrowDownWideNarrow, BookOpen, ChevronDown, ChevronRight, Clock3, FilePlus2, FileText,
  Folder, FolderOpen, FolderPlus, FolderTree, Hash, Layers, MoreHorizontal, Network, PencilLine, Plus, Search, Settings2, Star, Trash2,
} from 'lucide-react';
import { mac, modifier, native } from './desktop';
import { exampleSession } from './examples';
import { NoteActions, type NoteActionOptions } from './note-actions';
import { ContextMenu, ContextMenuContent, IconButton, Menu, MenuContent, MenuItem, openContextFromKeyboard } from './ui';
import { fileName, folderName, noteName, type Catalog, type Note, type Preferences, type Scope, type Vault } from './types';

const mainScopes = [
  { kind: 'all', name: '全部笔记', icon: Layers },
  { kind: 'recent', name: '最近打开', icon: Clock3 },
  { kind: 'favorites', name: '已收藏', icon: Star },
] as const;

export function scopeName(scope: Scope) {
  if (scope.kind === 'folder') return fileName(scope.value);
  if (scope.kind === 'tag') return '#' + scope.value;
  return mainScopes.find(item => item.kind === scope.kind)?.name ?? '全部笔记';
}

const revealLabel = mac ? '在访达中显示' : '在文件管理器中显示';
const macTitlebar = native && mac;
const compareTitles = new Intl.Collator('zh-CN').compare;
export type FolderAction = 'open' | 'note' | 'folder' | 'rename' | 'reveal' | 'trash';

function FolderActions({ options, onSelect, context = false }: {
  options: NoteActionOptions; onSelect: (action: FolderAction) => void; context?: boolean;
}) {
  const openList = <MenuItem context={context} icon={<FolderOpen />} onSelect={() => onSelect('open')}>在列表中查看</MenuItem>;
  if (!options.files) return openList;
  const Separator = context ? ContextMenu.Separator : Menu.Separator;
  const locked = options.busy || !options.writable;
  return <>
    {openList}
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<FilePlus2 />} disabled={locked} onSelect={() => onSelect('note')}>新建笔记…</MenuItem>
    <MenuItem context={context} icon={<FolderPlus />} disabled={locked} onSelect={() => onSelect('folder')}>新建子文件夹…</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<PencilLine />} disabled={locked} onSelect={() => onSelect('rename')}>重命名…</MenuItem>
    <MenuItem context={context} icon={<FolderOpen />} onSelect={() => onSelect('reveal')}>{revealLabel}</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<Trash2 />} danger disabled={locked} onSelect={() => onSelect('trash')}>移到废纸篓…</MenuItem>
  </>;
}

function duplicateLocations(notes: Note[]) {
  const titles = new Map<string, Note[]>();
  for (const note of notes) {
    const title = note.title || noteName(note.path);
    const matches = titles.get(title) ?? [];
    matches.push(note);
    titles.set(title, matches);
  }
  const locations = new Map<string, string>();
  for (const matches of titles.values()) {
    if (matches.length < 2) continue;
    const folders = new Set(matches.map(note => folderName(note.path)));
    for (const note of matches) {
      const location = folders.size === matches.length ? folderName(note.path) || '根目录'
        : folders.size === 1 ? fileName(note.path) : note.path;
      locations.set(note.path, location);
    }
  }
  return locations;
}

export const Sidebar = memo(function Sidebar({ vault, catalog, preferences, scope, activePath, onNote, actions, onScope, onSearch, onOpenVault, onRevealVault, onFolder, onFolderAction, onSettings, onDrafts, onExample, open, drawerState, navigationVisible, swapMotion, onToggle, graphOpen, onGraph }: {
  vault: Vault | null; catalog: Catalog; preferences: Preferences; scope: Scope; onScope: (scope: Scope) => void;
  activePath?: string; onNote: (path: string) => void; actions: NoteActionOptions;
  onSearch: () => void; onOpenVault: () => void; onFolder: () => void; onSettings: () => void;
  onFolderAction: (action: FolderAction, path: string) => void; onRevealVault: () => void;
  onDrafts: () => void; onExample: () => void; open: boolean; drawerState?: 'open' | 'closed'; navigationVisible: boolean; swapMotion?: boolean; onToggle: () => void;
  graphOpen: boolean; onGraph: () => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showFolders, setShowFolders] = useState(true);
  const [showTags, setShowTags] = useState(true);
  const [libraryMenu, setLibraryMenu] = useState(false);
  const directorySearch = useRef<HTMLButtonElement>(null);
  const directoryScroll = useRef<HTMLDivElement>(null);
  const directoryOffset = useRef(0);
  const selectedFolder = scope.kind === 'folder' ? scope.value : '';
  const vaultName = vault?.name ?? '笔记库';
  useLayoutEffect(() => {
    if (open) directorySearch.current?.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (navigationVisible && directoryScroll.current) directoryScroll.current.scrollTop = directoryOffset.current;
  }, [navigationVisible]);
  useEffect(() => { if (!navigationVisible) setLibraryMenu(false); }, [navigationVisible]);
  useEffect(() => { setExpanded(new Set()); }, [vault?.sessionId]);
  useEffect(() => {
    const ancestor = folderName(selectedFolder);
    if (!ancestor) return;
    setExpanded(previous => {
      const next = new Set(previous);
      for (let path = ancestor; path; path = folderName(path)) next.add(path);
      return next;
    });
  }, [vault?.sessionId, selectedFolder]);
  const tags = useMemo(() => {
    const result = new Map<string, number>();
    for (const note of catalog.notes) for (const tag of note.tags) result.set(tag, (result.get(tag) ?? 0) + 1);
    return [...result].sort(([a], [b]) => compareTitles(a, b));
  }, [catalog.notes]);
  const branches = useMemo(() => {
    const folders = new Map<string, string[]>();
    for (const path of catalog.folders) {
      const parent = folderName(path);
      const siblings = folders.get(parent) ?? [];
      siblings.push(path);
      folders.set(parent, siblings);
    }
    for (const children of folders.values()) children.sort(compareTitles);
    return folders;
  }, [catalog.folders]);
  const folderNotes = useMemo(() => {
    const notes = new Map<string, Note[]>();
    for (const note of catalog.notes) {
      const folder = folderName(note.path);
      const siblings = notes.get(folder) ?? [];
      siblings.push(note);
      notes.set(folder, siblings);
    }
    for (const siblings of notes.values()) siblings.sort((a, b) => compareTitles(a.title || a.path, b.title || b.path));
    return notes;
  }, [catalog.notes]);
  const favorites = useMemo(() => new Set(preferences.favorites), [preferences.favorites]);
  const isExample = vault?.sessionId === exampleSession;
  const rootNotes = folderNotes.get('') ?? [];

  function toggleFolder(path: string) {
    setExpanded(before => {
      const next = new Set(before);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function noteRows(notes: Note[]) {
    const locations = duplicateLocations(notes);
    return notes.slice(0, 80).map(note => <NoteRow key={note.path} note={note} selected={note.path === activePath}
      favorite={favorites.has(note.path)} onSelect={onNote} actions={actions} location={locations.get(note.path)} />);
  }

  function rows(parent: string, depth = 0) {
    const indent = Math.min(depth, 5) * 11;
    return (branches.get(parent) ?? []).map(path => {
      const selected = !graphOpen && scope.kind === 'folder' && scope.value === path;
      const notes = folderNotes.get(path) ?? [];
      const empty = !catalog.indexing && !branches.has(path) && !notes.length;
      const visible = expanded.has(path);
      const currentParent = visible && activePath?.startsWith(path + '/');
      const FolderIcon = visible ? FolderOpen : Folder;
      const label = '「' + fileName(path) + '」的文件夹操作';
      const selectAction = (action: FolderAction) => onFolderAction(action, path);
      return <div key={path}>
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>
            <div className={'folder-row' + (selected ? ' selected' : '')}
              data-current-parent={currentParent || undefined}>
              <button type="button" className="folder-link" aria-expanded={visible} aria-current={selected ? 'page' : undefined}
                style={{ paddingInlineStart: indent }}
                onKeyDown={openContextFromKeyboard} onClick={event => {
                  if (!mac || !event.ctrlKey) toggleFolder(path);
                }} title={path}>
                <span className="folder-disclosure" aria-hidden="true"><ChevronRight className="chevron-indicator" /></span>
                <FolderIcon aria-hidden="true" /><span className="folder-name">{fileName(path)}</span>
              </button>
              {actions.files && <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton className="folder-more" label={label} onKeyDown={openContextFromKeyboard}><MoreHorizontal /></IconButton>
                </Menu.Trigger>
                <MenuContent><FolderActions options={actions} onSelect={selectAction} /></MenuContent>
              </Menu.Root>}
            </div>
          </ContextMenu.Trigger>
          <ContextMenuContent label={label}><FolderActions options={actions} onSelect={selectAction} context /></ContextMenuContent>
        </ContextMenu.Root>
        {visible && <>
          {rows(path, depth + 1)}
          {(notes.length > 0 || empty) && <div className="tree-notes" style={{ marginInlineStart: 19 + indent }}>
            {noteRows(notes)}
            {empty && <p className="tree-empty">暂无笔记</p>}
            {notes.length > 80 && <button type="button" className="text-button tree-more"
              onClick={() => onScope({ kind: 'folder', value: path })}>查看全部 {notes.length} 篇</button>}
          </div>}
        </>}
      </div>;
    });
  }

  return <>
    {macTitlebar && <div className="window-titlebar" data-tauri-drag-region aria-hidden="true" />}
    <nav className="app-rail" aria-label="常用导航">
      <div className="rail-actions">
        <div className="rail-group">
          <IconButton label="文件夹和标签" aria-controls={navigationVisible ? 'library-navigation' : undefined}
            aria-expanded={navigationVisible} onClick={onToggle}><FolderTree aria-hidden="true" /></IconButton>
        </div>
        <div className="rail-group">
          {mainScopes.map(({ kind, name, icon: Icon }) => <IconButton key={kind} label={name}
            aria-current={!navigationVisible && !graphOpen && scope.kind === kind ? 'page' : undefined} onClick={() => onScope({ kind })}>
            <Icon />
          </IconButton>)}
          <IconButton label="关系图谱" aria-current={graphOpen ? 'page' : undefined} disabled={!vault} onClick={onGraph}><Network /></IconButton>
          {!navigationVisible && <IconButton label="搜索笔记" shortcut={modifier + ' K'} aria-haspopup="dialog" disabled={!vault} onClick={onSearch}><Search /></IconButton>}
        </div>
      </div>
      <div className="rail-footer"><IconButton label="设置" onClick={onSettings}><Settings2 /></IconButton></div>
    </nav>
    {navigationVisible && <aside id="library-navigation" className={'sidebar' + (open ? ' sidebar-open' : '')}
      data-state={open ? (drawerState ?? 'open') : undefined}
      data-swap={!open && swapMotion ? 'left' : undefined}
      inert={open && drawerState === 'closed'}
      aria-label="笔记库导航">
      <header className="sidebar-header" data-tauri-drag-region="deep">
        <button ref={directorySearch} className="sidebar-search" type="button" aria-haspopup="dialog" disabled={!vault} onClick={onSearch}>
          <Search aria-hidden="true" /><span>搜索笔记</span><kbd aria-hidden="true">{modifier} K</kbd>
        </button>
        <div className="group-header">
          <button type="button" aria-expanded={showFolders} onClick={() => setShowFolders(!showFolders)}>
            <ChevronRight size={12} className="chevron-indicator" /><span>文件夹</span>
          </button>
          <IconButton label="新建文件夹" onClick={onFolder} disabled={!vault?.writable}><Plus size={14} /></IconButton>
        </div>
      </header>
      <div className="sidebar-scroll" ref={directoryScroll} onScroll={event => { directoryOffset.current = event.currentTarget.scrollTop; }}>
        {showFolders && <div className="folder-tree">{rows('')}
          {noteRows(rootNotes)}
          {rootNotes.length > 80 && <button type="button" className="text-button tree-more"
            onClick={() => onScope({ kind: 'all' })}>查看全部笔记</button>}
          {!catalog.folders.length && !catalog.indexing && vault?.writable &&
            <button className="folder-link create-folder-link" onClick={onFolder}><FolderPlus size={16} />新建文件夹</button>}
        </div>}
        {tags.length > 0 && <section className="tag-group">
          <div className="group-header"><button type="button" aria-expanded={showTags} onClick={() => setShowTags(!showTags)}>
            <ChevronRight size={12} className="chevron-indicator" /><span>标签</span>
          </button></div>
          {showTags && <div className="tag-nav">{tags.map(([tag, count]) => <button type="button" key={tag} className="tag-row"
            aria-current={!graphOpen && scope.kind === 'tag' && scope.value === tag ? 'page' : undefined}
            onClick={() => onScope({ kind: 'tag', value: tag })}>
            <Hash /><span>{tag}</span><small>{count}</small>
          </button>)}</div>}
        </section>}
      </div>
      <div className="sidebar-footer">
        {isExample && <button className="open-vault" type="button" onClick={onOpenVault}><FolderOpen size={16} />打开文件夹</button>}
        <Menu.Root open={libraryMenu} onOpenChange={setLibraryMenu}>
          <Menu.Trigger asChild><button type="button" className="workspace-trigger" aria-label={vaultName}
            onKeyDown={openContextFromKeyboard} onContextMenu={event => {
              event.preventDefault();
              setLibraryMenu(true);
            }}>
            <span>{vaultName}</span><ChevronDown />
          </button></Menu.Trigger>
          <MenuContent align="start" side="top">
            <MenuItem icon={<FolderOpen />} disabled={actions.busy} onSelect={onOpenVault}>打开笔记库…</MenuItem>
            {actions.files && <>
              <MenuItem icon={<Folder />} onSelect={onRevealVault}>{revealLabel}</MenuItem>
              <Menu.Separator className="menu-separator" />
              <MenuItem icon={<FileText />} onSelect={onDrafts}>恢复草稿</MenuItem>
              <MenuItem icon={<BookOpen />} disabled={actions.busy} onSelect={onExample}>查看示例笔记库</MenuItem>
            </>}
          </MenuContent>
        </Menu.Root>
      </div>
    </aside>}
  </>;
});

function NoteRow({ note, selected, favorite, actions, onSelect, location }: {
  note: Note; selected: boolean; favorite: boolean; actions: NoteActionOptions;
  onSelect: (path: string) => void; location?: string;
}) {
  const title = note.title || noteName(note.path);
  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild>
      <div className="note-row-shell">
        <button type="button" className={'note-row' + (selected ? ' active' : '')} aria-current={selected ? 'true' : undefined}
          title={title === noteName(note.path) ? note.path : title + '\n' + note.path}
          onClick={event => { if (!mac || !event.ctrlKey) onSelect(note.path); }}
          onKeyDown={openContextFromKeyboard}>
          <FileText size={15} className="note-row-icon" />
          <span className="note-label">
            <span className="note-title">{title}</span>
            {location && <span className="note-location">{location}</span>}
          </span>
          {favorite && <Star size={12} className="note-star" aria-label="已收藏" />}
        </button>
        <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton className="note-row-more" label={'「' + title + '」的操作'}><MoreHorizontal size={16} /></IconButton>
          </Menu.Trigger>
          <MenuContent><NoteActions note={note} favorite={favorite} options={actions} /></MenuContent>
        </Menu.Root>
      </div>
    </ContextMenu.Trigger>
    <ContextMenuContent label={'「' + title + '」的操作'}>
      <NoteActions note={note} favorite={favorite} options={actions} context />
    </ContextMenuContent>
  </ContextMenu.Root>;
}

export const NoteList = memo(function NoteList({ notes, scope, activePath, favorites, indexing, skipped, visible, inert, swapMotion, onNew, onSelect, actions }: {
  notes: Note[]; scope: Scope; activePath?: string; favorites: string[]; indexing: boolean; skipped: number; visible: boolean; inert: boolean; swapMotion?: boolean;
  onNew: () => void; onSelect: (path: string) => void;
  actions: NoteActionOptions;
}) {
  const [sort, setSort] = useState<'date' | 'name'>('date');
  const [limit, setLimit] = useState(80);
  const sentinel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scrollOffset = useRef(0);
  const title = scopeName(scope);
  const sorted = useMemo(() => {
    if (!visible) return [];
    if (sort === 'name') return [...notes].sort((a, b) => compareTitles(a.title || a.path, b.title || b.path));
    if (scope.kind === 'recent') return notes;
    return [...notes].sort((a, b) => b.modified - a.modified);
  }, [notes, sort, scope.kind, visible]);
  const locations = useMemo(() => visible ? duplicateLocations(notes) : null, [notes, visible]);
  const pinned = useMemo(() => new Set(favorites), [favorites]);
  useLayoutEffect(() => {
    scrollOffset.current = 0;
    if (list.current) list.current.scrollTop = 0;
  }, [title, sort]);
  useEffect(() => { setLimit(80); }, [title, sort]);
  useLayoutEffect(() => {
    if (visible && list.current) list.current.scrollTop = scrollOffset.current;
  }, [visible]);
  useEffect(() => {
    if (sorted.length <= limit || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setLimit(value => value + 80);
    }, { root: list.current, rootMargin: '160px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [limit, sorted.length]);
  if (!visible) return null;
  const rows = sorted.slice(0, limit);
  return <section className="note-list" aria-label={title} inert={inert} data-swap={swapMotion ? 'right' : undefined}>
    <header className="list-header" data-tauri-drag-region="deep">
      <div className="list-title">
        <h2 title={title}>{title}</h2>
        <div className="list-count">{indexing ? '正在读取笔记…' : notes.length + ' 篇笔记'}
          {skipped > 0 && <span title={skipped + ' 个项目未能读取'}> · {skipped} 个未读</span>}
        </div>
      </div>
      <div className="list-actions">
        <Menu.Root>
          <Menu.Trigger asChild><IconButton label="排序"><ArrowDownWideNarrow size={17} /></IconButton></Menu.Trigger>
          <MenuContent>
            <MenuItem icon={<Clock3 size={16} />} selected={sort === 'date'} onSelect={() => setSort('date')}>按最近修改</MenuItem>
            <MenuItem icon={<ArrowDownAZ size={16} />} selected={sort === 'name'} onSelect={() => setSort('name')}>按笔记名称</MenuItem>
          </MenuContent>
        </Menu.Root>
        <IconButton label="新建笔记" shortcut={modifier + ' N'} className="new-note" onClick={onNew}><Plus /></IconButton>
      </div>
    </header>
    <div className="note-rows" ref={list} onScroll={event => { scrollOffset.current = event.currentTarget.scrollTop; }}>
      {rows.map(note => <NoteRow key={note.path} note={note} selected={note.path === activePath}
        favorite={pinned.has(note.path)} actions={actions} onSelect={onSelect} location={locations?.get(note.path)} />)}
      {!notes.length && !indexing && <div className="list-empty">
        <FileText size={24} /><p>{scope.kind === 'favorites' ? '还没有收藏的笔记' : scope.kind === 'recent' ? '还没有打开过笔记' : '这里还没有笔记'}</p>
        {(scope.kind === 'all' || scope.kind === 'folder') && <button type="button" className="text-button" onClick={onNew}>新建笔记</button>}
      </div>}
      {sorted.length > limit && <div ref={sentinel} />}
    </div>
  </section>;
});
