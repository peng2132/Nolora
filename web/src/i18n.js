import { detect, isLanguage, languageOf, loadLocale } from './locales/index.js';

/*
 * Simplified Chinese lives in index.html, so the page reads without JavaScript and search engines
 * see it; that copy is captured here and used as the zh-CN page dictionary. Every other language
 * is a locale chunk (src/locales/<code>.js) loaded when chosen. Switching swaps the innerHTML of
 * every [data-i18n] node and tells listeners, which redraw what scripts generate.
 */
const storageKey = 'nolora-site-lang';

export async function initI18n() {
  const root = document.documentElement;
  const textNodes = [...document.querySelectorAll('[data-i18n]')];
  const attrNodes = [...document.querySelectorAll('[data-i18n-attr]')];
  const chinese = {
    'meta.title': document.title,
    'meta.description': document.querySelector('meta[name="description"]')?.content ?? '',
  };
  for (const node of textNodes) chinese[node.dataset.i18n] ??= node.innerHTML;
  for (const node of attrNodes) {
    for (const pair of node.dataset.i18nAttr.split(';')) {
      const [attr, key] = pair.split(':');
      chinese[key] ??= node.getAttribute(attr) ?? '';
    }
  }
  const listeners = new Set();

  const stored = (() => { try { return localStorage.getItem(storageKey); } catch { return null; } })();
  const legacy = { zh: 'zh-CN' }[stored] ?? stored;
  let lang = isLanguage(legacy) ? legacy : detect(navigator.languages?.length ? navigator.languages : [navigator.language || 'en']);
  let locale = await loadLocale(lang);
  let request = 0;

  const t = key => locale.page[key] ?? chinese[key] ?? key;

  function apply() {
    root.lang = lang;
    root.dataset.script = languageOf(lang).script;
    document.title = t('meta.title');
    document.querySelector('meta[name="description"]')?.setAttribute('content', t('meta.description'));
    for (const node of textNodes) {
      const html = t(node.dataset.i18n);
      if (node.innerHTML !== html) node.innerHTML = html;
    }
    for (const node of attrNodes) {
      for (const pair of node.dataset.i18nAttr.split(';')) {
        const [attr, key] = pair.split(':');
        node.setAttribute(attr, t(key));
      }
    }
    listeners.forEach(listener => listener(lang, locale));
  }

  return {
    get lang() { return lang; },
    get locale() { return locale; },
    t,
    async set(next) {
      if (!isLanguage(next)) return;
      const id = ++request;
      if (next === lang) return;
      const loaded = await loadLocale(next);
      if (id !== request) return;
      lang = next;
      locale = loaded;
      try { localStorage.setItem(storageKey, lang); } catch { /* private mode */ }
      apply();
    },
    onChange(listener) { listeners.add(listener); },
    start() { apply(); },
  };
}
