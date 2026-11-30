/*
 * The seven site languages, in the order the menu lists them. Each locale is its own chunk and
 * loads only when chosen. `script` drives layout: CJK pages and Latin pages set type differently.
 */
export const languages = [
  { code: 'zh-CN', name: '简体中文', short: '简', script: 'cjk' },
  { code: 'zh-Hant', name: '繁體中文', short: '繁', script: 'cjk' },
  { code: 'en', name: 'English', short: 'EN', script: 'latin' },
  { code: 'ja', name: '日本語', short: '日', script: 'cjk' },
  { code: 'fr', name: 'Français', short: 'FR', script: 'latin' },
  { code: 'es', name: 'Español', short: 'ES', script: 'latin' },
  { code: 'de', name: 'Deutsch', short: 'DE', script: 'latin' },
];

const loaders = {
  'zh-CN': () => import('./zh-CN.js'),
  'zh-Hant': () => import('./zh-Hant.js'),
  en: () => import('./en.js'),
  ja: () => import('./ja.js'),
  fr: () => import('./fr.js'),
  es: () => import('./es.js'),
  de: () => import('./de.js'),
};

export const isLanguage = code => Object.hasOwn(loaders, code);
export const languageOf = code => languages.find(language => language.code === code) ?? languages[2];
export const loadLocale = code => loaders[code]().then(module => module.default);

/** Best match for the browser's preferred languages; English when nothing fits. */
export function detect(preferences) {
  for (const raw of preferences) {
    const tag = String(raw).toLowerCase();
    if (/^zh-(hant|tw|hk|mo)/.test(tag)) return 'zh-Hant';
    if (tag.startsWith('zh')) return 'zh-CN';
    for (const code of ['en', 'ja', 'fr', 'es', 'de']) if (tag === code || tag.startsWith(`${code}-`)) return code;
  }
  return 'en';
}
