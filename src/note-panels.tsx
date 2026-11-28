import type { EditorView } from '@codemirror/view';
import { BacklinksPanel, PanelTabs, type PanelKind } from './backlinks-panel';
import { EditorOutline } from './editor-outline';
import type { Note } from './types';

/**
 * The panel beside the note: its outline or its backlinks. In reading mode the outline belongs to
 * the reading view (it follows the rendered headings), so only the backlinks are drawn here.
 */
export function NotePanel({ kind, onKind, reading, session, path, notes, title, writable, view, onOpen, notify }: {
  kind: PanelKind | ''; onKind: (kind: PanelKind | '') => void; reading: boolean;
  session: string; path: string; notes: Note[]; title: string; writable: boolean;
  view: () => EditorView | null; onOpen: (path: string, line?: number) => void; notify: (message: string) => void;
}) {
  if (!kind || (reading && kind === 'outline')) return null;
  const header = <PanelTabs kind={kind} onKind={onKind} />;
  return kind === 'outline' ? <EditorOutline view={view} header={header} />
    : <BacklinksPanel key={path} session={session} path={path} notes={notes} title={title} writable={writable}
      header={header} onOpen={onOpen} notify={notify} />;
}

/** Whether the note view lays a panel out beside the text. */
export const showsPanel = (kind: PanelKind | '', reading: boolean) => !!kind && !(reading && kind === 'outline');
