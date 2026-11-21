import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';
import type {
  Batch, Catalog, Commit, DirectoryPage, Draft, NoteDocument, Preferences, Problem, Relations, SearchMode, Snapshot, Workspace,
} from './types';
import { exampleCatalog, exampleDocument, exampleSession, exampleWorkspace } from './examples';
import { folderName, noteName } from './types';

export const native = isTauri();
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const modifier = mac ? '⌘' : 'Ctrl';

export function enableMacTitlebarDrag() {
  if (!native || !mac) return;

  const region = '[data-tauri-drag-region]';
  const interactive = 'button,a,input,textarea,select,label,summary,[contenteditable]:not([contenteditable="false"]),[tabindex]:not([tabindex="-1"])';
  let start: { x: number; y: number } | undefined;
  const reset = () => { start = undefined; };

  window.addEventListener('mousedown', event => {
    reset();
    const target = event.target;
    if (event.button !== 0 || event.detail !== 1 || !(target instanceof Element)) return;
    const header = target.closest(region);
    const mode = header?.getAttribute('data-tauri-drag-region');
    const control = target.closest(interactive);
    if (!header || mode === 'false' || (mode !== 'deep' && header !== target)
      || (control && header.contains(control))) return;

    // Keep Tauri's double-click handling and defer movement until there is a drag.
    event.preventDefault();
    event.stopImmediatePropagation();
    start = { x: event.screenX, y: event.screenY };
  }, true);

  window.addEventListener('mousemove', event => {
    if (!start) return;
    if (event.buttons !== 1) {
      reset();
      return;
    }
    if (Math.hypot(event.screenX - start.x, event.screenY - start.y) < 3) return;
    reset();
    void invoke('drag_titlebar').catch(console.error);
  });
  window.addEventListener('mouseup', reset, true);
  window.addEventListener('blur', reset);
}

const local = (sessionId: string) => sessionId === exampleSession;
const request = <T>(command: string, sessionId: string, args = {}) => invoke<T>(command, { sessionId, ...args });

export const desktop = {
  async restore(): Promise<Workspace> {
    if (!native) return exampleWorkspace();
    const restored = await invoke<Workspace>('restore_workspace');
    return restored.vault ? restored : { ...exampleWorkspace(), notice: restored.notice };
  },
  openVault: () => invoke<Workspace | null>('open_vault'),
  closeVault: () => invoke<void>('close_vault'),
  finishClose: () => invoke<void>('finish_close'),
  copyText: (text: string) => native ? writeText(text) : navigator.clipboard.writeText(text),
  pasteText: () => native ? readText() : navigator.clipboard.readText(),
  catalog: (id: string) => local(id) ? Promise.resolve(exampleCatalog()) : request<Catalog>('catalog', id),
  async relations(id: string): Promise<Relations> {
    if (!local(id)) return request<Relations>('note_relations', id);
    const notes = exampleCatalog().notes;
    const names = new Map(notes.map((note, index) => [noteName(note.path), index]));
    const edges: Relations['edges'] = [];
    notes.forEach((note, source) => {
      const targets = new Set(note.links.map(link => names.get(noteName(link.target.split('#')[0]))));
      for (const target of targets) {
        if (target !== undefined && target !== source) edges.push([source, target]);
      }
    });
    return { nodes: notes.map(({ path, title }) => ({ path, title })), edges };
  },
  directory: (id: string, path: string, after = 0) => {
    if (!local(id)) return request<DirectoryPage>('list_dir', id, { path, after });
    const catalog = exampleCatalog();
    return Promise.resolve({
      notes: catalog.notes.filter(note => folderName(note.path) === path),
      folders: catalog.folders.filter(folder => folderName(folder) === path),
      next: null,
    });
  },
  refresh: (id: string) => local(id) ? Promise.resolve() : request<void>('refresh_library', id),
  read: (id: string, path: string, draftId?: string) => local(id)
    ? Promise.resolve(exampleDocument(path)) : request<NoteDocument>('read_doc', id, { path, draftId }),
  revision: (id: string, path: string) => request<string | null>('disk_revision', id, { path }),
  checkpoint: (id: string, snapshot: Snapshot) => request<void>('checkpoint_draft', id, { snapshot }),
  save: (id: string, snapshot: Snapshot) => request<Commit>('save_doc', id, { snapshot }),
  confirm: (id: string, draftId: string, commitId: string) => request<void>('confirm_save', id, { draftId, commitId }),
  drafts: (id: string) => request<Draft[]>('list_drafts', id),
  discard: (id: string, draftId: string, editSeq: number) => request<void>('resolve_draft', id, { draftId, editSeq }),
  createFolder: (id: string, path: string) => request<void>('create_folder', id, { path }),
  changeFolder: (id: string, path: string, to: string | null) => request<Problem | null>('change_folder', id, { path, to }),
  rename: (id: string, path: string, to: string, revision: string) =>
    request<NoteDocument>('rename_doc', id, { path, to, revision }),
  trash: (id: string, path: string, revision: string) => request<void>('trash_doc', id, { path, revision }),
  favorite: (id: string, path: string) => request<Preferences>('toggle_favorite', id, { path }),
  startSearch: (id: string, queryId: string, mode: SearchMode, query: string) =>
    request<void>('start_search', id, { queryId, mode, query }),
  nextMatches: (id: string, queryId: string) => request<Batch>('next_matches', id, { queryId }),
  cancelSearch: (id: string, queryId: string) => request<void>('cancel_search', id, { queryId }),
  render: (id: string, path: string, editSeq: number, text: string) =>
    request<{ path: string; editSeq: number; html: string }>('render_preview', id, { path, editSeq, text }),
  asset: (id: string, path: string, target: string) =>
    request<{ mime: string; base64: string }>('resolve_asset', id, { path, target }),
  pickImage: (id: string, path: string) => request<string | null>('pick_block_image', id, { path }),
  resolveLink: async (id: string, path: string, target: string, wiki: boolean) => {
    if (!local(id)) return request<string>('resolve_link', id, { path, target, wiki });
    if (target.startsWith('#')) return path;
    const name = noteName(decodeURI(target.split('#')[0]));
    const note = exampleCatalog().notes.find(note => noteName(note.path) === name);
    if (!note) throw new Error('找不到「' + name + '」');
    return note.path;
  },
  openExternal: async (url: string) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) throw new Error('此链接无法打开');
    if (native) await invoke('open_external', { url });
    else window.open(url, '_blank', 'noopener,noreferrer');
  },
  reveal: (id: string, path: string) => request<void>('reveal_doc', id, { path }),
  revealFolder: (id: string, path: string) => request<void>('reveal_folder', id, { path }),
  onLibrary: (callback: (id: string) => void) => native
    ? listen<string>('library-changed', event => callback(event.payload)) : Promise.resolve(() => {}),
  onClose: (callback: () => void) => native
    ? listen('request-close', callback) : Promise.resolve(() => {}),
};
