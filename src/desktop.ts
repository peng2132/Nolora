import { formatNumber, t } from './i18n';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { readText, writeImage, writeText } from '@tauri-apps/plugin-clipboard-manager';
import type {
  BackupResult, Batch, Catalog, CatalogPatch, Commit, DirectoryCursor, DirectoryPage, Draft, ExportTarget, Note, NoteDocument, Preferences, Problem,
  Relations, SearchMode, Snapshot, VaultStats, Version, Workspace,
} from './types';
import { exampleCatalog, exampleDocument, exampleSession, exampleWorkspace } from './examples';
import { base64ToBytes, loadImageBedConfig, storeNoteImage } from './image-bed';
import { folderName, noteName } from './types';
import type { Locale } from './i18n';

export const native = isTauri();
export const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const windowsNative = native && navigator.platform.startsWith('Win');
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

/** Stop the webview from navigating away when a file is dropped outside a drop target. */
export function preventFileDropNavigation() {
  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragover', event => {
    if (!carriesFiles(event) || event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  });
  window.addEventListener('drop', event => {
    if (carriesFiles(event) && !event.defaultPrevented) event.preventDefault();
  });
}

/** Image type from magic bytes; binary IPC responses carry no content type. */
export function imageMime(bytes: Uint8Array): string {
  const ascii = (from: number, text: string) => text.split('').every((char, i) => bytes[from + i] === char.charCodeAt(0));
  if (bytes[0] === 0x89 && ascii(1, 'PNG')) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 'GIF8')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(4, 'ftypavif')) return 'image/avif';
  if (ascii(0, 'BM')) return 'image/bmp';
  const prefix = bytes.findIndex(byte => byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d);
  if ((bytes[prefix] === 0x3c || ascii(0, '\xEF\xBB\xBF')) && typeof DOMParser !== 'undefined') {
    const document = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'image/svg+xml');
    const root = document.documentElement;
    if (root.localName === 'svg' && root.namespaceURI === 'http://www.w3.org/2000/svg') return 'image/svg+xml';
  }
  return 'application/octet-stream';
}

function imageBlob(buffer: ArrayBuffer | number[]): Blob {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : Uint8Array.from(buffer);
  return new Blob([bytes], { type: imageMime(bytes) });
}

function localDateStamp() {
  const now = new Date();
  return String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0') + String(now.getDate()).padStart(2, '0');
}

function browserDownload(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const local = (sessionId: string) => sessionId === exampleSession;
const fileLimit = 100 * 1024 * 1024;
const request = <T>(command: string, sessionId: string, args = {}) => invoke<T>(command, { sessionId, ...args });

export type DesktopUpdateInfo = {
  version: string;
  target: string | null;
  manualInstall: boolean;
  restartAfterInstall: boolean;
};

export const desktop = {
  appLocale: () => invoke<Locale>('app_locale'),
  setLocale: (locale: Locale) => invoke<void>('set_locale', { locale }),
  updateInfo: () => native ? invoke<DesktopUpdateInfo | null>('update_info') : Promise.resolve(null),
  async restore(): Promise<Workspace> {
    return native ? invoke<Workspace>('restore_workspace') : exampleWorkspace();
  },
  openVault: () => invoke<Workspace | null>('open_vault'),
  /** Opens a folder `restoreBackup` just created; the host refuses any other path. */
  openRestored: (path: string) => invoke<Workspace>('open_restored', { path }),
  closeVault: () => invoke<void>('close_vault'),
  finishClose: (restart = false) => invoke<void>('finish_close', { restart }),
  /** Tells the host the window heard the close request, so it does not offer a forced quit. */
  ackClose: () => native ? invoke<void>('ack_close') : Promise.resolve(),
  copyText: (text: string) => native ? writeText(text) : navigator.clipboard.writeText(text),
  copyImage: async (blob: Blob) => {
    if (native) {
      await writeImage(new Uint8Array(await blob.arrayBuffer()));
      return;
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      throw new Error(t('error.imageClipboardUnsupported'));
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  },
  pasteText: () => native ? readText() : navigator.clipboard.readText(),
  catalog: (id: string, generation?: number) =>
    local(id) ? Promise.resolve(exampleCatalog()) : request<Catalog | null>('catalog', id, { generation }),
  searchNotes: (id: string, queryId: string, generation?: number) =>
    request<Catalog['notes'] | null>('search_notes', id, { queryId, generation }),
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
  directory: (id: string, path: string, after: DirectoryCursor | null = null) => {
    if (!local(id)) return request<DirectoryPage>('list_dir', id, { path, after });
    const catalog = exampleCatalog();
    return Promise.resolve({
      notes: catalog.notes.filter(note => folderName(note.path) === path),
      folders: catalog.folders.filter(folder => folderName(folder) === path),
      next: null,
    });
  },
  refresh: (id: string) => local(id) ? Promise.resolve() : request<void>('refresh_library', id),
  /** `peek` reads a note without marking it as the one last opened. */
  read: (id: string, path: string, draftId?: string, peek = false) => local(id)
    ? Promise.resolve(exampleDocument(path)) : request<NoteDocument>('read_doc', id, { path, draftId, peek }),
  revision: (id: string, path: string) => request<string | null>('disk_revision', id, { path }),
  checkpoint: (id: string, snapshot: Snapshot) => request<void>('checkpoint_draft', id, { snapshot }),
  /** `overwrite` saves over a file that changed on disk since `baseRevision`; the host keeps that version in history. */
  save: (id: string, snapshot: Snapshot, overwrite = false) =>
    request<Commit>('save_doc', id, { snapshot, overwrite }),
  confirm: (id: string, draftId: string, commitId: string) => request<void>('confirm_save', id, { draftId, commitId }),
  drafts: (id: string) => request<Draft[]>('list_drafts', id),
  discard: (id: string, draftId: string, editSeq: number) => request<void>('resolve_draft', id, { draftId, editSeq }),
  createFolder: (id: string, path: string) => request<void>('create_folder', id, { path }),
  changeFolder: (id: string, path: string, to: string | null, moveOrder?: string[]) =>
    request<{ notice: Problem | null; generation: number | null }>('change_folder', id, { path, to, moveOrder }),
  setFolderOrder: (id: string, order: string[]) => request<string[]>('set_folder_order', id, { order }),
  rename: (id: string, path: string, to: string, revision: string) =>
    request<NoteDocument>('rename_doc', id, { path, to, revision }),
  /** Move a note to another folder, keeping its file name. */
  move: (id: string, path: string, to: string, revision: string) =>
    request<NoteDocument>('move_doc', id, { path, to, revision }),
  trash: (id: string, path: string, revision: string) => request<void>('trash_doc', id, { path, revision }),
  favorite: (id: string, path: string) => request<Preferences>('toggle_favorite', id, { path }),
  startSearch: (id: string, queryId: string, mode: SearchMode, query: string) =>
    request<void>('start_search', id, { queryId, mode, query }),
  nextMatches: (id: string, queryId: string) => request<Batch>('next_matches', id, { queryId }),
  cancelSearch: (id: string, queryId: string) => request<void>('cancel_search', id, { queryId }),
  render: (id: string, path: string, editSeq: number, text: string) =>
    request<{ path: string; editSeq: number; html: string }>('render_preview', id, { path, editSeq, text }),
  assetVersion: (id: string, path: string, target: string) => local(id)
    ? Promise.resolve('example') : request<string>('asset_version', id, { path, target }),
  /** A vault image as a Blob. Bytes cross IPC as a raw buffer. */
  asset: async (id: string, path: string, target: string): Promise<Blob> =>
    imageBlob(await request<ArrayBuffer>('resolve_asset', id, { path, target })),
  /** Fetch a remote image through the host: the webview CSP and CORS block direct fetches. */
  fetchRemoteImage: async (url: string): Promise<Blob> => {
    if (!/^https?:\/\//i.test(url)) throw new Error(t('error.imageUrlScheme'));
    if (!native) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(t('desktop.couldNotDownloadImageHttp', { status: response.status }));
      return response.blob();
    }
    return imageBlob(await invoke<ArrayBuffer>('fetch_remote_image', { url }));
  },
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
    /** Keep the image in the library even when an image bed is set up. */
    localOnly = false,
  ): Promise<string> => {
    const saveLocal = async (file: Blob, renamedFilename: string): Promise<string> => {
      if (!native || local(id)) return URL.createObjectURL(file);
      return invoke<string>('save_image_asset', new Uint8Array(await file.arrayBuffer()), { headers: {
        'x-session-id': id,
        'x-note-path': encodeURIComponent(path),
        'x-file-name': encodeURIComponent(renamedFilename),
      } });
    };
    const result = await storeNoteImage(blob, name, saveLocal, localOnly ? { ...loadImageBedConfig(), provider: 'local' } : undefined);
    if (result.remote) {
      onNotice?.(t('desktop.imageUploaded', { value: result.filename }));
    } else if (result.fallbackError) {
      onNotice?.(t('error.imageUploadSavedLocally', { detail: result.fallbackError }));
    }
    return result.url;
  },
  /** Copies any file into the library next to the note and returns the link to it. */
  saveFile: async (id: string, path: string, blob: Blob, name: string): Promise<string> => {
    if (blob.size > fileLimit) throw { code: 'size', message: t('desktop.mbAttachmentsLimited100Mb', { name, detail: formatNumber(blob.size / 1048576, { maximumFractionDigits: 0 }) }) };
    if (!native || local(id)) return URL.createObjectURL(blob);
    return invoke<string>('save_file_asset', new Uint8Array(await blob.arrayBuffer()), { headers: {
      'x-session-id': id,
      'x-note-path': encodeURIComponent(path),
      'x-file-name': encodeURIComponent(name),
    } });
  },
  /** Opens a file a note links to with the system's application for it. */
  openAsset: (id: string, path: string, target: string) => request<void>('open_asset', id, { path, target }),
  versions: (id: string, path: string) => request<Version[]>('list_versions', id, { path }),
  readVersion: (id: string, path: string, versionId: string, encoding?: string) =>
    request<string>('read_version', id, { path, id: versionId, encoding }),
  pickBackupDir: () => native ? invoke<string | null>('pick_backup_dir') : Promise.resolve(null),
  backupTo: (id: string, dir: string, keep: number) =>
    request<BackupResult>('backup_vault_to', id, { dir, stamp: localDateStamp(), keep }),
  restoreBackup: () => native ? invoke<{ path: string; files: number } | null>('restore_backup')
    : Promise.reject(new Error(t('desktop.useNoloraDesktopAppRestoreBackup'))),
  vaultStats: async (id: string): Promise<VaultStats> => {
    if (!native || local(id)) {
      const catalog = exampleCatalog();
      const totalBytes = catalog.notes.reduce((sum, note) => sum + new Blob([exampleDocument(note.path).text]).size, 0);
      return {
        path: t('settings.exampleMemory'),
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
    ? request<BackupResult | null>('backup_vault', id, { stamp: localDateStamp() })
    : Promise.reject(new Error(t('desktop.openLocalLibraryInDesktopAppBefore'))),
  /** Ask where to save before any rendering starts. Resolves null when the user cancels. */
  pickExportTarget: (defaultName: string, extension: string, filterName: string): Promise<ExportTarget | null> => native
    ? invoke<ExportTarget | null>('pick_export_target', { defaultName, extension, filterName })
    : Promise.resolve({ token: '', path: defaultName }),
  /** Write to a destination returned by pickExportTarget. Resolves the saved path. */
  writeExportFile: async (target: ExportTarget, blob: Blob, signal?: AbortSignal, beforeWrite?: () => void): Promise<string> => {
    if (signal?.aborted) throw signal.reason;
    const bytes = native ? new Uint8Array(await blob.arrayBuffer()) : null;
    if (signal?.aborted) throw signal.reason;
    beforeWrite?.();
    if (signal?.aborted) throw signal.reason;
    if (!native) {
      browserDownload(target.path, blob);
      return target.path;
    }
    return invoke<string>('write_export_file', bytes!, {
      headers: { 'x-export-token': target.token },
    });
  },
  /** Show a file written by writeExportFile in the system file manager. */
  revealExport: (target: ExportTarget) => native
    ? invoke<void>('reveal_export', { token: target.token }) : Promise.resolve(),
  /** Pick a destination, then write. Resolves null when the user cancels the dialog. */
  saveExportFile: async (defaultName: string, extension: string, filterName: string, blob: Blob): Promise<string | null> => {
    const target = await desktop.pickExportTarget(defaultName, extension, filterName);
    return target ? desktop.writeExportFile(target, blob) : null;
  },
  /** Vault-relative paths of images under assets/ that no note references. */
  orphanImages: (id: string) => native && !local(id)
    ? request<string[]>('orphan_images', id)
    : Promise.resolve([] as string[]),
  /** Trash exactly these images, skipping any that became referenced since they were listed. */
  cleanOrphanImages: (id: string, paths: string[]) => native && !local(id)
    ? request<number>('clean_orphan_images', id, { paths })
    : Promise.resolve(0),
  resolveLink: async (id: string, path: string, target: string, wiki: boolean) => {
    if (!local(id)) return request<string>('resolve_link', id, { path, target, wiki });
    if (target.startsWith('#')) return path;
    const name = noteName(decodeURI(target.split('#')[0]));
    const note = exampleCatalog().notes.find(note => noteName(note.path) === name);
    if (!note) throw new Error(t('desktop.couldNotBeFound', { name }));
    return note.path;
  },
  openExternal: async (url: string) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) throw new Error(t('desktop.linkCannotBeOpened'));
    if (native) await invoke('open_external', { url });
    else window.open(url, '_blank', 'noopener,noreferrer');
  },
  reveal: (id: string, path: string) => request<void>('reveal_doc', id, { path }),
  revealFolder: (id: string, path: string) => request<void>('reveal_folder', id, { path }),
  setWindowTheme: (theme: 'light' | 'dark' | 'system', captionTheme?: 'light' | 'dark' | null) => native
    ? invoke<void>('set_window_theme', { theme: theme === 'system' ? null : theme, captionTheme }).catch(() => {})
    : Promise.resolve(),
  requestWindowClose: () => getCurrentWindow().close(),
  onLibrary: (callback: (id: string) => void) => native
    ? listen<string>('library-changed', event => callback(event.payload)) : Promise.resolve(() => {}),
  onNote: (callback: (update: { sessionId: string; generation: number; index: number; note: Note }) => void) => native
    ? listen<Parameters<typeof callback>[0]>('note-changed', event => callback(event.payload)) : Promise.resolve(() => {}),
  onCatalogPatch: (callback: (patch: CatalogPatch) => void) => native
    ? listen<CatalogPatch>('catalog-patch', event => callback(event.payload)) : Promise.resolve(() => {}),
  onAssets: (callback: (id: string, paths: string[]) => void) => native
    ? listen<[string, string[]]>('assets-changed', event => callback(...event.payload)) : Promise.resolve(() => {}),
  onClose: (callback: () => void) => native
    ? listen('request-close', callback) : Promise.resolve(() => {}),
  /** An item of the native menu was chosen; the payload is the id of the action. */
  onMenu: (callback: (action: string) => void) => native
    ? listen<string>('menu-action', event => callback(event.payload)) : Promise.resolve(() => {}),
};
