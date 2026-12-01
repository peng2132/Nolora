import { LruCache } from './lru';

export interface MathRange {
  from: number;
  to: number;
  tex: string;
  display: boolean;
}

function isEscaped(text: string, pos: number): boolean {
  let slashes = 0;
  for (let i = pos - 1; i >= 0 && text[i] === '\\'; i--) slashes++;
  return slashes % 2 === 1;
}

/** Scan block `$$...$$` and inline `$...$` expressions within `from..to`, avoiding code/links/metadata. */
export function scanMathRanges(
  source: string,
  from: number,
  to: number,
  skip: ReadonlyArray<{ from: number; to: number }>,
): MathRange[] {
  const results: MathRange[] = [];
  const start = Math.max(0, from);
  const end = Math.min(source.length, to);
  const blocked = skip.filter(span => span.from < span.to).sort((a, b) => a.from - b.from);
  let skipIndex = 0;
  let i = start;

  while (i < end) {
    i = source.indexOf('$', i);
    if (i === -1 || i >= end) break;
    while (skipIndex < blocked.length && blocked[skipIndex].to <= i) skipIndex++;
    const next = blocked[skipIndex];
    if (next && next.from <= i) { i = next.to; continue; }
    const limit = Math.min(end, next?.from ?? end);
    if (isEscaped(source, i)) {
      i++;
      continue;
    }
    if (source[i + 1] === '$') {
      const closeIdx = findClosingDoubleDollar(source, i + 2, limit);
      if (closeIdx !== -1) {
        results.push({
          from: i,
          to: closeIdx + 2,
          tex: source.slice(i + 2, closeIdx),
          display: true,
        });
        i = closeIdx + 2;
        continue;
      }
      i += 2;
      continue;
    }

    const nextChar = source[i + 1];
    if (!nextChar || nextChar === ' ' || nextChar === '\t' || nextChar === '\n') {
      i++;
      continue;
    }
    const lineEnd = source.indexOf('\n', i + 1);
    const inlineLimit = lineEnd === -1 ? limit : Math.min(lineEnd, limit);
    let j = i + 1;
    let foundClose = -1;
    while (j < inlineLimit) {
      if (source[j] === '$' && !isEscaped(source, j)) {
        if (source[j + 1] === '$') break;
        const prevChar = source[j - 1];
        const afterClose = source[j + 1];
        if (prevChar !== ' ' && prevChar !== '\t' && !(afterClose && /\d/.test(afterClose))) {
          foundClose = j;
          break;
        }
      }
      j++;
    }
    if (foundClose !== -1 && foundClose > i + 1) {
      const tex = source.slice(i + 1, foundClose);
      if (tex.trim()) {
        results.push({ from: i, to: foundClose + 1, tex, display: false });
        i = foundClose + 1;
        continue;
      }
    }
    i++;
  }
  return results;
}

function findClosingDoubleDollar(
  source: string,
  from: number,
  limit: number,
): number {
  let i = from;
  while (i + 1 < limit) {
    if (source[i] === '$' && source[i + 1] === '$' && !isEscaped(source, i)) {
      // The reading view treats `$$` as inline syntax, which never crosses a paragraph break. Without
      // this a stray `$$` in prose would swallow everything up to the next formula.
      const body = source.slice(from, i);
      if (!/\n[ \t]*\n/.test(body)) return i;
      // The empty block the formula command inserts (`$$`, blank line, `$$`) stays one block.
      const lineStart = source.lastIndexOf('\n', from - 3) + 1;
      return !body.trim() && !source.slice(lineStart, from - 2).trim() ? i : -1;
    }
    i++;
  }
  return -1;
}

// Rendered KaTeX HTML, kept in this light module so a recreated widget can show a formula at once
// instead of waiting for the engine and laying out twice. The values are KaTeX's own output.
const formulas = new LruCache<string>(300, 1_500_000);

export function cachedFormula(tex: string, display: boolean) {
  return formulas.get((display ? 'd' : 'i') + tex);
}

export function rememberFormula(tex: string, display: boolean, html: string) {
  formulas.set((display ? 'd' : 'i') + tex, html, tex.length + html.length);
}

let previewStyles: CSSStyleSheet | undefined;

export function setFormulaPreviewStyles(css: string) {
  if (!('adoptedStyleSheets' in ShadowRoot.prototype) || !('replaceSync' in CSSStyleSheet.prototype)) return;
  const styles = new CSSStyleSheet();
  styles.replaceSync(css + `
    :host(.cm-live-math-block) .katex-display { margin: 0; }
    :host(.is-display) .katex-display { margin: 2px 0; }
  `);
  previewStyles = styles;
}

export function paintFormulaPreview(element: HTMLElement, html: string) {
  if (!previewStyles) {
    element.innerHTML = html;
    return;
  }
  // The KaTeX layout stays in flow, without exposing its internal text runs to the IME.
  element.replaceChildren();
  const root = element.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [previewStyles];
  root.innerHTML = html;
}
