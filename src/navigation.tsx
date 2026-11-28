import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDownAZ, ArrowDownWideNarrow, ChevronDown, ChevronRight } from 'lucide-react';
import { shapeOf, useSortedNotes } from './catalog';
import { mac, modifier } from './desktop';
import { exampleSession } from './examples';
import {
  AllNotesIcon, CloseIcon, CollapseAllIcon, ExpandAllIcon, FavoriteIcon, FolderIcon, FolderOpenIcon,
  GraphIcon, MoreIcon, NewFolderIcon, NewNoteIcon, NoteIcon, ReadModeIcon, RecentNotesIcon, RenameIcon,
  RestoreIcon, RevealIcon, SearchIcon, SettingsIcon, SidebarIcon, TagIcon, TrashIcon,
} from './icons';
import { draggedNote, NoteActions, noteDropTarget, startNoteDrag, useBusy, type NoteActionOptions } from './note-actions';
import { isStrings, useStored } from './persisted';
import { ContextMenu, ContextMenuContent, IconButton, Menu, MenuContent, MenuItem, openContextFromKeyboard } from './ui';
import { fileName, folderName, noteName, type Note, type Scope, type Vault } from './types';

const mainScopes = [
  { kind: 'all', name: '全部笔记', icon: AllNotesIcon },
  { kind: 'recent', name: '最近打开', icon: RecentNotesIcon },
  { kind: 'favorites', name: '已收藏', icon: FavoriteIcon },
] as const;

export function scopeName(scope: Scope) {
  if (scope.kind === 'folder') return fileName(scope.value);
  if (scope.kind === 'tag') return '#' + scope.value;
  return mainScopes.find(item => item.kind === scope.kind)?.name ?? '全部笔记';
}

const revealLabel = mac ? '在访达中显示' : '在文件管理器中显示';
const compareTitles = new Intl.Collator('zh-CN').compare;
const compareNotes = (a: Note, b: Note) => compareTitles(a.title || a.path, b.title || b.path);
const noFolders: string[] = [];
const noNotes: Note[] = [];
const isSort = (value: unknown): value is 'date' | 'name' => value === 'date' || value === 'name';
const timeOfDay = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const dayOfYear = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });

/** When a note was last changed, as short as the distance allows: a time today, a day this year, a date before. */
function modifiedLabel(modified: number, now: Date) {
  if (!modified) return '';
  const date = new Date(modified);
  if (date.getFullYear() !== now.getFullYear()) return fullDate.format(date);
  return date.getMonth() === now.getMonth() && date.getDate() === now.getDate() ? timeOfDay.format(date) : dayOfYear.format(date);
}

/** Up and down arrows walk a list of rows, Home and End jump to its ends. */
function walkRows(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches(selector)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = rows.indexOf(event.target);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : at + (event.key === 'ArrowDown' ? 1 : -1);
  if (at < 0 || !rows[next]) return;
  event.preventDefault();
  rows[next].focus();
  rows[next].scrollIntoView({ block: 'nearest' });
}

export type FolderAction = 'open' | 'note' | 'folder' | 'rename' | 'reveal' | 'trash';
/** How a note row was clicked: with ⌘ (Ctrl), with Shift, or with the middle button. */
export type RowClick = { modifier?: boolean; shift?: boolean; middle?: boolean };
export type BulkAction = 'move' | 'trash' | 'favorite';

interface TagNode { name: string; path: string; count: number; children: TagNode[] }

/** Tags written with `/` (`项目/客户A`) as a tree. A parent counts every note under it once. */
function tagTree(notes: Note[]) {
  const counts = new Map<string, number>();
  for (const note of notes) {
    const seen = new Set<string>();
    for (const tag of note.tags) {
      const parts = tag.split('/').filter(Boolean);
      for (let depth = 1; depth <= parts.length; depth++) seen.add(parts.slice(0, depth).join('/'));
    }
    for (const path of seen) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  const root: TagNode[] = [];
  const nodes = new Map<string, TagNode>();
  for (const path of [...counts.keys()].sort(compareTitles)) {
    const cut = path.lastIndexOf('/');
    const node: TagNode = { name: path.slice(cut + 1), path, count: counts.get(path)!, children: [] };
    nodes.set(path, node);
    (cut < 0 ? root : nodes.get(path.slice(0, cut))?.children ?? root).push(node);
  }
  return root;
}

function FolderActions({ options, onSelect, context = false }: {
  options: NoteActionOptions; onSelect: (action: FolderAction) => void; context?: boolean;
}) {
  const busy = useBusy(options.busy);
  const openList = <MenuItem context={context} icon={<AllNotesIcon />} onSelect={() => onSelect('open')}>在列表中查看</MenuItem>;
  if (!options.files) return openList;
  const Separator = context ? ContextMenu.Separator : Menu.Separator;
  const locked = busy || !options.writable;
  return <>
    {openList}
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<NewNoteIcon />} disabled={locked} onSelect={() => onSelect('note')}>新建笔记</MenuItem>
    <MenuItem context={context} icon={<NewFolderIcon />} disabled={locked} onSelect={() => onSelect('folder')}>新建子文件夹…</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<RenameIcon />} disabled={locked} onSelect={() => onSelect('rename')}>重命名…</MenuItem>
    <MenuItem context={context} icon={<RevealIcon />} onSelect={() => onSelect('reveal')}>{revealLabel}</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<TrashIcon />} danger disabled={locked} onSelect={() => onSelect('trash')}>移到废纸篓…</MenuItem>
  </>;
}

function LibraryActions({ options, onOpenVault, onRevealVault, onDrafts, onExample }: {
  options: NoteActionOptions; onOpenVault: () => void; onRevealVault: () => void; onDrafts: () => void; onExample: () => void;
}) {
  const busy = useBusy(options.busy);
  return <>
    <MenuItem icon={<FolderOpenIcon />} disabled={busy} onSelect={onOpenVault}>打开笔记库…</MenuItem>
    {options.files && <>
      <MenuItem icon={<RevealIcon />} onSelect={onRevealVault}>{revealLabel}</MenuItem>
      <Menu.Separator className="menu-separator" />
      <MenuItem icon={<RestoreIcon />} onSelect={onDrafts}>恢复草稿</MenuItem>
      <MenuItem icon={<ReadModeIcon />} disabled={busy} onSelect={onExample}>查看示例笔记库</MenuItem>
    </>}
  </>;
}

function TreeActions({
  canNewNote, canNewFolder, hasFolders, expanded, canReveal,
  onNewNote, onFolder, onToggleAll, onRevealVault, context = false,
}: {
  canNewNote: boolean; canNewFolder: boolean; hasFolders: boolean; expanded: boolean; canReveal: boolean;
  onNewNote: () => void; onFolder: () => void; onToggleAll: () => void; onRevealVault: () => void; context?: boolean;
}) {
  const Separator = context ? ContextMenu.Separator : Menu.Separator;
  return <>
    <MenuItem context={context} icon={<NewNoteIcon />} disabled={!canNewNote} onSelect={onNewNote}>新建笔记</MenuItem>
    <MenuItem context={context} icon={<NewFolderIcon />} disabled={!canNewFolder} onSelect={onFolder}>新建文件夹…</MenuItem>
    {(hasFolders || canReveal) && <Separator className="menu-separator" />}
    {hasFolders && <MenuItem context={context} icon={expanded ? <CollapseAllIcon /> : <ExpandAllIcon />} onSelect={onToggleAll}>
      {expanded ? '全部折叠' : '全部展开'}
    </MenuItem>}
    {canReveal && <MenuItem context={context} icon={<RevealIcon />} onSelect={onRevealVault}>{revealLabel}</MenuItem>}
  </>;
}

// Keyed by the array of notes: the folder tree keeps one array per folder until a title or path changes.
const locationCache = new WeakMap<Note[], Map<string, string>>();
function locationsOf(notes: Note[]) {
  let locations = locationCache.get(notes);
  if (!locations) locationCache.set(notes, locations = duplicateLocations(notes));
  return locations;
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

/**
 * `notes` is the catalog's shape (see `shapeOf`): it, and so this whole tree, stays as it is while
 * autosaves only move a note's modification time.
 */
export const Sidebar = memo(function Sidebar({ vault, notes, folders, indexing, favorites: favoritePaths, scope, activePath, onNote, actions, onScope, onSearch, onOpenVault, onRevealVault, onFolder, onNewNote, onFolderAction, onSettings, onDrafts, onExample, open, drawerState, navigationVisible, listOpen, onToggle, graphOpen, onGraph }: {
  vault: Vault | null; notes: Note[]; folders: string[]; indexing: boolean; favorites: string[]; scope: Scope; onScope: (scope: Scope) => void;
  activePath?: string; onNote: (path: string, click?: RowClick) => void; actions: NoteActionOptions;
  onSearch: () => void; onOpenVault: () => void; onFolder: () => void; onNewNote: () => void; onSettings: () => void;
  onFolderAction: (action: FolderAction, path: string) => void; onRevealVault: () => void;
  onDrafts: () => void; onExample: () => void; open: boolean; drawerState?: 'open' | 'closed'; navigationVisible: boolean;
  listOpen: boolean; onToggle: () => void;
  graphOpen: boolean; onGraph: () => void;
}) {
  const [expandedPaths, setExpanded] = useStored<string[]>(
    vault && vault.sessionId !== exampleSession ? 'nolora.folders.' + vault.vaultId : null, noFolders, isStrings);
  const expanded = useMemo(() => new Set(expandedPaths), [expandedPaths]);
  const [libraryMenu, setLibraryMenu] = useState(false);
  // The folder a dragged note would be dropped into ('' is the library itself), or null.
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const springOpen = useRef(0);
  const canDrop = actions.files && actions.writable;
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
  useEffect(() => {
    const ancestor = folderName(selectedFolder);
    if (!ancestor) return;
    setExpanded(previous => {
      const missing: string[] = [];
      for (let path = ancestor; path; path = folderName(path)) if (!previous.includes(path)) missing.push(path);
      return missing.length ? [...previous, ...missing] : previous;
    });
  }, [vault?.sessionId, selectedFolder, setExpanded]);
  // Folders that no longer exist are forgotten once the whole library has been read.
  useEffect(() => {
    if (indexing || !vault) return;
    const existing = new Set(folders);
    setExpanded(previous => previous.every(path => existing.has(path)) ? previous : previous.filter(path => existing.has(path)));
  }, [folders, indexing, vault, setExpanded]);
  // While a highlight is showing, anything else the pointer moves over, and the end of the drag, takes it away.
  const dropping = dropFolder !== null;
  useEffect(() => {
    if (!dropping) return;
    const clear = () => setDropFolder(null);
    const over = (event: globalThis.DragEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-drop-folder]')) clear();
    };
    document.addEventListener('dragover', over);
    document.addEventListener('dragend', clear);
    document.addEventListener('drop', clear);
    return () => {
      document.removeEventListener('dragover', over);
      document.removeEventListener('dragend', clear);
      document.removeEventListener('drop', clear);
    };
  }, [dropping]);
  useEffect(() => () => window.clearTimeout(springOpen.current), []);
  const tags = useMemo(() => tagTree(notes), [notes]);
  const [openTags, setOpenTags] = useStored<string[]>(
    vault && vault.sessionId !== exampleSession ? 'nolora.tags.' + vault.vaultId : null, noFolders, isStrings);
  const branches = useMemo(() => {
    const children = new Map<string, string[]>();
    for (const path of folders) {
      const parent = folderName(path);
      const siblings = children.get(parent) ?? [];
      siblings.push(path);
      children.set(parent, siblings);
    }
    for (const siblings of children.values()) siblings.sort(compareTitles);
    return children;
  }, [folders]);
  const folderNotes = useMemo(() => {
    const grouped = new Map<string, Note[]>();
    for (const note of notes) {
      const folder = folderName(note.path);
      const siblings = grouped.get(folder) ?? [];
      siblings.push(note);
      grouped.set(folder, siblings);
    }
    for (const siblings of grouped.values()) siblings.sort(compareNotes);
    return grouped;
  }, [notes]);
  const favorites = useMemo(() => new Set(favoritePaths), [favoritePaths]);
  const isExample = vault?.sessionId === exampleSession;
  const rootNotes = folderNotes.get('') ?? noNotes;
  const hasExpandedFolders = folders.some(path => expanded.has(path));

  function toggleAllFolders() {
    setExpanded(hasExpandedFolders ? [] : folders.slice(0, 400));
  }

  function toggleFolder(path: string) {
    setExpanded(before => before.includes(path) ? before.filter(item => item !== path) : [...before, path].slice(-400));
  }

  /** Drop-target props for the row of `folder`; they do nothing for drags that are not notes. */
  function dropProps(folder: string) {
    if (!canDrop) return undefined;
    return {
      'data-drop-folder': '',
      'data-drop': dropFolder === folder || undefined,
      onDragOver: (event: DragEvent) => { if (draggedNote(event)) setDropFolder(noteDropTarget(event, folder) ? folder : null); },
      onDrop: (event: DragEvent) => {
        const note = noteDropTarget(event, folder);
        setDropFolder(null);
        if (note) actions.move(note, folder);
      },
    };
  }

  function tagRows(list: TagNode[], depth: number): ReactNode[] {
    return list.map(tag => {
      const open = openTags.includes(tag.path) || (scope.kind === 'tag' && scope.value.startsWith(tag.path + '/'));
      return <div key={tag.path} className="tag-branch">
        <div className="tag-line" style={{ paddingInlineStart: Math.min(depth, 5) * 12 }}>
          {tag.children.length ? <button type="button" className="tag-disclosure" aria-expanded={open}
            aria-label={(open ? '收起' : '展开') + '「' + tag.path + '」'}
            onClick={() => setOpenTags(previous => previous.includes(tag.path) ? previous.filter(item => item !== tag.path) : [...previous, tag.path])}>
            <ChevronRight size={12} className="chevron-indicator" /></button> : <span className="tag-disclosure" aria-hidden="true" />}
          <button type="button" className="tag-row" title={tag.path}
            aria-current={!graphOpen && listOpen && scope.kind === 'tag' && scope.value === tag.path ? 'page' : undefined}
            onClick={() => onScope({ kind: 'tag', value: tag.path })}>
            <TagIcon /><span>{tag.name}</span><small>{tag.count}</small>
          </button>
        </div>
        {open && tag.children.length > 0 && tagRows(tag.children, depth + 1)}
      </div>;
    });
  }

  function noteRows(list: Note[]) {
    const locations = locationsOf(list);
    return list.slice(0, 80).map(note => <NoteRow key={note.path} note={note} selected={note.path === activePath}
      favorite={favorites.has(note.path)} onSelect={onNote} actions={actions} location={locations.get(note.path)} />);
  }

  function rows(parent: string): ReactNode[] {
    return (branches.get(parent) ?? []).map(path => {
      const selected = !graphOpen && listOpen && scope.kind === 'folder' && scope.value === path;
      const childBranches = branches.get(path);
      const inside = folderNotes.get(path) ?? noNotes;
      const empty = !indexing && !childBranches?.length && !inside.length;
      const visible = expanded.has(path);
      const currentParent = visible && activePath?.startsWith(path + '/');
      const FolderGlyph = visible ? FolderOpenIcon : FolderIcon;
      const label = '「' + fileName(path) + '」的文件夹操作';
      const selectAction = (action: FolderAction) => onFolderAction(action, path);
      return <div key={path} className="folder-branch">
        <ContextMenu.Root>
          <ContextMenu.Trigger asChild>
            <div className={'folder-row' + (selected ? ' selected' : '')}
              data-current-parent={currentParent || undefined} {...dropProps(path)}>
              <button type="button" className="folder-link" aria-expanded={visible} aria-current={selected ? 'page' : undefined}
                onKeyDown={openContextFromKeyboard} onClick={event => {
                  if (!mac || !event.ctrlKey) toggleFolder(path);
                }} title={path}>
                <span className="folder-disclosure" aria-hidden="true"><ChevronRight className="chevron-indicator" /></span>
                <FolderGlyph aria-hidden="true" /><span className="folder-name">{fileName(path)}</span>
              </button>
              {actions.files && <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton className="folder-more" label={label} onKeyDown={openContextFromKeyboard}><MoreIcon /></IconButton>
                </Menu.Trigger>
                <MenuContent><FolderActions options={actions} onSelect={selectAction} /></MenuContent>
              </Menu.Root>}
            </div>
          </ContextMenu.Trigger>
          <ContextMenuContent label={label}><FolderActions options={actions} onSelect={selectAction} context /></ContextMenuContent>
        </ContextMenu.Root>
        {visible && (!!childBranches?.length || inside.length > 0 || empty) && <div className="tree-children">
          {childBranches?.length ? rows(path) : null}
          {noteRows(inside)}
          {empty && <p className="tree-empty">暂无笔记</p>}
          {inside.length > 80 && <button type="button" className="text-button tree-more"
            onClick={() => onScope({ kind: 'folder', value: path })}>查看全部 {inside.length} 篇</button>}
        </div>}
      </div>;
    });
  }

  const canNewNote = !(vault && !vault.writable && !isExample);
  const canNewFolder = !!vault?.writable;
  const treeActionsProps = {
    canNewNote,
    canNewFolder,
    hasFolders: folders.length > 0,
    expanded: hasExpandedFolders,
    canReveal: actions.files,
    onNewNote,
    onFolder,
    onToggleAll: toggleAllFolders,
    onRevealVault,
  };

  return <>
    {navigationVisible && <aside id="library-navigation" className={'sidebar' + (open ? ' sidebar-open' : '')}
      data-state={open ? (drawerState ?? 'open') : undefined}
      inert={open && drawerState === 'closed'}
      aria-label="笔记库导航">
      <header className="sidebar-top" data-tauri-drag-region="deep" onContextMenu={event => event.preventDefault()}>
        <div className="sidebar-top-actions">
          <Menu.Root>
            <Menu.Trigger asChild>
              <IconButton className="sidebar-action-btn" label="文件目录操作"><MoreIcon aria-hidden="true" /></IconButton>
            </Menu.Trigger>
            <MenuContent><TreeActions {...treeActionsProps} /></MenuContent>
          </Menu.Root>
          <IconButton className="sidebar-action-btn" label="收起侧边栏" shortcut={modifier + ' \\'} onClick={onToggle}>
            <SidebarIcon aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      <div className="sidebar-search-wrap" onContextMenu={event => event.preventDefault()}>
        <button ref={directorySearch} className="sidebar-search" type="button" aria-haspopup="dialog" disabled={!vault} onClick={onSearch}>
          <SearchIcon aria-hidden="true" /><span>搜索笔记</span><kbd aria-hidden="true">{modifier} K</kbd>
        </button>
      </div>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div className="sidebar-scroll" ref={directoryScroll} onScroll={event => { directoryOffset.current = event.currentTarget.scrollTop; }}
            onKeyDown={event => walkRows(event, '.sidebar-nav-item, .note-row, .folder-link, .tag-row')}
            onContextMenu={event => {
              if (event.target instanceof Element && event.target.closest('.folder-row, .note-row-shell, .sidebar-nav-item, .tag-row')) {
                event.preventDefault();
              }
            }}>
            <nav className="sidebar-nav" aria-label="快捷导航">
              {mainScopes.map(({ kind, name, icon: Icon }) => (
                <button type="button" key={kind} className="sidebar-nav-item"
                  aria-current={!graphOpen && listOpen && scope.kind === kind ? 'page' : undefined}
                  onClick={() => onScope({ kind })}>
                  <Icon aria-hidden="true" /><span>{name}</span>
                </button>
              ))}
              <button type="button" className="sidebar-nav-item"
                aria-current={graphOpen ? 'page' : undefined} disabled={!vault} onClick={onGraph}>
                <GraphIcon aria-hidden="true" /><span>关系图谱</span>
              </button>
            </nav>
            <div className="sidebar-divider" role="separator" />
            <div className="folder-tree">{rows('')}
              {noteRows(rootNotes)}
              {rootNotes.length > 80 && <button type="button" className="text-button tree-more"
                onClick={() => onScope({ kind: 'all' })}>查看全部笔记</button>}
              {!folders.length && !indexing && vault?.writable &&
                <button className="folder-link create-folder-link" onClick={onFolder}><NewFolderIcon size={16} />新建文件夹</button>}
            </div>
            {tags.length > 0 && <section className="sidebar-tags">
              <div className="sidebar-section-label">标签</div>
              <div className="tag-nav">{tagRows(tags, 0)}</div>
            </section>}
          </div>
        </ContextMenu.Trigger>
        <ContextMenuContent label="文件目录操作"><TreeActions {...treeActionsProps} context /></ContextMenuContent>
      </ContextMenu.Root>
      <div className="sidebar-footer" onContextMenu={event => {
        if (!(event.target instanceof Element && event.target.closest('.workspace-trigger'))) event.preventDefault();
      }}>
        {isExample && <button className="open-vault" type="button" onClick={onOpenVault}><FolderOpenIcon size={16} />打开文件夹</button>}
        <div className="sidebar-footer-row">
          <Menu.Root open={libraryMenu} onOpenChange={setLibraryMenu}>
            <Menu.Trigger asChild><button type="button" className="workspace-trigger" aria-label={vaultName}
              onKeyDown={openContextFromKeyboard} onContextMenu={event => {
                event.preventDefault();
                setLibraryMenu(true);
              }} {...dropProps('')}>
              <span>{vaultName}</span><ChevronDown />
            </button></Menu.Trigger>
            <MenuContent align="start" side="top">
              <LibraryActions options={actions} onOpenVault={onOpenVault} onRevealVault={onRevealVault} onDrafts={onDrafts} onExample={onExample} />
            </MenuContent>
          </Menu.Root>
          <IconButton className="sidebar-settings" label="设置" shortcut={modifier + ' ,'} onClick={onSettings}><SettingsIcon /></IconButton>
        </div>
      </div>
    </aside>}
  </>;
});

// Hundreds of these are on screen at once, so a row re-renders only when its own note changes and
// builds its "…" menu the first time the pointer or the keyboard reaches it.
const NoteRow = memo(function NoteRow({ note, selected, favorite, actions, onSelect, location, date, checked }: {
  note: Note; selected: boolean; favorite: boolean; actions: NoteActionOptions;
  onSelect: (path: string, click: RowClick) => void; location?: string; date?: string;
  /** Part of a multiple selection. */
  checked?: boolean;
}) {
  const [reached, setReached] = useState(false);
  const title = note.title || noteName(note.path);
  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild>
      <div className="note-row-shell" onPointerEnter={reached ? undefined : () => setReached(true)}
        onFocus={reached ? undefined : () => setReached(true)}
        draggable={actions.files && actions.writable || undefined} onDragStart={event => startNoteDrag(event, note)}>
        <button type="button" className={'note-row' + (selected ? ' active' : '') + (checked ? ' checked' : '')}
          aria-current={selected ? 'true' : undefined} aria-pressed={checked || undefined}
          title={title === noteName(note.path) ? note.path : title + '\n' + note.path}
          onClick={event => {
            if (mac && event.ctrlKey) return;
            onSelect(note.path, { modifier: mac ? event.metaKey : event.ctrlKey, shift: event.shiftKey });
          }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onSelect(note.path, { middle: true }); } }}
          onKeyDown={openContextFromKeyboard}>
          <NoteIcon size={15} className="note-row-icon" />
          <span className="note-label">
            <span className="note-title">{title}</span>
            {(location || date) && <span className="note-location">{[date, location].filter(Boolean).join(' · ')}</span>}
          </span>
          {favorite && <FavoriteIcon size={12} className="note-star" aria-label="已收藏" />}
        </button>
        {reached && <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton className="note-row-more" label={'「' + title + '」的操作'}><MoreIcon size={16} /></IconButton>
          </Menu.Trigger>
          <MenuContent><NoteActions note={note} favorite={favorite} options={actions} /></MenuContent>
        </Menu.Root>}
      </div>
    </ContextMenu.Trigger>
    <ContextMenuContent label={'「' + title + '」的操作'}>
      <NoteActions note={note} favorite={favorite} options={actions} context />
    </ContextMenuContent>
  </ContextMenu.Root>;
});

const noteRowHeight = 48;
const overscanRows = 6;

export const NoteList = memo(function NoteList({ notes, scope, activePath, favorites, indexing, skipped, visible, inert, swapMotion, onNew, onSelect, actions, templates, onTemplate, onBulk, onClose, showSidebarToggle, onToggleSidebar }: {
  notes: Note[]; scope: Scope; activePath?: string; favorites: string[]; indexing: boolean; skipped: number; visible: boolean; inert: boolean; swapMotion?: boolean;
  onNew: () => void; onSelect: (path: string, newTab: boolean) => void;
  actions: NoteActionOptions;
  /** Notes in the template folder, offered under 从模板新建. */
  templates: Note[]; onTemplate: (path: string) => void;
  onBulk: (action: BulkAction, paths: string[]) => void;
  onClose?: () => void; showSidebarToggle?: boolean; onToggleSidebar?: () => void;
}) {
  const [selection, setSelection] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  useEffect(() => { setSelection([]); anchor.current = null; }, [scope]);
  const [sort, setSort] = useStored<'date' | 'name'>('nolora.list-sort', 'date', isSort);
  const [offset, setOffset] = useState(0);
  const [height, setHeight] = useState(0);
  const [focused, setFocused] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const scrollOffset = useRef(0);
  const title = scopeName(scope);
  const scopeValue = 'value' in scope ? scope.value : undefined;
  const sorted = useSortedNotes(visible ? notes : noNotes, sort, scope.kind === 'recent', compareNotes);
  // Duplicate titles depend on titles and paths alone, which the shape stands for.
  const shape = shapeOf(notes);
  const locations = useMemo(() => visible ? duplicateLocations(shape) : null, [shape, visible]);
  const pinned = useMemo(() => new Set(favorites), [favorites]);
  useLayoutEffect(() => {
    scrollOffset.current = 0;
    setOffset(0);
    const area = list.current;
    if (!area) return;
    area.scrollTop = 0;
    // Rows glide to a new place when a note moves within the list; a different list is laid out at once.
    area.dataset.instant = '';
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => { delete area.dataset.instant; }); });
    return () => cancelAnimationFrame(frame);
  }, [scope.kind, scopeValue, sort]);
  useLayoutEffect(() => {
    const area = list.current;
    if (!visible || !area) return;
    area.scrollTop = scrollOffset.current;
    setOffset(previous => previous === area.scrollTop ? previous : area.scrollTop);
    const measure = () => setHeight(previous => previous === area.clientHeight ? previous : area.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [visible]);
  // Rows that left the list (moved, deleted) leave the selection too.
  const present = useMemo(() => new Set(sorted.map(note => note.path)), [sorted]);
  const chosen = useMemo(() => selection.filter(path => present.has(path)), [selection, present]);
  const choice = useMemo(() => new Set(chosen), [chosen]);
  if (!visible) return null;

  function pick(path: string, click: RowClick) {
    if (click.middle) { onSelect(path, true); return; }
    if (click.shift && anchor.current) {
      const from = sorted.findIndex(note => note.path === anchor.current), to = sorted.findIndex(note => note.path === path);
      if (from >= 0 && to >= 0) {
        const range = sorted.slice(Math.min(from, to), Math.max(from, to) + 1).map(note => note.path);
        setSelection(previous => [...new Set([...(click.modifier ? previous : []), ...range])]);
        return;
      }
    }
    if (click.modifier || click.shift) {
      // The note on screen starts the selection, so ⌘-clicking a second row selects two.
      setSelection(previous => {
        const base = previous.length || !activePath || activePath === path || !present.has(activePath) ? previous : [activePath];
        return base.includes(path) ? base.filter(item => item !== path) : [...base, path];
      });
      anchor.current = path;
      return;
    }
    anchor.current = path;
    setSelection([]);
    onSelect(path, false);
  }
  const first = Math.max(0, Math.min(sorted.length - 1, Math.floor(offset / noteRowHeight)) - overscanRows);
  const end = Math.min(sorted.length, Math.ceil((offset + height) / noteRowHeight) + overscanRows);
  const indices = Array.from({ length: Math.max(0, end - first) }, (_, i) => first + i);
  if (focused) {
    const index = sorted.findIndex(note => note.path === focused);
    if (index >= 0 && index < first) indices.unshift(index);
    else if (index >= end) indices.push(index);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches('.note-row')) return;
    const index = Number(event.target.closest<HTMLElement>('[data-note-index]')?.dataset.noteIndex);
    const dest = event.key === 'Home' ? 0 : event.key === 'End' ? sorted.length - 1 :
      event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : -1;
    if (dest < 0 || dest >= sorted.length) return;
    event.preventDefault();
    const area = event.currentTarget;
    const top = dest * noteRowHeight + area.firstElementChild!.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop;
    if (top < area.scrollTop) area.scrollTop = top;
    else if (top + noteRowHeight > area.scrollTop + area.clientHeight) area.scrollTop = top + noteRowHeight - area.clientHeight;
    flushSync(() => setOffset(area.scrollTop));
    area.querySelector<HTMLElement>('[data-note-index="' + dest + '"] .note-row')?.focus({ preventScroll: true });
  }
  const now = new Date();
  return <section className="note-list" aria-label={title} inert={inert} data-swap={swapMotion ? 'right' : undefined}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !chosen.length || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setSelection([]);
    }}>
    <header className="list-header" data-tauri-drag-region="deep">
      {showSidebarToggle && onToggleSidebar && (
        <IconButton className="list-sidebar-toggle" label="显示侧边栏" shortcut={modifier + ' \\'} onClick={onToggleSidebar}>
          <SidebarIcon aria-hidden="true" />
        </IconButton>
      )}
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
            <MenuItem icon={<RecentNotesIcon size={16} />} selected={sort === 'date'} onSelect={() => setSort('date')}>按最近修改</MenuItem>
            <MenuItem icon={<ArrowDownAZ size={16} />} selected={sort === 'name'} onSelect={() => setSort('name')}>按笔记名称</MenuItem>
          </MenuContent>
        </Menu.Root>
        <IconButton label="新建笔记" shortcut={modifier + ' N'} className="new-note" onClick={onNew}><NewNoteIcon /></IconButton>
        {templates.length > 0 && <Menu.Root>
          <Menu.Trigger asChild><IconButton label="从模板新建…" className="new-note-more"><ChevronDown size={14} /></IconButton></Menu.Trigger>
          <MenuContent>
            <div className="menu-label">从模板新建</div>
            {templates.map(template => <MenuItem key={template.path} icon={<NewNoteIcon size={16} />}
              onSelect={() => onTemplate(template.path)}>{noteName(template.path)}</MenuItem>)}
          </MenuContent>
        </Menu.Root>}
        {onClose && <IconButton label="关闭列表" onClick={onClose}><CloseIcon size={15} /></IconButton>}
      </div>
    </header>
    {chosen.length > 0 && <div className="selection-bar" role="toolbar" aria-label="已选笔记的操作">
      <span>已选 {chosen.length} 篇</span>
      {actions.files && actions.writable && <button type="button" onClick={() => onBulk('move', chosen)}>移动到…</button>}
      <button type="button" onClick={() => onBulk('favorite', chosen)}>收藏</button>
      {actions.files && actions.writable && <button type="button" className="danger" onClick={() => onBulk('trash', chosen)}>移到废纸篓…</button>}
      <IconButton label="取消选择" shortcut="Esc" onClick={() => setSelection([])}><CloseIcon size={14} /></IconButton>
    </div>}
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={!(scope.kind === 'all' || scope.kind === 'folder')}>
        <div className="note-rows" ref={list} onScroll={event => {
          scrollOffset.current = event.currentTarget.scrollTop;
          setOffset(scrollOffset.current);
        }} onKeyDown={navigate} onBlurCapture={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined);
        }} onContextMenu={event => {
          if (!(scope.kind === 'all' || scope.kind === 'folder')) { event.preventDefault(); return; }
          if (event.target instanceof Element && event.target.closest('.note-row-shell')) {
            event.preventDefault();
          }
        }}>
          <div className="note-window" style={{ height: sorted.length * noteRowHeight }}>
            {indices.map(index => {
              const note = sorted[index];
              return <div key={note.path} data-note-index={index} className="note-window-row"
                style={{ transform: `translateY(${index * noteRowHeight}px)`, height: noteRowHeight - 2 }} onFocusCapture={() => setFocused(note.path)}>
                <NoteRow note={note} selected={note.path === activePath} favorite={pinned.has(note.path)} actions={actions}
                  onSelect={pick} location={locations?.get(note.path)} date={modifiedLabel(note.modified, now)} checked={choice.has(note.path)} />
              </div>;
            })}
          </div>
          {!notes.length && !indexing && <div className="list-empty">
            <NoteIcon size={24} /><p>{scope.kind === 'favorites' ? '还没有收藏的笔记' : scope.kind === 'recent' ? '还没有打开过笔记' : '这里还没有笔记'}</p>
            {(scope.kind === 'all' || scope.kind === 'folder') && <button type="button" className="text-button" onClick={onNew}>新建笔记</button>}
          </div>}
        </div>
      </ContextMenu.Trigger>
      <ContextMenuContent label={title + '的操作'}>
        <MenuItem context icon={<NewNoteIcon />} onSelect={onNew}>新建笔记</MenuItem>
      </ContextMenuContent>
    </ContextMenu.Root>
  </section>;
});
