import { t } from './i18n';
import { useId } from 'react';
import type { EditorView } from '@codemirror/view';
import { BacklinksPanel } from './backlinks-panel';
import { EditorOutline } from './editor-outline';
import { CloseIcon, LinkIcon, OutlineIcon } from './icons';
import { IconButton } from './ui';
import type { Note } from './types';

export type PanelKind = 'outline' | 'backlinks';
export const isPanel = (value: unknown): value is PanelKind | '' => value === 'outline' || value === 'backlinks' || value === '';

export function NotePanel({ kind, onClose, reading, onReadOutlineHost, session, path, notes, title, writable, view, onOpen, notify }: {
  kind: PanelKind | ''; onClose: () => void; reading: boolean;
  onReadOutlineHost: (host: HTMLDivElement | null) => void;
  session: string; path: string; notes: Note[]; title: string; writable: boolean;
  view: () => EditorView | null; onOpen: (path: string, line?: number) => void; notify: (message: string) => void;
}) {
  const id = useId();
  if (!kind) return null;
  const outline = kind === 'outline';
  const Icon = outline ? OutlineIcon : LinkIcon;

  return <aside className="note-side-panel" aria-labelledby={id}>
    <div className="note-panel-header">
      <h2 className="note-panel-title" id={id}><Icon size={14} aria-hidden="true" />{outline ? t('editor.outline') : t('editor.backlinks')}</h2>
      <IconButton label={t('editor.closeSidebar')} onClick={onClose}><CloseIcon size={15} /></IconButton>
    </div>
    <div key={kind} className="note-panel-body">
      {outline ? (reading ? <div className="note-outline" ref={onReadOutlineHost} /> : <EditorOutline view={view} />)
        : <BacklinksPanel key={path} session={session} path={path} notes={notes} title={title} writable={writable}
          onOpen={onOpen} notify={notify} />}
    </div>
  </aside>;
}
