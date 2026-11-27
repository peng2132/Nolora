import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { readText, writeImage, writeText } from '@tauri-apps/plugin-clipboard-manager';
import type {
  BackupResult, Batch, Catalog, Commit, DirectoryPage, Draft, NoteDocument, Preferences, Problem,
  Relations, SearchMode, Snapshot, VaultStats, Workspace,
} from './types';
import { exampleCatalog, exampleDocument, exampleSession, exampleWorkspace } from './examples';
import { base64ToBytes, bytesToBase64, storeNoteImage } from './image-bed';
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
  copyImage: async (blob: Blob) => {
    if (native) {
      await writeImage(new Uint8Array(await blob.arrayBuffer()));
      return;
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error('当前环境不支持复制图片到剪贴板');
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  },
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
  pickImage: async (
    id: string,
    path: string,
    onNotice?: (message: string) => void,
    onUploading?: (name: string) => ((target: string | null) => void) | void,
  ): Promise<string | null> => {
    let fileBlob: Blob;
    let fileName: string;
    if (native && !local(id)) {
      const picked = await request<{ name: string; mime: string; base64: string } | null>('pick_local_image', id);
      if (!picked) return null;
      const bytes = base64ToBytes(picked.base64);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      fileBlob = new Blob([copy.buffer], { type: picked.mime });
      fileName = picked.name;
    } else {
      const file = await new Promise<File | null>(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/*';
        input.style.display = 'none';
        let settled = false;
        const finish = (value: File | null) => {
          if (settled) return;
          settled = true;
          input.remove();
          resolve(value);
        };
        input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true });
        input.addEventListener('cancel', () => finish(null), { once: true });
        document.body.append(input);
        input.click();
      });
      if (!file) return null;
      fileBlob = file;
      fileName = file.name;
    }
    const finishPlaceholder = onUploading?.(fileName);
    try {
      const url = await desktop.saveImage(id, path, fileBlob, fileName, onNotice);
      finishPlaceholder?.(url);
      return url;
    } catch (error) {
      finishPlaceholder?.(null);
      throw error;
    }
  },
  saveImage: async (
    id: string,
    path: string,
    blob: Blob,
    name?: string,
    onNotice?: (message: string) => void,
  ): Promise<string> => {
    const saveLocal = async (file: Blob, renamedFilename: string): Promise<string> => {
      if (!native || local(id)) return URL.createObjectURL(file);
      const bytesBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      return request<string>('save_image_asset', id, { path, bytesBase64, name: renamedFilename });
    };
    const result = await storeNoteImage(blob, name, saveLocal);
    if (result.remote) {
      onNotice?.(`已上传图片到图床（${result.filename}）`);
    } else if (result.fallbackError) {
      onNotice?.(`图床上传失败（${result.fallbackError}），已自动保存到本地`);
    }
    return result.url;
  },
  vaultStats: async (id: string): Promise<VaultStats> => {
    if (!native || local(id)) {
      const catalog = exampleCatalog();
      const totalBytes = catalog.notes.reduce((sum, note) => sum + new Blob([exampleDocument(note.path).text]).size, 0);
      return {
        path: '内置示例笔记库（内存模式）',
        assetsDir: 'assets/',
        notes: catalog.notes.length,
        folders: catalog.folders.length,
        images: 0,
        totalBytes,
        orphanImages: 0,
      };
    }
    return request<VaultStats>('vault_stats', id);
  },
  backupVault: (id: string) => native && !local(id)
    ? request<BackupResult | null>('backup_vault', id)
    : Promise.reject(new Error('请在桌面端打开本地文件夹笔记库后再导出备份')),
  saveExportFile: async (defaultName: string, extension: string, filterName: string, blob: Blob): Promise<string | null> => {
    if (native) {
      const bytesBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
      return invoke<string | null>('save_export_file', { defaultName, extension, filterName, bytesBase64 });
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = defaultName;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return defaultName;
  },
  cleanOrphanImages: (id: string) => native && !local(id)
    ? request<number>('clean_orphan_images', id)
    : Promise.resolve(0),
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
