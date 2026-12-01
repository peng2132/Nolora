import '@fontsource-variable/bodoni-moda/opsz.css';
import '@fontsource-variable/bodoni-moda/opsz-italic.css';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import './notebook/notebook.css';

import { initI18n } from './i18n.js';
import { initChrome } from './chrome.js';
import { initSearchDemo } from './search-demo.js';
import { createCosmos } from './scene/cosmos.js';

const i18n = await initI18n();
i18n.start();
initChrome({ i18n });

const cosmos = createCosmos({
  canvas: document.getElementById('cosmos'),
  labelsEl: document.getElementById('star-labels'),
  cardEl: document.getElementById('note-card'),
  sections: [...document.querySelectorAll('[data-scene]')],
});
cosmos.setLocale(i18n.locale);
i18n.onChange((_, locale) => cosmos.setLocale(locale));

// The editor is the heaviest part of the page; load it when the visitor gets close.
const notebookRoot = document.getElementById('notebook');
let notebook = null;
let loading = null;
function loadNotebook() {
  loading ??= import('./notebook/window.js').then(({ mountNotebook }) => {
    notebook = mountNotebook({ root: notebookRoot, lang: i18n.lang, content: i18n.locale.notebook });
    notebookRoot.classList.add('is-ready');
    return mountNotebook;
  }).catch(error => {
    loading = null;
    console.error(error);
  });
  return loading;
}
// It sits right under the hero, so start once the first frames are out or the visitor scrolls.
new IntersectionObserver(async (entries, observer) => {
  if (entries.some(entry => entry.isIntersecting) && await loadNotebook()) observer.disconnect();
}, { rootMargin: '300px 0px' }).observe(notebookRoot);
(window.requestIdleCallback ?? (fn => setTimeout(fn, 1200)))(() => loadNotebook(), { timeout: 2500 });
i18n.onChange((lang, locale) => {
  if (!notebook) return;
  loading.then(mountNotebook => {
    notebook.destroy();
    notebook = mountNotebook({ root: notebookRoot, lang, content: locale.notebook });
  });
});

initSearchDemo({
  root: document.getElementById('search-demo'),
  input: document.getElementById('search-input'),
  list: document.getElementById('search-results'),
  i18n,
  onType: () => cosmos.pull(),
});
