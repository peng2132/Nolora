/* Page furniture: top bar, reveals, section links, platform hint, language menu. */
import { languageOf, languages } from './locales/index.js';

export function initChrome({ i18n }) {
  const bar = document.getElementById('bar');
  const onScroll = () => bar.classList.toggle('is-scrolled', window.scrollY > 40);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Reveal copy as it enters the viewport, once.
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-in');
      reveal.unobserve(entry.target);
    }
  }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
  document.querySelectorAll('.reveal').forEach(el => reveal.observe(el));
  // Catalog rows ripple in one after another.
  document.querySelectorAll('.catalog li').forEach((li, i) => li.style.setProperty('--d', String((i % 2) + Math.floor(i / 2) * 0.6)));

  // The header link for the section in the middle of the screen stays lit.
  const links = new Map([...document.querySelectorAll('.bar-nav a[data-target]')].map(a => [a.dataset.target, a]));
  const chapters = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      links.forEach((a, id) => a.classList.toggle('is-active', id === entry.target.id));
    }
  }, { rootMargin: '-48% 0px -48% 0px' });
  document.querySelectorAll('[data-scene]').forEach(section => chapters.observe(section));

  // Use the same installer as the matching platform card for the main download buttons.
  const platform = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
  const mobile = navigator.userAgentData?.mobile || /android|iphone|ipad|ipod|cros/i.test(navigator.userAgent)
    || (platform === 'macintel' && navigator.maxTouchPoints > 1);
  const os = mobile ? '' : platform.includes('mac') ? 'mac' : platform.includes('win') ? 'win' : platform.includes('linux') ? 'linux' : '';
  const mine = document.querySelector(`.platform[data-os="${os}"]`);
  if (mine) {
    mine.classList.add('is-mine');
    mine.parentElement.prepend(mine);
    document.querySelectorAll('[data-primary-download]').forEach(link => { link.href = mine.href; });
  }

  const year = document.getElementById('year');
  if (year) year.textContent = String(new Date().getFullYear());

  initLanguageMenu(i18n);
}

/** The globe menu: every language listed in its own name, the current one checked. */
function initLanguageMenu(i18n) {
  const menu = document.getElementById('lang-menu');
  const button = document.getElementById('lang');
  const list = document.getElementById('lang-list');
  const check = '<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="m4.5 10.5 3.5 3.5 7.5-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  list.innerHTML = languages.map(({ code, name }) =>
    `<li role="none"><button type="button" role="menuitemradio" data-lang="${code}" lang="${code}" aria-checked="false"><span>${name}</span>${check}</button></li>`).join('');
  const items = [...list.querySelectorAll('[data-lang]')];

  const open = () => {
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    (items.find(item => item.getAttribute('aria-checked') === 'true') ?? items[0]).focus();
  };
  const close = (refocus = false) => {
    if (list.hidden) return;
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (refocus) button.focus();
  };

  button.addEventListener('click', () => (list.hidden ? open() : close()));
  list.addEventListener('click', async event => {
    const item = event.target instanceof Element ? event.target.closest('[data-lang]') : null;
    if (!item) return;
    close(true);
    await i18n.set(item.dataset.lang).catch(console.error);
  });
  menu.addEventListener('keydown', event => {
    if (list.hidden) {
      if (event.key === 'ArrowDown' && event.target === button) { event.preventDefault(); open(); }
      return;
    }
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); close(true); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); items[(index + 1) % items.length].focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); items[(index - 1 + items.length) % items.length].focus(); }
    else if (event.key === 'Home') { event.preventDefault(); items[0].focus(); }
    else if (event.key === 'End') { event.preventDefault(); items[items.length - 1].focus(); }
    else if (event.key === 'Tab') close();
  });
  document.addEventListener('pointerdown', event => { if (!menu.contains(event.target)) close(); });

  const label = (lang, locale) => {
    const current = languageOf(lang);
    button.querySelector('.lang-name').textContent = current.name;
    button.querySelector('.lang-short').textContent = current.short;
    button.setAttribute('aria-label', `${locale.ui.languageMenu}: ${current.name}`);
    items.forEach(item => item.setAttribute('aria-checked', String(item.dataset.lang === lang)));
  };
  i18n.onChange(label);
  label(i18n.lang, i18n.locale);
}
