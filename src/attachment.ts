import { desktop } from './desktop';
import { base64ToBytes } from './image-bed';

const MAX_CACHE = 64;
const urlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export function clearAttachmentCache(session?: string) {
  for (const [key, url] of urlCache) {
    if (session && !key.startsWith(session + '\0')) continue;
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
    urlCache.delete(key);
  }
}

export async function attachmentUrl(session: string, path: string, target: string) {
  if (/^(?:blob:|data:|https?:\/\/|nolora-uploading:\/\/)/i.test(target)) return target;
  const key = `${session}\0${path}\0${target}`;
  const cached = urlCache.get(key);
  if (cached) {
    urlCache.delete(key);
    urlCache.set(key, cached);
    return cached;
  }
  const existing = inflight.get(key);
  if (existing) return existing;

  const task = desktop.asset(session, path, target).then(({ base64, mime }) => {
    const bytes = base64ToBytes(base64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
    urlCache.set(key, url);
    while (urlCache.size > MAX_CACHE) {
      const oldest = urlCache.keys().next().value;
      if (!oldest) break;
      const stale = urlCache.get(oldest);
      urlCache.delete(oldest);
      if (stale?.startsWith('blob:')) URL.revokeObjectURL(stale);
    }
    return url;
  }).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, task);
  return task;
}
