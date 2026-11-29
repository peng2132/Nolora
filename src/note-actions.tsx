import { t } from './i18n';
import { Fragment, useEffect, useRef, useSyncExternalStore, type DragEvent } from 'react';
import { mac } from './desktop';
import {
  FavoriteIcon, LinkIcon, MoveFolderIcon, NewTabIcon, RenameIcon, RevealIcon, TrashIcon, UnfavoriteIcon,
} from './icons';
import { ContextMenu, Menu, MenuItem } from './ui';
import { folderName, noteName, type Note } from './types';

export type NoteTarget = Pick<Note, 'path' | 'title' | 'revision'>;
export type NoteAction = 'tab' | 'favorite' | 'link' | 'rename' | 'move' | 'reveal' | 'trash';

/**
 * Whether an operation is running. Menus read it when they open and follow it while they are
 * open; the rows they belong to do not, so switching notes does not re-render every row twice.
 */
export interface BusySignal {
  get(): boolean;
  set(value: boolean): void;
  subscribe(listener: () => void): () => void;
}

export function createBusySignal(): BusySignal {
  let busy = false;
  const listeners = new Set<() => void>();
  return {
    get: () => busy,
    set(value) {
      if (busy === value) return;
      busy = value;
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const useBusy = (signal: BusySignal) => useSyncExternalStore(signal.subscribe, signal.get);

export interface NoteActionOptions {
  files: boolean;
  writable: boolean;
  busy: BusySignal;
  select(action: NoteAction, target: NoteTarget): void;
  /** Moves a note into a folder ('' is the library itself), as dropping it there does. */
  move(target: NoteTarget, folder: string): void;
}

export function NoteActions({ note, favorite, options, actions, context = false }: {
  note: NoteTarget;
  favorite: boolean;
  options: NoteActionOptions;
  actions?: readonly NoteAction[];
  context?: boolean;
}) {
  const busy = useBusy(options.busy);
  const Divider = context ? ContextMenu.Separator : Menu.Separator;
  const rows = [
    { action: 'tab', label: t('tab.openInNew'), icon: NewTabIcon },
    { action: 'favorite', label: favorite ? t('note.removeFromFavorites') : t('note.addNoteFavorites'), icon: favorite ? UnfavoriteIcon : FavoriteIcon },
    { action: 'link', label: t('note.copyMarkdownLink'), icon: LinkIcon },
    { action: 'rename', label: t('note.renameFileLabel'), icon: RenameIcon },
    { action: 'move', label: t('nav.move'), icon: MoveFolderIcon },
    { action: 'reveal', label: mac ? t('common.revealInFinder') : t('common.revealInFileManager'), icon: RevealIcon },
    { action: 'trash', label: t('nav.moveTrash'), icon: TrashIcon },
  ] as const;
  return rows.slice(0, options.files ? rows.length : 3).filter(({ action }) => !actions || actions.includes(action)).map(({ action, label, icon: Icon }) => (
    <Fragment key={action}>
      {!actions && (action === 'favorite' || action === 'rename' || action === 'trash') && <Divider className="menu-separator" />}
      <MenuItem context={context} danger={action === 'trash'} icon={<Icon />} textValue={label}
        disabled={busy || ((action === 'rename' || action === 'move' || action === 'trash') && !options.writable)}
        onSelect={() => options.select(action, note)}>
        {label}
      </MenuItem>
    </Fragment>
  ));
}

// A note being dragged to a folder. The drag carries only this marker type: the note itself is kept
// here, because a page may not read drag data before the drop, and the folder under the pointer has
// to know earlier whether it is the note's own.
const noteDrag = 'application/x-nolora-note';
let dragged: NoteTarget | null = null;

export function startNoteDrag(event: DragEvent, note: NoteTarget) {
  dragged = { path: note.path, title: note.title, revision: note.revision };
  event.dataTransfer.setData(noteDrag, note.path);
  event.dataTransfer.effectAllowed = 'move';
}

/** The note a drag event carries, or null for any other drag (files, text, images). */
export const draggedNote = (event: DragEvent) => Array.from(event.dataTransfer.types).includes(noteDrag) ? dragged : null;

/**
 * Props for a control that reveals the folders (「显示侧边栏」): resting a dragged note on it for a
 * moment opens the sidebar, so a note dragged from the list has a folder to land on.
 */
export function useSpringOpen(open: () => void) {
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const cancel = () => { window.clearTimeout(timer.current); timer.current = 0; };
  return {
    onDragOver(event: DragEvent) {
      if (!draggedNote(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'none';
      if (!timer.current) timer.current = window.setTimeout(() => { timer.current = 0; open(); }, 550);
    },
    onDragLeave: cancel,
    onDrop: cancel,
  };
}

/** Accepts the drag when it carries a note that is not already in `folder`, and returns that note. */
export function noteDropTarget(event: DragEvent, folder: string) {
  const note = draggedNote(event);
  if (!note || folderName(note.path) === folder) return null;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  return note;
}

export function markdownLink(note: NoteTarget, openPath?: string) {
  const from = openPath ? folderName(openPath).split('/').filter(Boolean) : [];
  const destination = note.path.split('/');
  let shared = 0;
  while (shared < from.length && shared < destination.length - 1 && from[shared] === destination[shared]) shared++;
  const relative = [...Array(from.length - shared).fill('..'), ...destination.slice(shared).map(encodeURIComponent)].join('/');
  const label = (note.title || noteName(note.path)).replace(/[\r\n]+/g, ' ').replace(/[\\\[\]]/g, '\\$&');
  return '[' + label + '](<' + relative + '>)';
}
