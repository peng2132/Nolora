import { t } from './i18n';
import { desktop } from './desktop';
import { baseFormat, folderName, joinPath, noteName, problem, type Commit, type Note, type Snapshot } from './types';

const untitled = '未命名';
export const untitledText = '# \n\n';

async function createExclusive(session: string, path: string, text: string): Promise<Commit> {
  const snapshot: Snapshot = { path, text, draftId: crypto.randomUUID(), editSeq: 1, baseRevision: null, format: baseFormat };
  const commit = await desktop.save(session, snapshot);
  await desktop.confirm(session, snapshot.draftId, commit.id);
  return commit;
}

/**
 * Creates 未命名.md in `folder`, or 未命名 2.md, 3, … when the name is taken. Names the catalog
 * already holds are skipped without asking; the host's exclusive create settles the rest.
 * `text` gives the new note's text for the name it got.
 */
export async function createUntitled(session: string, folder: string, notes: Note[], text: (stem: string) => string = () => untitledText) {
  const fold = (value: string) => value.normalize('NFC').toLowerCase();
  const taken = new Set(notes.filter(note => folderName(note.path) === folder).map(note => fold(noteName(note.path))));
  for (let number = 1, tries = 0; tries < 50; number++) {
    const stem = number === 1 ? untitled : untitled + ' ' + number;
    if (taken.has(fold(stem))) continue;
    tries++;
    const path = joinPath(folder, stem + '.md');
    const body = text(stem);
    try { return { path, text: body, commit: await createExclusive(session, path, body) }; }
    catch (error) { if (problem(error).code !== 'exists') throw error; }
  }
  throw new Error(t('note.couldNotFindAvailableNoteNameCreate'));
}

const pad = (value: number) => String(value).padStart(2, '0');
export const dateStamp = (date: Date) => date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

/** A template's text with `{{title}} {{date}} {{time}} {{datetime}} {{weekday}}` filled in. */
export function fillTemplate(template: string, title: string, now = new Date()) {
  const time = pad(now.getHours()) + ':' + pad(now.getMinutes());
  const values: Record<string, string> = {
    title, date: dateStamp(now), time, datetime: dateStamp(now) + ' ' + time, weekday: weekdays[now.getDay()],
  };
  return template.replace(/\{\{\s*(title|date|time|datetime|weekday)\s*\}\}/g, (_, name: string) => values[name]);
}

/** The notes in the template folder (and below it), by name. */
export function templatesIn(notes: Note[], folder: string) {
  const base = folder.replace(/^\/+|\/+$/g, '');
  if (!base) return [];
  return notes.filter(note => note.path.startsWith(base + '/'))
    .sort((a, b) => noteName(a.path).localeCompare(noteName(b.path), 'zh-CN'));
}

export async function readTemplate(session: string, path: string) {
  return (await desktop.read(session, path, undefined, true)).text;
}

/**
 * Today's note in `folder`: its path, and whether this call created it. An existing note is left as it is.
 */
export async function ensureDailyNote(session: string, folder: string, folders: string[], template: () => Promise<string | null>) {
  const base = folder.replace(/^\/+|\/+$/g, '');
  const now = new Date();
  const stem = dateStamp(now);
  const path = joinPath(base, stem + '.md');
  if (base && !folders.includes(base)) {
    // Each level in turn: a folder is created inside one that exists.
    for (let at = base.indexOf('/'); ; at = base.indexOf('/', at + 1)) {
      const level = at < 0 ? base : base.slice(0, at);
      if (!folders.includes(level)) {
        try { await desktop.createFolder(session, level); }
        catch (error) { if (problem(error).code !== 'exists') throw error; }
      }
      if (at < 0) break;
    }
  }
  const source = await template();
  const text = source === null ? '# ' + stem + '\n\n' : fillTemplate(source, stem, now);
  try {
    const commit = await createExclusive(session, path, text);
    return { path, text, commit, created: true };
  } catch (error) {
    if (problem(error).code === 'exists') return { path, text, commit: null, created: false };
    throw error;
  }
}
