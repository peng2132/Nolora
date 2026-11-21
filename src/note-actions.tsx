import { Fragment } from 'react';
import { FolderOpen, Link2, PencilLine, Star, StarOff, Trash2 } from 'lucide-react';
import { mac } from './desktop';
import { ContextMenu, Menu, MenuItem } from './ui';
import { folderName, noteName, type Note } from './types';

export type NoteTarget = Pick<Note, 'path' | 'title' | 'revision'>;
export type NoteAction = 'favorite' | 'link' | 'rename' | 'reveal' | 'trash';

export interface NoteActionOptions {
  files: boolean;
  writable: boolean;
  busy: boolean;
  select(action: NoteAction, target: NoteTarget): void;
}

export function NoteActions({ note, favorite, options, context = false }: {
  note: NoteTarget;
  favorite: boolean;
  options: NoteActionOptions;
  context?: boolean;
}) {
  const Divider = context ? ContextMenu.Separator : Menu.Separator;
  const rows = [
    { action: 'favorite', label: favorite ? '取消收藏' : '收藏笔记', icon: favorite ? StarOff : Star },
    { action: 'link', label: '复制 Markdown 链接', icon: Link2 },
    { action: 'rename', label: '重命名文件…', icon: PencilLine },
    { action: 'reveal', label: mac ? '在访达中显示' : '在文件管理器中显示', icon: FolderOpen },
    { action: 'trash', label: '移到废纸篓…', icon: Trash2 },
  ] as const;
  return rows.slice(0, options.files ? rows.length : 2).map(({ action, label, icon: Icon }) => (
    <Fragment key={action}>
      {(action === 'rename' || action === 'trash') && <Divider className="menu-separator" />}
      <MenuItem context={context} danger={action === 'trash'} icon={<Icon />} textValue={label}
        disabled={options.busy || ((action === 'rename' || action === 'trash') && !options.writable)}
        onSelect={() => options.select(action, note)}>
        {label}
      </MenuItem>
    </Fragment>
  ));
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
