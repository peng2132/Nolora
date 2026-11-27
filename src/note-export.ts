import { marked, type Token, type Tokens } from 'marked';
import { cellText, materialize, viewRecords } from './data-model';
import { desktop } from './desktop';
import { renderGraphPng } from './graph-export';
import { blockLanguage, blockName, readBlock, type DataBlock, type GraphBlock } from './note-blocks';
import { noteName } from './types';

export type NoteExportFormat = 'docx' | 'pdf' | 'md' | 'png';

type ExportRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  link?: string;
};

type MediaImage = {
  bytes: Uint8Array;
  mime: string;
  ext: 'png' | 'jpg' | 'gif' | 'webp';
  dataUrl: string;
  width: number;
  height: number;
};

type ExportBlock =
  | { type: 'heading'; level: number; runs: ExportRun[] }
  | { type: 'paragraph'; runs: ExportRun[] }
  | { type: 'quote'; runs: ExportRun[] }
  | { type: 'list'; ordered: boolean; items: { checked?: boolean; runs: ExportRun[]; depth: number }[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'table'; headers: ExportRun[][]; rows: ExportRun[][][] }
  | { type: 'image'; image: MediaImage; alt: string; caption?: string }
  | { type: 'hr' };

export type NoteExportOptions = {
  format: NoteExportFormat;
  title?: string;
  path: string;
  text: string;
  modified?: number;
  tags?: string[];
  loadImage: (target: string) => Promise<string>;
  host: HTMLElement;
};

const exportFont = '"Geist Variable", "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif';
const monoFont = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

function safeFileName(title: string, fallback: string) {
  const clean = title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean || fallback || '笔记').slice(0, 80);
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function inlineTokensToRuns(tokens: Token[] | undefined, inherited: Partial<ExportRun> = {}): ExportRun[] {
  if (!tokens?.length) return [];
  const runs: ExportRun[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const nested = (token as Tokens.Text).tokens;
        if (nested?.length) runs.push(...inlineTokensToRuns(nested, inherited));
        else if (token.raw || (token as Tokens.Text).text) {
          runs.push({ ...inherited, text: (token as Tokens.Text).text ?? token.raw });
        }
        break;
      }
      case 'escape':
        runs.push({ ...inherited, text: (token as Tokens.Escape).text });
        break;
      case 'strong':
        runs.push(...inlineTokensToRuns((token as Tokens.Strong).tokens, { ...inherited, bold: true }));
        break;
      case 'em':
        runs.push(...inlineTokensToRuns((token as Tokens.Em).tokens, { ...inherited, italic: true }));
        break;
      case 'del':
        runs.push(...inlineTokensToRuns((token as Tokens.Del).tokens, { ...inherited, strike: true }));
        break;
      case 'codespan':
        runs.push({ ...inherited, text: (token as Tokens.Codespan).text, code: true });
        break;
      case 'br':
        runs.push({ ...inherited, text: '\n' });
        break;
      case 'link': {
        const linkToken = token as Tokens.Link;
        const inner = inlineTokensToRuns(linkToken.tokens, {
          ...inherited,
          link: linkToken.href?.startsWith('http') || linkToken.href?.startsWith('mailto:') ? linkToken.href : undefined,
        });
        if (inner.length) runs.push(...inner);
        else runs.push({ ...inherited, text: linkToken.text || linkToken.href });
        break;
      }
      case 'image': {
        const img = token as Tokens.Image;
        runs.push({ ...inherited, text: `[图片: ${img.text || img.href}]` });
        break;
      }
      case 'html': {
        const raw = (token as Tokens.HTML).text.replace(/<[^>]+>/g, '');
        if (raw) runs.push({ ...inherited, text: raw });
        break;
      }
      default:
        if ('text' in token && typeof token.text === 'string' && token.text) {
          runs.push({ ...inherited, text: token.text });
        }
    }
  }
  return runs;
}

function preprocessMarkdown(raw: string, fallbackTitle: string) {
  let body = raw.replace(/\r\n?/g, '\n');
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
  body = body.replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => (label ?? target).trim());
  const tokens = marked.lexer(body, { gfm: true });
  let title = frontTitle;
  if (!title && tokens[0]?.type === 'heading' && (tokens[0] as Tokens.Heading).depth === 1) {
    title = (tokens[0] as Tokens.Heading).text.trim();
    tokens.shift();
  }
  if (!title) title = fallbackTitle;
  return { title, frontTags, tokens };
}

function mimeToExt(mime: string): MediaImage['ext'] {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('webp')) return 'webp';
  return 'png';
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function measureImageDataUrl(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: Math.max(1, img.naturalWidth), height: Math.max(1, img.naturalHeight) });
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = dataUrl;
  });
}

async function normalizeMediaBlob(blob: Blob): Promise<MediaImage> {
  const rawMime = blob.type || 'image/png';
  const rawUrl = await blobToDataUrl(blob);
  const { width, height } = await measureImageDataUrl(rawUrl);
  // Transcode formats that Word/PDF cannot embed directly (e.g. AVIF/SVG) to crisp PNG.
  if (!/^image\/(png|jpeg|jpg|gif|webp)$/i.test(rawMime)) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片转码失败'));
      img.src = rawUrl;
    });
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png'),
    );
    return {
      bytes: new Uint8Array(await pngBlob.arrayBuffer()),
      mime: 'image/png',
      ext: 'png',
      dataUrl: await blobToDataUrl(pngBlob),
      width,
      height,
    };
  }
  const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    mime: normalizedMime,
    ext: mimeToExt(normalizedMime),
    dataUrl: rawUrl,
    width,
    height,
  };
}

async function loadMediaImage(href: string, loadImage: (target: string) => Promise<string>): Promise<MediaImage | null> {
  try {
    if (/^https?:\/\//i.test(href)) {
      const response = await fetch(href);
      if (!response.ok) return null;
      return await normalizeMediaBlob(await response.blob());
    }
    const resolvedUrl = await loadImage(href);
    const response = await fetch(resolvedUrl);
    if (!response.ok) return null;
    return await normalizeMediaBlob(await response.blob());
  } catch {
    return null;
  }
}

function dataBlockToTable(block: DataBlock): ExportBlock {
  const computed = materialize(block);
  const view = block.views.find(item => item.id === block.active) ?? block.views[0];
  const records = view ? viewRecords(computed, view) : computed.records;
  const hidden = new Set(view?.hidden ?? []);
  const fields = computed.fields.filter(field => !hidden.has(field.id));
  const headers: ExportRun[][] = fields.map(field => [{ text: field.name, bold: true }]);
  const rows: ExportRun[][][] = records.map(record =>
    fields.map(field => [{ text: cellText(field, record.values[field.id]) || '—' }]),
  );
  return { type: 'table', headers, rows };
}

async function prepareBlocks(
  tokens: Token[],
  host: HTMLElement,
  loadImage: (target: string) => Promise<string>,
): Promise<ExportBlock[]> {
  const blocks: ExportBlock[] = [];

  async function walkList(list: Tokens.List, depth = 0, items: { checked?: boolean; runs: ExportRun[]; depth: number }[] = []) {
    for (const item of list.items) {
      const textTokens: Token[] = [];
      const nestedLists: Tokens.List[] = [];
      for (const child of item.tokens) {
        if (child.type === 'list') nestedLists.push(child as Tokens.List);
        else if (child.type === 'paragraph' || child.type === 'text') {
          textTokens.push(...((child as Tokens.Paragraph).tokens ?? [child]));
        }
      }
      items.push({
        ...(item.task ? { checked: !!item.checked } : undefined),
        runs: inlineTokensToRuns(textTokens),
        depth,
      });
      for (const sub of nestedLists) await walkList(sub, depth + 1, items);
    }
    return items;
  }

  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break;
      case 'heading': {
        const heading = token as Tokens.Heading;
        blocks.push({ type: 'heading', level: Math.min(4, heading.depth), runs: inlineTokensToRuns(heading.tokens) });
        break;
      }
      case 'paragraph': {
        const para = token as Tokens.Paragraph;
        const inline = para.tokens ?? [];
        const significant = inline.filter(t => !(t.type === 'text' && !(t as Tokens.Text).text.trim()));
        if (significant.length === 1 && significant[0].type === 'image') {
          const img = significant[0] as Tokens.Image;
          const media = await loadMediaImage(img.href, loadImage);
          if (media) blocks.push({ type: 'image', image: media, alt: img.text || '图片', caption: img.text || undefined });
          else blocks.push({ type: 'paragraph', runs: [{ text: `[图片: ${img.text || img.href}]` }] });
        } else {
          const runs = inlineTokensToRuns(inline);
          if (runs.length) blocks.push({ type: 'paragraph', runs });
        }
        break;
      }
      case 'blockquote': {
        const quote = token as Tokens.Blockquote;
        const runs: ExportRun[] = [];
        for (const inner of quote.tokens) {
          if (inner.type === 'paragraph' || inner.type === 'text') {
            if (runs.length) runs.push({ text: '\n' });
            runs.push(...inlineTokensToRuns((inner as Tokens.Paragraph).tokens ?? [inner]));
          } else if (inner.type === 'heading') {
            if (runs.length) runs.push({ text: '\n' });
            runs.push(...inlineTokensToRuns((inner as Tokens.Heading).tokens, { bold: true }));
          }
        }
        if (runs.length) blocks.push({ type: 'quote', runs });
        break;
      }
      case 'list': {
        const list = token as Tokens.List;
        const items = await walkList(list);
        if (items.length) blocks.push({ type: 'list', ordered: !!list.ordered, items });
        break;
      }
      case 'code': {
        const code = token as Tokens.Code;
        if (code.lang === blockLanguage) {
          const parsed = readBlock(code.text);
          if (parsed?.kind === 'data') {
            blocks.push(dataBlockToTable(parsed));
            break;
          }
          if (parsed) {
            const png = await renderGraphPng(parsed as GraphBlock, host, loadImage);
            if (png) {
              const media = await normalizeMediaBlob(png);
              blocks.push({ type: 'image', image: media, alt: blockName(parsed), caption: blockName(parsed) });
              break;
            }
          }
        }
        blocks.push({ type: 'code', lang: code.lang ?? '', text: code.text });
        break;
      }
      case 'table': {
        const table = token as Tokens.Table;
        blocks.push({
          type: 'table',
          headers: table.header.map(cell => inlineTokensToRuns(cell.tokens, { bold: true })),
          rows: table.rows.map(row => row.map(cell => inlineTokensToRuns(cell.tokens))),
        });
        break;
      }
      case 'hr':
        blocks.push({ type: 'hr' });
        break;
      default:
        break;
    }
  }
  return blocks;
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

function buildZip(entries: { name: string; data: Uint8Array }[]): Uint8Array {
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

  const total = cdStart + cdSize + eocd.length;
  const output = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  return output;
}

/* ==================== Word (.docx) OpenXML Generator ==================== */

function renderDocxBlob(
  title: string,
  metaLine: string,
  blocks: ExportBlock[],
): Blob {
  const encoder = new TextEncoder();
  const rels: { id: string; type: string; target: string; external?: boolean }[] = [
    { id: 'rIdStyles', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml' },
    { id: 'rIdNum', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering', target: 'numbering.xml' },
  ];
  const mediaFiles: { name: string; data: Uint8Array; ext: string; mime: string }[] = [];
  const usedExts = new Set<string>();
  let relSeq = 1;

  function registerLink(url: string) {
    const id = `rIdLink${relSeq++}`;
    rels.push({
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
      target: url,
      external: true,
    });
    return id;
  }

  function registerImage(image: MediaImage, docPrId: number) {
    const ext = image.ext;
    usedExts.add(ext);
    const idx = mediaFiles.length + 1;
    const filename = `media/image${idx}.${ext}`;
    const id = `rIdImg${idx}`;
    mediaFiles.push({ name: `word/${filename}`, data: image.bytes, ext, mime: image.mime });
    rels.push({
      id,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      target: filename,
    });
    const maxEmuW = 5486400; // 6.0 inches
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

  function renderRunsXml(runs: ExportRun[], defaultColor?: string) {
    return runs.map(run => {
      if (run.text === '\n') return '<w:r><w:br/></w:r>';
      const rPr: string[] = [];
      if (run.bold) rPr.push('<w:b/>');
      if (run.italic) rPr.push('<w:i/>');
      if (run.strike) rPr.push('<w:strike/>');
      if (run.code) {
        rPr.push('<w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:eastAsia="PingFang SC"/>');
        rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F1F3F2"/>');
        rPr.push('<w:color w:val="2C5E47"/>');
      } else if (run.link) {
        rPr.push('<w:color w:val="2F7455"/><w:u w:val="single"/>');
      } else if (defaultColor) {
        rPr.push(`<w:color w:val="${defaultColor}"/>`);
      }
      const rPrXml = rPr.length ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
      const rXml = `<w:r>${rPrXml}<w:t xml:space="preserve">${escapeXml(run.text)}</w:t></w:r>`;
      if (run.link) {
        const rid = registerLink(run.link);
        return `<w:hyperlink r:id="${rid}">${rXml}</w:hyperlink>`;
      }
      return rXml;
    }).join('');
  }

  let docPrSeq = 1;
  const bodyParts: string[] = [];
  bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(title)}</w:t></w:r></w:p>`);
  if (metaLine) {
    bodyParts.push(`<w:p><w:pPr><w:spacing w:after="240"/></w:pPr><w:r><w:rPr><w:color w:val="6B7770"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">${escapeXml(metaLine)}</w:t></w:r></w:p>`);
  }

  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const style = `Heading${Math.min(4, Math.max(1, block.level))}`;
        bodyParts.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${renderRunsXml(block.runs)}</w:p>`);
        break;
      }
      case 'paragraph':
        bodyParts.push(`<w:p><w:pPr><w:spacing w:after="140" w:line="340" w:lineRule="auto"/></w:pPr>${renderRunsXml(block.runs)}</w:p>`);
        break;
      case 'quote':
        bodyParts.push(
          `<w:p><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="10" w:color="4B886C"/></w:pBdr>`
          + `<w:shd w:val="clear" w:color="auto" w:fill="F6F8F6"/>`
          + `<w:ind w:left="280"/><w:spacing w:before="100" w:after="160" w:line="320" w:lineRule="auto"/></w:pPr>`
          + `${renderRunsXml(block.runs, '4A544E')}</w:p>`,
        );
        break;
      case 'list':
        for (const item of block.items) {
          const indent = item.depth * 360;
          if (item.checked !== undefined) {
            const box = item.checked ? '☑ ' : '☐ ';
            bodyParts.push(
              `<w:p><w:pPr><w:ind w:left="${360 + indent}" w:hanging="240"/><w:spacing w:after="80" w:line="320" w:lineRule="auto"/></w:pPr>`
              + `<w:r><w:rPr><w:color w:val="2F7455"/></w:rPr><w:t xml:space="preserve">${box}</w:t></w:r>${renderRunsXml(item.runs)}</w:p>`,
            );
          } else {
            const numId = block.ordered ? 2 : 1;
            const ilvl = Math.min(3, item.depth);
            bodyParts.push(
              `<w:p><w:pPr><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr><w:spacing w:after="80" w:line="320" w:lineRule="auto"/></w:pPr>`
              + `${renderRunsXml(item.runs)}</w:p>`,
            );
          }
        }
        break;
      case 'code': {
        const lines = block.text.split('\n');
        const codeRuns = lines.map((line, i) =>
          (i > 0 ? '<w:br/>' : '') + `<w:t xml:space="preserve">${escapeXml(line || ' ')}</w:t>`,
        ).join('');
        bodyParts.push(
          `<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F6F4"/>`
          + `<w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="DCE2DD"/><w:bottom w:val="single" w:sz="4" w:space="6" w:color="DCE2DD"/><w:left w:val="single" w:sz="4" w:space="8" w:color="DCE2DD"/><w:right w:val="single" w:sz="4" w:space="8" w:color="DCE2DD"/></w:pBdr>`
          + `<w:spacing w:before="120" w:after="160" w:line="280" w:lineRule="auto"/></w:pPr>`
          + `<w:r><w:rPr><w:rFonts w:ascii="Menlo" w:hAnsi="Menlo" w:eastAsia="PingFang SC"/><w:sz w:val="19"/><w:szCs w:val="19"/><w:color w:val="253029"/></w:rPr>${codeRuns}</w:r></w:p>`,
        );
        break;
      }
      case 'table': {
        const colCount = Math.max(1, block.headers.length);
        const colWidth = Math.floor(8640 / colCount);
        const gridCols = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('');
        const cellXml = (runs: ExportRun[], isHeader: boolean) =>
          `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>`
          + `${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="EFF3F0"/>' : ''}`
          + `<w:tcMar><w:top w:w="90" w:type="dxa"/><w:bottom w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar>`
          + `</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${renderRunsXml(runs)}</w:p></w:tc>`;
        const headerRow = `<w:tr>${block.headers.map(h => cellXml(h, true)).join('')}</w:tr>`;
        const dataRows = block.rows.map(row =>
          `<w:tr>${Array.from({ length: colCount }, (_, i) => cellXml(row[i] ?? [{ text: '' }], false)).join('')}</w:tr>`,
        ).join('');
        bodyParts.push(
          `<w:tbl><w:tblPr><w:tblW w:w="8640" w:type="dxa"/>`
          + `<w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CFD7D1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E1E6E2"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="E1E6E2"/></w:tblBorders>`
          + `</w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${headerRow}${dataRows}</w:tbl>`
          + `<w:p><w:pPr><w:spacing w:after="100"/></w:pPr></w:p>`,
        );
        break;
      }
      case 'image': {
        const info = registerImage(block.image, docPrSeq++);
        bodyParts.push(
          `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="100" w:after="${block.caption ? 60 : 160}"/></w:pPr><w:r><w:drawing>`
          + `<wp:inline distT="0" distB="0" distL="0" distR="0">`
          + `<wp:extent cx="${info.cx}" cy="${info.cy}"/>`
          + `<wp:docPr id="${info.docPrId}" name="${escapeXml(block.alt)}"/>`
          + `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">`
          + `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
          + `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">`
          + `<pic:nvPicPr><pic:cNvPr id="${info.docPrId}" name="${escapeXml(block.alt)}"/><pic:cNvPicPr/></pic:nvPicPr>`
          + `<pic:blipFill><a:blip r:embed="${info.id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
          + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${info.cx}" cy="${info.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
          + `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        );
        if (block.caption) {
          bodyParts.push(`<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="160"/></w:pPr><w:r><w:rPr><w:color w:val="6B7770"/><w:sz w:val="18"/></w:rPr><w:t>${escapeXml(block.caption)}</w:t></w:r></w:p>`);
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
    + (usedExts.has('webp') ? '<Default Extension="webp" ContentType="image/webp"/>' : '')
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

  const numberingXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:abstractNum w:abstractNumId="1">'
    + Array.from({ length: 4 }, (_, lvl) =>
      `<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 + lvl * 360}" w:hanging="240"/></w:pPr></w:lvl>`,
    ).join('')
    + '</w:abstractNum>'
    + '<w:abstractNum w:abstractNumId="2">'
    + Array.from({ length: 4 }, (_, lvl) =>
      `<w:lvl w:ilvl="${lvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${lvl + 1}."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${360 + lvl * 360}" w:hanging="240"/></w:pPr></w:lvl>`,
    ).join('')
    + '</w:abstractNum>'
    + '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
    + '<w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>'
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

  const zipBytes = buildZip([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'word/document.xml', data: encoder.encode(documentXml) },
    { name: 'word/styles.xml', data: encoder.encode(stylesXml) },
    { name: 'word/numbering.xml', data: encoder.encode(numberingXml) },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(docRels) },
    ...mediaFiles.map(file => ({ name: file.name, data: file.data })),
  ]);

  return new Blob([zipBytes as unknown as BlobPart], {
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
};

type PaintLine = { segments: PaintSegment[]; height: number };

type LayoutAtom = {
  height: number;
  spaceAfter: number;
  keepWithNext?: boolean;
  draw: (ctx: CanvasRenderingContext2D, x: number, y: number) => void;
};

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
    const pieces = run.text.split('\n');
    for (let p = 0; p < pieces.length; p++) {
      if (p > 0) pushLine();
      const piece = pieces[p];
      if (!piece) continue;
      const font = runFont(run, fontSize, forceBold);
      ctx.font = font;
      const tokens = piece.match(/[A-Za-z0-9_.-]+|\s+|./gu) ?? [];
      for (const token of tokens) {
        const pad = run.code ? 8 : 0;
        const w = ctx.measureText(token).width + pad;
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
        if (prev && prev.font === font && !!prev.code === !!run.code && !!prev.strike === !!run.strike && prev.link === run.link && !run.code) {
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
      cursorX += seg.width;
    }
    cursorY += line.height;
  }
}

function loadElementImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片绘制失败'));
    img.src = dataUrl;
  });
}

async function layoutAtoms(
  title: string,
  metaLine: string,
  tags: string[],
  blocks: ExportBlock[],
  contentWidth: number,
  maxImageHeight: number,
  palette: CanvasPalette,
): Promise<LayoutAtom[]> {
  const probe = document.createElement('canvas').getContext('2d')!;
  const atoms: LayoutAtom[] = [];

  // Editorial title + metadata header
  const titleLines = wrapRuns(probe, [{ text: title, bold: true }], contentWidth, 28, 38, true);
  const titleH = titleLines.length * 38;
  atoms.push({
    height: titleH,
    spaceAfter: metaLine || tags.length ? 8 : 18,
    keepWithNext: true,
    draw(ctx, x, y) {
      drawLines(ctx, titleLines, x, y, palette);
    },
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

  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const size = [22, 19, 17, 15.5][Math.min(3, Math.max(0, block.level - 1))];
        const lh = size + 10;
        const lines = wrapRuns(probe, block.runs, contentWidth, size, lh, true);
        atoms.push({
          height: lines.length * lh + 8,
          spaceAfter: 8,
          keepWithNext: true,
          draw(ctx, x, y) {
            drawLines(ctx, lines, x, y + 8, palette);
          },
        });
        break;
      }
      case 'paragraph': {
        const lines = wrapRuns(probe, block.runs, contentWidth, 15, 25);
        // Emit in small groups so tall paragraphs can split cleanly between lines across PDF pages.
        for (let i = 0; i < lines.length; i += 4) {
          const slice = lines.slice(i, i + 4);
          const isLast = i + 4 >= lines.length;
          atoms.push({
            height: slice.length * 25,
            spaceAfter: isLast ? 12 : 0,
            draw(ctx, x, y) {
              drawLines(ctx, slice, x, y, palette);
            },
          });
        }
        break;
      }
      case 'quote': {
        const lines = wrapRuns(probe, block.runs, contentWidth - 28, 14.5, 24);
        const h = lines.length * 24 + 16;
        atoms.push({
          height: h,
          spaceAfter: 14,
          draw(ctx, x, y) {
            ctx.fillStyle = palette.quoteBg;
            ctx.beginPath();
            ctx.roundRect(x, y, contentWidth, h, 6);
            ctx.fill();
            ctx.fillStyle = palette.accent;
            ctx.fillRect(x, y + 4, 3.5, h - 8);
            drawLines(ctx, lines, x + 16, y + 8, palette, palette.muted);
          },
        });
        break;
      }
      case 'list': {
        block.items.forEach((item, index) => {
          const indent = item.depth * 22;
          const prefixW = 22;
          const lines = wrapRuns(probe, item.runs, Math.max(120, contentWidth - indent - prefixW), 15, 24);
          const isLast = index === block.items.length - 1;
          const num = index + 1;
          atoms.push({
            height: lines.length * 24,
            spaceAfter: isLast ? 12 : 4,
            draw(ctx, x, y) {
              const bx = x + indent;
              if (item.checked !== undefined) {
                ctx.strokeStyle = item.checked ? palette.accent : palette.muted;
                ctx.lineWidth = 1.5;
                ctx.beginPath();
                ctx.roundRect(bx + 2, y + 5, 13, 13, 3);
                if (item.checked) {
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
              } else {
                ctx.fillStyle = palette.muted;
                ctx.font = `500 13.5px ${exportFont}`;
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'left';
                ctx.fillText(block.ordered ? `${num}.` : '•', bx + 4, y + 12);
              }
              drawLines(ctx, lines, bx + prefixW, y, palette);
            },
          });
        });
        break;
      }
      case 'code': {
        const rawLines = block.text.split('\n');
        const wrapped: string[] = [];
        probe.font = `400 13px ${monoFont}`;
        const innerW = contentWidth - 28;
        for (const row of rawLines) {
          if (!row) { wrapped.push(''); continue; }
          let buf = '';
          for (const ch of row) {
            if (buf && probe.measureText(buf + ch).width > innerW) { wrapped.push(buf); buf = ch; }
            else buf += ch;
          }
          if (buf) wrapped.push(buf);
        }
        const h = wrapped.length * 20 + 22;
        atoms.push({
          height: h,
          spaceAfter: 14,
          draw(ctx, x, y) {
            ctx.fillStyle = palette.codeBg;
            ctx.strokeStyle = palette.codeBorder;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(x, y, contentWidth, h, 8);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = palette.ink;
            ctx.font = `400 13px ${monoFont}`;
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';
            wrapped.forEach((line, idx) => ctx.fillText(line, x + 14, y + 11 + 10 + idx * 20));
          },
        });
        break;
      }
      case 'table': {
        const cols = Math.max(1, block.headers.length);
        const colW = contentWidth / cols;
        const cellInner = Math.max(40, colW - 18);
        const measureRow = (cells: ExportRun[][], bold: boolean) => {
          const cellLines = Array.from({ length: cols }, (_, c) =>
            wrapRuns(probe, cells[c] ?? [{ text: '' }], cellInner, 13.5, 20, bold),
          );
          const maxRows = Math.max(1, ...cellLines.map(lines => lines.length));
          return { cellLines, height: maxRows * 20 + 14 };
        };
        const head = measureRow(block.headers, true);
        atoms.push({
          height: head.height,
          spaceAfter: 0,
          keepWithNext: true,
          draw(ctx, x, y) {
            ctx.fillStyle = palette.tableHead;
            ctx.fillRect(x, y, contentWidth, head.height);
            ctx.strokeStyle = palette.border;
            ctx.lineWidth = 1;
            ctx.strokeRect(x, y, contentWidth, head.height);
            for (let c = 0; c < cols; c++) {
              if (c > 0) {
                ctx.beginPath();
                ctx.moveTo(x + c * colW, y);
                ctx.lineTo(x + c * colW, y + head.height);
                ctx.stroke();
              }
              drawLines(ctx, head.cellLines[c], x + c * colW + 9, y + 7, palette);
            }
          },
        });
        block.rows.forEach((row, idx) => {
          const body = measureRow(row, false);
          const isLast = idx === block.rows.length - 1;
          atoms.push({
            height: body.height,
            spaceAfter: isLast ? 14 : 0,
            draw(ctx, x, y) {
              ctx.strokeStyle = palette.border;
              ctx.lineWidth = 1;
              ctx.strokeRect(x, y, contentWidth, body.height);
              for (let c = 0; c < cols; c++) {
                if (c > 0) {
                  ctx.beginPath();
                  ctx.moveTo(x + c * colW, y);
                  ctx.lineTo(x + c * colW, y + body.height);
                  ctx.stroke();
                }
                drawLines(ctx, body.cellLines[c], x + c * colW + 9, y + 7, palette);
              }
            },
          });
        });
        break;
      }
      case 'image': {
        const el = await loadElementImage(block.image.dataUrl);
        let drawW = Math.min(contentWidth, block.image.width);
        let drawH = drawW * (block.image.height / block.image.width);
        if (drawH > maxImageHeight) {
          const factor = maxImageHeight / drawH;
          drawH = maxImageHeight;
          drawW *= factor;
        }
        const captionH = block.caption ? 22 : 0;
        atoms.push({
          height: Math.ceil(drawH + captionH),
          spaceAfter: 16,
          draw(ctx, x, y) {
            const dx = x + (contentWidth - drawW) / 2;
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
              ctx.fillText(block.caption, x + contentWidth / 2, y + drawH + 13, contentWidth);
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
            ctx.fillRect(x, y + 8, contentWidth, 1);
          },
        });
        break;
    }
  }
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
  const atoms = await layoutAtoms(title, metaLine, tags, blocks, contentWidth, 1800, palette);
  const bodyH = atoms.reduce((sum, atom) => sum + atom.height + atom.spaceAfter, 0);
  const footerH = 38;
  const totalH = Math.max(240, Math.ceil(padY * 2 + bodyH + footerH));
  const scale = Math.min(2, Math.max(1, Math.floor((14000 / totalH) * 10) / 10));

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(pageWidth * scale);
  canvas.height = Math.ceil(totalH * scale);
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
  ctx.fillText('由 Nolora 导出', pageWidth - padX, totalH - padY + 4);

  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('生成长图失败'))), 'image/png'),
  );
}

/* ==================== Pure TS Multi-Page A4 PDF Generator ==================== */

function buildPdfFromJpegs(pages: { jpeg: Uint8Array; widthPx: number; heightPx: number }[]): Blob {
  const encoder = new TextEncoder();
  const pageW = '595.28';
  const pageH = '841.89';
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // obj 0 placeholder
  let cursor = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const pushStr = (text: string) => pushBytes(encoder.encode(text));

  pushStr('%PDF-1.4\n%\xff\xff\xff\xff\n');

  const count = pages.length;
  // Obj 1: Catalog, Obj 2: Pages, then for page i (0..N-1):
  // pageObj = 3 + i*3, contentObj = 4 + i*3, imageObj = 5 + i*3
  const kidRefs = Array.from({ length: count }, (_, i) => `${3 + i * 3} 0 R`).join(' ');

  offsets[1] = cursor;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = cursor;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [ ${kidRefs} ] /Count ${count} >>\nendobj\n`);

  for (let i = 0; i < count; i++) {
    const pageObj = 3 + i * 3;
    const contentObj = 4 + i * 3;
    const imageObj = 5 + i * 3;
    const page = pages[i];
    const stream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im1 Do\nQ\n`;

    offsets[pageObj] = cursor;
    pushStr(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] `
      + `/Resources << /XObject << /Im1 ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`,
    );

    offsets[contentObj] = cursor;
    pushStr(`${contentObj} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`);

    offsets[imageObj] = cursor;
    pushStr(
      `${imageObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.widthPx} /Height ${page.heightPx} `
      + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    pushBytes(page.jpeg);
    pushStr('\nendstream\nendobj\n');
  }

  const xrefOffset = cursor;
  const totalObjs = 2 + count * 3 + 1;
  pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const merged = new Uint8Array(cursor);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.length;
  }
  return new Blob([merged as unknown as BlobPart], { type: 'application/pdf' });
}

async function renderPdfBlob(
  title: string,
  metaLine: string,
  tags: string[],
  blocks: ExportBlock[],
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
  const atoms = await layoutAtoms(title, metaLine, tags, blocks, contentWidth, maxBodyH - 20, palette);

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

  const scale = 2;
  const renderedPages: { jpeg: Uint8Array; widthPx: number; heightPx: number }[] = [];
  for (let p = 0; p < pages.length; p++) {
    const canvas = document.createElement('canvas');
    canvas.width = pageW * scale;
    canvas.height = pageH * scale;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, pageW, pageH);

    let cursorY = padTop;
    for (const atom of pages[p]) {
      atom.draw(ctx, padX, cursorY);
      cursorY += atom.height + atom.spaceAfter;
    }

    ctx.font = `400 11px ${exportFont}`;
    ctx.fillStyle = palette.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`第 ${p + 1} / ${pages.length} 页`, pageW / 2, pageH - 28);

    const jpegBlob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('PDF 页面生成失败'))), 'image/jpeg', 0.92),
    );
    renderedPages.push({
      jpeg: new Uint8Array(await jpegBlob.arrayBuffer()),
      widthPx: canvas.width,
      heightPx: canvas.height,
    });
  }

  return buildPdfFromJpegs(renderedPages);
}

/* ==================== Public Entry Point ==================== */

const formatSpecs: Record<NoteExportFormat, { ext: string; filter: string; label: string }> = {
  docx: { ext: 'docx', filter: 'Word 文档', label: 'Word 文档' },
  pdf: { ext: 'pdf', filter: 'PDF 文档', label: 'PDF 文档' },
  md: { ext: 'md', filter: 'Markdown 文档', label: 'Markdown' },
  png: { ext: 'png', filter: 'PNG 图片', label: '长图' },
};

export async function exportNote(options: NoteExportOptions): Promise<{ savedPath: string | null; label: string }> {
  const { format, title, path, text, modified, tags = [], loadImage, host } = options;
  const spec = formatSpecs[format];
  const fallback = noteName(path);
  const { title: docTitle, frontTags, tokens } = preprocessMarkdown(text, title || fallback);
  const finalTitle = docTitle || title || fallback;
  const baseName = safeFileName(finalTitle, fallback);
  const fileName = `${baseName}.${spec.ext}`;

  if (format === 'md') {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const savedPath = await desktop.saveExportFile(fileName, spec.ext, spec.filter, blob);
    return { savedPath, label: spec.label };
  }

  const mergedTags = [...new Set([...tags, ...frontTags])];
  const dateText = modified ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' }).format(modified) : '';
  const metaLine = [dateText, format === 'docx' && mergedTags.length ? mergedTags.map(t => '#' + t).join('  ') : '']
    .filter(Boolean)
    .join('   ·   ');
  const blocks = await prepareBlocks(tokens, host, loadImage);

  let blob: Blob;
  if (format === 'docx') {
    blob = renderDocxBlob(finalTitle, metaLine, blocks);
  } else if (format === 'pdf') {
    blob = await renderPdfBlob(finalTitle, dateText, mergedTags, blocks);
  } else {
    blob = await renderLongImagePngBlob(finalTitle, dateText, mergedTags, blocks);
  }

  const savedPath = await desktop.saveExportFile(fileName, spec.ext, spec.filter, blob);
  return { savedPath, label: spec.label };
}
