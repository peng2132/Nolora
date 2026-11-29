import { IntlMessageFormat, type PrimitiveType } from 'intl-messageformat';
import languages from './languages.json';
import zhCN from './locales/zh-CN.json';

export { languages };
export type Locale = keyof typeof languages;
export type MessageKey = keyof typeof zhCN;
export type MessageParams = Record<string, PrimitiveType>;

type Catalog = Record<MessageKey, string>;
const catalogs: Partial<Record<Locale, Catalog>> = { 'zh-CN': zhCN };
const packagedCatalogs: Record<Exclude<Locale, 'zh-CN'>, () => Promise<{ default: Catalog }>> = {
  'zh-Hant': () => import('./locales/zh-Hant.json'),
  en: () => import('./locales/en.json'),
  ja: () => import('./locales/ja.json'),
  fr: () => import('./locales/fr.json'),
  es: () => import('./locales/es.json'),
  de: () => import('./locales/de.json'),
};
const listeners = new Set<() => void>();
const messages = new Map<string, IntlMessageFormat>();
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();
const storageKey = 'nolora.language';
let locale: Locale = 'zh-CN';

export const isLocale = (value: unknown): value is Locale =>
  typeof value === 'string' && Object.hasOwn(languages, value);

export function matchLocale(preferred: readonly string[]): Locale {
  for (const language of preferred) {
    const [code, scriptOrRegion] = language.toLowerCase().split(/[-_]/);
    if (code === 'zh') {
      const traditional = ['hant', 'tw', 'hk', 'mo'].includes(scriptOrRegion);
      return traditional ? 'zh-Hant' : 'zh-CN';
    }
    if (isLocale(code)) return code;
  }
  return 'en';
}

export function selectedLocale(): Locale | undefined {
  const saved = localStorage.getItem(storageKey);
  return isLocale(saved) ? saved : undefined;
}

export async function loadLocale(next: Locale) {
  if (next !== 'zh-CN' && !catalogs[next]) catalogs[next] = (await packagedCatalogs[next]()).default;
}

export function applyLocale(next: Locale, remember = false) {
  if (remember) localStorage.setItem(storageKey, next);
  document.documentElement.lang = next;
  if (locale === next) return;
  locale = next;
  for (const listener of listeners) listener();
}

export const getLocale = () => locale;
export function subscribeLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === 'string' && Object.hasOwn(zhCN, value);
}

function messageFormat(key: MessageKey) {
  const cacheKey = locale + ':' + key;
  let format = messages.get(cacheKey);
  if (!format) {
    format = new IntlMessageFormat((catalogs[locale] ?? zhCN)[key], locale, undefined, { ignoreTag: true });
    messages.set(cacheKey, format);
  }
  return format;
}

export function t(key: MessageKey, params?: MessageParams): string {
  const message = (catalogs[locale] ?? zhCN)[key];
  if (!params && !message.includes('{') && !message.includes("'")) return message;
  return String(messageFormat(key).format(params));
}

/** Named values can also be UI elements such as keyboard shortcuts and code. */
export function formatMessage<T>(key: MessageKey, params: Record<string, PrimitiveType | T>) {
  return messageFormat(key).format<T>(params);
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions) {
  const key = locale + JSON.stringify(options ?? {});
  let format = numberFormats.get(key);
  if (!format) numberFormats.set(key, format = new Intl.NumberFormat(locale, options));
  return format.format(value);
}

export function formatDate(value: number | Date, options: Intl.DateTimeFormatOptions) {
  const key = locale + JSON.stringify(options);
  let format = dateFormats.get(key);
  if (!format) dateFormats.set(key, format = new Intl.DateTimeFormat(locale, options));
  return format.format(value);
}
