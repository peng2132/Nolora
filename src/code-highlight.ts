import { t } from './i18n';
import { desktop } from './desktop';
import { LruCache } from './lru';

export const CODE_LANGUAGES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'plaintext', get label() { return t('code.plainText'); } },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'python', label: 'Python' },
  { id: 'rust', label: 'Rust' },
  { id: 'go', label: 'Go' },
  { id: 'java', label: 'Java' },
  { id: 'c', label: 'C' },
  { id: 'cpp', label: 'C++' },
  { id: 'csharp', label: 'C#' },
  { id: 'swift', label: 'Swift' },
  { id: 'kotlin', label: 'Kotlin' },
  { id: 'php', label: 'PHP' },
  { id: 'ruby', label: 'Ruby' },
  { id: 'sql', label: 'SQL' },
  { id: 'bash', label: 'Shell / Bash' },
  { id: 'json', label: 'JSON' },
  { id: 'yaml', label: 'YAML' },
  { id: 'xml', label: 'HTML / XML' },
  { id: 'css', label: 'CSS' },
  { id: 'scss', label: 'SCSS' },
  { id: 'markdown', label: 'Markdown' },
  { id: 'dockerfile', label: 'Dockerfile' },
  { id: 'diff', label: 'Diff' },
];

export type CodeTheme = 'auto' | 'github-light' | 'one-dark' | 'solarized';

export const CODE_THEMES: ReadonlyArray<{ id: CodeTheme; label: string }> = [
  { id: 'auto', get label() { return t('code.followAppTheme'); } },
  { id: 'github-light', get label() { return t('code.githubLight'); } },
  { id: 'one-dark', get label() { return t('code.oneDark'); } },
  { id: 'solarized', get label() { return t('code.solarizedLight'); } },
];

const THEME_STORAGE_KEY = 'nolora.code-theme';
const themeListeners = new Set<(theme: CodeTheme) => void>();

export function getCodeTheme(): CodeTheme {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  return CODE_THEMES.some(item => item.id === saved) ? (saved as CodeTheme) : 'auto';
}

export function setCodeTheme(theme: CodeTheme) {
  localStorage.setItem(THEME_STORAGE_KEY, theme);
  for (const listener of [...themeListeners]) listener(theme);
}

export function subscribeCodeTheme(listener: (theme: CodeTheme) => void): () => void {
  themeListeners.add(listener);
  return () => { themeListeners.delete(listener); };
}

const LANG_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  py: 'python',
  python3: 'python',
  rs: 'rust',
  golang: 'go',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  cs: 'csharp',
  'c++': 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  kt: 'kotlin',
  rb: 'ruby',
  md: 'markdown',
  docker: 'dockerfile',
  txt: 'plaintext',
  text: 'plaintext',
  plain: 'plaintext',
};

export function normalizeCodeLang(raw: string): string {
  const clean = raw.trim().toLowerCase().split(/[\s,{]/)[0] || '';
  if (!clean) return 'plaintext';
  const mapped = LANG_ALIASES[clean] ?? clean;
  return CODE_LANGUAGES.some(item => item.id === mapped) ? mapped : 'plaintext';
}

export function codeLangLabel(lang: string): string {
  const norm = normalizeCodeLang(lang);
  return CODE_LANGUAGES.find(item => item.id === norm)?.label ?? t('code.plainText');
}

const svgNs = 'http://www.w3.org/2000/svg';

function iconSvg(paths: Array<['rect' | 'path', Record<string, string>]>) {
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of paths) {
    const node = document.createElementNS(svgNs, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    svg.appendChild(node);
  }
  return svg;
}

export function createCodeToolbarControls(options: {
  lang: string;
  editable?: boolean;
  wrap?: boolean;
  onChangeLang?: (lang: string) => void;
  onCopy: () => string;
  onToggleWrap?: (wrapped: boolean) => void;
  extraAction?: { label: string; onClick: () => void };
}) {
  const norm = normalizeCodeLang(options.lang);
  const bar = document.createElement('div');
  bar.className = 'code-card-controls';

  if (options.editable && options.onChangeLang) {
    const langSelect = document.createElement('select');
    langSelect.className = 'code-card-select';
    langSelect.setAttribute('aria-label', t('code.chooseProgrammingLanguage'));
    for (const item of CODE_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.label;
      if (item.id === norm) opt.selected = true;
      langSelect.appendChild(opt);
    }
    langSelect.addEventListener('mousedown', e => e.stopPropagation());
    langSelect.addEventListener('click', e => e.stopPropagation());
    langSelect.addEventListener('change', () => options.onChangeLang?.(langSelect.value));
    bar.appendChild(langSelect);
  } else {
    const badge = document.createElement('span');
    badge.className = 'code-card-lang';
    badge.textContent = codeLangLabel(norm);
    bar.appendChild(badge);
  }

  const themeSelect = document.createElement('select');
  themeSelect.className = 'code-card-select code-theme-select';
  themeSelect.setAttribute('aria-label', t('code.codeBlockTheme'));
  const currentTheme = getCodeTheme();
  for (const item of CODE_THEMES) {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = item.label;
    if (item.id === currentTheme) opt.selected = true;
    themeSelect.appendChild(opt);
  }
  themeSelect.addEventListener('mousedown', e => e.stopPropagation());
  themeSelect.addEventListener('click', e => e.stopPropagation());
  themeSelect.addEventListener('change', () => setCodeTheme(themeSelect.value as CodeTheme));
  bar.appendChild(themeSelect);

  let wrapped = !!options.wrap;
  if (options.onToggleWrap) {
    const wrapBtn = document.createElement('button');
    wrapBtn.type = 'button';
    wrapBtn.className = 'code-card-btn';
    wrapBtn.setAttribute('aria-pressed', String(wrapped));
    wrapBtn.title = t('code.toggleLineWrapping');
    wrapBtn.append(
      iconSvg([['path', { d: 'M3 6h18' }], ['path', { d: 'M3 12h15a3 3 0 1 1 0 6h-4' }], ['path', { d: 'm16 16-2 2 2 2' }], ['path', { d: 'M3 18h7' }]]),
      document.createTextNode(t('code.wrapLines')),
    );
    wrapBtn.addEventListener('mousedown', e => e.stopPropagation());
    wrapBtn.addEventListener('click', e => {
      e.stopPropagation();
      wrapped = !wrapped;
      wrapBtn.setAttribute('aria-pressed', String(wrapped));
      options.onToggleWrap?.(wrapped);
    });
    bar.appendChild(wrapBtn);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'code-card-btn';
  copyBtn.setAttribute('aria-label', t('code.copyCode'));
  const setCopyContent = (copied: boolean) => {
    copyBtn.replaceChildren(
      iconSvg(copied
        ? [['path', { d: 'M20 6 9 17l-5-5' }]]
        : [['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }], ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }]]),
      document.createTextNode(copied ? t('code.copied') : t('code.copy')),
    );
    copyBtn.classList.toggle('is-copied', copied);
  };
  setCopyContent(false);
  let copyTimer = 0;
  copyBtn.addEventListener('mousedown', e => e.stopPropagation());
  copyBtn.addEventListener('click', e => {
    e.stopPropagation();
    const text = options.onCopy();
    void desktop.copyText(text).catch(() => navigator.clipboard?.writeText(text)).then(() => {
      setCopyContent(true);
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => setCopyContent(false), 1600);
    });
  });
  bar.appendChild(copyBtn);

  if (options.extraAction) {
    const extraBtn = document.createElement('button');
    extraBtn.type = 'button';
    extraBtn.className = 'code-card-btn code-card-action';
    extraBtn.textContent = options.extraAction.label;
    extraBtn.addEventListener('mousedown', e => e.stopPropagation());
    extraBtn.addEventListener('click', e => {
      e.stopPropagation();
      options.extraAction?.onClick();
    });
    bar.appendChild(extraBtn);
  }

  return { bar, themeSelect };
}

const PLAIN_ABOVE_LINES = 1200;
const PLAIN_ABOVE_CHARS = 100_000;
const DEFER_ABOVE_LINES = 150;
// Per-line highlighted HTML by language and code, so a widget recreated on scroll or a theme change
// does not run the highlighter again. Bounded by the text it holds, not only by count.
const highlights = new LruCache<string[]>(32, 3_000_000);

/** Build a rich syntax-highlighted code card with header controls and line numbers. */
export function renderCodeCard(options: {
  code: string;
  lang: string;
  editable?: boolean;
  onChangeLang?: (lang: string) => void;
  onEdit?: () => void;
}): { element: HTMLElement; destroy: () => void } {
  const card = document.createElement('div');
  card.className = 'code-card';
  card.dataset.codeTheme = getCodeTheme();

  const header = document.createElement('div');
  header.className = 'code-card-header';

  const lines = options.code.split('\n');
  // Three elements a line plus a token span for every word is what makes a very long block slow to
  // build, and the editor rebuilds a widget whenever it scrolls back into view.
  const plain = lines.length > PLAIN_ABOVE_LINES || options.code.length > PLAIN_ABOVE_CHARS;
  const lang = normalizeCodeLang(options.lang);

  const { bar, themeSelect } = createCodeToolbarControls({
    lang: options.lang,
    editable: options.editable,
    onChangeLang: options.onChangeLang,
    onCopy: () => options.code,
    // One number column cannot follow lines that wrap.
    onToggleWrap: plain ? undefined : wrapped => card.classList.toggle('is-wrapped', wrapped),
    extraAction: options.onEdit ? { label: t('common.edit'), onClick: options.onEdit } : undefined,
  });

  header.append(bar);

  const body = document.createElement('div');
  body.className = 'code-card-body';
  if (options.onEdit) {
    body.title = t('code.clickEditCode');
    body.addEventListener('mousedown', e => e.preventDefault());
    body.addEventListener('click', () => options.onEdit?.());
  }

  const pre = document.createElement('div');
  pre.className = 'code-card-lines';
  const key = lang + '\n' + options.code;
  const ready = plain || lang === 'plaintext' ? undefined : highlights.get(key);
  const cells: HTMLElement[] = [];
  function addRow(number: string, text: string, html?: string) {
    const row = document.createElement('div');
    row.className = 'code-line';
    const no = document.createElement('span');
    no.className = 'code-line-no';
    no.setAttribute('aria-hidden', 'true');
    no.textContent = number;
    const codeSpan = document.createElement('code');
    codeSpan.className = 'code-line-code hljs';
    if (html !== undefined) codeSpan.innerHTML = html;
    else codeSpan.textContent = text || ' ';
    row.append(no, codeSpan);
    cells.push(codeSpan);
    return row;
  }
  if (plain) {
    pre.classList.add('is-plain');
    pre.append(addRow(lines.map((_, index) => index + 1).join('\n'), options.code));
  } else {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) frag.appendChild(addRow(String(i + 1), lines[i], ready?.[i]));
    pre.appendChild(frag);
  }
  body.appendChild(pre);
  card.append(header, body);
  if (plain && lang !== 'plaintext') {
    const note = document.createElement('div');
    note.className = 'code-card-note';
    note.textContent = t('code.codeBlockLongLinesSyntaxHighlightingDisabled', { count: lines.length });
    card.append(note);
  }

  const unsub = subscribeCodeTheme(theme => {
    if (!card.isConnected) {
      unsub();
      return;
    }
    card.dataset.codeTheme = theme;
    themeSelect.value = theme;
  });

  let active = true;
  let timer = 0;
  if (!plain && !ready && lang !== 'plaintext') {
    void import('./code-languages').then(({ highlightCodeLines }) => {
      if (!active) return;
      const paint = () => {
        if (!active) return;
        let highlighted = highlights.get(key);
        if (!highlighted) {
          highlighted = highlightCodeLines(options.code, lang);
          highlights.set(key, highlighted, options.code.length + highlighted.reduce((size, line) => size + line.length, 0));
        }
        cells.forEach((node, i) => { node.innerHTML = highlighted[i] ?? ''; });
      };
      // A long first pass runs after the plain text has been painted, not inside the editor's update.
      if (lines.length > DEFER_ABOVE_LINES) timer = window.setTimeout(paint, 0);
      else paint();
    }).catch(() => { /* Plain code and its controls stay available. */ });
  }
  return { element: card, destroy: () => { active = false; window.clearTimeout(timer); unsub(); } };
}
