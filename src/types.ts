import { isMessageKey, t, type MessageKey, type MessageParams } from './i18n';

export type Problem = { code: string } & (
  { messageKey: MessageKey; params?: MessageParams; cause?: Problem }
  | { message: string }
);

export interface Preferences {
  recent: string[];
  favorites: string[];
  lastPath: string | null;
  draftId: string | null;
  folderOrder?: string[];
}

export interface Vault {
  vaultId: string;
  sessionId: string;
  name: string;
  path?: string;
  writable: boolean;
  preferences: Preferences;
}

export interface VaultStats {
  path: string;
  assetsDir: string;
  notes: number;
  folders: number;
  images: number;
  totalBytes: number;
  orphanImages: number;
  /** Temporary files the host could not clean up by itself. */
  leftovers?: number;
}

export interface BackupResult {
  path: string;
  files: number;
  bytes: number;
  /** Entries left out of the archive (hidden items, symlinks, unreadable folders). */
  skipped: number;
  /** Up to 20 vault-relative examples of what was left out. */
  skippedPaths: string[];
}

/** A destination picked in the native save dialog; the token authorises one write to that path. */
export interface ExportTarget {
  token: string;
  path: string;
}

export interface Format {
  bom: boolean;
  lineEnding: 'lf' | 'crlf' | 'mixed';
}

export interface Snapshot {
  path: string;
  draftId: string;
  editSeq: number;
  baseRevision: string | null;
  format: Format;
  text: string;
}

export interface NoteDocument extends Snapshot {
  writable: boolean;
  recovered: boolean;
  problem: Problem | null;
  moveNotice?: Problem;
}

export interface Workspace {
  vault: Vault | null;
  document: NoteDocument | null;
  notice: Problem | null;
}

export interface Note {
  path: string;
  title: string;
  tags: string[];
  modified: number;
  links: { target: string; wiki: boolean }[];
  revision: string | null;
}

export interface Catalog {
  generation?: number;
  notes: Note[];
  folders: string[];
  indexing: boolean;
  skipped: number;
}

export interface CatalogPatch {
  sessionId: string;
  generation: number;
  updated: { index: number; note: Note }[];
  removed: string[];
}

export interface RelationNote {
  path: string;
  title: string;
}

export interface Relations {
  nodes: RelationNote[];
  edges: [number, number][];
}

export interface DirectoryCursor {
  offset: number;
  membership: string;
}

export interface DirectoryPage {
  notes: Note[];
  folders: string[];
  next: DirectoryCursor | null;
}

export interface Commit {
  id: string;
  editSeq: number;
  revision: string;
}

/** A stored earlier state of a note: a save, a disk version an overwrite replaced, or the bytes as first read. */
export interface Version {
  id: string;
  /** Milliseconds since the epoch. */
  time: number;
  bytes: number;
  kind: 'save' | 'displaced' | 'original';
}

export interface Draft {
  id: string;
  path: string;
  editSeq: number;
}

export type NoteSort = 'date' | 'name';
export const isNoteSort = (value: unknown): value is NoteSort => value === 'date' || value === 'name';

export type SearchMode = 'name' | 'body' | 'tag';
/** What the search dialog looks through: 全部 joins the catalog's titles and tags with a body search. */
export type SearchScope = 'all' | SearchMode;
export interface Match {
  path: string;
  line: number | null;
  title?: string;
  /** The matching line (trimmed around the hit) for body matches. */
  text?: string | null;
  frontMatter?: boolean;
}

export interface Batch {
  queryId: string;
  matches: Match[];
  status: 'running' | 'complete' | 'limit' | 'canceled' | 'indexing';
  read: number;
  skipped: number;
}

export type Scope = { kind: 'all' | 'recent' | 'favorites' } | { kind: 'folder' | 'tag'; value: string };
export type Theme = 'light' | 'dark' | 'system';

export const baseFormat: Format = { bom: false, lineEnding: 'lf' };
export const emptyPreferences: Preferences = { recent: [], favorites: [], lastPath: null, draftId: null };
export const emptyCatalog: Catalog = { notes: [], folders: [], indexing: false, skipped: 0 };

export const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const noteName = (path: string) => fileName(path).replace(/\.md$/i, '');
export const folderName = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
export const joinPath = (folder: string, name: string) => folder ? folder + '/' + name : name;

export function problem(value: unknown): Problem & { message: string } {
  if (typeof value === 'object' && value) {
    const code = 'code' in value && typeof value.code === 'string' ? value.code : 'unknown';
    if ('messageKey' in value && isMessageKey(value.messageKey)) {
      const params = 'params' in value ? value.params as MessageParams : undefined;
      const cause = 'cause' in value ? value.cause as Problem : undefined;
      const message = t(value.messageKey, cause ? { ...params, detail: problem(cause).message } : params);
      return { code, message, messageKey: value.messageKey, params, cause };
    }
    if ('message' in value && typeof value.message === 'string') return { code, message: value.message };
  }
  return { code: 'unknown', message: typeof value === 'string' ? value : t('error.unknown') };
}

export function noteFromText(path: string, text: string, modified: number, revision: string | null = null): Note {
  const metadata = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  const body = metadata ? text.slice(metadata[0].length) : text;
  const title = body.match(/^#{1,6}\s+(.+?)\s*#*$/m)?.[1] ?? noteName(path);
  const tags = metadata?.[1].match(/^tags:\s*\[(.*)\]$/m)?.[1]?.split(',').map(tag => tag.trim()).filter(Boolean) ?? [];
  const links = Array.from(body.matchAll(/\[\[([^\]]+)\]\]/g), match => ({ target: match[1].split('|')[0], wiki: true }));
  return { path, title, tags, links, modified, revision };
}
