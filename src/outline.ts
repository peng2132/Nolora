export interface OutlineHeading {
  /** Offset of the start of the heading's line. */
  from: number;
  /** Offset of the end of that line. */
  to: number;
  level: number;
  text: string;
}

export function headingSlug(text: string) {
  return text.toLowerCase().normalize('NFC').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '');
}

/** A duplicate heading never takes the natural anchor of another heading. */
export function headingIds(texts: string[]) {
  const slugs = texts.map(text => headingSlug(text) || 'heading');
  const reserved = new Set(slugs), used = new Set<string>();
  return slugs.map((slug, index) => {
    let id = slug;
    if (used.has(id)) {
      let suffix = index;
      do { id = `${slug}-${suffix++}`; } while (reserved.has(id) || used.has(id));
    }
    used.add(id);
    return id;
  });
}

const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const underline = /^ {0,3}(=+|-+)[ \t]*$/;
// A line that cannot be the text of a setext heading: blank, indented code, or the start of another block.
const notParagraph = /^(?:\s*$| {4}|\t| {0,3}(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|\||(?:[-*_][ \t]*){3,}$))/;

/** The words of a heading without the Markdown around them. */
function plain(text: string) {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2').replace(/(^|[^\\*])\*([^*]+)\*/g, '$1$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!~|>])/g, '$1')
    .trim();
}

/**
 * The headings of a Markdown document, read line by line: ATX (`#` to `######`) and setext
 * (underlined) headings, leaving out front matter and anything inside a fenced code block.
 * `skip` is the length of the front matter, which is not scanned.
 */
export function scanOutline(lines: Iterable<string>, skip = 0): OutlineHeading[] {
  const headings: OutlineHeading[] = [];
  let offset = 0;
  let open: { mark: string; size: number } | null = null;
  type Paragraph = { from: number; to: number; text: string };
  let paragraph: Paragraph | null = null;
  // Inside a list item or a quote, until a blank line: an underline there is not a heading's.
  let container = false;
  for (const line of lines) {
    const from = offset;
    offset += line.length + 1;
    if (from < skip) continue;
    const first = line.trimStart().charCodeAt(0);
    const fenced = first === 96 /* ` */ || first === 126 /* ~ */ ? fence.exec(line) : null;
    if (open) {
      if (fenced && fenced[1][0] === open.mark && fenced[1].length >= open.size && !fenced[2].trim()) open = null;
      continue;
    }
    // A backtick fence cannot have backticks in its info string: that is inline code.
    if (fenced && !(fenced[1][0] === '`' && fenced[2].includes('`'))) {
      open = { mark: fenced[1][0], size: fenced[1].length };
      paragraph = null;
      continue;
    }
    const mark = paragraph && underline.exec(line);
    if (paragraph && mark) {
      const text = plain(paragraph.text);
      if (text) headings.push({ from: paragraph.from, to: paragraph.to, level: mark[1][0] === '=' ? 1 : 2, text });
      paragraph = null;
      continue;
    }
    const heading = line.includes('#') ? atx.exec(line) : null;
    if (heading) {
      const text = plain(heading[2] ?? '');
      if (text) headings.push({ from, to: from + line.length, level: heading[1].length, text });
      paragraph = null;
      continue;
    }
    if (!line.trim()) container = false;
    else if (/^ {0,3}(?:>|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$))/.test(line)) container = true;
    // A setext heading's text is the whole paragraph above its underline.
    const above = paragraph as Paragraph | null;
    paragraph = container || notParagraph.test(line) ? null
      : above ? { from: above.from, to: from + line.length, text: above.text + ' ' + line.trim() } : { from, to: from + line.length, text: line };
  }
  return headings;
}

/** The index of the section `position` is in: the last heading that starts at or before it, or -1. */
export function sectionAt(headings: OutlineHeading[], position: number) {
  let low = 0, high = headings.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (headings[middle].from <= position) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}
