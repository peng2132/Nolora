import { getLocale, t } from './i18n';
import DOMPurify from 'dompurify';
import { Marked, type Token, type Tokens } from 'marked';
import { codeLangLabel, normalizeCodeLang } from './code-highlight';
import { blockLanguage, blockName, readBlock, type DataBlock, type GraphBlock } from './note-blocks';

/* ==================== Cancellation and bounded concurrency ==================== */

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException(t('export.exportCanceled'), 'AbortError');
}

/** Settles with the task, or rejects as soon as the signal aborts: a hung download cannot be stopped, only left behind. */
export function abortable<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException(t('export.exportCanceled'), 'AbortError'));
    if (signal.aborted) {
      task.catch(() => { /* abandoned */ });
      stop();
      return;
    }
    signal.addEventListener('abort', stop, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Runs `work` over the items with at most `limit` in flight. */
export async function mapPool<T>(
  items: readonly T[], limit: number, work: (item: T, index: number) => Promise<void>, signal?: AbortSignal,
) {
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      throwIfAborted(signal);
      const index = next++;
      await work(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
}

export const imageLoadLimit = 5;

/* ==================== Self-contained HTML ==================== */

export type HtmlExportInput = {
  title: string;
  dateText: string;
  tags: string[];
  /** Tokens from the export lexer: wiki links and TeX arrive as `wikilink`, `mathInline` and `mathBlock`. */
  tokens: Token[];
  loadImageBlob: (target: string, signal?: AbortSignal) => Promise<Blob>;
  /** Draws a board as a PNG; null or a rejection leaves a note in its place. */
  renderBoard: (block: GraphBlock) => Promise<Blob | null>;
  dataTable: (block: DataBlock) => { headers: string[]; rows: string[][] } | null;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
};

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

// Above this a block is exported as plain text: one highlight.js pass over it would stall the window.
const highlightLimit = 200_000;

const inlineImageTypes = /^image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/;

async function imageType(blob: Blob) {
  const declared = blob.type.toLowerCase().split(';', 1)[0].trim().replace('image/jpg', 'image/jpeg');
  if (inlineImageTypes.test(declared)) return declared;
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const starts = (...bytes: number[]) => bytes.every((byte, index) => head[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp';
  return '';
}

/** Encodes off the main thread; the type is ours, never the one the reader reports. */
function blobDataUrl(blob: Blob, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const encoded = String(reader.result);
      resolve(`data:${mime};base64,${encoded.slice(encoded.indexOf(',') + 1)}`);
    };
    reader.onerror = () => reject(reader.error ?? new Error(t('export.couldNotReadImageLabel')));
    reader.readAsDataURL(blob);
  });
}

// KaTeX wraps its MathML in <semantics> with the TeX as <annotation>. The sanitiser drops both
// elements but would keep the annotation's text, which then shows up beside the formula.
const plainMathMl = (markup: string) => markup
  .replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, '')
  .replace(/<\/?semantics>/g, '');

const headingId = (text: string) =>
  text.toLowerCase().normalize('NFC').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '');

const stylesheet = `
:root{color-scheme:light dark;--bg:#fcfcfa;--ink:#1f2621;--muted:#636f67;--accent:#2b7353;--line:#dce2dd;--soft:#f2f4f1;--quote:#f5f8f5;--head:#eff3f0;
--code-bg:#f6f8fa;--code-fg:#24292f;--tok-comment:#6e7781;--tok-keyword:#cf222e;--tok-string:#0a3069;--tok-number:#0550ae;--tok-title:#8250df;--tok-type:#953800;--tok-attr:#116329;--tok-builtin:#0550ae}
@media (prefers-color-scheme:dark){:root{--bg:#151a20;--ink:#ecf1ed;--muted:#99a8a0;--accent:#58c092;--line:#2c353f;--soft:#1e252d;--quote:#1a2128;--head:#1d242c;
--code-bg:#23272e;--code-fg:#abb2bf;--tok-comment:#7f848e;--tok-keyword:#c678dd;--tok-string:#98c379;--tok-number:#d19a66;--tok-title:#61afef;--tok-type:#e5c07b;--tok-attr:#56b6c2;--tok-builtin:#e06c75}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.75 "PingFang SC","Microsoft YaHei UI","Noto Sans CJK SC",system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:break-word}
.note{max-width:780px;margin:0 auto;padding:56px 28px 64px}
.note-head{margin-bottom:28px;padding-bottom:18px;border-bottom:1px solid var(--line)}
.note-head h1{margin:0;font-size:30px;line-height:1.3;font-weight:650}
.note-meta{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:10px 0 0;color:var(--muted);font-size:13px}
.note-meta .tag{padding:1px 9px;border-radius:999px;background:var(--soft)}
h1,h2,h3,h4,h5,h6{margin:1.7em 0 .6em;line-height:1.35;font-weight:650}
h1{font-size:26px}h2{font-size:22px}h3{font-size:19px}h4{font-size:17px}h5,h6{font-size:16px}
p,ul,ol,blockquote,pre,figure,.table-wrap,.math-block{margin:0 0 1em}
ul,ol{padding-left:1.6em}
li>p{margin-bottom:.4em}
li.task{list-style:none;margin-left:-1.4em}
.task-box{color:var(--muted);margin-right:.15em}
.task-box.done{color:var(--accent)}
a{color:var(--accent);text-underline-offset:3px}
a:not([href]){color:inherit;text-decoration:none}
.wikilink{color:var(--accent)}
img{max-width:100%;height:auto;border-radius:8px;vertical-align:middle}
figure{text-align:center}
figcaption{margin-top:6px;color:var(--muted);font-size:13px}
.missing{color:var(--muted);font-size:14px}
blockquote{margin-left:0;margin-right:0;padding:10px 16px;border-left:3.5px solid var(--accent);border-radius:0 6px 6px 0;background:var(--quote);color:var(--muted)}
blockquote>:last-child{margin-bottom:0}
hr{height:1px;margin:2em 0;border:0;background:var(--line)}
code,pre,kbd,samp{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace}
code{padding:.12em .4em;border-radius:4px;background:var(--soft);color:var(--accent);font-size:.875em}
pre.code{position:relative;padding:14px 16px;border:1px solid var(--line);border-radius:8px;background:var(--code-bg);color:var(--code-fg);font-size:13.5px;line-height:1.6;overflow-x:auto;tab-size:2}
pre.code[data-lang]{padding-top:30px}
pre.code[data-lang]::before{content:attr(data-lang);position:absolute;top:7px;right:12px;color:var(--tok-comment);font:500 11.5px/1.4 system-ui,sans-serif}
pre.code code{padding:0;border-radius:0;background:none;color:inherit;font-size:inherit}
.hljs-comment,.hljs-quote{color:var(--tok-comment);font-style:italic}
.hljs-keyword,.hljs-selector-tag,.hljs-subst,.hljs-operator{color:var(--tok-keyword)}
.hljs-string,.hljs-doctag,.hljs-regexp,.hljs-addition{color:var(--tok-string)}
.hljs-number,.hljs-literal,.hljs-variable,.hljs-template-variable{color:var(--tok-number)}
.hljs-title,.hljs-section,.hljs-name{color:var(--tok-title);font-weight:550}
.hljs-type,.hljs-title.class_{color:var(--tok-type)}
.hljs-attr,.hljs-attribute,.hljs-property,.hljs-symbol,.hljs-bullet,.hljs-meta{color:var(--tok-attr)}
.hljs-built_in,.hljs-deletion{color:var(--tok-builtin)}
.hljs-emphasis{font-style:italic}.hljs-strong{font-weight:680}
.table-wrap{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:14.5px}
th,td{padding:7px 10px;border:1px solid var(--line);text-align:left;vertical-align:top}
th{background:var(--head);font-weight:650;white-space:nowrap}
td img,th img{max-width:min(100%,320px)}
caption{margin-bottom:6px;color:var(--muted);font-size:13px;text-align:left}
math{font-family:"STIX Two Math","Cambria Math","Latin Modern Math",math;font-size:1.12em}
.math-block,.math-display{display:block;overflow-x:auto;text-align:center}
.math-display{margin:.6em 0}
.katex-error,code.tex{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:.875em}
.note-foot{margin-top:48px;padding-top:14px;border-top:1px solid var(--line);color:var(--muted);font-size:12px;text-align:right}
@media print{body{background:#fff}.note{max-width:none;padding:0}pre.code{white-space:pre-wrap}a{color:inherit}h1,h2,h3,h4{break-after:avoid}pre,table,figure,blockquote{break-inside:avoid}}
`.trim();

/**
 * One file that opens anywhere: styles and pictures are inside it, formulas are MathML and code
 * is coloured ahead of time, so it carries no script and no reference to another resource.
 */
export async function renderHtmlExport(input: HtmlExportInput): Promise<{ blob: Blob; skippedImages: number; rawFormulas: number }> {
  const { title, dateText, tags, tokens, onProgress, signal } = input;
  // Without a DOM the sanitiser hands its input back untouched; refuse rather than write that.
  if (!DOMPurify.isSupported) throw new Error(t('export.htmlExportUnavailableInEnvironment'));

  let hasMath = false;
  let hasCode = false;
  const probe = new Marked();
  probe.walkTokens(tokens, token => {
    if (token.type === 'mathInline' || token.type === 'mathBlock') hasMath = true;
    else if (token.type === 'code') {
      const lang = ((token as Tokens.Code).lang ?? '').trim().toLowerCase();
      if (lang === 'math' || lang === 'latex') hasMath = true;
      else if (lang !== blockLanguage && normalizeCodeLang(lang) !== 'plaintext') hasCode = true;
    }
  });
  // Either renderer failing to load degrades to readable source, not to a failed export.
  const [katex, highlight] = await abortable(Promise.all([
    hasMath ? import('katex').then(module => module.default, () => null) : null,
    hasCode ? import('./code-languages').then(module => module.highlightCodeLines, () => null) : null,
  ]), signal);

  let rawFormulas = 0;
  let skippedImages = 0;
  const boards: GraphBlock[] = [];

  const math = (source: string, display: boolean) => {
    const tex = source.trim();
    if (katex) {
      try {
        const markup = katex.renderToString(tex, { displayMode: display, output: 'mathml', throwOnError: false, strict: 'ignore', trust: false });
        return `<span class="math${display ? ' math-display' : ''}" data-tex="${escapeHtml(tex)}">${plainMathMl(markup)}</span>`;
      } catch { /* falls through to the source */ }
    }
    rawFormulas++;
    return `<code class="tex">${escapeHtml(tex)}</code>`;
  };

  const markdown = new Marked({ gfm: true }, {
    extensions: [
      { name: 'wikilink', renderer: token => `<span class="wikilink">${escapeHtml(String(token.text ?? ''))}</span>` },
      { name: 'mathInline', renderer: token => math(String(token.text ?? ''), token.raw.startsWith('$$')) },
      { name: 'mathBlock', renderer: token => `<div class="math-block">${math(String(token.text ?? ''), true)}</div>\n` },
    ],
    renderer: {
      // Pictures are referenced here and inlined once the markup has been sanitised.
      image({ href, text, title: hint }) {
        return `<img data-asset="${escapeHtml(href)}" alt="${escapeHtml(text)}"${hint ? ` title="${escapeHtml(hint)}"` : ''}>`;
      },
      // A form control would be live in the exported page; a glyph says the same.
      checkbox({ checked }) {
        return `<span class="task-box${checked ? ' done' : ''}" role="img" aria-label="${checked ? t('common.completed') : t('common.incomplete')}">${checked ? '☑' : '☐'}</span> `;
      },
      listitem(item) {
        return item.task ? `<li class="task">${this.parser.parse(item.tokens)}</li>\n` : false;
      },
      code({ text, lang }) {
        const info = (lang ?? '').trim();
        if (info === blockLanguage) {
          const block = readBlock(text);
          if (block && block.kind !== 'data') {
            boards.push(block);
            const name = escapeHtml(blockName(block));
            return `<figure><img data-board="${boards.length - 1}" alt="${name}"><figcaption>${name}</figcaption></figure>\n`;
          }
          if (block) {
            const table = input.dataTable(block);
            if (!table) return '';
            const row = (cells: string[], tag: string) => `<tr>${cells.map(cell => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('')}</tr>`;
            return `<table><caption>${escapeHtml(blockName(block))}</caption><thead>${row(table.headers, 'th')}</thead>`
              + `<tbody>${table.rows.map(cells => row(cells, 'td')).join('')}</tbody></table>\n`;
          }
        }
        if (/^(?:math|latex)$/i.test(info)) return `<div class="math-block">${math(text, true)}</div>\n`;
        const name = normalizeCodeLang(info);
        const body = highlight && name !== 'plaintext' && text.length <= highlightLimit
          // The per-line highlighter pads empty lines so each keeps its height in the editor.
          ? highlight(text, name).map(line => line === ' ' ? '' : line).join('\n')
          : escapeHtml(text);
        const label = name !== 'plaintext' ? codeLangLabel(name) : info.split(/[\s,{]/, 1)[0];
        return `<pre class="code"${label ? ` data-lang="${escapeHtml(label)}"` : ''}><code>${body}</code></pre>\n`;
      },
    },
  });

  onProgress?.(t('export.preparingContent'));
  const clean = DOMPurify.sanitize(markdown.parser(tokens), {
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'video', 'audio',
      'source', 'track', 'picture', 'canvas', 'dialog', 'template', 'slot', 'map', 'area'],
    FORBID_ATTR: ['srcset', 'background', 'poster', 'action', 'usemap', 'contenteditable', 'autofocus', 'tabindex'],
  });
  // A template's content is inert: nothing in it is fetched or run while it is being reworked.
  const template = document.createElement('template');
  template.innerHTML = clean;
  const root = template.content;

  const missing = (text: string) => {
    const note = document.createElement('span');
    note.className = 'missing';
    note.textContent = text;
    return note;
  };

  const used = new Set<string>();
  root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((heading, index) => {
    const slug = headingId(heading.textContent ?? '') || 'heading';
    const id = used.has(slug) ? `${slug}-${index}` : slug;
    used.add(id);
    heading.id = id;
  });
  root.querySelectorAll('a[href]').forEach(link => {
    const href = link.getAttribute('href') ?? '';
    if (/^(?:https?:\/\/|mailto:)/i.test(href)) {
      link.setAttribute('rel', 'noopener noreferrer');
      return;
    }
    let anchor = '';
    if (href.startsWith('#')) {
      try { anchor = decodeURIComponent(href.slice(1)); } catch { /* not a heading link */ }
    }
    const id = used.has(anchor) ? anchor : headingId(anchor);
    // Links to other notes and files have nothing to point at once the page leaves the library.
    if (id && used.has(id)) link.setAttribute('href', '#' + encodeURIComponent(id));
    else link.removeAttribute('href');
  });
  root.querySelectorAll('table').forEach(table => {
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    table.replaceWith(wrap);
    wrap.append(table);
  });

  const images = [...root.querySelectorAll('img')];
  const boardImages = images.filter(image => image.hasAttribute('data-board'));
  const pictures = new Map<string, HTMLImageElement[]>();
  for (const image of images) {
    if (image.hasAttribute('data-board')) continue;
    // Raw HTML in the note may bring its own <img src>; it is inlined like any other picture.
    const target = image.getAttribute('data-asset') ?? image.getAttribute('src') ?? '';
    for (const name of ['data-asset', 'src', 'loading']) image.removeAttribute(name);
    pictures.set(target, [...(pictures.get(target) ?? []), image]);
  }

  for (const image of boardImages) {
    throwIfAborted(signal);
    const block = boards[Number(image.getAttribute('data-board'))];
    image.removeAttribute('data-board');
    let url = '';
    try {
      const png = block ? await abortable(input.renderBoard(block), signal) : null;
      if (png) url = await blobDataUrl(png, 'image/png');
    } catch { /* reported below; one board that cannot be drawn must not abort the export */ }
    throwIfAborted(signal);
    if (url) image.setAttribute('src', url);
    else {
      skippedImages++;
      (image.closest('figure') ?? image).replaceWith(missing(t('export.couldNotBeRendered', { value: image.alt || t('block.board') })));
    }
  }

  let loaded = 0;
  await mapPool([...pictures], imageLoadLimit, async ([target, elements]) => {
    let url = '';
    try {
      if (!target) throw new Error(t('export.imageUrlEmpty'));
      const blob = await abortable(input.loadImageBlob(target, signal), signal);
      const mime = await imageType(blob);
      if (!mime) throw new Error(t('export.selectedFileNotImage'));
      url = await blobDataUrl(blob, mime);
    } catch { /* counted below */ }
    throwIfAborted(signal);
    onProgress?.(t('export.loadingImage', { current: ++loaded, count: pictures.size }));
    for (const image of elements) {
      if (url) image.setAttribute('src', url);
      else {
        skippedImages++;
        image.replaceWith(missing(t('export.imageCouldNotBeLoaded', { value: image.alt || target || t('common.image') })));
      }
    }
  }, signal);

  // Last pass over what will be written: nothing executable, nothing that loads from elsewhere.
  root.querySelectorAll('script,style,link,meta,base,iframe,frame,object,embed,form').forEach(node => node.remove());
  for (const element of root.querySelectorAll('*')) {
    for (const { name, value } of [...element.attributes]) {
      const local = name.toLowerCase();
      if (local.startsWith('on') || local === 'xlink:href' || local === 'srcset'
        || (local === 'href' && element.localName !== 'a')
        || (local === 'src' && !(element.localName === 'img' && value.startsWith('data:image/')))
        || (local === 'style' && /url\s*\(|image-set|@import|expression|\\/i.test(value))) {
        element.removeAttribute(name);
      }
    }
  }

  onProgress?.(t('export.preparingLayout'));
  const meta = [
    dateText ? `<span>${escapeHtml(dateText)}</span>` : '',
    ...tags.map(tag => `<span class="tag">#${escapeHtml(tag)}</span>`),
  ].join('');
  const page = '<!DOCTYPE html>\n<html lang="' + getLocale() + '">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    // Belt and braces for the sanitiser: the page may show its own pictures and styles, nothing else.
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">\n'
    + '<meta name="color-scheme" content="light dark">\n<meta name="generator" content="Nolora">\n'
    + `<title>${escapeHtml(title)}</title>\n<style>\n${stylesheet}\n</style>\n</head>\n<body>\n<article class="note">\n`
    + `<header class="note-head"><h1>${escapeHtml(title)}</h1>${meta ? `<p class="note-meta">${meta}</p>` : ''}</header>\n`
    + `${template.innerHTML}\n<footer class="note-foot">${escapeHtml(t('export.byNolora'))}</footer>\n</article>\n</body>\n</html>\n`;
  return { blob: new Blob([page], { type: 'text/html;charset=utf-8' }), skippedImages, rawFormulas };
}
