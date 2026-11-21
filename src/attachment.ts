import { desktop } from './desktop';

export async function attachmentUrl(session: string, path: string, target: string) {
  const { base64, mime } = await desktop.asset(session, path, target);
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}
