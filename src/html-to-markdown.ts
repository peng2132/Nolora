// Turns the HTML a browser, Word or a chat app puts on the clipboard into Markdown. The HTML is
// only ever parsed into a detached document (scripts do not run there and nothing is fetched) and
// read as a tree; no part of it reaches the page.

interface Marks { bold?: boolean; italic?: boolean; strike?: boolean; link?: boolean; cell?: boolean }
/** `tight` blocks (list lines) follow one another without a blank line. */
interface Block { text: string; tight?: boolean; list?: boolean }

const dropped = new Set(['script', 'style', 'meta', 'link', 'head', 'title', 'noscript', 'template', 'iframe', 'object',
  'embed', 'svg', 'canvas', 'audio', 'video', 'button', 'select', 'textarea', 'input', 'map', 'dialog']);
const blockTags = new Set(['address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main',
  'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'ul']);
const blockSelector = [...blockTags].join(',');
const monospace = /monospace|menlo|monaco|consolas|courier|sf ?mono|jetbrains|fira ?code|source code|cascadia|dejavu sans mono/i;
const maxHtml = 2_000_000;

const styleOf = (element: Element) => element.getAttribute('style') ?? '';
const alphanumeric = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);

function hidden(element: Element) {
  return element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true'
    || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(styleOf(element));
}

/** Block elements, and inline wrappers that hold them (Google Docs wraps a whole document in one `<b>`). */
function isBlock(element: Element) {
  return blockTags.has(element.localName) || (element.localName !== 'a' && element.querySelector(blockSelector) !== null);
}

function escapeText(text: string, marks: Marks) {
  let result = text.replace(/[\u200b\u2060\ufeff]/g, '').replace(/[\s\u00a0]+/g, ' ')
    .replace(/[\\*`]/g, '\\$&')
    .replace(/_/g, (mark, at: number, whole: string) => alphanumeric(whole[at - 1]) && alphanumeric(whole[at + 1]) ? mark : '\\_')
    .replace(/\[\[/g, '\\[\\[').replace(/\]\(/g, '\\](').replace(/~~/g, '\\~\\~')
    .replace(/<(?=[a-zA-Z/!?])/g, '\\<').replace(/&(?=#?\w+;)/g, '\\&');
  if (marks.link) result = result.replace(/[\[\]]/g, '\\$&');
  if (marks.cell) result = result.replace(/\|/g, '\\|');
  return result;
}

/** Wraps each line in an emphasis mark, keeping the mark tight against the words as Markdown requires. */
function wrap(text: string, mark: string) {
  return text.split('\n').map(line => {
    const core = line.trim();
    if (!core) return line;
    const start = line.indexOf(core);
    return line.slice(0, start) + mark + core + mark + line.slice(start + core.length);
  }).join('\n');
}

function address(raw: string | null, image = false) {
  let url = (raw ?? '').trim();
  if (url.startsWith('//')) url = 'https:' + url;
  if (!(image ? /^https?:\/\//i : /^(?:https?:\/\/|mailto:)/i).test(url)) return '';
  return url.replace(/[\s()<>]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

function codeSpan(text: string) {
  const code = text.replace(/\s+/g, ' ').trim();
  if (!code) return '';
  const fence = '`'.repeat(Math.max(0, ...Array.from(code.matchAll(/`+/g), run => run[0].length)) + 1);
  const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
  return fence + pad + code + pad + fence;
}

/** Inline content as one string, in which a line break is a bare `\n` until `paragraphs` settles it. */
function inlineChildren(parent: Node, marks: Marks): string {
  let text = '';
  for (const child of parent.childNodes) {
    if (child.nodeType === 3) text += escapeText((child as Text).data, marks);
    else if (child.nodeType === 1) text += inline(child as Element, marks);
  }
  return text;
}

function inline(element: Element, marks: Marks): string {
  const tag = element.localName;
  if (dropped.has(tag) || hidden(element)) return '';
  if (tag === 'br') return '\n';
  if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') return codeSpan(element.textContent ?? '');
  if (tag === 'img') {
    const source = address(element.getAttribute('data-src') || element.getAttribute('data-original') || element.getAttribute('src'), true);
    // One-pixel images are trackers and spacers, not pictures.
    if (!source || /^[01]$/.test(element.getAttribute('width') ?? '') || /^[01]$/.test(element.getAttribute('height') ?? '')) return '';
    return '![' + (element.getAttribute('alt') ?? '').replace(/[\[\]\\\r\n]+/g, ' ').trim() + '](' + source + ')';
  }
  if (tag === 'a') {
    const label = inlineChildren(element, { ...marks, link: true }).replace(/\s*\n\s*/g, ' ').trim();
    const target = address(element.getAttribute('href'));
    if (!target || !label) return label;
    return label === target ? '<' + target + '>' : '[' + label + '](' + target + ')';
  }
  const style = styleOf(element).toLowerCase();
  const weight = /font-weight\s*:\s*([a-z0-9]+)/.exec(style)?.[1];
  const slant = /font-style\s*:\s*([a-z]+)/.exec(style)?.[1];
  const bold = weight ? weight === 'bold' || weight === 'bolder' || Number(weight) >= 600 : tag === 'b' || tag === 'strong';
  const italic = slant ? slant === 'italic' || slant === 'oblique' : tag === 'i' || tag === 'em';
  const strike = tag === 's' || tag === 'strike' || tag === 'del' || /text-decoration[^;]*line-through/.test(style);
  let text = inlineChildren(element, { ...marks, bold: marks.bold || bold, italic: marks.italic || italic, strike: marks.strike || strike });
  // A block met inside inline content (a card inside a link) is flattened onto lines of its own.
  if (blockTags.has(tag)) text = '\n' + text + '\n';
  if (strike && !marks.strike) text = wrap(text, '~~');
  if (italic && !marks.italic) text = wrap(text, '*');
  if (bold && !marks.bold) text = wrap(text, '**');
  return text;
}

/** Splits inline content into paragraphs: one break is a hard line break, two or more end the paragraph. */
function paragraphs(text: string): string[] {
  return text.replace(/ +/g, ' ').replace(/ ?\n ?/g, '\n').split(/\n{2,}/).map(paragraph => paragraph.trim()
    .split('\n').map(line => line.replace(/^(#{1,6}(?=\s|$)|>|[=-]{3,}$)/, '\\$1')).join('  \n')).filter(Boolean);
}

const join = (blocks: Block[]) => blocks.reduce((text, block, index) =>
  text + (index ? (blocks[index - 1].tight && block.tight ? '\n' : '\n\n') : '') + block.text, '');
const indent = (text: string, pad: string) => text.replace(/\n(?!\n|$)/g, '\n' + pad);

function codeLanguage(element: Element) {
  for (const node of [element, element.querySelector('code'), element.parentElement]) {
    if (!node) continue;
    const name = node.getAttribute('class') ?? '';
    const match = /(?:^|\s)(?:language|lang|highlight-source)-([\w#+.-]+)/.exec(name) ?? /brush:\s*([\w#+-]+)/.exec(name);
    const data = match?.[1] ?? node.getAttribute('data-lang') ?? node.getAttribute('data-language') ?? '';
    if (/^[\w#+.-]{1,24}$/.test(data)) return data.toLowerCase();
  }
  return '';
}

/** The text of a `<pre>` as written: `<br>` and line elements end lines, nothing is collapsed. */
function preformatted(node: Node): string {
  let text = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) text += (child as Text).data;
    else if (child.nodeType === 1) {
      const tag = (child as Element).localName;
      if (tag === 'br') text += '\n';
      else if (!dropped.has(tag)) {
        text += preformatted(child);
        if ((tag === 'div' || tag === 'li' || tag === 'p' || tag === 'tr') && !text.endsWith('\n')) text += '\n';
      }
    }
  }
  return text;
}

function codeBlock(element: Element): Block[] {
  const code = preformatted(element).replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!code.trim()) return [];
  const fence = '`'.repeat(Math.max(2, ...Array.from(code.matchAll(/`+/g), run => run[0].length)) + 1);
  return [{ text: fence + codeLanguage(element) + '\n' + code + '\n' + fence }];
}

function list(element: Element, marks: Marks): Block[] {
  const ordered = element.localName === 'ol';
  const start = Number.parseInt(element.getAttribute('start') ?? '', 10);
  let number = Number.isNaN(start) ? 1 : start;
  const items: string[] = [];
  let pad = '  ';
  for (const child of element.children) {
    if (hidden(child)) continue;
    if (child.localName === 'ul' || child.localName === 'ol') {
      // A list placed directly in a list (Word, Google Docs) belongs to the item before it.
      const nested = join(list(child, marks));
      if (!nested) continue;
      if (items.length) items[items.length - 1] += '\n' + pad + indent(nested, pad);
      else items.push(nested);
      continue;
    }
    const box = child.querySelector('input[type="checkbox"]');
    const checked = box && box.closest('li') === child ? box.hasAttribute('checked')
      : child.hasAttribute('data-checked') ? child.getAttribute('data-checked') === 'true' : null;
    const marker = (ordered ? number++ + '. ' : '- ') + (checked === null ? '' : checked ? '[x] ' : '[ ] ');
    pad = ' '.repeat(ordered ? marker.length : 2);
    const body = blocks(child, marks);
    const text = body.reduce((result, block, index) => result + (index ? (block.list ? '\n' : '\n\n') : '') + block.text, '');
    items.push(marker + indent(text, pad));
  }
  return items.length ? [{ text: items.join('\n'), list: true }] : [];
}

function table(element: HTMLTableElement, marks: Marks): Block[] {
  const rows = Array.from(element.rows);
  const cellsOf = (row: HTMLTableRowElement) => Array.from(row.cells).filter(cell => !hidden(cell));
  const width = Math.max(0, ...rows.map(row => cellsOf(row).reduce((count, cell) => count + Math.min(cell.colSpan || 1, 50), 0)));
  // One column, or tables within tables, is page layout: keep what the cells hold, drop the grid.
  if (width < 2 || element.querySelector('table')) return rows.flatMap(row => cellsOf(row).flatMap(cell => blocks(cell, marks)));
  const grid = rows.map(row => {
    const line: string[] = [];
    for (const cell of cellsOf(row)) {
      line.push(join(blocks(cell, { ...marks, cell: true })).replace(/\s*\n\s*/g, ' ').trim());
      for (let extra = Math.min(cell.colSpan || 1, 50); extra > 1; extra--) line.push('');
    }
    while (line.length < width) line.push('');
    return '| ' + line.join(' | ') + ' |';
  });
  const rule = cellsOf(rows[0]).flatMap(cell => {
    const side = (cell.getAttribute('align') ?? /text-align\s*:\s*(\w+)/i.exec(styleOf(cell))?.[1] ?? '').toLowerCase();
    const mark = side === 'center' ? ':---:' : side === 'right' ? '---:' : '---';
    return Array.from({ length: Math.min(cell.colSpan || 1, 50) }, () => mark);
  });
  while (rule.length < width) rule.push('---');
  return [{ text: [grid[0], '| ' + rule.join(' | ') + ' |', ...grid.slice(1)].join('\n') }];
}

/** Word writes a list as paragraphs carrying their level, each with its bullet or number as text. */
function wordListItem(element: Element, marks: Marks): Block[] | null {
  const level = /mso-list\s*:[^;]*level(\d+)/i.exec(styleOf(element));
  if (!level) return null;
  const bullet = Array.from(element.querySelectorAll('[style]')).find(node => /mso-list\s*:\s*ignore/i.test(styleOf(node)));
  const sign = bullet?.textContent?.trim() ?? '';
  bullet?.remove();
  const text = inlineChildren(element, marks).replace(/\s*\n\s*/g, ' ').trim();
  if (!text) return [];
  const marker = /^\d+[.)、]/.test(sign) ? Number.parseInt(sign, 10) + '. ' : /^[a-z]{1,4}[.)]/i.test(sign) ? '1. ' : '- ';
  return [{ text: '    '.repeat(Math.max(0, Number(level[1]) - 1)) + marker + text, tight: true }];
}

function block(element: Element, marks: Marks): Block[] {
  const tag = element.localName;
  switch (tag) {
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const text = inlineChildren(element, { ...marks, bold: true }).replace(/\s*\n\s*/g, ' ').trim();
      return text ? [{ text: '#'.repeat(Number(tag[1])) + ' ' + text }] : [];
    }
    case 'p': return wordListItem(element, marks) ?? paragraphs(inlineChildren(element, marks)).map(text => ({ text }));
    case 'hr': return [{ text: '---' }];
    case 'pre': return codeBlock(element);
    case 'ul': case 'ol': return list(element, marks);
    case 'table': return table(element as HTMLTableElement, marks);
    case 'blockquote': {
      const text = join(blocks(element, marks));
      return text ? [{ text: text.split('\n').map(line => line ? '> ' + line : '>').join('\n') }] : [];
    }
    case 'dt': {
      const text = inlineChildren(element, { ...marks, bold: true }).replace(/\s*\n\s*/g, ' ').trim();
      return text ? [{ text: '**' + text + '**' }] : [];
    }
    case 'li': {
      // An item copied without its list.
      const text = join(blocks(element, marks));
      return text ? [{ text: '- ' + indent(text, '  '), tight: true }] : [];
    }
    default: return blocks(element, marks);
  }
}

function blocks(parent: Node, marks: Marks): Block[] {
  const result: Block[] = [];
  let run = '';
  const flush = () => {
    for (const text of paragraphs(run)) result.push({ text });
    run = '';
  };
  for (const child of parent.childNodes) {
    if (child.nodeType === 3) run += escapeText((child as Text).data, marks);
    if (child.nodeType !== 1) continue;
    const element = child as Element;
    if (dropped.has(element.localName) || hidden(element)) continue;
    if (isBlock(element)) {
      flush();
      result.push(...block(element, marks));
    } else run += inline(element, marks);
  }
  flush();
  return result;
}

/** A code editor or terminal copy: one `<pre>`, or one monospace box, around text that is already on the clipboard as it is. */
function codeCopy(body: Element) {
  let root = body;
  for (;;) {
    const content = Array.from(root.childNodes).filter(node => node.nodeType === 1
      ? !dropped.has((node as Element).localName) : node.nodeType === 3 && !!(node as Text).data.trim());
    if (content.length !== 1 || content[0].nodeType !== 1) return false;
    root = content[0] as Element;
    if (root.localName === 'pre') return true;
    const style = styleOf(root);
    if (monospace.test(/font-family\s*:[^;]*/i.exec(style)?.[0] ?? '') || /white-space\s*:\s*pre\s*(?:;|$)/i.test(style)) {
      return !root.querySelector('h1,h2,h3,h4,h5,h6,ul,ol,table,blockquote,img,a[href]');
    }
    if (root.localName !== 'div' && root.localName !== 'span' && root.localName !== 'font') return false;
  }
}

/**
 * Markdown for pasted HTML, or null when the plain text on the clipboard is the better paste:
 * the HTML is a code editor's or terminal's rendering of that text, is too large, or says nothing.
 */
export function htmlToMarkdown(html: string): string | null {
  if (!html || html.length > maxHtml) return null;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  if (!body || codeCopy(body)) return null;
  return join(blocks(body, {})).trim() || null;
}
