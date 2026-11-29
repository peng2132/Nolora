import { t } from './i18n';
import { desktop } from './desktop';

const MAX_CACHE = 64;
// Long enough for a caller to assign or fetch the URL it was just handed.
const GRACE_MS = 15_000;
type Cached = { url: string; version: string; used: number };
const urlCache = new Map<string, Cached>();
const inflight = new Map<string, Promise<string>>();
const listeners = new Set<(changed: (target: string) => boolean) => void>();
const external = /^(?:blob:|data:|https?:\/\/|nolora-uploading:\/\/)/i;

function drop(key: string) {
  const cached = urlCache.get(key);
  if (cached) URL.revokeObjectURL(cached.url);
  urlCache.delete(key);
  inflight.delete(key);
}

// A revoked blob URL breaks a picture that is still on screen as soon as it is decoded again, and
// the lightbox opens a second element on the same URL. So the bound only applies to URLs nothing
// shows: a note with more local images than the bound keeps all of them while they are in the page.
function trim() {
  if (urlCache.size <= MAX_CACHE) return;
  const now = performance.now();
  const displayed = new Set<string>();
  document.querySelectorAll('img[src^="blob:"], image[href^="blob:"]').forEach(element => {
    displayed.add(element.getAttribute(element instanceof HTMLImageElement ? 'src' : 'href')!);
  });
  for (const [key, cached] of urlCache) {
    if (urlCache.size <= MAX_CACHE) break;
    if (now - cached.used < GRACE_MS || displayed.has(cached.url)) continue;
    URL.revokeObjectURL(cached.url);
    urlCache.delete(key);
  }
}

export function clearAttachmentCache(session?: string) {
  for (const key of new Set([...urlCache.keys(), ...inflight.keys()])) {
    if (!session || key.startsWith(session + '\0')) drop(key);
  }
}

export function onAssetChange(listener: (changed: (target: string) => boolean) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function refreshAttachments(session: string, paths: string[]) {
  const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1).normalize('NFC').toLowerCase();
  const names = new Set(paths.map(basename));
  const changed = (target: string) => {
    if (external.test(target)) return false;
    if (!names.size) return true;
    const path = target.split(/[?#]/, 1)[0];
    // The host decodes valid percent escapes and leaves a literal percent sign in the filename.
    try { return names.has(basename(decodeURIComponent(path.replace(/%(?![\da-f]{2})/gi, '%25')))); }
    catch { return names.has(basename(path)); }
  };
  // Named watcher events also cover atomic replacements preserving file size and timestamp.
  if (names.size) {
    for (const key of new Set([...urlCache.keys(), ...inflight.keys()])) {
      const [id, , target] = key.split('\0');
      if (id === session && changed(target)) drop(key);
    }
  }
  for (const listener of listeners) listener(changed);
}

export async function attachmentUrl(session: string, path: string, target: string): Promise<string> {
  if (external.test(target)) return target;
  const key = [session, path, target].join('\0');
  const existing = inflight.get(key);
  if (existing) return existing;

  const task: Promise<string> = desktop.assetVersion(session, path, target).then(async version => {
    const cached = urlCache.get(key);
    if (inflight.get(key) !== task) throw new Error(t('attachment.imageHasChanged'));
    if (cached?.version === version) {
      cached.used = performance.now();
      urlCache.delete(key);
      urlCache.set(key, cached);
      return cached.url;
    }
    const blob = await desktop.asset(session, path, target);
    if (inflight.get(key) !== task) throw new Error(t('attachment.imageHasChanged'));
    if (cached) URL.revokeObjectURL(cached.url);
    const url = URL.createObjectURL(blob);
    // Re-insert so a replaced picture also moves to the recent end.
    urlCache.delete(key);
    urlCache.set(key, { url, version, used: performance.now() });
    trim();
    return url;
  }).finally(() => {
    if (inflight.get(key) === task) inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}
