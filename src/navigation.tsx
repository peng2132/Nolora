import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowDownAZ, ArrowDownWideNarrow, BookMarked, Check, ChevronDown, ChevronRight, PanelLeftClose, Plus } from 'lucide-react';
import { shapeOf, useSortedNotes } from './catalog';
import { mac, modifier, windowsNative } from './desktop';
import { exampleSession } from './examples';
import { formatDate, formatNumber, t } from './i18n';
import { useLocale } from './i18n/use-locale';
import {
  AllNotesIcon, CloseIcon, CollapseAllIcon, ExpandAllIcon, FavoriteIcon, FolderIcon, FolderOpenIcon,
  GraphIcon, MoreIcon, MoveFolderIcon, NewFolderIcon, NewNoteIcon, NoteIcon, ReadModeIcon, RecentNotesIcon, RenameIcon,
  RestoreIcon, RevealIcon, SearchIcon, SettingsIcon, SidebarIcon, TagIcon, TrashIcon,
} from './icons';
import { draggedNote, NoteActions, noteDropTarget, startNoteDrag, useBusy, useSpringOpen, type NoteActionOptions } from './note-actions';
import { isStrings, useStored } from './persisted';
import { ContextMenu, ContextMenuContent, IconButton, Menu, MenuContent, MenuItem, openContextFromKeyboard } from './ui';
import { FolderPicker } from './folder-picker';
import { fileName, folderName, joinPath, noteName, type Note, type Scope, type Vault } from './types';

const mainScopes = [
  { kind: 'all', name: 'nav.allNotes', icon: AllNotesIcon },
  { kind: 'recent', name: 'nav.recent', icon: RecentNotesIcon },
  { kind: 'favorites', name: 'nav.favorites', icon: FavoriteIcon },
] as const;

export function scopeName(scope: Scope) {
  if (scope.kind === 'folder') return fileName(scope.value);
  if (scope.kind === 'tag') return '#' + scope.value;
  return t(mainScopes.find(item => item.kind === scope.kind)?.name ?? 'nav.allNotes');
}

const revealLabel = mac ? 'common.revealInFinder' : 'common.revealInFileManager';
const compareTitles = new Intl.Collator('zh-CN').compare;
const compareNotes = (a: Note, b: Note) => compareTitles(a.title || a.path, b.title || b.path);
const noFolders: string[] = [];
const noNotes: Note[] = [];
const isSort = (value: unknown): value is 'date' | 'name' => value === 'date' || value === 'name';

/** When a note was last changed, as short as the distance allows: a time today, a day this year, a date before. */
function modifiedLabel(modified: number, now: Date) {
  if (!modified) return '';
  const date = new Date(modified);
  if (date.getFullYear() !== now.getFullYear()) return formatDate(date, { dateStyle: 'short' });
  return date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
    ? formatDate(date, { hour: '2-digit', minute: '2-digit' }) : formatDate(date, { month: 'numeric', day: 'numeric' });
}

/** Up and down arrows walk a list of rows, Home and End jump to its ends. */
function walkRows(event: KeyboardEvent<HTMLElement>, selector: string) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
  if (!(event.target instanceof HTMLElement) || !event.target.matches(selector)) return;
  if (!event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    const row = event.target;
    const branch = row.closest('.folder-branch');
    if (!branch) return;
    const right = event.key === 'ArrowRight';
    const folder = row.matches('.folder-link');
    event.preventDefault();
    if (folder && right !== (row.getAttribute('aria-expanded') === 'true')) {
      row.click();
    } else if (right) {
      if (folder) branch.querySelector<HTMLElement>(':scope > .tree-children')?.querySelector<HTMLElement>(selector)?.focus();
    } else {
      const parent = folder ? branch.parentElement?.closest('.folder-branch') : branch;
      parent?.querySelector<HTMLElement>(':scope > .folder-row > .folder-link')?.focus();
    }
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const at = rows.indexOf(event.target);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : at + (event.key === 'ArrowDown' ? 1 : -1);
  if (at < 0 || !rows[next]) return;
  event.preventDefault();
  rows[next].focus({ preventScroll: true });
  rows[next].scrollIntoView({ block: 'nearest' });
}

export type FolderAction = 'open' | 'note' | 'folder' | 'rename' | 'reveal' | 'trash';
/** A plain click browses. Keyboard activation and double-click start editing. */
export type RowClick = { modifier?: boolean; shift?: boolean; middle?: boolean; edit?: boolean };
export type BulkAction = 'move' | 'trash' | 'favorite';

interface TagNode { name: string; path: string; count: number; children: TagNode[] }
type FolderDrop = { path: string; position: 'before' | 'inside' | 'after' };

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

function FolderActions({ options, onSelect, onMove, context = false }: {
  options: NoteActionOptions; onSelect: (action: FolderAction) => void; onMove?: () => void; context?: boolean;
}) {
  const busy = useBusy(options.busy);
  const openList = <MenuItem context={context} icon={<AllNotesIcon />} onSelect={() => onSelect('open')}>{t('nav.showInList')}</MenuItem>;
  if (!options.files) return openList;
  const Separator = context ? ContextMenu.Separator : Menu.Separator;
  const locked = busy || !options.writable;
  return <>
    {openList}
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<NewNoteIcon />} disabled={locked} onSelect={() => onSelect('note')}>{t('note.new')}</MenuItem>
    <MenuItem context={context} icon={<NewFolderIcon />} disabled={locked} onSelect={() => onSelect('folder')}>{t('nav.newSubfolder')}</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<RenameIcon />} disabled={locked} onSelect={() => onSelect('rename')}>{t('nav.rename')}</MenuItem>
    {onMove && <MenuItem context={context} icon={<FolderOpenIcon />} disabled={locked} onSelect={onMove}>{t('note.moveTo')}</MenuItem>}
    <MenuItem context={context} icon={<RevealIcon />} onSelect={() => onSelect('reveal')}>{t(revealLabel)}</MenuItem>
    <Separator className="menu-separator" />
    <MenuItem context={context} icon={<TrashIcon />} danger disabled={locked} onSelect={() => onSelect('trash')}>{t('nav.moveTrash')}</MenuItem>
  </>;
}

function FolderMore({ label, options, onSelect, onMove, defer }: {
  label: string; options: NoteActionOptions; onSelect(action: FolderAction): void; onMove?: () => void; defer: boolean;
}) {
  const [ready, setReady] = useState<'idle' | 'ready' | 'open'>('idle');
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [ready]);
  // Keep every action in the accessibility tree. Mount its menu and tooltip on
  // first interaction instead of setting up thousands of unopened popovers.
  if (defer && ready === 'idle') {
    return <button type="button" className="icon-button folder-more" aria-label={label} aria-haspopup="menu" aria-expanded={false}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setReady('ready'); }}
      onPointerDown={event => {
        if (event.button === 0 && !event.ctrlKey) { event.preventDefault(); setReady('open'); }
      }}
      onFocus={() => { restoreFocus.current = true; setReady('ready'); }}
      onClick={() => setReady('open')} onKeyDown={openContextFromKeyboard}><MoreIcon /></button>;
  }
  return <Menu.Root defaultOpen={ready === 'open'}>
    <Menu.Trigger asChild>
      <IconButton ref={trigger} className="folder-more" label={label} onKeyDown={openContextFromKeyboard}><MoreIcon /></IconButton>
    </Menu.Trigger>
    <MenuContent><FolderActions options={options} onSelect={onSelect} onMove={onMove} /></MenuContent>
  </Menu.Root>;
}

function LibraryActions({ options, onOpenVault, onRevealVault, onDrafts, onExample }: {
  options: NoteActionOptions; onOpenVault: () => void; onRevealVault: () => void; onDrafts: () => void; onExample: () => void;
}) {
  const busy = useBusy(options.busy);
  return <>
    <MenuItem icon={<FolderOpenIcon />} disabled={busy} onSelect={onOpenVault}>{t('native.openLibrary')}</MenuItem>
    {options.files && <>
      <MenuItem icon={<RevealIcon />} onSelect={onRevealVault}>{t(revealLabel)}</MenuItem>
      <Menu.Separator className="menu-separator" />
      <MenuItem icon={<RestoreIcon />} onSelect={onDrafts}>{t('note.recoverDrafts')}</MenuItem>
      <MenuItem icon={<ReadModeIcon />} disabled={busy} onSelect={onExample}>{t('library.viewExample')}</MenuItem>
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
    <MenuItem context={context} icon={<NewNoteIcon />} disabled={!canNewNote} onSelect={onNewNote}>{t('note.new')}</MenuItem>
    <MenuItem context={context} icon={<NewFolderIcon />} disabled={!canNewFolder} onSelect={onFolder}>{t('nav.newFolderAction')}</MenuItem>
    {(hasFolders || canReveal) && <Separator className="menu-separator" />}
    {hasFolders && <MenuItem context={context} icon={expanded ? <CollapseAllIcon /> : <ExpandAllIcon />} onSelect={onToggleAll}>
      {expanded ? t('nav.collapseAll') : t('nav.expandAll')}
    </MenuItem>}
    {canReveal && <MenuItem context={context} icon={<RevealIcon />} onSelect={onRevealVault}>{t(revealLabel)}</MenuItem>}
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
      const location = folders.size === matches.length ? folderName(note.path) || t('library.root')
        : folders.size === 1 ? fileName(note.path) : note.path;
      locations.set(note.path, location);
    }
  }
  return locations;
}

function TemplateMenu({ templates, onTemplate }: { templates: Note[]; onTemplate: (path: string) => void }) {
  const selected = useRef<string | null>(null);
  if (!templates.length) return null;
  return <Menu.Root>
    <Menu.Trigger asChild><IconButton label={t('note.fromTemplateAction')} className="new-note-more"><ChevronDown size={14} /></IconButton></Menu.Trigger>
    <MenuContent onCloseAutoFocus={event => {
      // The closing menu still traps focus until its exit animation finishes.
      if (!selected.current) return;
      event.preventDefault();
      const path = selected.current;
      selected.current = null;
      onTemplate(path);
    }}>
      <div className="menu-label">{t('note.fromTemplate')}</div>
      {templates.map(template => <MenuItem key={template.path} icon={<NewNoteIcon size={16} />}
        onSelect={() => { selected.current = template.path; }}>{noteName(template.path)}</MenuItem>)}
    </MenuContent>
  </Menu.Root>;
}

/**
 * `notes` is the catalog's shape (see `shapeOf`): it, and so this whole tree, stays as it is while
 * autosaves only move a note's modification time.
 */
export const Sidebar = memo(function Sidebar({ vault, notes, folders, folderOrder, onFolderOrder, onFolderMove, indexing, favorites: favoritePaths, scope, activePath, onNote, actions, onScope, onSearch, onOpenVault, onRevealVault, onFolder, onNewNote, showCreate, templates, onTemplate, onFolderAction, onSettings, updateCard, onDrafts, onExample, open, drawerState, navigationVisible, listOpen, onToggle, graphOpen, onGraph }: {
  vault: Vault | null; notes: Note[]; folders: string[]; folderOrder?: string[]; onFolderOrder(order: string[]): Promise<boolean>;
  onFolderMove(from: string, to: string, order: string[]): Promise<boolean>;
  indexing: boolean; favorites: string[]; scope: Scope; onScope: (scope: Scope) => void;
  activePath?: string; onNote: (path: string, click?: RowClick) => void; actions: NoteActionOptions;
  onSearch: (trigger: HTMLElement) => void; onOpenVault: () => void; onFolder: () => void; onNewNote: () => void; onSettings: () => void;
  showCreate: boolean; templates: Note[]; onTemplate: (path: string) => void;
  updateCard?: ReactNode;
  onFolderAction: (action: FolderAction, path: string) => void; onRevealVault: () => void;
  onDrafts: () => void; onExample: () => void; open: boolean; drawerState?: 'open' | 'closed'; navigationVisible: boolean;
  listOpen: boolean; onToggle: () => void;
  graphOpen: boolean; onGraph: () => void;
}) {
  useLocale();
  const [expandedPaths, setExpanded] = useStored<string[]>(
    vault && vault.sessionId !== exampleSession ? 'nolora.folders.' + vault.vaultId : null, noFolders, isStrings);
  const expanded = useMemo(() => new Set(expandedPaths), [expandedPaths]);
  const [libraryMenu, setLibraryMenu] = useState(false);
  // The folder a dragged note would be dropped into ('' is the library itself), or null.
  const [dropFolder, setDropFolder] = useState<string | null>(null);
  const canDrop = actions.files && actions.writable;
  const canReorder = canDrop && !indexing;
  const [folderDrag, setFolderDrag] = useState<{ source: string; target: FolderDrop | null; moving: boolean } | null>(null);
  const [springFolders, setSpringFolders] = useState<string[]>(noFolders);
  const [moveFolderFrom, setMoveFolderFrom] = useState<string | null>(null);
  const nextContextFolder = useRef<string | null>(null);
  const [contextFolder, setContextFolder] = useState<string | null>(null);
  function contextTarget(target: EventTarget | null) {
    nextContextFolder.current = target instanceof Element
      ? target.closest('.folder-row')?.parentElement?.dataset.folderPath ?? null : null;
  }
  const folderPreview = useRef<HTMLDivElement>(null);
  const folderPreviewPosition = useRef('');
  const cancelFolderDrag = useRef<(() => void) | null>(null);
  const folderSession = useRef(vault?.sessionId);
  folderSession.current = vault?.sessionId;
  const suppressFolderClick = useRef<string | null>(null);
  const directorySearch = useRef<HTMLButtonElement>(null);
  const directoryScroll = useRef<HTMLDivElement>(null);
  const directoryOffset = useRef(0);
  const selectedFolder = scope.kind === 'folder' ? scope.value : '';
  const vaultName = vault?.sessionId === exampleSession ? t('library.example') : vault?.name ?? t('library.name');
  useLayoutEffect(() => {
    if (open) directorySearch.current?.focus({ preventScroll: true });
  }, [open]);
  useLayoutEffect(() => {
    if (navigationVisible && directoryScroll.current) directoryScroll.current.scrollTop = directoryOffset.current;
  }, [navigationVisible]);
  useEffect(() => { if (!navigationVisible) setLibraryMenu(false); }, [navigationVisible]);
  useEffect(() => setMoveFolderFrom(null), [vault?.sessionId]);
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
  const tags = useMemo(() => tagTree(notes), [notes]);
  const folderPaths = useMemo(() => new Set(folders), [folders]);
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
    const ranks = new Map(folderOrder?.map((path, index) => [path, index]));
    for (const siblings of children.values()) {
      siblings.sort((a, b) => (ranks.get(a) ?? ranks.size) - (ranks.get(b) ?? ranks.size) || compareTitles(a, b));
    }
    return children;
  }, [folders, folderOrder]);
  useLayoutEffect(() => () => cancelFolderDrag.current?.(), [branches, canReorder, navigationVisible, vault?.sessionId]);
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

  function validFolderParent(source: string, parent: string) {
    return parent !== source && !parent.startsWith(source + '/') &&
      (parent === folderName(source) || !folderPaths.has(joinPath(parent, fileName(source))));
  }

  function placeFolder(source: string, target: FolderDrop, focus?: HTMLButtonElement) {
    setSpringFolders(noFolders);
    if (actions.busy.get()) return;
    const parent = target.position === 'inside' ? target.path : folderName(target.path);
    if (!validFolderParent(source, parent)) return;
    const to = joinPath(parent, fileName(source));
    const siblings = branches.get(parent) ?? noFolders;
    const order = siblings.filter(path => path !== source);
    const index = target.position === 'inside' ? order.length : order.indexOf(target.path);
    const destination = index + Number(target.position === 'after');
    if (index < 0 || (source === to && destination === siblings.indexOf(source))) return;
    order.splice(destination, 0, to);
    const session = vault?.sessionId;
    const moved = source !== to;
    const parents: string[] = [];
    if (moved) {
      for (let path = parent; path; path = folderName(path)) parents.push(path);
      setSpringFolders(parents);
    }
    const result = moved ? onFolderMove(source, to, order) : onFolderOrder(order);
    void result.then(saved => {
      if (folderSession.current !== session) return;
      if (moved) setSpringFolders(noFolders);
      if (!saved) return;
      if (moved) setExpanded(previous => {
        const next = new Set(previous);
        for (const path of expandedPaths) {
          if (path !== source && !path.startsWith(source + '/')) continue;
          next.delete(path);
          next.add(to + path.slice(source.length));
        }
        for (const path of parents) next.add(path);
        return [...next];
      });
      if (moved || focus) requestAnimationFrame(() => {
        const row = moved
          ? directoryScroll.current?.querySelector<HTMLButtonElement>(`[data-folder-path="${CSS.escape(to)}"] > .folder-row > .folder-link`)
          : focus;
        if (!row?.isConnected) return;
        if (document.activeElement === document.body || document.activeElement === focus) row.focus({ preventScroll: true });
        row.scrollIntoView({ block: 'nearest' });
      });
    });
  }

  function grabFolder(event: ReactPointerEvent<HTMLButtonElement>, path: string) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType !== 'mouse' || (mac && event.ctrlKey)) return;
    if (actions.busy.get() || cancelFolderDrag.current) return;
    const button = event.currentTarget;
    const scroll = directoryScroll.current;
    if (!scroll) return;
    const pointer = event.pointerId;
    const startX = event.clientX, startY = event.clientY;
    let x = startX, y = startY, lifted = false, moved = false, frame = 0, spring = 0;
    let target: FolderDrop | null = null, previewed = false;
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };

    const placementAt = (left: number, top: number): FolderDrop | null => {
      const hit = document.elementFromPoint(left, top);
      const root = hit?.closest('[data-folder-root]');
      if (root && folderName(path) && validFolderParent(path, '')) return { path: '', position: 'inside' };
      const viewport = scroll.getBoundingClientRect();
      if (left < viewport.left || left >= viewport.right || top < viewport.top || top >= viewport.bottom) return null;
      const row = hit?.closest('.folder-row') ??
        document.elementFromPoint(left, top - 2)?.closest('.folder-row') ??
        document.elementFromPoint(left, top + 2)?.closest('.folder-row');
      const destination = (row ?? hit?.closest('.tree-children'))?.parentElement?.closest<HTMLElement>('[data-folder-path]')?.dataset.folderPath;
      if (!destination || destination === path || destination.startsWith(path + '/')) return null;
      let position: FolderDrop['position'] = 'inside';
      if (row) {
        const bounds = row.getBoundingClientRect();
        const edge = bounds.height / 4;
        if (top < bounds.top + edge) position = 'before';
        else if (top >= bounds.bottom - edge) position = 'after';
      }
      const parent = position === 'inside' ? destination : folderName(destination);
      if (!validFolderParent(path, parent) || (position === 'inside' && parent === folderName(path))) return null;
      return { path: destination, position };
    };

    const paint = () => {
      frame = 0;
      const next = placementAt(x, y);
      const left = Math.min(x + 14, window.innerWidth - 248);
      const top = y + 60 < window.innerHeight ? y + 14 : y - 60;
      folderPreviewPosition.current = `translate3d(${Math.max(4, left)}px, ${Math.max(4, top)}px, 0)`;
      if (folderPreview.current) folderPreview.current.style.transform = folderPreviewPosition.current;
      if (!previewed || next?.path !== target?.path || next?.position !== target?.position) {
        previewed = true;
        target = next;
        setFolderDrag({ source: path, target, moving: true });
        window.clearTimeout(spring);
        if (next?.position === 'inside' && next.path && !expanded.has(next.path)) {
          const path = next.path;
          spring = window.setTimeout(() => setSpringFolders(previous => previous.includes(path) ? previous : [...previous, path]), 500);
        }
      }
      const view = scroll.getBoundingClientRect();
      if (x < view.left || x >= view.right || y < view.top || y >= view.bottom) return;
      const speed = y - view.top < 28 ? (y - view.top - 28) / 2 : Math.max(0, (y - view.bottom + 28) / 2);
      const previous = scroll.scrollTop;
      scroll.scrollTop += speed;
      if (scroll.scrollTop !== previous) frame = requestAnimationFrame(paint);
    };

    const finish = (drop: FolderDrop | null = null) => {
      listeners.abort();
      window.clearTimeout(hold);
      window.clearTimeout(spring);
      cancelAnimationFrame(frame);
      cancelFolderDrag.current = null;
      if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
      setFolderDrag(null);
      if (drop) placeFolder(path, drop);
      else setSpringFolders(noFolders);
    };
    const cancel = () => finish();
    const lift = () => {
      if (lifted) return;
      lifted = true;
      suppressFolderClick.current = path;
      setFolderDrag({ source: path, target: null, moving: false });
    };
    const hold = window.setTimeout(lift, 180);
    cancelFolderDrag.current = cancel;
    if (event.isTrusted) button.setPointerCapture(pointer);
    window.addEventListener('pointermove', event => {
      if (event.pointerId !== pointer) return;
      x = event.clientX;
      y = event.clientY;
      if (!moved && Math.hypot(x - startX, y - startY) < 5) return;
      moved = true;
      lift();
      if (!frame) frame = requestAnimationFrame(paint);
    }, options);
    window.addEventListener('pointerup', event => {
      if (event.pointerId === pointer) finish(moved ? placementAt(event.clientX, event.clientY) : null);
    }, options);
    window.addEventListener('pointercancel', event => { if (event.pointerId === pointer) cancel(); }, options);
    window.addEventListener('blur', cancel, { signal: listeners.signal });
    button.addEventListener('lostpointercapture', cancel, options);
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }, options);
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
            aria-label={t(open ? 'tags.collapseNamed' : 'tags.expandNamed', { tag: tag.path })}
            onClick={() => setOpenTags(previous => previous.includes(tag.path) ? previous.filter(item => item !== tag.path) : [...previous, tag.path])}>
            <ChevronRight size={12} className="chevron-indicator" /></button> : <span className="tag-disclosure" aria-hidden="true" />}
          <button type="button" className="tag-row" title={tag.path}
            aria-current={!graphOpen && listOpen && scope.kind === 'tag' && scope.value === tag.path ? 'page' : undefined}
            onClick={() => onScope({ kind: 'tag', value: tag.path })}>
            <TagIcon /><span>{tag.name}</span><small>{formatNumber(tag.count)}</small>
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
    const siblings = branches.get(parent) ?? noFolders;
    const reorderable = canReorder && siblings.length > 1;
    const draggable = canReorder && folders.length > 1;
    return siblings.map((path, index) => {
      const selected = !graphOpen && listOpen && scope.kind === 'folder' && scope.value === path;
      const childBranches = branches.get(path);
      const inside = folderNotes.get(path) ?? noNotes;
      const empty = !indexing && !childBranches?.length && !inside.length;
      const visible = expanded.has(path) || springFolders.includes(path);
      const currentParent = activePath?.startsWith(path + '/');
      const label = t('folder.actionsNamed', { name: fileName(path) });
      const selectAction = (action: FolderAction) => onFolderAction(action, path);
      const moveAction = draggable ? () => setMoveFolderFrom(path) : undefined;
      const placement = folderDrag?.target?.path === path ? folderDrag.target.position : undefined;
      const receiving = placement === 'inside';
      const FolderGlyph = visible || receiving ? FolderOpenIcon : FolderIcon;
      return <div key={path} className="folder-branch" data-folder-path={path}
        data-folder-insertion={receiving ? undefined : placement}>
        <div className={'folder-row' + (selected ? ' selected' : '')}
          data-context-target={contextFolder === path || undefined}
          data-folder-lifted={folderDrag?.source === path || undefined}
          data-folder-receiving={receiving || undefined}
          data-current-parent={currentParent || undefined} {...dropProps(path)}>
          <button type="button" className="folder-link" aria-expanded={visible} aria-current={selected ? 'page' : undefined}
            aria-description={draggable ? t('folder.reorderHint') : undefined}
            aria-keyshortcuts={reorderable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            data-folder-reorderable={draggable || undefined}
            onPointerDown={event => {
              suppressFolderClick.current = null;
              if (draggable) grabFolder(event, path);
            }}
            onKeyDown={event => {
              if (reorderable && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
                && !event.nativeEvent.isComposing && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                event.preventDefault();
                const after = event.key === 'ArrowDown';
                const target = siblings[index + (after ? 1 : -1)];
                if (target) placeFolder(path, { path: target, position: after ? 'after' : 'before' }, event.currentTarget);
              } else openContextFromKeyboard(event);
            }} onClick={event => {
              if (event.detail && suppressFolderClick.current === path) {
                suppressFolderClick.current = null;
                return;
              }
              if (!mac || !event.ctrlKey) toggleFolder(path);
            }} title={path}>
            <span className="folder-disclosure" aria-hidden="true"><ChevronRight className="chevron-indicator" /></span>
            <FolderGlyph aria-hidden="true" /><span className="folder-name">{fileName(path)}</span>
          </button>
          {actions.files && <FolderMore label={label} options={actions} onSelect={selectAction} onMove={moveAction} defer={siblings.length > 80} />}
        </div>
        {visible && (!!childBranches?.length || inside.length > 0 || empty) && <div className="tree-children">
          {childBranches?.length ? rows(path) : null}
          {noteRows(inside)}
          {empty && <p className="tree-empty">{t('nav.noNotes')}</p>}
          {inside.length > 80 && <button type="button" className="text-button tree-more"
            onClick={() => onScope({ kind: 'folder', value: path })}>{t('nav.viewAllNotes', { count: inside.length })}</button>}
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
  const dragTarget = folderDrag?.target;
  const librarySwitcher = <Menu.Root open={libraryMenu} onOpenChange={setLibraryMenu}>
    <Menu.Trigger asChild><button type="button" className="workspace-trigger" aria-label={vaultName} data-folder-root
      data-folder-receiving={dragTarget?.path === '' || undefined}
      onKeyDown={openContextFromKeyboard} onContextMenu={event => {
        event.preventDefault();
        setLibraryMenu(true);
      }} {...dropProps('')}>
      <BookMarked className="library-mark" aria-hidden="true" />
      <span className="library-name">{vaultName}</span><ChevronDown />
    </button></Menu.Trigger>
    <MenuContent align="start" side={windowsNative ? 'bottom' : 'top'}>
      <LibraryActions options={actions} onOpenVault={onOpenVault} onRevealVault={onRevealVault} onDrafts={onDrafts} onExample={onExample} />
    </MenuContent>
  </Menu.Root>;

  return <>
    {navigationVisible && <aside id="library-navigation" className={'sidebar' + (open ? ' sidebar-open' : '')}
      data-state={open ? (drawerState ?? 'open') : undefined}
      data-folder-reordering={folderDrag ? (folderDrag.moving && !dragTarget ? 'invalid' : 'active') : undefined}
      inert={open && drawerState === 'closed'}
      aria-label={t('nav.libraryNavigation')}>
      <header className="sidebar-top" data-tauri-drag-region="deep" onContextMenu={event => event.preventDefault()}>
        {windowsNative && librarySwitcher}
        <div className="sidebar-top-actions">
          <IconButton className="sidebar-action-btn" label={t('nav.hideSidebar')} shortcut={modifier + ' \\'} onClick={onToggle}>
            <SidebarIcon aria-hidden="true" />
          </IconButton>
        </div>
      </header>
      <div className="sidebar-shortcuts" onContextMenu={event => event.preventDefault()}>
        {showCreate && <div className="sidebar-create">
          <button className="sidebar-shortcut" type="button" onClick={onNewNote}
            aria-keyshortcuts={mac ? 'Meta+N' : 'Control+N'} title={`${t('note.new')} (${modifier} N)`}>
            <NewNoteIcon aria-hidden="true" /><span>{t('note.new')}</span><kbd aria-hidden="true">{modifier} N</kbd>
          </button>
          <TemplateMenu templates={templates} onTemplate={onTemplate} />
        </div>}
        <button ref={directorySearch} className="sidebar-shortcut sidebar-search" type="button" aria-haspopup="dialog" disabled={!vault} onClick={event => onSearch(event.currentTarget)}
          aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'} title={`${t('search.notes')} (${modifier} K)`}>
          <SearchIcon aria-hidden="true" /><span>{t('search.notes')}</span><kbd aria-hidden="true">{modifier} K</kbd>
        </button>
      </div>
      <ContextMenu.Root onOpenChange={open => { if (open) setContextFolder(nextContextFolder.current); }}>
        <ContextMenu.Trigger asChild>
          <div className="sidebar-scroll" onPointerDownCapture={event => contextTarget(event.target)} ref={directoryScroll}
            onScroll={event => { directoryOffset.current = event.currentTarget.scrollTop; }}
            onKeyDown={event => walkRows(event, '.sidebar-nav-item, .note-row, .folder-link, .tag-row')}
            onContextMenu={event => {
              contextTarget(event.target);
              if (event.target instanceof Element && event.target.closest('.note-row-shell, .sidebar-nav-item, .tag-row')) {
                event.preventDefault();
              }
            }}>
            <nav className="sidebar-nav" aria-label={t('nav.quickNavigation')}>
              {mainScopes.map(({ kind, name, icon: Icon }) => (
                <button type="button" key={kind} className="sidebar-nav-item"
                  aria-current={!graphOpen && listOpen && scope.kind === kind ? 'page' : undefined}
                  onClick={() => onScope({ kind })}>
                  <Icon aria-hidden="true" /><span>{t(name)}</span>
                </button>
              ))}
              <button type="button" className="sidebar-nav-item"
                aria-current={graphOpen ? 'page' : undefined} disabled={!vault} onClick={onGraph}>
                <GraphIcon aria-hidden="true" /><span>{t('relations.title')}</span>
              </button>
            </nav>
            <div className="sidebar-divider" role="separator" />
            {vault && <div className="sidebar-files">
              <div className="sidebar-section-label">{t('nav.files')}</div>
              {canNewFolder && folders.length > 0 && <IconButton label={t('note.newFolder')} onClick={onFolder}><NewFolderIcon /></IconButton>}
              <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton label={t('nav.folderTreeActions')}><MoreIcon aria-hidden="true" /></IconButton>
                </Menu.Trigger>
                <MenuContent><TreeActions {...treeActionsProps} /></MenuContent>
              </Menu.Root>
            </div>}
            <div className="folder-tree">{rows('')}
              {noteRows(rootNotes)}
              {rootNotes.length > 80 && <button type="button" className="text-button tree-more"
                onClick={() => onScope({ kind: 'all' })}>{t('nav.showAllNotes')}</button>}
              {!folders.length && !indexing && vault?.writable &&
                <button className="folder-link create-folder-link" onClick={onFolder}><NewFolderIcon size={16} />{t('note.newFolder')}</button>}
            </div>
            {tags.length > 0 && <section className="sidebar-tags">
              <div className="sidebar-section-label">{t('common.tags')}</div>
              <div className="tag-nav">{tagRows(tags, 0)}</div>
            </section>}
          </div>
        </ContextMenu.Trigger>
        <ContextMenuContent label={contextFolder ? t('folder.actionsNamed', { name: fileName(contextFolder) }) : t('nav.folderTreeActions')}>
          {contextFolder ? <FolderActions options={actions} onSelect={action => onFolderAction(action, contextFolder)}
            onMove={canReorder && folders.length > 1 ? () => setMoveFolderFrom(contextFolder) : undefined} context />
            : <TreeActions {...treeActionsProps} context />}
        </ContextMenuContent>
      </ContextMenu.Root>
      {updateCard}
      <div className="sidebar-footer" onContextMenu={event => {
        if (!(event.target instanceof Element && event.target.closest('.workspace-trigger'))) event.preventDefault();
      }}>
        {isExample && <button className="open-vault" type="button" onClick={onOpenVault}><FolderOpenIcon size={16} />{t('library.openFolder')}</button>}
        <div className="sidebar-footer-row">
          {!windowsNative && librarySwitcher}
          <IconButton className="sidebar-settings" label={t('settings.title')} shortcut={modifier + ' ,'}
            onClick={onSettings}><SettingsIcon />{windowsNative && <span>{t('settings.title')}</span>}</IconButton>
        </div>
      </div>
    </aside>}
    {folderDrag?.moving && createPortal(<div ref={folderPreview} className="folder-drag-preview" aria-hidden="true"
      data-available={!!dragTarget} style={{ transform: folderPreviewPosition.current }}>
      <FolderIcon aria-hidden="true" />
      <div><strong>{fileName(folderDrag.source)}</strong><small>{dragTarget
        ? dragTarget.path ? t(dragTarget.position === 'inside' ? 'folder.dropInside'
          : dragTarget.position === 'before' ? 'folder.dropBefore' : 'folder.dropAfter', { name: fileName(dragTarget.path) })
          : t('folder.dropRoot')
        : t('folder.dropUnavailable')}</small></div>
    </div>, document.body)}
    {moveFolderFrom !== null && <FolderPicker title={t('note.moveTo')} description={moveFolderFrom} root={vaultName}
      folders={folders.filter(path => path !== moveFolderFrom && !path.startsWith(moveFolderFrom + '/'))}
      current={folderName(moveFolderFrom)} unavailable={path => !validFolderParent(moveFolderFrom, path)}
      onClose={() => setMoveFolderFrom(null)} onPick={path => {
        setMoveFolderFrom(null);
        placeFolder(moveFolderFrom, { path, position: 'inside' });
      }} />}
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
  useLocale();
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
            // WebKit leaves a clicked button unfocused, so the next arrow key would miss the list.
            if (event.detail === 1) event.currentTarget.focus({ preventScroll: true });
            onSelect(note.path, { modifier: mac ? event.metaKey : event.ctrlKey, shift: event.shiftKey,
              edit: event.detail === 0 || event.detail === 2 });
          }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onSelect(note.path, { middle: true }); } }}
          onKeyDown={openContextFromKeyboard}>
          {date === undefined && <NoteIcon size={15} className="note-row-icon" />}
          <span className="note-label">
            <span className="note-title">{title}</span>
            {(location || date) && <span className="note-location">{[date, location].filter(Boolean).join(' · ')}</span>}
          </span>
          {favorite && <FavoriteIcon size={12} className="note-star" aria-label={t('nav.favorites')} />}
          {checked && <Check className="note-check" aria-hidden="true" />}
        </button>
        {reached && <Menu.Root>
          <Menu.Trigger asChild>
            <IconButton className="note-row-more" label={t('note.actionsNamed', { title })}><MoreIcon size={16} /></IconButton>
          </Menu.Trigger>
          <MenuContent><NoteActions note={note} favorite={favorite} options={actions} /></MenuContent>
        </Menu.Root>}
      </div>
    </ContextMenu.Trigger>
    <ContextMenuContent label={t('note.actionsNamed', { title })}>
      <NoteActions note={note} favorite={favorite} options={actions} context />
    </ContextMenuContent>
  </ContextMenu.Root>;
});

const noteRowHeight = 52;
const overscanRows = 6;

// The target row can be far outside the mounted window.
function revealRow(area: HTMLElement, index: number) {
  const top = index * noteRowHeight + area.firstElementChild!.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop;
  if (top < area.scrollTop - noteRowHeight || top > area.scrollTop + area.clientHeight + noteRowHeight) {
    area.scrollTop = top - (area.clientHeight - noteRowHeight) / 2;
  } else if (top < area.scrollTop) area.scrollTop = top;
  else if (top + noteRowHeight > area.scrollTop + area.clientHeight) area.scrollTop = top + noteRowHeight - area.clientHeight;
}

export const NoteList = memo(function NoteList({ notes, scope, activePath, favorites, indexing, skipped, visible, inert, swapMotion, onNew, onSelect, actions, showCreate, templates, onTemplate, onBulk, onShowAll, onClose, showSidebarToggle, onToggleSidebar }: {
  notes: Note[]; scope: Scope; activePath?: string; favorites: string[]; indexing: boolean; skipped: number; visible: boolean; inert: boolean; swapMotion?: boolean;
  onNew: () => void; onSelect: (path: string, click: RowClick) => void;
  actions: NoteActionOptions;
  showCreate: boolean; templates: Note[]; onTemplate: (path: string) => void;
  onBulk: (action: BulkAction, paths: string[]) => void;
  onShowAll?: () => void; onClose?: () => void; showSidebarToggle?: boolean; onToggleSidebar?: () => void;
}) {
  const spring = useSpringOpen(() => onToggleSidebar?.());
  const [selection, setSelection] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  useEffect(() => {
    setSelection(previous => previous.length ? [] : previous);
    anchor.current = null;
  }, [scope, visible, activePath]);
  const [sort, setSort] = useStored<'date' | 'name'>('nolora.list-sort', 'date', isSort);
  const [offset, setOffset] = useState(0);
  const [height, setHeight] = useState(0);
  const [focused, setFocused] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const scrollOffset = useRef(0);
  const lastReveal = useRef<{ path: string; top: number } | null>(null);
  const title = scopeName(scope);
  const scopeValue = 'value' in scope ? scope.value : undefined;
  const sorted = useSortedNotes(visible ? notes : noNotes, sort, scope.kind === 'recent', compareNotes);
  // Duplicate titles depend on titles and paths alone, which the shape stands for.
  const shape = shapeOf(notes);
  const locale = useLocale();
  const locations = useMemo(() => visible ? duplicateLocations(shape) : null, [shape, visible, locale]);
  const pinned = useMemo(() => new Set(favorites), [favorites]);
  useLayoutEffect(() => {
    lastReveal.current = null;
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
  const present = useMemo(() => {
    const positions = new Map<string, number>();
    sorted.forEach((note, index) => positions.set(note.path, index));
    return positions;
  }, [sorted]);
  const activeIndex = activePath ? present.get(activePath) : undefined;
  useLayoutEffect(() => {
    const area = list.current;
    if (!area || !activePath || activeIndex === undefined) {
      lastReveal.current = null;
      return;
    }
    // A save can move the note after the list reopens. Respect a scroll made since navigation.
    const last = lastReveal.current;
    if (last?.path === activePath && area.scrollTop !== last.top) return;
    revealRow(area, activeIndex);
    lastReveal.current = { path: activePath, top: area.scrollTop };
    scrollOffset.current = area.scrollTop;
    setOffset(area.scrollTop);
  }, [activePath, activeIndex, scope.kind, scopeValue, sort]);
  useEffect(() => {
    setSelection(previous => previous.every(path => present.has(path)) ? previous : previous.filter(path => present.has(path)));
    if (anchor.current && !present.has(anchor.current)) anchor.current = null;
  }, [present]);
  const chosen = useMemo(() => selection.filter(path => present.has(path)), [selection, present]);
  const choice = useMemo(() => new Set(chosen), [chosen]);
  if (!visible) return null;
  const canCreate = actions.writable || !actions.files;
  const EmptyIcon = scope.kind === 'folder' ? FolderIcon : scope.kind === 'tag' ? TagIcon
    : mainScopes.find(item => item.kind === scope.kind)?.icon ?? NoteIcon;
  const selectionLabel = chosen.length ? t('note.selectedCount', { count: chosen.length }) : '';

  function clearSelection() {
    if (document.activeElement?.closest('.selection-bar')) {
      const row = list.current?.querySelector<HTMLElement>('.note-row.active') ?? list.current?.querySelector<HTMLElement>('.note-row.checked');
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
    }
    anchor.current = null;
    if (selection.length) setSelection([]);
  }

  function pick(path: string, click: RowClick) {
    if (click.middle) { onSelect(path, click); return; }
    const start = anchor.current ?? activePath;
    if (click.shift && start) {
      const from = sorted.findIndex(note => note.path === start), to = sorted.findIndex(note => note.path === path);
      if (from >= 0 && to >= 0) {
        anchor.current = start;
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
    clearSelection();
    onSelect(path, click);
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
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!(event.target instanceof HTMLElement) || !event.target.matches('.note-row')) return;
    const index = Number(event.target.closest<HTMLElement>('[data-note-index]')?.dataset.noteIndex);
    const dest = event.key === 'Home' ? 0 : event.key === 'End' ? sorted.length - 1 :
      event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : -1;
    if (dest < 0 || dest >= sorted.length) return;
    event.preventDefault();
    if (event.shiftKey) {
      anchor.current ??= sorted[index].path;
      pick(sorted[dest].path, { shift: true });
    }
    const area = event.currentTarget;
    revealRow(area, dest);
    flushSync(() => setOffset(area.scrollTop));
    area.querySelector<HTMLElement>('[data-note-index="' + dest + '"] .note-row')?.focus({ preventScroll: true });
  }
  const now = new Date();
  return <section className="note-list" aria-label={title} inert={inert} data-swap={swapMotion ? 'right' : undefined}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !chosen.length || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      clearSelection();
    }}>
    <header className="list-header" data-tauri-drag-region="deep">
      {showSidebarToggle && onToggleSidebar && (
        <IconButton className="list-sidebar-toggle" label={t('nav.showSidebar')} shortcut={modifier + ' \\'} onClick={onToggleSidebar} {...spring}>
          <SidebarIcon aria-hidden="true" />
        </IconButton>
      )}
      {chosen.length > 0 ? <div className="selection-bar" role="toolbar" aria-label={t('nav.actionsForSelectedNotes')}>
        <span role="status" title={selectionLabel}>
          <span>{selectionLabel}</span><b>{formatNumber(chosen.length)}</b>
        </span>
        {actions.files && actions.writable && <IconButton label={t('nav.move')} onClick={() => onBulk('move', chosen)}><MoveFolderIcon /></IconButton>}
        <IconButton label={t('nav.favorite')} onClick={() => onBulk('favorite', chosen)}><FavoriteIcon /></IconButton>
        {actions.files && actions.writable && <IconButton className="danger" label={t('nav.moveTrash')} onClick={() => onBulk('trash', chosen)}><TrashIcon /></IconButton>}
        <IconButton label={t('nav.clearSelection')} shortcut="Esc" onClick={clearSelection}><CloseIcon /></IconButton>
      </div> : <>
        <div className="list-title">
          <h2 title={title}>{title}</h2>
          <div className="list-count">{indexing ? t('nav.indexing') : t('note.count', { count: notes.length })}
            {skipped > 0 && <span title={t('nav.skippedItems', { count: skipped })}> · {t('nav.skippedCount', { count: skipped })}</span>}
          </div>
        </div>
        <div className="list-actions">
          <Menu.Root>
            <Menu.Trigger asChild><IconButton label={t(windowsNative ? 'nav.listOptions' : 'nav.sort')}>
              {windowsNative ? <MoreIcon /> : <ArrowDownWideNarrow size={17} />}
            </IconButton></Menu.Trigger>
            <MenuContent>
              {windowsNative && <Menu.Label className="menu-label">{t('nav.sort')}</Menu.Label>}
              <MenuItem icon={<RecentNotesIcon size={16} />} selected={sort === 'date'} onSelect={() => setSort('date')}>{t('nav.sortModified')}</MenuItem>
              <MenuItem icon={<ArrowDownAZ size={16} />} selected={sort === 'name'} onSelect={() => setSort('name')}>{t('nav.sortTitle')}</MenuItem>
              {windowsNative && onClose && <>
                <Menu.Separator className="menu-separator" />
                <MenuItem icon={<PanelLeftClose />} onSelect={onClose}>{t('nav.closeList')}</MenuItem>
              </>}
            </MenuContent>
          </Menu.Root>
          {canCreate && showCreate && <div className="list-create">
            <IconButton label={t('note.new')} shortcut={modifier + ' N'} className="new-note" onClick={onNew}>
              {windowsNative ? <><Plus /><span>{t('note.newShort')}</span></> : <NewNoteIcon />}
            </IconButton>
            <TemplateMenu templates={templates} onTemplate={onTemplate} />
          </div>}
          {!windowsNative && onClose && <IconButton label={t('nav.closeList')} onClick={onClose}><CloseIcon size={15} /></IconButton>}
        </div>
      </>}
    </header>
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild disabled={!canCreate || !(scope.kind === 'all' || scope.kind === 'folder')}>
        <div className="note-rows" ref={list} onScroll={event => {
          scrollOffset.current = event.currentTarget.scrollTop;
          setOffset(scrollOffset.current);
        }} onKeyDown={navigate} onClick={event => {
          if (chosen.length && event.target === event.currentTarget) clearSelection();
        }} onBlurCapture={event => {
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
                  onSelect={pick} location={locations?.get(note.path) ?? (scope.kind !== 'folder' ? fileName(folderName(note.path)) : '')}
                  date={modifiedLabel(note.modified, now)} checked={choice.has(note.path)} />
              </div>;
            })}
          </div>
          {!notes.length && !indexing && <div className="list-empty">
            <EmptyIcon size={24} /><p>{scope.kind === 'favorites' ? t('nav.thereNoFavoriteNotesYet') : scope.kind === 'recent' ? t('nav.noNotesHaveBeenOpenedYet') : t('nav.thereNoNotesHereYet')}</p>
            {onShowAll && <button type="button" className="text-button" onClick={onShowAll}>{t('nav.showAllNotes')}</button>}
          </div>}
        </div>
      </ContextMenu.Trigger>
      <ContextMenuContent label={t('note.actionsNamed', { title })}>
        <MenuItem context icon={<NewNoteIcon />} onSelect={onNew}>{t('note.new')}</MenuItem>
      </ContextMenuContent>
    </ContextMenu.Root>
  </section>;
});
