import { Marked, type Token, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import { cellText, materialize, viewRecords } from './data-model';
import { formatDate, t } from './i18n';
import { desktop } from './desktop';
import { renderGraphPng } from './graph-export';
import { blockLanguage, blockName, readBlock, type DataBlock, type GraphBlock } from './note-blocks';
import { abortable, imageLoadLimit, mapPool, renderHtmlExport, throwIfAborted } from './note-export-html';
import { noteName, problem, type ExportTarget } from './types';

export type NoteExportFormat = 'docx' | 'pdf' | 'md' | 'png' | 'html';

export type ExportRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
  /** A picture inside a heading, quote or table cell; `text` is then its alt text. */
  image?: MediaImage;
};

export type MediaImage = {
  /** Encoded file for embedding in a .docx; absent when the image is only drawn. */
  bytes?: Uint8Array;
  /** Decoded picture for canvas output; absent for .docx. */
  element?: HTMLImageElement;
  mime: string;
  ext: 'png' | 'jpg' | 'gif';
  width: number;
  height: number;
};

export type ListMarker =
  | { kind: 'bullet' }
  | { kind: 'task'; checked: boolean }
  /** `list` identifies one ordered list, so numbering restarts for the next one. */
  | { kind: 'number'; value: number; list: number; start: number };

export type ExportBlock = (
  | { type: 'heading'; level: number; runs: ExportRun[] }
  | { type: 'paragraph'; runs: ExportRun[] }
  | { type: 'quote'; runs: ExportRun[] }
  | { type: 'item'; marker: ListMarker; runs: ExportRun[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; headers: ExportRun[][]; rows: ExportRun[][][] }
  | { type: 'image'; image: MediaImage; alt: string; caption?: string }
  | { type: 'hr' }
  /** Nesting level: content inside list items and block quotes sits one step in. */
) & { indent?: number };

export type NoteExportOptions = {
  format: NoteExportFormat;
  title?: string;
  path: string;
  text: string;
  modified?: number;
  tags?: string[];
  /** Resolves a note image to a URL the webview can draw; used for images inside boards. */
  loadImage: (target: string) => Promise<string>;
  /** Fetches any image the note references (vault-relative, blob:, data: or http(s)). */
  loadImageBlob: (target: string, signal?: AbortSignal) => Promise<Blob>;
  /** Short status text while the export runs. */
  onProgress?: (message: string, cancellable?: boolean) => void;
  /** Aborting stops the export before anything is written; it then resolves like a cancelled save dialog. */
  signal?: AbortSignal;
  host: HTMLElement;
};

export type NoteExportResult = {
  /** Null when the user cancelled the save dialog or aborted the export. */
  savedPath: string | null;
  label: string;
  /** Images that could not be included in the exported file. */
  skippedImages: number;
  /** Formulas written as TeX source, because Word, PDF and long-image output cannot typeset them. */
  rawFormulas: number;
  target: ExportTarget | null;
};

const exportFont = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
const monoFont = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

const reservedNames = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i;

export function safeFileName(title: string, fallback: string) {
  const clean = (value: string) => {
    const text = Array.from(value.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' '))
      .slice(0, 80).join('').replace(/^[\s.]+|[\s.]+$/g, '');
    return reservedNames.test(text) ? '_' + text : text;
  };
  return clean(title) || clean(fallback) || '笔记';
}

function escapeXml(value: string) {
  return value
    // Characters XML 1.0 forbids (pasted terminal output often carries ESC) and lone surrogates.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** Percent-encodes raw characters in a PDF link URI without double-encoding existing escapes like `%20` or `%2F`. */
export function pdfLinkUri(url: string) {
  const safe = url.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
  return safe
    .replace(/%(?![0-9a-fA-F]{2})|[^\u0021-\u007e]/gu, part => encodeURIComponent(part))
    .replace(/[\\()]/g, char => '\\' + char);
}

/* ==================== Markdown lexing ==================== */

const escapedAt = (text: string, at: number) => {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && text[i] === '\\'; i--) slashes++;
  return slashes % 2 === 1;
};

function closingDoubleDollar(src: string, from: number) {
  for (let i = from; i + 1 < src.length; i++) {
    if (src[i] === '$' && src[i + 1] === '$' && !escapedAt(src, i)) return i;
  }
  return -1;
}

// Wiki links, handled by the lexer so `[[ ... ]]` inside code is left alone.
const wikiLinkExtension: TokenizerAndRendererExtension = {
  name: 'wikilink',
  level: 'inline',
  start(src) {
    const at = src.indexOf('[[');
    return at < 0 ? undefined : at;
  },
  tokenizer(src) {
    const match = /^\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/.exec(src);
    if (!match) return undefined;
    return { type: 'wikilink', raw: match[0], text: (match[2] ?? match[1]).trim() };
  },
  renderer: token => token.text as string,
};

// TeX is lifted out before Markdown inline rules can eat its `*`, `_` and backslashes.
// The delimiter rules follow the editor's (math-render.ts scanMathRanges).
const mathInlineExtension: TokenizerAndRendererExtension = {
  name: 'mathInline',
  level: 'inline',
  start(src) {
    const at = src.indexOf('$');
    return at < 0 ? undefined : at;
  },
  tokenizer(src) {
    if (src[0] !== '$') return undefined;
    if (src[1] === '$') {
      const close = closingDoubleDollar(src, 2);
      const tex = close < 0 ? '' : src.slice(2, close).trim();
      return tex ? { type: 'mathInline', raw: src.slice(0, close + 2), text: tex } : undefined;
    }
    const next = src[1];
    if (!next || next === ' ' || next === '\t' || next === '\n') return undefined;
    const lineEnd = src.indexOf('\n');
    const limit = lineEnd < 0 ? src.length : lineEnd;
    for (let j = 2; j < limit; j++) {
      if (src[j] !== '$' || escapedAt(src, j)) continue;
      if (src[j + 1] === '$') return undefined;
      const before = src[j - 1];
      const after = src[j + 1];
      if (before === ' ' || before === '\t' || (after && /\d/.test(after))) continue;
      const tex = src.slice(1, j);
      return tex.trim() ? { type: 'mathInline', raw: src.slice(0, j + 1), text: tex } : undefined;
    }
    return undefined;
  },
  renderer: token => token.text as string,
};

const mathBlockExtension: TokenizerAndRendererExtension = {
  name: 'mathBlock',
  level: 'block',
  start(src) {
    return /^ {0,3}\$\$/m.exec(src)?.index;
  },
  tokenizer(src) {
    const open = /^ {0,3}\$\$/.exec(src);
    if (!open) return undefined;
    const close = closingDoubleDollar(src, open[0].length);
    if (close < 0) return undefined;
    // Text after the closing `$$` on the same line makes this part of a paragraph.
    const tail = /^[ \t]*(?:\n+|$)/.exec(src.slice(close + 2));
    const tex = src.slice(open[0].length, close).trim();
    if (!tail || !tex) return undefined;
    return { type: 'mathBlock', raw: src.slice(0, close + 2 + tail[0].length), text: tex };
  },
  renderer: token => token.text as string,
};

const exportMarkdown = new Marked({ gfm: true }, { extensions: [wikiLinkExtension, mathBlockExtension, mathInlineExtension] });

const cjk = /[⺀-鿿豈-﫿＀-￯]/;
const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Plain text of an inline text token: entities decoded and soft line breaks joined. */
function proseText(text: string) {
  return text
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name: string) => name === '#39' ? "'" : entities[name])
    // A newline inside a paragraph is a space in Markdown, and nothing between CJK characters.
    .replace(/[ \t]*\n[ \t]*/g, (match, at: number, whole: string) =>
      cjk.test(whole[at - 1] ?? '') && cjk.test(whole[at + match.length] ?? '') ? '' : ' ');
}

type InlineContext = {
  /** The loaded picture for an image token; without it the image is named in text. */
  image?: (token: Tokens.Image) => MediaImage | null | undefined;
  onMissingImage?: () => void;
  onFormula?: () => void;
};

function inlineTokensToRuns(tokens: Token[] | undefined, inherited: Partial<ExportRun> = {}, context: InlineContext = {}): ExportRun[] {
  if (!tokens?.length) return [];
  const runs: ExportRun[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const nested = (token as Tokens.Text).tokens;
        if (nested?.length) runs.push(...inlineTokensToRuns(nested, inherited, context));
        else if (token.raw || (token as Tokens.Text).text) {
          runs.push({ ...inherited, text: proseText((token as Tokens.Text).text ?? token.raw) });
        }
        break;
      }
      case 'escape':
        runs.push({ ...inherited, text: (token as Tokens.Escape).text });
        break;
      case 'strong':
        runs.push(...inlineTokensToRuns((token as Tokens.Strong).tokens, { ...inherited, bold: true }, context));
        break;
      case 'em':
        runs.push(...inlineTokensToRuns((token as Tokens.Em).tokens, { ...inherited, italic: true }, context));
        break;
      case 'del':
        runs.push(...inlineTokensToRuns((token as Tokens.Del).tokens, { ...inherited, strike: true }, context));
        break;
      case 'codespan':
        runs.push({ ...inherited, text: (token as Tokens.Codespan).text, code: true });
        break;
      case 'mathInline':
        // TeX source, intact, in the code style: there is no TeX renderer for Word or canvas output.
        context.onFormula?.();
        runs.push({ ...inherited, text: (token as Tokens.Generic).text as string, code: true });
        break;
      case 'wikilink':
        runs.push({ ...inherited, text: (token as Tokens.Generic).text as string });
        break;
      case 'br':
        runs.push({ ...inherited, text: '\n' });
        break;
      case 'link': {
        const linkToken = token as Tokens.Link;
        const inner = inlineTokensToRuns(linkToken.tokens, {
          ...inherited,
          link: /^(https?:\/\/|mailto:)/i.test(linkToken.href ?? '') ? linkToken.href : undefined,
        }, context);
        if (inner.length) runs.push(...inner);
        else runs.push({ ...inherited, text: linkToken.text || linkToken.href });
        break;
      }
      case 'image': {
        const img = token as Tokens.Image;
        const media = context.image?.(img);
        if (media) {
          runs.push({ ...inherited, text: img.text || t('common.image'), image: media });
        } else {
          context.onMissingImage?.();
          runs.push({ ...inherited, text: `[${context.image ? t('export.imageCouldNotBeLoadedLabel') : t('common.image')}: ${img.text || img.href}]` });
        }
        break;
      }
      case 'html': {
        const raw = proseText((token as Tokens.HTML).text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
        if (raw) runs.push({ ...inherited, text: raw });
        break;
      }
      case 'checkbox':
        break;
      default:
        if ('text' in token && typeof token.text === 'string' && token.text) {
          runs.push({ ...inherited, text: token.text });
        }
    }
  }
  return runs;
}

const runsText = (runs: ExportRun[]) => runs.map(run => run.text).join('').replace(/\s+/g, ' ').trim();

/** Front matter, title and Markdown tokens of a note. Exported for tests. */
export function lexNoteForExport(raw: string, fallbackTitle: string) {
  let body = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  let frontTitle = '';
  const frontTags: string[] = [];
  const fm = body.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (fm) {
    body = body.slice(fm[0].length);
    const titleMatch = fm[1].match(/^title:\s*(.+)$/m);
    if (titleMatch) frontTitle = titleMatch[1].trim().replace(/^['"]|['"]$/g, '');
    const tagsMatch = fm[1].match(/^tags:\s*\[(.*)\]$/m);
    if (tagsMatch) {
      for (const part of tagsMatch[1].split(',')) {
        const clean = part.trim().replace(/^['"#]+|['"]+$/g, '');
        if (clean) frontTags.push(clean);
      }
    }
  }
  const tokens: Token[] = exportMarkdown.lexer(body);
  // The first heading usually is the title: show it once, not as title plus a repeated heading.
  const first = tokens.findIndex(token => token.type !== 'space');
  const heading = tokens[first] as Tokens.Heading | undefined;
  const headingText = heading?.type === 'heading' ? runsText(inlineTokensToRuns(heading.tokens)) : '';
  const title = frontTitle || (heading?.depth === 1 ? headingText : '') || fallbackTitle;
  if (headingText && headingText === title.replace(/\s+/g, ' ').trim()) tokens.splice(0, first + 1);
  return { title, frontTags, tokens };
}

/* ==================== Images ==================== */

const objectUrls = {
  create: (blob: Blob) => URL.createObjectURL(blob),
  revoke: (url: string) => URL.revokeObjectURL(url),
};

function decodeImage(blob: Blob): Promise<HTMLImageElement> {
  const url = objectUrls.create(blob);
  return new Promise((resolve, reject) => {
    const img = new Image();
    // A decoded image stays drawable after its object URL is released.
    img.onload = () => { objectUrls.revoke(url); resolve(img); };
    img.onerror = () => { objectUrls.revoke(url); reject(new Error(t('export.couldNotDecodeImage'))); };
    img.src = url;
  });
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number | undefined, failure: string) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error(failure))), type, quality));
}

/** Frees a canvas backing store now instead of waiting for garbage collection. */
function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Prepares one image for the output format. Word gets the encoded bytes (PNG, JPEG and
 * GIF as they are, anything else transcoded to PNG, since older Word cannot show WebP
 * or AVIF); canvas formats keep only the decoded picture.
 */
async function normalizeMediaBlob(blob: Blob, embed: boolean): Promise<MediaImage> {
  const element = await decodeImage(blob);
  const width = Math.max(1, element.naturalWidth);
  const height = Math.max(1, element.naturalHeight);
  if (!embed) return { element, mime: blob.type || 'image/png', ext: 'png', width, height };
  const mime = (blob.type || '').toLowerCase().replace('image/jpg', 'image/jpeg');
  if (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif') {
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/gif' ? 'gif' : 'png';
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime, ext, width, height };
  }
  const canvas = document.createElement('canvas');
  // Keep transcoded pictures within what a document page can show anyway.
  const scale = Math.min(1, 2400 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  try {
    canvas.getContext('2d')!.drawImage(element, 0, 0, canvas.width, canvas.height);
    const png = await canvasBlob(canvas, 'image/png', undefined, t('export.couldNotEncodePng'));
    return { bytes: new Uint8Array(await png.arrayBuffer()), mime: 'image/png', ext: 'png', width, height };
  } finally {
    releaseCanvas(canvas);
  }
}

function dataBlockToTable(block: DataBlock): ExportBlock | null {
  const computed = materialize(block);
  const view = block.views.find(item => item.id === block.active) ?? block.views[0];
  const records = view ? viewRecords(computed, view) : computed.records;
  const hidden = new Set(view?.hidden ?? []);
  const fields = computed.fields.filter(field => !hidden.has(field.id));
  // A table row without cells is not valid in a Word document.
  if (!fields.length) return null;
  const headers: ExportRun[][] = fields.map(field => [{ text: field.name, bold: true }]);
  const rows: ExportRun[][][] = records.map(record =>
    fields.map(field => [{ text: cellText(field, record.values[field.id]) || '—' }]),
  );
  return { type: 'table', headers, rows };
}

const imageOf = (token: Token): Tokens.Image | null => {
  if (token.type === 'image') return token as Tokens.Image;
  // `[![alt](image)](link)`: an image wrapped in a link is still that image.
  const inner = token.type === 'link' ? (token as Tokens.Link).tokens.filter(item => item.type !== 'text' || item.raw.trim()) : [];
  return inner.length === 1 && inner[0].type === 'image' ? inner[0] as Tokens.Image : null;
};

type PrepareOptions = Pick<NoteExportOptions, 'host' | 'loadImage' | 'loadImageBlob' | 'onProgress' | 'signal'> & { embed: boolean };

/**
 * Fetches every picture the note references, a few at a time: one after another, each dead
 * remote address held the export for its whole timeout. A picture used twice is fetched once.
 */
async function loadImages(tokens: Token[], { loadImageBlob, onProgress, signal, embed }: PrepareOptions) {
  const targets = new Set<string>();
  exportMarkdown.walkTokens(tokens, token => { if (token.type === 'image') targets.add((token as Tokens.Image).href); });
  const images = new Map<string, MediaImage>();
  let loaded = 0;
  await mapPool([...targets], imageLoadLimit, async target => {
    try {
      images.set(target, await abortable(loadImageBlob(target, signal).then(blob => normalizeMediaBlob(blob, embed)), signal));
    } catch { /* reported where the picture is used */ }
    throwIfAborted(signal);
    onProgress?.(t('export.loadingImage', { current: ++loaded, count: targets.size }));
  }, signal);
  return images;
}

type Prepared = { blocks: ExportBlock[]; skippedImages: number; rawFormulas: number };

async function prepareBlocks(tokens: Token[], options: PrepareOptions): Promise<Prepared> {
  const { host, loadImage, signal, embed } = options;
  const blocks: ExportBlock[] = [];
  const images = await loadImages(tokens, options);
  let skippedImages = 0;
  let rawFormulas = 0;
  let lists = 0;
  const inline: InlineContext = {
    image: img => images.get(img.href),
    onMissingImage: () => { skippedImages++; },
    onFormula: () => { rawFormulas++; },
  };
  const runsOf = (inner: Token[] | undefined, inherited: Partial<ExportRun> = {}) => inlineTokensToRuns(inner, inherited, inline);
  const push = (block: ExportBlock, indent: number) => { blocks.push(indent ? { ...block, indent } : block); };

  function image(img: Tokens.Image, indent: number) {
    const media = images.get(img.href);
    if (media) {
      push({ type: 'image', image: media, alt: img.text || t('common.image'), caption: img.text || undefined }, indent);
    } else {
      skippedImages++;
      push({ type: 'paragraph', runs: [{ text: t('export.imageCouldNotBeLoadedLabel2', { text: img.text || img.href }) }] }, indent);
    }
  }

  /** A paragraph's inline content; images inside it become blocks of their own. */
  function flow(inner: Token[], indent: number, lead?: (runs: ExportRun[]) => ExportBlock) {
    let pending: Token[] = [];
    let first = true;
    const flush = () => {
      const runs = runsOf(pending);
      pending = [];
      if (lead && first) push(lead(runs), indent);
      else if (runs.some(run => run.text.trim())) push({ type: 'paragraph', runs }, lead ? indent + 1 : indent);
      first = false;
    };
    for (const token of inner) {
      const img = imageOf(token);
      if (!img) { pending.push(token); continue; }
      if (pending.length || (lead && first)) flush();
      first = false;
      image(img, lead ? indent + 1 : indent);
    }
    if (pending.length || (lead && first)) flush();
  }

  async function walk(list: Token[], indent: number) {
    for (const token of list) {
      switch (token.type) {
        case 'space':
        case 'def':
        case 'checkbox':
          break;
        case 'heading': {
          const heading = token as Tokens.Heading;
          push({ type: 'heading', level: Math.min(4, heading.depth), runs: runsOf(heading.tokens) }, indent);
          break;
        }
        case 'paragraph':
        case 'text':
          flow((token as Tokens.Paragraph).tokens ?? [token], indent);
          break;
        case 'blockquote': {
          // Text is gathered into one quote; lists, code and tables inside it follow, one step in.
          let runs: ExportRun[] = [];
          const flush = () => {
            if (runs.length) push({ type: 'quote', runs }, indent);
            runs = [];
          };
          for (const inner of (token as Tokens.Blockquote).tokens) {
            if (inner.type === 'space') continue;
            if (inner.type === 'paragraph' || inner.type === 'text' || inner.type === 'heading') {
              if (runs.length) runs.push({ text: '\n' });
              runs.push(...runsOf((inner as Tokens.Paragraph).tokens ?? [inner], inner.type === 'heading' ? { bold: true } : {}));
            } else {
              flush();
              await walk([inner], indent + 1);
            }
          }
          flush();
          break;
        }
        case 'list': {
          const group = token as Tokens.List;
          const id = group.ordered ? ++lists : 0;
          const start = typeof group.start === 'number' && Number.isFinite(group.start) ? group.start : 1;
          for (const [index, item] of group.items.entries()) {
            const marker: ListMarker = item.task ? { kind: 'task', checked: !!item.checked }
              : group.ordered ? { kind: 'number', value: start + index, list: id, start } : { kind: 'bullet' };
            const children = item.tokens.filter(child => child.type !== 'checkbox' && child.type !== 'space');
            const head = children[0]?.type === 'paragraph' || children[0]?.type === 'text' ? children.shift()! : null;
            flow(head ? (head as Tokens.Paragraph).tokens ?? [head] : [], indent, runs => ({ type: 'item', marker, runs }));
            // Further paragraphs, code, quotes, tables and nested lists of this item.
            await walk(children, indent + 1);
          }
          break;
        }
        case 'mathBlock':
          rawFormulas++;
          push({ type: 'code', lang: 'math', text: (token as Tokens.Generic).text as string }, indent);
          break;
        case 'code': {
          const code = token as Tokens.Code;
          // The app shows these fences as formulas too.
          if (/^(?:math|latex)$/i.test((code.lang ?? '').trim())) rawFormulas++;
          if (code.lang === blockLanguage) {
            const parsed = readBlock(code.text);
            if (parsed?.kind === 'data') {
              const table = dataBlockToTable(parsed);
              if (table) push(table, indent);
              break;
            }
            if (parsed) {
              // One board that cannot be drawn must not abort the whole export.
              throwIfAborted(signal);
              try {
                const png = await renderGraphPng(parsed as GraphBlock, host, loadImage);
                if (png) {
                  const media = await normalizeMediaBlob(png, embed);
                  push({ type: 'image', image: media, alt: blockName(parsed), caption: blockName(parsed) }, indent);
                  break;
                }
              } catch { /* reported below */ }
              throwIfAborted(signal);
              skippedImages++;
              push({ type: 'paragraph', runs: [{ text: t('export.couldNotBeRendered', { value: blockName(parsed) }) }] }, indent);
              break;
            }
          }
          push({ type: 'code', lang: code.lang ?? '', text: code.text }, indent);
          break;
        }
        case 'table': {
          const table = token as Tokens.Table;
          if (!table.header.length) break;
          push({
            type: 'table',
            headers: table.header.map(cell => runsOf(cell.tokens, { bold: true })),
            rows: table.rows.map(row => row.map(cell => runsOf(cell.tokens))),
          }, indent);
          break;
        }
        case 'hr':
          push({ type: 'hr' }, indent);
          break;
        case 'html': {
          // Raw HTML such as <details>: keep its text rather than dropping the block.
          const text = proseText((token as Tokens.HTML).text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
          for (const part of text.split(/\n{2,}/)) {
            if (part.trim()) push({ type: 'paragraph', runs: [{ text: part.trim() }] }, indent);
          }
          break;
        }
        default: {
          const generic = token as Tokens.Generic;
          const runs = generic.tokens?.length ? runsOf(generic.tokens) : typeof generic.text === 'string' && generic.text ? [{ text: generic.text }] : [];
          if (runs.length) push({ type: 'paragraph', runs }, indent);
        }
      }
    }
  }

  await walk(tokens, 0);
  return { blocks, skippedImages, rawFormulas };
}

/* ==================== Shared Pure TS ZIP Builder (Store) ==================== */

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Bytes(data: Uint8Array) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: { name: string; data: Uint8Array }[]): Uint8Array[] {
  // 0xffff is reserved for the ZIP64 entry count, which this writer does not emit.
  if (entries.length >= 0xffff) throw new Error(t('export.tooManyDocumentImages'));
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const records: { name: Uint8Array; crc: number; size: number; offset: number }[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32Bytes(data);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, 0x5421, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, name.length, true);
    view.setUint16(28, 0, true);
    header.set(name, 30);
    parts.push(header, data);
    records.push({ name, crc, size: data.length, offset });
    offset += header.length + data.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const rec of records) {
    const cd = new Uint8Array(46 + rec.name.length);
    const view = new DataView(cd.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, 0, true);
    view.setUint16(14, 0x5421, true);
    view.setUint32(16, rec.crc, true);
    view.setUint32(20, rec.size, true);
    view.setUint32(24, rec.size, true);
    view.setUint16(28, rec.name.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, rec.offset, true);
    cd.set(rec.name, 46);
    parts.push(cd);
    cdSize += cd.length;
  }

  const eocd = new Uint8Array(22);
  const eView = new DataView(eocd.buffer);
  eView.setUint32(0, 0x06054b50, true);
  eView.setUint16(4, 0, true);
  eView.setUint16(6, 0, true);
  eView.setUint16(8, records.length, true);
  eView.setUint16(10, records.length, true);
  eView.setUint32(12, cdSize, true);
  eView.setUint32(16, cdStart, true);
  eView.setUint16(20, 0, true);
  parts.push(eocd);

  return parts;
}

/* ==================== Word (.docx) OpenXML Generator ==================== */

const listLevels = 9;
const levelOf = (indent: number) => Math.min(listLevels - 1, Math.max(0, indent));

/** Builds the .docx package from prepared blocks. Pure, exported for tests. */
export function renderDocxBlob(
  title: string,
  metaLine: string,
  blocks: ExportBlock[],
): Blob {
  const encoder = new TextEncoder();
  const rels: { id: string; type: string; target: string; external?: boolean }[] = [
    { id: 'rIdStyles', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rIdNum', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
  ];
  const mediaFiles: { name: string; data: Uint8Array }[] = [];
  const mediaIds = new WeakMap<MediaImage, string>();
  const usedExts = new Set<string>();
  const links = new Map<string, string>();
  // Every ordered list gets its own numbering instance, so each one starts where the note says.
  const orderedLists = new Map<number, { numId: number; level: number; start: number }>();

  function registerLink(url: string) {
    let id = links.get(url);
    if (!id) {
      id = `rIdLink${links.size + 1}`;
      links.set(url, id);
      rels.push({
        id,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
        target: url,
        external: true,
      });
    }
    return id;
  }

  function registerImage(image: MediaImage, bytes: Uint8Array, docPrId: number, maxEmuW: number) {
    let id = mediaIds.get(image);
    if (!id) {
      const ext = image.ext;
      usedExts.add(ext);
      const idx = mediaFiles.length + 1;
      const filename = `media/image${idx}.${ext}`;
      id = `rIdImg${idx}`;
      mediaIds.set(image, id);
      mediaFiles.push({ name: `word/${filename}`, data: bytes });
      rels.push({
        id,
        type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        target: filename,
      });
    }
    const emuPerPx = 9525;
    let cx = Math.round(image.width * emuPerPx);
    let cy = Math.round(image.height * emuPerPx);
    if (cx > maxEmuW) {
      const ratio = maxEmuW / cx;
      cx = maxEmuW;
      cy = Math.round(cy * ratio);
    }
    return { id, cx: Math.max(91440, cx), cy: Math.max(91440, cy), docPrId };
  }

  let docPrSeq = 1;
  function drawingXml(image: MediaImage, bytes: Uint8Array, alt: string, maxEmuW: number) {
    const info = registerImage(image, bytes, docPrSeq++, maxEmuW);
    return `<w:drawing>`
      + `<wp:inline distT="0" distB="0" distL="0" distR="0">`
      + `<wp:extent cx="${info.cx}" cy="${info.cy}"/>`
      + `<wp:docPr id="${info.docPrId}" name="${escapeXml(alt)}"/>`
      + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`
      + `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
      + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">`
      + `<pic:nvPicPr><pic:cNvPr id="${info.docPrId}" name="${escapeXml(alt)}"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="${info.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
      + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${info.cx}" cy="${info.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
      + `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
  }

  // Child elements follow the order the WordprocessingML schema lists them in.
  function renderRunsXml(runs: ExportRun[], defaultColor?: string, maxEmuW = 5486400) {
    return runs.map(run => {
      if (run.image?.bytes) {
        const picture = `<w:r>${drawingXml(run.image, run.image.bytes, run.text, maxEmuW)}</w:r>`;
        return run.link ? `<w:hyperlink r:id="${registerLink(run.link)}">${picture}</w:hyperlink>` : picture;
      }
      const rPr: string[] = [];
      if (run.code) rPr.push('<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:eastAsia="PingFang SC"/>');
      if (run.bold) rPr.push('<w:b/>');
      if (run.italic) rPr.push('<w:i/>');
      if (run.strike) rPr.push('<w:strike/>');
      const color = run.code ? '2C5E47' : run.link ? '2F7455' : defaultColor;
      if (color) rPr.push(`<w:color w:val="${color}"/>`);
      if (run.link && !run.code) rPr.push('<w:u w:val="single"/>');
      if (run.code) rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F3F2"/>');
      const rPrXml = rPr.length ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
      const content = run.text.split('\n').map((piece, index) =>
        (index ? '<w:br/>' : '') + (piece ? `<w:t xml:space="preserve">${escapeXml(piece)}</w:t>` : ''),
      ).join('');
      const rXml = `<w:r>${rPrXml}${content}</w:r>`;
      return run.link ? `<w:hyperlink r:id="${registerLink(run.link)}">${rXml}</w:hyperlink>` : rXml;
    }).join('');
  }

  const indentXml = (left: number, hanging = 0) =>
    left || hanging ? `<w:ind w:left="${left}"${hanging ? ` w:hanging="${hanging}"` : ''}/>` : '';

  const bodyParts: string[] = [];
  bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:p>`);
  if (metaLine) {
    bodyParts.push(`<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:color w:val="6B7770"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">${escapeXml(metaLine)}</w:t></w:r></w:p>`);
  }

  for (const block of blocks) {
    const level = block.indent ?? 0;
    const left = level * 360;
    switch (block.type) {
      case 'heading': {
        const style = `Heading${Math.min(4, Math.max(1, block.level))}`;
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/>${indentXml(left)}</w:pPr>${renderRunsXml(block.runs)}</w:p>`);
        break;
      }
      case 'paragraph':
        bodyParts.push(`<w:p><w:pPr><w:spacing w:after="140" w:line="340" w:lineRule="auto"/>${indentXml(left)}</w:pPr>${renderRunsXml(block.runs)}</w:p>`);
        break;
      case 'quote':
        bodyParts.push(
          `<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="4B886C"/></w:pBdr>`
          + `<w:shd w:val="clear" w:color="auto" w:fill="F6F8F6"/>`
          + `<w:spacing w:before="100" w:after="160" w:line="320" w:lineRule="auto"/>${indentXml(280 + left)}</w:pPr>`
          + `${renderRunsXml(block.runs, '4A544E')}</w:p>`,
        );
        break;
      case 'item': {
        const spacing = '<w:spacing w:after="80" w:line="320" w:lineRule="auto"/>';
        const marker = block.marker;
        if (marker.kind === 'task') {
          const box = marker.checked ? '☑ ' : '☐ ';
          bodyParts.push(
            `<w:p><w:pPr>${spacing}${indentXml(360 + left, 240)}</w:pPr>`
            + `<w:r><w:rPr><w:color w:val="2F7455"/></w:rPr><w:t xml:space="preserve">${box}</w:t></w:r>${renderRunsXml(block.runs)}</w:p>`,
          );
          break;
        }
        let numId = 1;
        if (marker.kind === 'number') {
          let list = orderedLists.get(marker.list);
          if (!list) {
            list = { numId: orderedLists.size + 2, level: levelOf(level), start: Math.max(0, Math.round(marker.start)) };
            orderedLists.set(marker.list, list);
          }
          numId = list.numId;
        }
        bodyParts.push(
          `<w:p><w:pPr><w:numPr><w:ilvl w:val="${levelOf(level)}"/><w:numId w:val="${numId}"/></w:numPr>${spacing}</w:pPr>`
          + `${renderRunsXml(block.runs)}</w:p>`,
        );
        break;
      }
      case 'code': {
        const lines = block.text.split('\n');
        const codeRuns = lines.map((line, i) =>
          (i > 0 ? '<w:br/>' : '') + `<w:t xml:space="preserve">${escapeXml(line || ' ')}</w:t>`,
        ).join('');
        bodyParts.push(
          `<w:p><w:pPr>`
          + `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="DCE2DD"/><w:left w:val="single" w:sz="4" w:space="8" w:color="DCE2DD"/><w:bottom w:val="single" w:sz="4" w:space="6" w:color="DCE2DD"/><w:right w:val="single" w:sz="4" w:space="8" w:color="DCE2DD"/></w:pBdr>`
          + `<w:shd w:val="clear" w:color="auto" w:fill="F4F6F4"/>`
          + `<w:spacing w:before="120" w:after="160" w:line="280" w:lineRule="auto"/>${indentXml(left)}</w:pPr>`
          + `<w:r><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:eastAsia="PingFang SC"/><w:color w:val="253029"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr>${codeRuns}</w:r></w:p>`,
        );
        break;
      }
      case 'table': {
        const colCount = Math.max(1, block.headers.length);
        const tableWidth = Math.max(2880, 8640 - left);
        const colWidth = Math.floor(tableWidth / colCount);
        const gridCols = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('');
        const cellXml = (runs: ExportRun[], isHeader: boolean) =>
          `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>`
          + `${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EFF3F0"/>' : ''}`
          + `<w:tcMar><w:top w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>`
          // 635 EMU to the twip; the picture keeps clear of the cell margins.
          + `</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${renderRunsXml(runs, undefined, Math.max(457200, (colWidth - 260) * 635))}</w:p></w:tc>`;
        const rowXml = (cells: ExportRun[][], isHeader: boolean) =>
          `<w:tr>${Array.from({ length: colCount }, (_, i) => cellXml(cells[i] ?? [{ text: '' }], isHeader)).join('')}</w:tr>`;
        bodyParts.push(
          `<w:tbl><w:tblPr><w:tblW w:w="${tableWidth}" w:type="dxa"/>${left ? `<w:tblInd w:w="${left}" w:type="dxa"/>` : ''}`
          + `<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E1E6E2"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E1E6E2"/></w:tblBorders>`
          + `</w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rowXml(block.headers, true)}${block.rows.map(row => rowXml(row, false)).join('')}</w:tbl>`
          + `<w:p><w:pPr><w:spacing w:after="100"/></w:pPr></w:p>`,
        );
        break;
      }
      case 'image': {
        if (!block.image.bytes) break;
        const align = `${indentXml(left)}${left ? '' : '<w:jc w:val="center"/>'}`;
        bodyParts.push(
          `<w:p><w:pPr><w:spacing w:before="100" w:after="${block.caption ? 60 : 160}"/>${align}</w:pPr><w:r>`
          + `${drawingXml(block.image, block.image.bytes, block.alt, Math.max(1828800, 5486400 - left * 635))}</w:r></w:p>`,
        );
        if (block.caption) {
          bodyParts.push(`<w:p><w:pPr><w:spacing w:after="160"/>${align}</w:pPr><w:r><w:rPr><w:color w:val="6B7770"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(block.caption)}</w:t></w:r></w:p>`);
        }
        break;
      }
      case 'hr':
        bodyParts.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="D8DFDA"/></w:pBdr><w:spacing w:before="80" w:after="160"/></w:pPr></w:p>');
        break;
    }
  }

  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + (usedExts.has('png') ? '<Default Extension="png" ContentType="image/png"/>' : '')
    + (usedExts.has('jpg') ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : '')
    + (usedExts.has('gif') ? '<Default Extension="gif" ContentType="image/gif"/>' : '')
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
    + '</Types>';

  const rootRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  const docRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + rels.map(rel =>
      `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${escapeXml(rel.target)}"${rel.external ? ' TargetMode="External"' : ''}/>`,
    ).join('')
    + '</Relationships>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="PingFang SC" w:hAnsi="PingFang SC" w:eastAsia="PingFang SC"/><w:color w:val="1F2621"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>'
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:spacing w:before="80" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:keepNext/><w:spacing w:before="280" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="27"/><w:szCs w:val="27"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:style>'
    + '</w:styles>';

  const levelXml = (format: string, text: (level: number) => string) => Array.from({ length: listLevels }, (_, lvl) =>
    `<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text(lvl)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 + lvl * 360}" w:hanging="240"/></w:pPr></w:lvl>`,
  ).join('');
  const numberingXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + `<w:abstractNum w:abstractNumId="1">${levelXml('bullet', () => '•')}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="2">${levelXml('decimal', lvl => `%${lvl + 1}.`)}</w:abstractNum>`
    + '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
    + [...orderedLists.values()].map(list =>
      `<w:num w:numId="${list.numId}"><w:abstractNumId w:val="2"/>`
      + `<w:lvlOverride w:ilvl="${list.level}"><w:startOverride w:val="${list.start}"/></w:lvlOverride></w:num>`,
    ).join('')
    + '</w:numbering>';

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
    + '<w:body>'
    + bodyParts.join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
    + '</w:body></w:document>';

  const zipParts = buildZip([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml) },
    { name: 'word/numbering.xml', data: encoder.encode(numberingXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(docRels) },
    ...mediaFiles,
  ]);

  return new Blob(zipParts as unknown as BlobPart[], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

/* ==================== Pure Canvas Layout, Long PNG & A4 PDF ==================== */

type CanvasPalette = {
  bg: string;
  ink: string;
  muted: string;
  accent: string;
  codeBg: string;
  codeBorder: string;
  quoteBg: string;
  tableHead: string;
  border: string;
};

type PaintSegment = {
  text: string;
  width: number;
  font: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
  /** A picture on a line of its own, `width` by `imageHeight`. */
  image?: HTMLImageElement;
  imageHeight?: number;
};

type PaintLine = { segments: PaintSegment[]; height: number };

const linesHeight = (lines: PaintLine[]) => lines.reduce((sum, line) => sum + line.height, 0);

/** Where an atom sits on a PDF page: a table row cut by a page break closes its border there. */
type PageEdge = { first: boolean; last: boolean };

type LayoutAtom = {
  height: number;
  spaceAfter: number;
  keepWithNext?: boolean;
  draw: (ctx: CanvasRenderingContext2D, x: number, y: number, edge?: PageEdge) => void;
};

export type LinkArea = { x: number; y: number; w: number; h: number; url: string };

/** Receives the area of each drawn link while a PDF page is painted. */
let linkSink: ((area: LinkArea) => void) | null = null;

const indentStep = 22;
/** Tallest a picture inside text may be drawn; a line of text never outgrows a page this way. */
const inlineImageMax = 360;

function runFont(run: ExportRun, size: number, forceBold = false) {
  if (run.code) return `${Math.max(11, size - 1)}px ${monoFont}`;
  const weight = forceBold || run.bold ? '650 ' : '400 ';
  const style = run.italic ? 'italic ' : '';
  return `${style}${weight}${size}px ${exportFont}`;
}

function wrapRuns(
  ctx: CanvasRenderingContext2D,
  runs: ExportRun[],
  maxWidth: number,
  fontSize: number,
  lineHeight: number,
  forceBold = false,
): PaintLine[] {
  const lines: PaintLine[] = [];
  let current: PaintSegment[] = [];
  let lineWidth = 0;

  const pushLine = () => {
    lines.push({ segments: current, height: lineHeight });
    current = [];
    lineWidth = 0;
  };

  for (const run of runs) {
    if (run.image?.element) {
      if (current.length) pushLine();
      const fit = Math.min(1, maxWidth / run.image.width, inlineImageMax / run.image.height);
      const height = run.image.height * fit;
      lines.push({
        segments: [{ text: '', width: run.image.width * fit, font: '', image: run.image.element, imageHeight: height, link: run.link }],
        height: Math.ceil(height) + 8,
      });
      continue;
    }
    const pieces = run.text.split('\n');
    for (let p = 0; p < pieces.length; p++) {
      if (p > 0) pushLine();
      const piece = pieces[p];
      if (!piece) continue;
      const font = runFont(run, fontSize, forceBold);
      ctx.font = font;
      if (run.code) {
        // Inline code is one chip, however many words or symbols it holds; only a chip
        // wider than the line is cut, and then by width rather than at every token.
        const pad = 8;
        let rest = piece;
        while (rest) {
          let part = rest;
          if (ctx.measureText(part).width + pad > maxWidth) {
            part = '';
            for (const ch of rest) {
              if (part && ctx.measureText(part + ch).width + pad > maxWidth) break;
              part += ch;
            }
          }
          const w = ctx.measureText(part).width + pad;
          if (current.length > 0 && lineWidth + w > maxWidth) pushLine();
          current.push({ text: part, width: w, font, bold: run.bold || forceBold, italic: run.italic, code: true, strike: run.strike, link: run.link });
          lineWidth += w;
          rest = rest.slice(part.length);
        }
        continue;
      }
      // Keep opening quotes with the next word and closing punctuation with the preceding one.
      const tokens = piece.match(/\s+|[\p{Ps}\p{Pi}]*(?:[A-Za-z0-9_.-]+|[^\s])[\p{Pe}\p{Pf}、。，！？：；…]*/gu) ?? [];
      for (const token of tokens) {
        const w = ctx.measureText(token).width;
        if (current.length > 0 && lineWidth + w > maxWidth && !/^\s+$/.test(token)) {
          pushLine();
        }
        if (/^\s+$/.test(token) && current.length === 0) continue;
        // Split very long unbroken Latin words if needed.
        if (w > maxWidth && token.length > 1) {
          for (const ch of token) {
            const cw = ctx.measureText(ch).width;
            if (current.length > 0 && lineWidth + cw > maxWidth) pushLine();
            current.push({ text: ch, width: cw, font, bold: run.bold || forceBold, italic: run.italic, code: run.code, strike: run.strike, link: run.link });
            lineWidth += cw;
          }
          continue;
        }
        const prev = current[current.length - 1];
        if (prev && prev.font === font && !prev.code && !!prev.strike === !!run.strike && prev.link === run.link) {
          prev.text += token;
          prev.width += w;
        } else {
          current.push({ text: token, width: w, font, bold: run.bold || forceBold, italic: run.italic, code: run.code, strike: run.strike, link: run.link });
        }
        lineWidth += w;
      }
    }
  }
  if (current.length || !lines.length) lines.push({ segments: current, height: lineHeight });
  return lines;
}

function drawLines(
  ctx: CanvasRenderingContext2D,
  lines: PaintLine[],
  x: number,
  y: number,
  palette: CanvasPalette,
  defaultColor = palette.ink,
) {
  let cursorY = y;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  for (const line of lines) {
    let cursorX = x;
    const midY = cursorY + line.height / 2;
    for (const seg of line.segments) {
      if (seg.image) {
        ctx.drawImage(seg.image, cursorX, cursorY + 4, seg.width, seg.imageHeight ?? line.height - 8);
        if (seg.link) linkSink?.({ x: cursorX, y: cursorY + 4, w: seg.width, h: line.height - 8, url: seg.link });
        cursorX += seg.width;
        continue;
      }
      ctx.font = seg.font;
      if (seg.code) {
        ctx.fillStyle = palette.codeBg;
        ctx.beginPath();
        ctx.roundRect(cursorX + 1, midY - 10, seg.width - 2, 20, 4);
        ctx.fill();
        ctx.fillStyle = palette.accent;
        ctx.fillText(seg.text, cursorX + 4, midY);
      } else {
        ctx.fillStyle = seg.link ? palette.accent : defaultColor;
        ctx.fillText(seg.text, cursorX, midY);
        if (seg.link) {
          ctx.fillRect(cursorX, midY + 8, seg.width, 1);
        }
        if (seg.strike) {
          ctx.fillRect(cursorX, midY, seg.width, 1.2);
        }
      }
      if (seg.link) linkSink?.({ x: cursorX, y: cursorY, w: seg.width, h: line.height, url: seg.link });
      cursorX += seg.width;
    }
    cursorY += line.height;
  }
}

function chunked<T>(items: T[], size: number): T[][] {
  const groups: T[][] = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups.length ? groups : [[]];
}

/**
 * A table row no taller than `limit` comes back whole. A taller one is cut into parts of about
 * `step`, each cell at its own line boundaries: small parts, so a page fills to its last lines.
 */
function splitRow(cellLines: PaintLine[][], limit: number, step = 80): PaintLine[][][] {
  if (Math.max(0, ...cellLines.map(linesHeight)) <= limit) return [cellLines];
  const share = Math.min(step, limit);
  const taken = cellLines.map(() => 0);
  const parts: PaintLine[][][] = [];
  while (cellLines.some((lines, c) => taken[c] < lines.length)) {
    parts.push(cellLines.map((lines, c) => {
      const from = taken[c];
      let height = 0;
      while (taken[c] < lines.length && (taken[c] === from || height + lines[taken[c]].height <= share)) {
        height += lines[taken[c]++].height;
      }
      return lines.slice(from, taken[c]);
    }));
  }
  return parts;
}

/** A filled panel that may continue from the atom above or into the atom below. */
function panel(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number,
  top: boolean, bottom: boolean, radius: number, fill: string, stroke?: string,
) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, [top ? radius : 0, top ? radius : 0, bottom ? radius : 0, bottom ? radius : 0]);
  ctx.fill();
  if (!stroke) return;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (top && bottom) {
    ctx.roundRect(x, y, w, h, radius);
  } else if (top) {
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + radius);
    ctx.arcTo(x, y, x + radius, y, radius);
    ctx.lineTo(x + w - radius, y);
    ctx.arcTo(x + w, y, x + w, y + radius, radius);
    ctx.lineTo(x + w, y + h);
  } else if (bottom) {
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + h - radius);
    ctx.arcTo(x, y + h, x + radius, y + h, radius);
    ctx.lineTo(x + w - radius, y + h);
    ctx.arcTo(x + w, y + h, x + w, y + h - radius, radius);
    ctx.lineTo(x + w, y);
  } else {
    ctx.moveTo(x, y);
    ctx.lineTo(x, y + h);
    ctx.moveTo(x + w, y);
    ctx.lineTo(x + w, y + h);
  }
  ctx.stroke();
}

/**
 * Lays the note out as a column of atoms. Long paragraphs, list items, quotes and code
 * are emitted a few lines at a time, so a PDF page break can fall inside any of them.
 */
function layoutAtoms(
  title: string,
  metaLine: string,
  tags: string[],
  blocks: ExportBlock[],
  contentWidth: number,
  maxImageHeight: number,
  palette: CanvasPalette,
  /** A table row taller than this is cut at line boundaries so a page break can fall inside it. */
  maxRowHeight = Infinity,
): LayoutAtom[] {
  const probe = document.createElement('canvas').getContext('2d')!;
  const atoms: LayoutAtom[] = [];

  // Editorial title + metadata header
  const titleGroups = chunked(wrapRuns(probe, [{ text: title, bold: true }], contentWidth, 28, 38, true), 6);
  titleGroups.forEach((slice, g) => {
    const last = g === titleGroups.length - 1;
    atoms.push({
      height: linesHeight(slice),
      spaceAfter: !last ? 0 : metaLine || tags.length ? 8 : 18,
      keepWithNext: last,
      draw(ctx, x, y) {
        drawLines(ctx, slice, x, y, palette);
      },
    });
  });

  if (metaLine || tags.length) {
    const tagChips = tags.slice(0, 6);
    atoms.push({
      height: 24,
      spaceAfter: 16,
      keepWithNext: true,
      draw(ctx, x, y) {
        let cx = x;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        if (metaLine) {
          ctx.font = `400 12.5px ${exportFont}`;
          ctx.fillStyle = palette.muted;
          ctx.fillText(metaLine, cx, y + 12);
          cx += ctx.measureText(metaLine).width + 12;
        }
        ctx.font = `500 11.5px ${exportFont}`;
        for (const tag of tagChips) {
          const text = '#' + tag;
          const w = ctx.measureText(text).width + 14;
          if (cx + w > x + contentWidth) break;
          ctx.fillStyle = palette.codeBg;
          ctx.beginPath();
          ctx.roundRect(cx, y + 2, w, 20, 10);
          ctx.fill();
          ctx.fillStyle = palette.muted;
          ctx.fillText(text, cx + 7, y + 12);
          cx += w + 6;
        }
      },
    });
  }

  atoms.push({
    height: 1,
    spaceAfter: 18,
    draw(ctx, x, y) {
      ctx.fillStyle = palette.border;
      ctx.fillRect(x, y, contentWidth, 1);
    },
  });

  blocks.forEach((block, position) => {
    const inset = (block.indent ?? 0) * indentStep;
    const width = Math.max(160, contentWidth - inset);
    switch (block.type) {
      case 'heading': {
        const size = [22, 19, 17, 15.5][Math.min(3, Math.max(0, block.level - 1))];
        const lh = size + 10;
        // In groups like any other text, so not even a heading that runs on for pages is cut off.
        const groups = chunked(wrapRuns(probe, block.runs, width, size, lh, true), 6);
        groups.forEach((slice, g) => {
          const lead = g === 0 ? 8 : 0;
          atoms.push({
            height: linesHeight(slice) + lead,
            spaceAfter: g === groups.length - 1 ? 8 : 0,
            keepWithNext: g === groups.length - 1,
            draw(ctx, x, y) {
              drawLines(ctx, slice, x + inset, y + lead, palette);
            },
          });
        });
        break;
      }
      case 'paragraph': {
        const groups = chunked(wrapRuns(probe, block.runs, width, 15, 25), 4);
        groups.forEach((slice, g) => {
          atoms.push({
            height: linesHeight(slice),
            spaceAfter: g === groups.length - 1 ? 12 : 0,
            draw(ctx, x, y) {
              drawLines(ctx, slice, x + inset, y, palette);
            },
          });
        });
        break;
      }
      case 'quote': {
        const groups = chunked(wrapRuns(probe, block.runs, width - 28, 14.5, 24), 8);
        groups.forEach((slice, g) => {
          const top = g === 0;
          const bottom = g === groups.length - 1;
          const h = linesHeight(slice) + (top ? 8 : 0) + (bottom ? 8 : 0);
          atoms.push({
            height: h,
            spaceAfter: bottom ? 14 : 0,
            draw(ctx, x, y) {
              panel(ctx, x + inset, y, width, h, top, bottom, 6, palette.quoteBg);
              ctx.fillStyle = palette.accent;
              ctx.fillRect(x + inset, y + (top ? 4 : 0), 3.5, h - (top ? 4 : 0) - (bottom ? 4 : 0));
              drawLines(ctx, slice, x + inset + 16, y + (top ? 8 : 0), palette, palette.muted);
            },
          });
        });
        break;
      }
      case 'item': {
        const marker = block.marker;
        const label = marker.kind === 'number' ? `${marker.value}.` : '•';
        const prefixW = 22 + Math.max(0, label.length - 3) * 8;
        const groups = chunked(wrapRuns(probe, block.runs, Math.max(120, width - prefixW), 15, 24), 6);
        const next = blocks[position + 1];
        const continues = !!next && (next.type === 'item' || (next.indent ?? 0) > (block.indent ?? 0));
        groups.forEach((slice, g) => {
          atoms.push({
            height: linesHeight(slice),
            spaceAfter: g < groups.length - 1 ? 0 : continues ? 4 : 12,
            draw(ctx, x, y) {
              const bx = x + inset;
              if (g === 0 && marker.kind === 'task') {
                ctx.strokeStyle = marker.checked ? palette.accent : palette.muted;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.roundRect(bx + 2, y + 5, 13, 13, 3);
                if (marker.checked) {
                  ctx.fillStyle = palette.accent;
                  ctx.fill();
                  ctx.strokeStyle = '#ffffff';
                  ctx.beginPath();
                  ctx.moveTo(bx + 5, y + 11.5);
                  ctx.lineTo(bx + 7.5, y + 14.2);
                  ctx.lineTo(bx + 12, y + 8.8);
                  ctx.stroke();
                } else {
                  ctx.stroke();
                }
              } else if (g === 0) {
                ctx.fillStyle = palette.muted;
                ctx.font = `500 13.5px ${exportFont}`;
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                ctx.fillText(label, bx + 4, y + 12);
              }
              drawLines(ctx, slice, bx + prefixW, y, palette);
            },
          });
        });
        break;
      }
      case 'code': {
        const font = `400 13px ${monoFont}`;
        probe.font = font;
        const innerW = width - 28;
        const widths = new Map<string, number>();
        const widthOf = (ch: string) => {
          let w = widths.get(ch);
          if (w === undefined) widths.set(ch, w = probe.measureText(ch).width);
          return w;
        };
        const wrapped: string[] = [];
        for (const row of block.text.split('\n')) {
          let buf = '';
          let used = 0;
          for (const ch of row.replaceAll('\t', '  ')) {
            const w = widthOf(ch);
            if (buf && used + w > innerW) { wrapped.push(buf); buf = ''; used = 0; }
            buf += ch;
            used += w;
          }
          wrapped.push(buf);
        }
        const groups = chunked(wrapped, 12);
        groups.forEach((slice, g) => {
          const top = g === 0;
          const bottom = g === groups.length - 1;
          const h = slice.length * 20 + (top ? 11 : 0) + (bottom ? 11 : 0);
          atoms.push({
            height: h,
            spaceAfter: bottom ? 14 : 0,
            draw(ctx, x, y) {
              panel(ctx, x + inset, y, width, h, top, bottom, 8, palette.codeBg, palette.codeBorder);
              ctx.fillStyle = palette.ink;
              ctx.font = font;
              ctx.textBaseline = 'middle';
              ctx.textAlign = 'left';
              slice.forEach((line, idx) => { if (line) ctx.fillText(line, x + inset + 14, y + (top ? 11 : 0) + 10 + idx * 20); });
            },
          });
        });
        break;
      }
      case 'table': {
        const cols = Math.max(1, block.headers.length);
        const colW = width / cols;
        const cellInner = Math.max(40, colW - 18);
        const pad = 7;
        // A row is one atom unless it is too tall, then several that share its borders.
        const addRow = (cells: ExportRun[][], head: boolean, spaceAfter: number, keepWithNext: boolean) => {
          const cellLines = Array.from({ length: cols }, (_, c) =>
            wrapRuns(probe, cells[c] ?? [{ text: '' }], cellInner, 13.5, 20, head),
          );
          const parts = splitRow(cellLines, maxRowHeight - pad * 2);
          parts.forEach((part, index) => {
            const first = index === 0;
            const last = index === parts.length - 1;
            const height = Math.max(20, ...part.map(linesHeight)) + (first ? pad : 0) + (last ? pad : 0);
            atoms.push({
              height,
              spaceAfter: last ? spaceAfter : 0,
              keepWithNext: last && keepWithNext,
              draw(ctx, x, y, edge) {
                const left = x + inset;
                if (head) {
                  ctx.fillStyle = palette.tableHead;
                  ctx.fillRect(left, y, width, height);
                }
                ctx.strokeStyle = palette.border;
                ctx.lineWidth = 1;
                ctx.beginPath();
                for (let c = 0; c <= cols; c++) {
                  ctx.moveTo(left + c * colW, y);
                  ctx.lineTo(left + c * colW, y + height);
                }
                if (first || edge?.first) {
                  ctx.moveTo(left, y);
                  ctx.lineTo(left + width, y);
                }
                if (last || edge?.last) {
                  ctx.moveTo(left, y + height);
                  ctx.lineTo(left + width, y + height);
                }
                ctx.stroke();
                for (let c = 0; c < cols; c++) drawLines(ctx, part[c], left + c * colW + 9, y + (first ? pad : 0), palette);
              },
            });
          });
        };
        addRow(block.headers, true, block.rows.length ? 0 : 14, block.rows.length > 0);
        block.rows.forEach((row, idx) => addRow(row, false, idx === block.rows.length - 1 ? 14 : 0, false));
        break;
      }
      case 'image': {
        const el = block.image.element;
        if (!el) break;
        const captionH = block.caption ? 22 : 0;
        // The caption belongs to the same atom, so the picture leaves room for it on the page.
        const maxH = maxImageHeight - captionH;
        let drawW = Math.min(width, block.image.width);
        let drawH = drawW * (block.image.height / block.image.width);
        if (drawH > maxH) {
          const factor = maxH / drawH;
          drawH = maxH;
          drawW *= factor;
        }
        atoms.push({
          height: Math.ceil(drawH + captionH),
          spaceAfter: 16,
          draw(ctx, x, y) {
            const dx = x + inset + (width - drawW) / 2;
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(dx, y, drawW, drawH, 8);
            ctx.clip();
            ctx.drawImage(el, dx, y, drawW, drawH);
            ctx.restore();
            ctx.strokeStyle = palette.border;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(dx, y, drawW, drawH, 8);
            ctx.stroke();
            if (block.caption) {
              ctx.font = `400 12px ${exportFont}`;
              ctx.fillStyle = palette.muted;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(block.caption, x + inset + width / 2, y + drawH + 13, width);
            }
          },
        });
        break;
      }
      case 'hr':
        atoms.push({
          height: 17,
          spaceAfter: 10,
          draw(ctx, x, y) {
            ctx.fillStyle = palette.border;
            ctx.fillRect(x + inset, y + 8, width, 1);
          },
        });
        break;
    }
  });
  return atoms;
}

async function renderLongImagePngBlob(
  title: string,
  metaLine: string,
  tags: string[],
  blocks: ExportBlock[],
): Promise<Blob> {
  const dark = document.documentElement.dataset.theme === 'dark';
  const palette: CanvasPalette = dark
    ? {
        bg: '#151a20', ink: '#ecf1ed', muted: '#99a8a0', accent: '#58c092',
        codeBg: '#1e252d', codeBorder: '#2f3a45', quoteBg: '#1a2128', tableHead: '#1d242c', border: '#2c353f',
      }
    : {
        bg: '#fcfcfa', ink: '#1f2621', muted: '#636f67', accent: '#2b7353',
        codeBg: '#f2f4f1', codeBorder: '#dde3de', quoteBg: '#f5f8f5', tableHead: '#eff3f0', border: '#dce2dd',
      };

  const pageWidth = 820;
  const padX = 56;
  const padY = 52;
  const contentWidth = pageWidth - padX * 2;
  const atoms = layoutAtoms(title, metaLine, tags, blocks, contentWidth, 1800, palette);
  const bodyH = atoms.reduce((sum, atom) => sum + atom.height + atom.spaceAfter, 0);
  const footerH = 38;
  const totalH = Math.max(240, Math.ceil(padY * 2 + bodyH + footerH));
  // Canvases have a maximum edge length; a very long note is drawn smaller rather than blank.
  const maxEdge = 30000;
  if (totalH * 0.5 > maxEdge) throw new Error(t('export.noteTooLongForSingleImageExport'));
  const scale = Math.min(2, Math.max(1, Math.floor((14000 / totalH) * 10) / 10), maxEdge / totalH);

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(pageWidth * scale);
  canvas.height = Math.ceil(totalH * scale);
  try {
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, pageWidth, totalH);

    let cursorY = padY;
    for (const atom of atoms) {
      atom.draw(ctx, padX, cursorY);
      cursorY += atom.height + atom.spaceAfter;
    }

    ctx.fillStyle = palette.border;
    ctx.fillRect(padX, totalH - padY - 14, contentWidth, 1);
    ctx.font = `500 11.5px ${exportFont}`;
    ctx.fillStyle = palette.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(t('export.byNolora'), pageWidth - padX, totalH - padY + 4);

    return await canvasBlob(canvas, 'image/png', undefined, t('export.couldNotCreateImage'));
  } finally {
    releaseCanvas(canvas);
  }
}

/* ==================== Pure TS Multi-Page A4 PDF Generator ==================== */

/** Text drawn on a page: left edge and baseline in CSS pixels from the page's top-left. */
export type PdfText = { text: string; x: number; y: number; size: number; width: number };
export type PdfPage = { jpeg: Uint8Array; widthPx: number; heightPx: number; texts: PdfText[]; links: LinkArea[] };

/**
 * Assembles the PDF: each page is a JPEG picture with the same text laid over it invisibly
 * (render mode 3), so the file can be searched, selected and read aloud, plus link areas.
 * The text names the standard non-embedded CJK font, which every viewer knows, purely as a
 * carrier: no glyph of it is ever painted, and the ToUnicode map gives the characters.
 * Pure, exported for tests.
 */
export function buildPdf(pages: PdfPage[], meta: { title: string; pageWidth: number; pageHeight: number }): Blob {
  const encoder = new TextEncoder();
  const pointW = 595.28;
  const pointH = 841.89;
  const k = pointW / meta.pageWidth;
  const num = (value: number) => String(Math.round(value * 100) / 100);
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let cursor = 0;
  let nextId = 1;

  const write = (data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const reserve = () => nextId++;
  const object = (id: number, body: string) => {
    offsets[id] = cursor;
    write(`${id} 0 obj\n${body}\nendobj\n`);
  };
  const stream = (id: number, dict: string, data: string | Uint8Array) => {
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    offsets[id] = cursor;
    write(`${id} 0 obj\n<< ${dict}/Length ${bytes.length} >>\nstream\n`);
    write(bytes);
    write('\nendstream\nendobj\n');
  };

  // Text is written as two-byte codes equal to its UTF-16 units (Identity-H), and the
  // ToUnicode map says so. A character beyond the BMP (emoji, rare Han) is one code taken
  // from the surrogate block, which no character occupies, mapped back to the full character.
  const astral = new Map<string, number>();
  const highBytes = new Set<number>();
  const borrow = () => astral.size < 0x800 ? 0xd800 + astral.size : 0xfffd;
  const encodeText = (text: string) => {
    let hex = '';
    let count = 0;
    for (const ch of text) {
      const point = ch.codePointAt(0)!;
      let code = point;
      if (point < 0x20 || point === 0x7f) continue;
      if (point > 0xffff) {
        code = astral.get(ch) ?? borrow();
        if (code !== 0xfffd) astral.set(ch, code);
      } else if (point >= 0xd800 && point <= 0xdfff) {
        code = 0xfffd;
      }
      if (point <= 0xffff || code === 0xfffd) highBytes.add(code >> 8);
      hex += code.toString(16).padStart(4, '0');
      count++;
    }
    return { hex, count };
  };
  const utf16Hex = (text: string) => {
    let hex = '';
    for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0');
    return hex;
  };

  write('%PDF-1.4\n%âãÏÓ\n');

  const catalogId = reserve();
  const pagesId = reserve();
  const fontId = reserve();
  const cidFontId = reserve();
  const descriptorId = reserve();
  const toUnicodeId = reserve();
  const infoId = reserve();
  const pageIds = pages.map(() => reserve());

  object(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  object(pagesId, `<< /Type /Pages /Kids [ ${pageIds.map(id => `${id} 0 R`).join(' ')} ] /Count ${pages.length} >>`);
  object(fontId, `<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light-Identity-H /Encoding /Identity-H `
    + `/DescendantFonts [ ${cidFontId} 0 R ] /ToUnicode ${toUnicodeId} 0 R >>`);
  object(cidFontId, `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light `
    + `/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${descriptorId} 0 R /DW 1000 >>`);
  object(descriptorId, '<< /Type /FontDescriptor /FontName /STSong-Light /Flags 6 /FontBBox [ -25 -254 1000 880 ] '
    + '/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>');

  pages.forEach((page, index) => {
    const contentId = reserve();
    const imageId = reserve();
    let content = `q\n${pointW} 0 0 ${pointH} 0 0 cm\n/Im1 Do\nQ\n`;
    const lines: string[] = [];
    for (const item of page.texts) {
      const { hex, count } = encodeText(item.text);
      if (!count || !item.text.trim() || !(item.size > 0)) continue;
      const size = item.size * k;
      // Every code advances one em; the run is scaled to the width it was painted with.
      const stretch = Math.min(1000, Math.max(1, (item.width * k) / (count * size) * 100));
      lines.push(`/F1 ${num(size)} Tf ${num(stretch)} Tz 1 0 0 1 ${num(item.x * k)} ${num(pointH - item.y * k)} Tm <${hex}> Tj`);
    }
    if (lines.length) content += `BT\n3 Tr\n${lines.join('\n')}\nET\n`;

    const annotations = page.links.map(link => {
      const id = reserve();
      const uri = pdfLinkUri(link.url);
      object(id, `<< /Type /Annot /Subtype /Link /Border [ 0 0 0 ] `
        + `/Rect [ ${num(link.x * k)} ${num(pointH - (link.y + link.h) * k)} ${num((link.x + link.w) * k)} ${num(pointH - link.y * k)} ] `
        + `/A << /S /URI /URI (${uri}) >> >>`);
      return `${id} 0 R`;
    });

    object(pageIds[index], `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [ 0 0 ${pointW} ${pointH} ] `
      + `/Resources << /XObject << /Im1 ${imageId} 0 R >> /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R`
      + `${annotations.length ? ` /Annots [ ${annotations.join(' ')} ]` : ''} >>`);
    stream(contentId, '', content);
    stream(imageId, `/Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} `
      + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode `, page.jpeg);
  });

  // ToUnicode: identity for the used BMP rows, plus the borrowed codes of astral characters.
  const rows = [...highBytes].sort((a, b) => a - b).map(high => {
    const row = high.toString(16).padStart(2, '0');
    return `<${row}00> <${row}ff> <${row}00>`;
  });
  const chars = [...astral].map(([char, code]) => `<${code.toString(16)}> <${utf16Hex(char)}>`);
  const sections = (items: string[], kind: string) => chunked(items, 100).filter(group => group.length)
    .map(group => `${group.length} begin${kind}\n${group.join('\n')}\nend${kind}\n`).join('');
  stream(toUnicodeId, '', '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
    + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
    + '1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n'
    + sections(rows, 'bfrange') + sections(chars, 'bfchar')
    + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n');

  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('');
  object(infoId, `<< /Title <feff${utf16Hex(meta.title)}> /Producer (Nolora) /CreationDate (D:${stamp}) >>`);

  const xrefOffset = cursor;
  write(`xref\n0 ${nextId}\n0000000000 65535 f \n`);
  for (let id = 1; id < nextId; id++) write(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${nextId} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return new Blob(chunks as unknown as BlobPart[], { type: 'application/pdf' });
}

/** Groups atoms into pages; an atom marked keepWithNext is never left alone at a page end. */
function paginate(atoms: LayoutAtom[], maxBodyH: number): LayoutAtom[][] {
  const pages: LayoutAtom[][] = [];
  let current: LayoutAtom[] = [];
  let usedY = 0;
  for (let i = 0; i < atoms.length; i++) {
    const atom = atoms[i];
    const nextNeed = atom.keepWithNext && atoms[i + 1] ? atoms[i + 1].height + atom.spaceAfter : 0;
    if (current.length > 0 && usedY + atom.height + nextNeed > maxBodyH) {
      pages.push(current);
      current = [];
      usedY = 0;
    }
    current.push(atom);
    usedY += atom.height + atom.spaceAfter;
  }
  if (current.length || !pages.length) pages.push(current);
  return pages;
}

async function renderPdfBlob(
  title: string,
  metaLine: string,
  tags: string[],
  blocks: ExportBlock[],
  onProgress?: (message: string) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const palette: CanvasPalette = {
    bg: '#ffffff', ink: '#1a201c', muted: '#606c64', accent: '#2b7353',
    codeBg: '#f4f6f4', codeBorder: '#dfe5e0', quoteBg: '#f6f8f6', tableHead: '#eff3f0', border: '#d8dfda',
  };
  const pageW = 794;
  const pageH = 1123;
  const padX = 58;
  const padTop = 58;
  const padBottom = 64;
  const contentWidth = pageW - padX * 2;
  const maxBodyH = pageH - padTop - padBottom;
  // Rows up to a third of a page move to the next page whole; taller ones are cut where the lines allow.
  const atoms = layoutAtoms(title, metaLine, tags, blocks, contentWidth, maxBodyH - 20, palette, Math.floor(maxBodyH / 3));
  const pages = paginate(atoms, maxBodyH);

  const scale = 2;
  const renderedPages: PdfPage[] = [];
  // One canvas serves every page; a fresh one per page keeps megabytes alive until collected.
  const canvas = document.createElement('canvas');
  canvas.width = pageW * scale;
  canvas.height = pageH * scale;
  try {
    const ctx = canvas.getContext('2d')!;
    const paintText = ctx.fillText.bind(ctx);
    let texts: PdfText[] = [];
    // Everything painted as text is also recorded for the invisible text layer.
    ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
      const size = Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? 12);
      const measured = ctx.measureText(text).width;
      const width = maxWidth === undefined ? measured : Math.min(measured, maxWidth);
      const left = ctx.textAlign === 'center' ? x - width / 2 : ctx.textAlign === 'right' || ctx.textAlign === 'end' ? x - width : x;
      const baseline = ctx.textBaseline === 'middle' ? y + size * 0.36 : ctx.textBaseline === 'top' ? y + size * 0.86 : y;
      texts.push({ text, x: left, y: baseline, size, width });
      if (maxWidth === undefined) paintText(text, x, y);
      else paintText(text, x, y, maxWidth);
    };

    for (let p = 0; p < pages.length; p++) {
      throwIfAborted(signal);
      onProgress?.(t('export.generatingPage', { current: p + 1, count: pages.length }));
      texts = [];
      const links: LinkArea[] = [];
      linkSink = area => links.push(area);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, pageW, pageH);

      let cursorY = padTop;
      pages[p].forEach((atom, index) => {
        atom.draw(ctx, padX, cursorY, { first: index === 0, last: index === pages[p].length - 1 });
        cursorY += atom.height + atom.spaceAfter;
      });
      linkSink = null;

      ctx.font = `400 11px ${exportFont}`;
      ctx.fillStyle = palette.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(t('export.page', { current: p + 1, count: pages.length }), pageW / 2, pageH - 28);

      const jpegBlob = await canvasBlob(canvas, 'image/jpeg', 0.92, t('export.couldNotGeneratePdfPage'));
      renderedPages.push({
        jpeg: new Uint8Array(await jpegBlob.arrayBuffer()),
        widthPx: canvas.width,
        heightPx: canvas.height,
        texts,
        links,
      });
    }
  } finally {
    linkSink = null;
    releaseCanvas(canvas);
  }

  return buildPdf(renderedPages, { title, pageWidth: pageW, pageHeight: pageH });
}

/* ==================== Public Entry Point ==================== */

const formatSpecs: Record<NoteExportFormat, { ext: string; filter: string; label: string }> = {
  docx: { ext: 'docx', get filter() { return t('export.wordDocument'); }, get label() { return t('export.wordDocument'); } },
  pdf: { ext: 'pdf', get filter() { return t('export.pdfDocument'); }, get label() { return t('export.pdfDocument'); } },
  md: { ext: 'md', get filter() { return t('export.markdownDocument'); }, label: 'Markdown' },
  png: { ext: 'png', get filter() { return t('graph.pngImage'); }, get label() { return t('export.longImage'); } },
  html: { ext: 'html', get filter() { return t('export.htmlPage'); }, get label() { return t('export.htmlPage'); } },
};

type Lexed = ReturnType<typeof lexNoteForExport>;

/** Renders the note into the bytes of the requested format. Rejects with an AbortError once `signal` aborts. Exported for tests. */
export async function renderNoteExport(options: NoteExportOptions, lexed?: Lexed): Promise<{ blob: Blob; skippedImages: number; rawFormulas: number }> {
  const { format, title, path, text, modified, tags = [], onProgress, signal } = options;
  const fallback = noteName(path);
  const { title: finalTitle, frontTags, tokens } = lexed ?? lexNoteForExport(text, title || fallback);
  throwIfAborted(signal);

  if (format === 'md') {
    // The file leaves the vault, so images linked by a relative path will not travel with it.
    let local = 0;
    const count = (target: string) => { if (target && !/^(https?:|data:)/i.test(target)) local++; };
    exportMarkdown.walkTokens(tokens, token => {
      if (token.type === 'image') count((token as Tokens.Image).href);
      if (token.type !== 'code') return;
      const { lang, text } = token as Tokens.Code;
      const block = lang?.trim() === blockLanguage ? readBlock(text) : null;
      if (!block) return;
      if (block.kind !== 'data') {
        for (const node of block.nodes) if (node.shape === 'image' && node.image) count(node.image);
      } else {
        const fields = block.fields.filter(field => field.type === 'image');
        for (const record of block.records) for (const field of fields) {
          const value = record.values[field.id];
          if (Array.isArray(value)) for (const target of value) count(target);
        }
      }
    });
    return { blob: new Blob([text], { type: 'text/markdown;charset=utf-8' }), skippedImages: local, rawFormulas: 0 };
  }

  const mergedTags = [...new Set([...tags, ...frontTags])];
  const dateText = modified ? formatDate(modified, { dateStyle: 'long' }) : '';
  if (format === 'html') {
    return renderHtmlExport({
      title: finalTitle,
      dateText,
      tags: mergedTags,
      tokens,
      loadImageBlob: options.loadImageBlob,
      renderBoard: block => renderGraphPng(block, options.host, options.loadImage),
      dataTable: block => {
        const table = dataBlockToTable(block);
        const plain = (cells: ExportRun[][]) => cells.map(runs => runs.map(run => run.text).join(''));
        return table?.type === 'table' ? { headers: plain(table.headers), rows: table.rows.map(plain) } : null;
      },
      onProgress,
      signal,
    });
  }

  const metaLine = [dateText, format === 'docx' && mergedTags.length ? mergedTags.map(t => '#' + t).join('  ') : '']
    .filter(Boolean)
    .join('   ·   ');
  onProgress?.(t('export.preparingContent'));
  const { blocks, skippedImages, rawFormulas } = await prepareBlocks(tokens, { ...options, embed: format === 'docx' });
  throwIfAborted(signal);

  onProgress?.(t('export.preparingLayout'));
  let blob: Blob;
  if (format === 'docx') {
    blob = renderDocxBlob(finalTitle, metaLine, blocks);
  } else if (format === 'pdf') {
    blob = await renderPdfBlob(finalTitle, dateText, mergedTags, blocks, onProgress, signal);
  } else {
    blob = await renderLongImagePngBlob(finalTitle, dateText, mergedTags, blocks);
  }
  return { blob, skippedImages, rawFormulas };
}

export async function exportNote(options: NoteExportOptions): Promise<NoteExportResult> {
  const { format, title, path, text, onProgress, signal } = options;
  const spec = formatSpecs[format];
  const fallback = noteName(path);
  const cancelled: NoteExportResult = { savedPath: null, label: spec.label, skippedImages: 0, rawFormulas: 0, target: null };
  if (signal?.aborted) return cancelled;
  const lexed = lexNoteForExport(text, title || fallback);
  const fileName = `${safeFileName(lexed.title, fallback)}.${spec.ext}`;

  // Ask where to save before doing any work, so cancelling costs nothing.
  const target = await desktop.pickExportTarget(fileName, spec.ext, spec.filter);
  if (!target || signal?.aborted) return cancelled;

  let rendered: Awaited<ReturnType<typeof renderNoteExport>>;
  try {
    rendered = await renderNoteExport(options, lexed);
  } catch (error) {
    // Nothing has been written yet, so an aborted export leaves no file behind.
    if (signal?.aborted) return cancelled;
    throw error;
  }
  if (signal?.aborted) return cancelled;
  const { blob, skippedImages, rawFormulas } = rendered;
  onProgress?.(t('export.writingFile'));
  try {
    const savedPath = await desktop.writeExportFile(target, blob, signal, () => onProgress?.(t('export.writingFile'), false));
    return { savedPath, label: spec.label, skippedImages, rawFormulas, target };
  } catch (error) {
    if (signal?.aborted && error === signal.reason) return cancelled;
    if (problem(error).code !== 'size') throw error;
    const megabytes = Math.max(1, Math.round(blob.size / (1024 * 1024)));
    throw new Error(t('export.exportedMbAndExceedsExportLimitSplit', { label: spec.label, size: megabytes }));
  }
}
