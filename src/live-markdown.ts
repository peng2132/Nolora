import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, StateEffect, StateField, type Text, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { MarkdownConfig } from '@lezer/markdown';
import { blockCard, observeAssets } from './block-card';
import { createCodeToolbarControls, getCodeTheme, renderCodeCard, subscribeCodeTheme } from './code-highlight';
import { modifier } from './desktop';
import { cachedFormula, scanMathRanges } from './math-render';
import { blockLanguage, readBlockSource, type NoteBlock } from './note-blocks';

export const openMathEditorEffect = StateEffect.define<{ from: number; to: number } | null>();

export const wikiLinks: MarkdownConfig = {
  defineNodes: ['WikiLink'],
  parseInline: [{
    name: 'WikiLink',
    before: 'Link',
    parse(context, next, position) {
      if (next !== 91 || context.char(position + 1) !== 91) return -1;
      const match = context.slice(position, position + 260).match(/^\[\[([^\[\]\n]+)\]\]/);
      if (!match) return -1;
      return context.addElement(context.elt('WikiLink', position, position + match[0].length));
    },
  }],
};

interface LiveDocument {
  loadImage(target: string): Promise<string>;
  follow(target: string, wiki: boolean): void;
  openBlock(view: EditorView, from: number, to: number): void;
}

type LinkAddress = { target: string; wiki: boolean };
type Span = { from: number; to: number };

function displayedLink(event: MouseEvent): LinkAddress | undefined {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-markdown-link]') : null;
  const target = element?.dataset.markdownLink;
  return target ? { target, wiki: element.dataset.wiki === 'true' } : undefined;
}

/**
 * The extension of a link to a file in the library that is not a note (`报告.pdf`), or '' for
 * notes, web addresses and anchors. Such links open in the system's application for the file.
 */
export function isFileLink(target: string) {
  const raw = target.replace(/^<|>$/g, '').split(/[?#]/)[0];
  if (!raw || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) return '';
  const extension = /\.([a-z0-9]{1,8})$/i.exec(raw)?.[1]?.toLowerCase() ?? '';
  return extension === 'md' || extension === 'markdown' ? '' : extension;
}

export function frontmatterEnd(source: string) {
  return source.slice(0, 8192).match(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n(?:[ \t]*\n)*|$)/)?.[0].length ?? 0;
}

function insideCode(state: EditorState, pos: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode' || node.name === 'URL') return true;
  }
  return false;
}

const mathDelimiters = new WeakMap<Text, number[]>();

// Store candidate positions relative to shared CodeMirror subtrees. A changed fence may reclassify a
// delimiter anywhere in the note, so pairing uses the current syntax tree even when positions are cached.
function delimiters(doc: Text): number[] {
  const saved = mathDelimiters.get(doc);
  if (saved) return saved;
  const positions: number[] = [];
  let offset = 0;
  if (doc.children) {
    for (const child of doc.children) {
      for (const pos of delimiters(child)) positions.push(offset + pos);
      offset += child.length + 1;
    }
  } else {
    for (const lines = doc.iterLines(); !lines.next().done; offset += lines.value.length + 1) {
      const text = lines.value;
      for (let at = text.indexOf('$$'); at >= 0; at = text.indexOf('$$', at + 1)) {
        let slashes = 0;
        while (at > slashes && text[at - slashes - 1] === '\\') slashes++;
        if (slashes % 2 === 0) positions.push(offset + at);
      }
    }
  }
  mathDelimiters.set(doc, positions);
  return positions;
}

// The reading view parses `$$` as inline syntax, so a pair never crosses a paragraph break there.
// Pairing the same way keeps one stray `$$` in prose from swallowing everything up to the next
// formula. The exception is the empty block the formula command inserts: `$$`, a blank line, `$$`.
function pairs(doc: Text, open: number, close: number) {
  const first = doc.lineAt(open), last = doc.lineAt(close);
  let blank = false;
  for (let number = first.number + 1; number < last.number && !blank; number++) blank = !doc.line(number).text.trim();
  return !blank || (first.text.trim() === '$$' && last.text.trim() === '$$' && !doc.sliceString(open + 2, close).trim());
}

// `inline` marks `$$…$$` that shares its lines with other text: it renders in the flow of the text
// instead of as a block that would hide the words around it.
type DisplaySpan = Span & { inline: boolean };

function scanDisplayMath(state: EditorState): DisplaySpan[] {
  const blocks: DisplaySpan[] = [];
  const positions = delimiters(state.doc);
  if (!positions.length) return blocks;
  const { doc } = state;
  let next = /^---[ \t]*$/.test(doc.line(1).text) ? frontmatterEnd(state.sliceDoc(0, 8192)) : 0;
  let open = -1;
  for (const pos of positions) {
    if (pos < next || insideCode(state, pos)) continue;
    next = pos + 2;
    if (open < 0 || !pairs(doc, open, pos)) open = pos;
    else {
      const inline = !!doc.sliceString(doc.lineAt(open).from, open).trim() || !!doc.sliceString(next, doc.lineAt(next).to).trim();
      blocks.push({ from: open, to: next, inline });
      open = -1;
    }
  }
  return blocks;
}

const displayMath = StateField.define<DisplaySpan[]>({
  create: scanDisplayMath,
  update: (value, transaction) => transaction.docChanged || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
    ? scanDisplayMath(transaction.state) : value,
});

function displayMathAt(state: EditorState, pos: number) {
  return state.field(displayMath, false)?.find(span => span.from <= pos && span.to > pos);
}

/** The fenced code block whose opening fence is on the line at `pos`, at any nesting depth. */
function fenceAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  let found = null as SyntaxNode | null;
  syntaxTree(state).iterate({ from: line.from, to: line.to, enter(ref) {
    if (found) return false;
    if (ref.name === 'FencedCode' && ref.from >= line.from && ref.from <= line.to) {
      found = ref.node;
      return false;
    }
  } });
  return found;
}

function setFenceLang(view: EditorView, pos: number, lang: string) {
  const mark = fenceAt(view.state, pos)?.getChild('CodeMark');
  if (!mark) return;
  view.dispatch({ changes: { from: mark.to, to: view.state.doc.lineAt(mark.from).to, insert: lang }, userEvent: 'input' });
}

function editWidget(view: EditorView, element: HTMLElement, offset = 0) {
  view.dispatch({ selection: { anchor: view.posAtDOM(element) + offset } });
  view.focus();
}

class TextWidget extends WidgetType {
  constructor(readonly label: string, readonly className: string, readonly target?: string, readonly wiki = false,
    readonly hint = '') { super(); }
  eq(other: TextWidget) {
    return this.label === other.label && this.className === other.className && this.target === other.target
      && this.wiki === other.wiki && this.hint === other.hint;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.className;
    span.textContent = this.label;
    if (this.target) {
      span.dataset.markdownLink = this.target;
      span.dataset.wiki = String(this.wiki);
      if (this.hint) span.title = this.hint;
    }
    return span;
  }
  ignoreEvent() { return false; }
}

class TaskWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly writable: boolean) { super(); }
  eq(other: TaskWidget) { return this.checked === other.checked && this.writable === other.writable; }
  toDOM(view: EditorView) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cm-live-task';
    button.setAttribute('role', 'checkbox');
    button.setAttribute('aria-label', this.checked ? '标为未完成' : '标为完成');
    button.setAttribute('aria-checked', String(this.checked));
    button.disabled = !this.writable;
    button.textContent = this.checked ? '✓' : '';
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      if (view.state.readOnly || view.composing) return;
      const from = view.posAtDOM(button);
      view.dispatch({ changes: { from, to: from + 3, insert: this.checked ? '[ ]' : '[x]' }, userEvent: 'input' });
    });
    return button;
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly target: string, readonly alt: string, readonly load: LiveDocument['loadImage']) { super(); }
  eq(other: ImageWidget) { return this.target === other.target && this.alt === other.alt; }
  toDOM(view: EditorView) {
    const frame = document.createElement('button');
    frame.type = 'button';
    frame.className = 'cm-live-image';
    frame.setAttribute('aria-label', this.alt || '图片');
    if (this.target.startsWith('nolora-uploading://')) {
      // Left behind by an older version when an upload never finished. Nothing is uploading now.
      frame.classList.add('missing');
      const label = document.createElement('span');
      label.textContent = '图片上传未完成，点击后可删除这一行';
      frame.append(label);
      frame.addEventListener('mousedown', event => event.preventDefault());
      frame.addEventListener('click', () => editWidget(view, frame));
      return frame;
    }
    const image = document.createElement('img');
    image.alt = this.alt;
    image.dataset.asset = this.target;
    image.decoding = 'async';
    const fallback = document.createElement('span');
    fallback.textContent = this.alt || '图片';
    frame.append(image, fallback);
    frame.addEventListener('mousedown', event => event.preventDefault());
    frame.addEventListener('click', () => editWidget(view, frame));
    imageObservers.set(frame, observeAssets(frame, this.load, () => {
      frame.classList.toggle('loaded', image.classList.contains('loaded'));
      frame.classList.toggle('missing', image.classList.contains('missing'));
      view.requestMeasure();
    }, frame));
    return frame;
  }
  destroy(dom: HTMLElement) {
    imageObservers.get(dom)?.();
  }
}
const imageObservers = new WeakMap<HTMLElement, () => void>();

class CodeBlockWidget extends WidgetType {
  constructor(readonly code: string, readonly lang: string, readonly writable: boolean) { super(); }
  eq(other: CodeBlockWidget) {
    return this.code === other.code && this.lang === other.lang && this.writable === other.writable;
  }
  toDOM(view: EditorView) {
    const rendered = renderCodeCard({
      code: this.code,
      lang: this.lang,
      editable: this.writable,
      onChangeLang: nextLang => setFenceLang(view, view.posAtDOM(rendered.element), nextLang),
      onEdit: () => {
        const at = view.posAtDOM(rendered.element);
        const line = view.state.doc.lineAt(at);
        const target = line.to < view.state.doc.length ? line.to + 1 : line.to;
        view.dispatch({ selection: { anchor: target } });
        view.focus();
      },
    });
    widgetCleanups.set(rendered.element, rendered.destroy);
    return rendered.element;
  }
  destroy(dom: HTMLElement) { widgetCleanups.get(dom)?.(); }
}

// Shown while the caret is inside a fence. It reads the code when copying rather than holding it,
// so typing in the block does not rebuild the header on every key.
class CodeEditHeaderWidget extends WidgetType {
  constructor(readonly lang: string, readonly writable: boolean) { super(); }
  eq(other: CodeEditHeaderWidget) {
    return this.lang === other.lang && this.writable === other.writable;
  }
  toDOM(view: EditorView) {
    const header = document.createElement('div');
    header.className = 'cm-code-edit-header';
    header.dataset.codeTheme = getCodeTheme();

    const dots = document.createElement('span');
    dots.className = 'code-card-dots';
    dots.setAttribute('aria-hidden', 'true');
    dots.innerHTML = '<i></i><i></i><i></i>';

    const { bar, themeSelect } = createCodeToolbarControls({
      lang: this.lang,
      editable: this.writable,
      onChangeLang: nextLang => setFenceLang(view, view.posAtDOM(header), nextLang),
      onCopy: () => {
        const fence = fenceAt(view.state, view.posAtDOM(header));
        return fence ? fenceParts(view.state, fence).code : '';
      },
      extraAction: {
        label: '完成',
        onClick: () => {
          const at = view.posAtDOM(header);
          const fenced = fenceAt(view.state, at);
          const endPos = fenced ? fenced.to : view.state.doc.lineAt(at).to;
          if (endPos >= view.state.doc.length) {
            view.dispatch({ changes: { from: endPos, to: endPos, insert: '\n' }, selection: { anchor: endPos + 1 } });
          } else {
            view.dispatch({ selection: { anchor: endPos + 1 } });
          }
          view.focus();
        },
      },
    });
    header.append(dots, bar);
    const unsub = subscribeCodeTheme(theme => {
      if (!header.isConnected) { unsub(); return; }
      header.dataset.codeTheme = theme;
      themeSelect.value = theme;
    });
    widgetCleanups.set(header, unsub);
    return header;
  }
  destroy(dom: HTMLElement) { widgetCleanups.get(dom)?.(); }
}

function showFormula(element: HTMLElement, tex: string, display: boolean, view: EditorView) {
  // Widgets are recreated as they scroll back into view; a formula seen before shows at once.
  const cached = cachedFormula(tex.trim(), display);
  if (cached !== undefined) {
    element.innerHTML = cached;
    return;
  }
  element.textContent = tex;
  void import('./math-engine').then(({ renderKatex }) => {
    if (!element.isConnected) return;
    element.innerHTML = renderKatex(tex, display).html;
    view.requestMeasure();
  }).catch(() => { /* Keep the TeX readable if the renderer cannot load. */ });
}

class MathBlockWidget extends WidgetType {
  constructor(readonly tex: string, readonly writable: boolean) { super(); }
  eq(other: MathBlockWidget) { return this.tex === other.tex && this.writable === other.writable; }
  toDOM(view: EditorView) {
    const box = document.createElement('div');
    box.className = 'cm-live-math-block';
    const trimmed = this.tex.trim();
    if (!trimmed) {
      const empty = document.createElement('span');
      empty.className = 'cm-live-math-empty';
      empty.textContent = '添加 TeX 公式';
      box.appendChild(empty);
    } else {
      showFormula(box, trimmed, true, view);
    }
    if (this.writable) {
      box.title = '点击编辑 TeX 公式';
      box.addEventListener('mousedown', e => e.preventDefault());
      box.addEventListener('click', () => {
        const at = view.posAtDOM(box);
        const mathHit = displayMathAt(view.state, at);
        if (mathHit) {
          view.dispatch({ effects: openMathEditorEffect.of({ from: mathHit.from, to: mathHit.to }) });
          return;
        }
        const treeNode = syntaxTree(view.state).resolveInner(at, 1);
        const fenced = treeNode.name === 'FencedCode' ? treeNode : treeNode.parent;
        if (fenced?.name === 'FencedCode') {
          view.dispatch({ effects: openMathEditorEffect.of({ from: fenced.from, to: fenced.to }) });
        }
      });
    }
    return box;
  }
}

class MathEditorWidget extends WidgetType {
  constructor(readonly initialTex: string, readonly isFenced: boolean) { super(); }
  eq(other: MathEditorWidget) { return this.initialTex === other.initialTex && this.isFenced === other.isFenced; }
  ignoreEvent() { return true; }
  toDOM(view: EditorView) {
    const findBounds = (card: HTMLElement): { from: number; to: number } | null => {
      const at = view.posAtDOM(card);
      if (this.isFenced) {
        const node = syntaxTree(view.state).resolveInner(at, 1);
        const fenced = node.name === 'FencedCode' ? node : node.parent;
        if (fenced?.name === 'FencedCode') return { from: fenced.from, to: fenced.to };
      }
      return displayMathAt(view.state, at) ?? null;
    };

    const host = document.createElement('div');
    host.textContent = this.initialTex;
    void import('./math-engine').then(({ buildMathEditorCard }) => {
      if (!host.isConnected) return;
      const card = buildMathEditorCard({
        initialTex: this.initialTex,
        onCommit: nextTex => {
          const bounds = findBounds(host);
          if (!bounds) {
            view.dispatch({ effects: openMathEditorEffect.of(null) });
            view.focus();
            return;
          }
          const cleaned = nextTex.trim();
          const insert = this.isFenced
            ? (cleaned ? `\x60\x60\x60math\n${cleaned}\n\x60\x60\x60` : '\x60\x60\x60math\n\n\x60\x60\x60')
            : (cleaned ? `$$\n${cleaned}\n$$` : '$$\n\n$$');
          const needsNewline = bounds.to >= view.state.doc.length;
          view.dispatch({
            changes: { from: bounds.from, to: bounds.to, insert: insert + (needsNewline ? '\n' : '') },
            selection: { anchor: bounds.from + insert.length + (needsNewline ? 1 : 0) },
            effects: openMathEditorEffect.of(null),
            userEvent: 'input',
          });
          view.focus();
        },
        onCancel: () => {
          view.dispatch({ effects: openMathEditorEffect.of(null) });
          view.focus();
        },
      });
      host.replaceChildren(card);
      view.requestMeasure();
    }).catch(() => {
      if (host.isConnected) view.dispatch({ effects: openMathEditorEffect.of(null) });
    });
    return host;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display = false) { super(); }
  eq(other: InlineMathWidget) { return this.tex === other.tex && this.display === other.display; }
  toDOM(view: EditorView) {
    const span = document.createElement('span');
    span.className = 'cm-live-math-inline' + (this.display ? ' is-display' : '');
    showFormula(span, this.tex, this.display, view);
    const mark = this.display ? '$$' : '$';
    span.title = mark + this.tex + mark;
    span.addEventListener('mousedown', e => e.preventDefault());
    span.addEventListener('click', () => editWidget(view, span, mark.length));
    return span;
  }
}

const widgetCleanups = new WeakMap<HTMLElement, () => void>();

class NoteBlockWidget extends WidgetType {
  constructor(readonly source: string, readonly block: NoteBlock, readonly document: LiveDocument, readonly editable: boolean) { super(); }
  eq(other: NoteBlockWidget) { return this.source === other.source && this.editable === other.editable; }
  get estimatedHeight() { return this.block.kind === 'board' ? 376 : -1; }
  toDOM(view: EditorView) {
    const card = blockCard(this.block, this.editable ? () => {
      const from = view.posAtDOM(card);
      this.document.openBlock(view, from, from + this.source.length);
    } : undefined);
    assets.set(card, observeAssets(card, this.document.loadImage, () => view.requestMeasure()));
    return card;
  }
  destroy(card: HTMLElement) { assets.get(card)?.(); }
}
const assets = new WeakMap<HTMLElement, () => void>();

type Cell = { text: string; offset: number };
type Align = '' | 'left' | 'center' | 'right';

// Rules for the inline Markdown a table cell may hold. Each is tried only where its first character
// sits, and everything is built as DOM nodes with text content, so cell text never becomes markup.
type InlineRule = [RegExp, (match: RegExpExecArray, hint: string) => Node];
const inlineRules: InlineRule[] = [
  [/\\([!-/:-@[-`{-~])/y, match => document.createTextNode(match[1])],
  [/(`+)(?!`)(.+?)(?<!`)\1(?!`)/y, match => {
    const code = document.createElement('code');
    code.textContent = /^ .*[^ ].* $/.test(match[2]) ? match[2].slice(1, -1) : match[2];
    return code;
  }],
  [/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/y, (match, hint) => linkSpan(match[1], true, hint, [document.createTextNode(match[2] || match[1])])],
  [/!\[([^[\]]*)\]\([^()\s]*(?:\s+"[^"]*")?\)/y, match => document.createTextNode(match[1] || '图片')],
  [/\[((?:[^[\]\\]|\\.)+)\]\(\s*<?([^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)?)>?(?:\s+"[^"]*")?\s*\)/y,
    (match, hint) => linkSpan(match[2], false, hint, inlineMarkdown(match[1], hint))],
  [/\*\*(?=\S)(.+?)(?<=\S)\*\*/y, (match, hint) => wrapInline('strong', match[1], hint)],
  [/__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}])/uy, (match, hint) => wrapInline('strong', match[1], hint)],
  [/~~(?=\S)(.+?)(?<=\S)~~/y, (match, hint) => wrapInline('s', match[1], hint)],
  [/\*(?=[^\s*])(.+?)(?<=[^\s*])\*/y, (match, hint) => wrapInline('em', match[1], hint)],
  [/_(?=[^\s_])(.+?)(?<=[^\s_])_(?![\p{L}\p{N}])/uy, (match, hint) => wrapInline('em', match[1], hint)],
];

function linkSpan(target: string, wiki: boolean, hint: string, children: Node[]) {
  const span = document.createElement('span');
  span.className = 'cm-live-link';
  span.dataset.markdownLink = target;
  span.dataset.wiki = String(wiki);
  if (hint) span.title = hint;
  span.append(...children);
  return span;
}

function wrapInline(tag: 'strong' | 'em' | 's', text: string, hint: string) {
  const element = document.createElement(tag);
  element.append(...inlineMarkdown(text, hint));
  return element;
}

function inlineMarkdown(text: string, hint: string): Node[] {
  const nodes: Node[] = [];
  let plain = '';
  for (let at = 0; at < text.length;) {
    const char = text[at];
    let found: { node: Node; length: number } | null = null;
    // An underscore inside a word, as in snake_case, is not emphasis.
    if ('\\`[!*_~'.includes(char) && !(char === '_' && /[\p{L}\p{N}]/u.test(text[at - 1] ?? ''))) {
      for (const [pattern, build] of inlineRules) {
        pattern.lastIndex = at;
        const match = pattern.exec(text);
        if (match) {
          found = { node: build(match, hint), length: match[0].length };
          break;
        }
      }
    }
    if (!found) {
      plain += char;
      at++;
      continue;
    }
    if (plain) nodes.push(document.createTextNode(plain));
    plain = '';
    nodes.push(found.node);
    at += found.length;
  }
  if (plain) nodes.push(document.createTextNode(plain));
  return nodes;
}

// `@lezer/markdown` only emits TableCell for cells with content, so cells come from the row's pipes:
// an empty cell keeps its column instead of letting the next one slide left.
function tableCells(state: EditorState, row: SyntaxNode, tableFrom: number): Cell[] {
  const pipes = row.getChildren('TableDelimiter').map(pipe => pipe.from);
  const bounds: Array<[number, number]> = [];
  if (!pipes.length) bounds.push([row.from, row.to]);
  else {
    if (state.sliceDoc(row.from, pipes[0]).trim()) bounds.push([row.from, pipes[0]]);
    for (let index = 1; index < pipes.length; index++) bounds.push([pipes[index - 1] + 1, pipes[index]]);
    const last = pipes[pipes.length - 1] + 1;
    if (state.sliceDoc(last, row.to).trim()) bounds.push([last, row.to]);
  }
  return bounds.map(([from, to]) => {
    const raw = state.sliceDoc(from, to);
    const text = raw.trim();
    const lead = text ? raw.length - raw.trimStart().length : Math.min(1, raw.length);
    return { text, offset: from + lead - tableFrom };
  });
}

function tableAlignment(source: string): Align[] {
  return source.trim().replace(/^\||\|$/g, '').split('|').map(spec => {
    const cell = spec.trim();
    return cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : '';
  });
}

class TableWidget extends WidgetType {
  constructor(readonly rows: Cell[][], readonly align: Align[], readonly hint: string, readonly follow: LiveDocument['follow']) { super(); }
  eq(other: TableWidget) {
    return this.hint === other.hint && this.align.join() === other.align.join()
      && this.rows.length === other.rows.length && this.rows.every((row, index) =>
        row.length === other.rows[index].length && row.every((cell, col) =>
          cell.text === other.rows[index][col].text && cell.offset === other.rows[index][col].offset));
  }
  toDOM(view: EditorView) {
    const frame = document.createElement('div');
    frame.className = 'cm-live-table';
    const table = document.createElement('table');
    for (const [index, cells] of this.rows.entries()) {
      const row = table.insertRow();
      for (const [col, cell] of cells.entries()) {
        const element = document.createElement(index === 0 ? 'th' : 'td');
        element.append(...inlineMarkdown(cell.text, this.hint));
        element.dataset.offset = String(cell.offset);
        if (this.align[col]) element.style.textAlign = this.align[col];
        row.append(element);
      }
    }
    frame.append(table);
    frame.addEventListener('mousedown', event => event.preventDefault());
    frame.addEventListener('click', event => {
      // The editor ignores events inside widgets, so links in a cell are followed here.
      const link = (event.target as HTMLElement).closest<HTMLElement>('[data-markdown-link]');
      if (link?.dataset.markdownLink && (view.state.readOnly || event.metaKey || event.ctrlKey)) {
        this.follow(link.dataset.markdownLink, link.dataset.wiki === 'true');
        return;
      }
      const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-offset]');
      editWidget(view, frame, Number(cell?.dataset.offset ?? 0));
    });
    return frame;
  }
}

const hidden = Decoration.replace({});
const hideBlock = Decoration.replace({ block: true, inclusive: false });
const skipTrailingSpace = /^[ \t]+/;
const revealableNodes = new Set([
  'EmphasisMark', 'StrikethroughMark', 'CodeMark', 'HeaderMark', 'QuoteMark', 'ListMark', 'TaskMarker',
  'HorizontalRule', 'WikiLink', 'Link', 'Image', 'Table',
]);
type Area = Span & { focused: boolean };

function fencedCodeParts(state: EditorState, node: SyntaxNode, from: number, to: number) {
  const firstLine = state.doc.lineAt(from);
  const lastLine = state.doc.lineAt(to);
  const infoNode = node.getChild('CodeInfo');
  const lang = infoNode ? state.sliceDoc(infoNode.from, infoNode.to).trim() : '';
  const hasClosingFence = lastLine.number > firstLine.number && /^(`{3,}|~{3,})[ \t]*$/.test(lastLine.text.trim());
  const bodyFrom = Math.min(to, firstLine.to + 1);
  const bodyTo = hasClosingFence ? Math.max(bodyFrom, lastLine.from - 1) : to;
  const code = bodyTo >= bodyFrom ? state.sliceDoc(bodyFrom, bodyTo) : '';
  return { lang, code };
}

// Inside a list or quote each line starts with indentation or `>` markers. The parser leaves those out
// of CodeText (the line breaks are CodeText too), so joining the CodeText gives the code itself.
function fenceParts(state: EditorState, node: SyntaxNode) {
  if (node.parent?.name === 'Document') return fencedCodeParts(state, node, node.from, node.to);
  const info = node.getChild('CodeInfo');
  const lang = info ? state.sliceDoc(info.from, info.to).trim() : '';
  let code = '';
  for (const text of node.getChildren('CodeText')) code += state.sliceDoc(text.from, text.to);
  return { lang, code };
}

function createDecorations(
  state: EditorState,
  area: Area,
  caret: number,
  editingMath: Span | null,
  document: LiveDocument,
  decodeBlock: typeof readBlockSource,
) {
  const pending: Range<Decoration>[] = [];
  const blocks: Range<Decoration>[] = [];
  const revealable: Span[] = [];
  const mathSkip: Span[] = [];
  const active = area.focused ? state.doc.lineAt(caret) : null;
  const linkHint = state.readOnly ? '' : modifier + ' 点击打开';

  function touchesSelection(from: number, to: number) {
    revealable.push({ from, to });
    return active !== null && from <= active.to && to >= active.from;
  }
  function hide(from: number, to: number, block = false) {
    if (to > from) pending.push((block ? hideBlock : hidden).range(from, to));
  }
  function lineStyle(from: number, to: number, className: string) {
    const style = Decoration.line({ attributes: { class: className } });
    const start = state.doc.lineAt(Math.max(from, area.from)).number;
    const end = state.doc.lineAt(Math.min(to, area.to)).number;
    for (let number = start; number <= end; number++) pending.push(style.range(state.doc.line(number).from));
  }
  function afterMarker(node: SyntaxNode) {
    const rest = state.sliceDoc(node.to, state.doc.lineAt(node.to).to);
    return node.to + (rest.match(skipTrailingSpace)?.[0].length ?? 0);
  }
  function replaceText(node: SyntaxNode, widget: TextWidget, to = node.to) {
    pending.push(Decoration.replace({ widget }).range(node.from, to));
  }

  // Drops what was already decorated inside a range a nested code card is about to replace whole.
  function dropInside(from: number, to: number) {
    for (let index = pending.length - 1; index >= 0; index--) {
      if (pending[index].from >= from && pending[index].to <= to) pending.splice(index, 1);
    }
  }

  // Worked out even when scrolled far below it: the delete guard needs to know it is hidden.
  const metadata = /^---[ \t]*$/.test(state.doc.line(1).text) ? frontmatterEnd(state.sliceDoc(0, 8192)) : 0;
  let frontmatter = 0;
  if (metadata) {
    mathSkip.push({ from: 0, to: metadata });
    if (!touchesSelection(0, metadata - 1)) {
      // Atomic while hidden, so the caret cannot stop inside text the user cannot see.
      hide(0, metadata, true);
      blocks.push(hideBlock.range(0, metadata));
      frontmatter = metadata;
    }
  }

  syntaxTree(state).iterate({ from: area.from, to: area.to, enter(ref) {
    const { from, to, name } = ref;
    if (to <= metadata) return false;
    if (name === 'FencedCode') {
      mathSkip.push({ from, to });
      const nested = ref.node.parent?.name !== 'Document';
      const info = ref.node.getChild('CodeInfo');
      const rawInfo = info ? state.sliceDoc(info.from, info.to).trim() : '';
      const kind = rawInfo.toLowerCase();
      // Boards and formulas write their whole fence back on edit, so they stay top-level only.
      if (nested && (rawInfo === blockLanguage || kind === 'math' || kind === 'latex')) return;
      if (rawInfo === blockLanguage) {
        const source = state.sliceDoc(from, to);
        const block = decodeBlock(source);
        if (block) {
          const entry = Decoration.replace({
            block: true, widget: new NoteBlockWidget(source, block, document, !state.readOnly),
          }).range(from, to);
          pending.push(entry);
          blocks.push(entry);
          return false;
        }
      }
      const { lang, code } = fenceParts(state, ref.node);
      if (kind === 'math' || kind === 'latex') {
        const isEditing = !state.readOnly && !!editingMath && editingMath.from <= to && editingMath.to >= from;
        const widget = isEditing
          ? new MathEditorWidget(code, true)
          : new MathBlockWidget(code, !state.readOnly);
        const entry = Decoration.replace({ block: true, widget }).range(from, to);
        pending.push(entry);
        blocks.push(entry);
        return false;
      }
      // A nested card covers its lines whole, list or quote markers included: a block widget
      // cannot start after a marker on the same line.
      const start = nested ? state.doc.lineAt(from).from : from;
      const end = nested ? state.doc.lineAt(to).to : to;
      if (!touchesSelection(start, end)) {
        if (nested) dropInside(start, end);
        const entry = Decoration.replace({
          block: true, widget: new CodeBlockWidget(code, lang, !state.readOnly),
        }).range(start, end);
        pending.push(entry);
        blocks.push(entry);
        return false;
      }
      pending.push(Decoration.widget({
        block: true, side: -1, widget: new CodeEditHeaderWidget(lang, !state.readOnly),
      }).range(start));
      lineStyle(from, to, 'cm-live-code-block');
      const lastLine = state.doc.lineAt(Math.min(to, area.to));
      pending.push(Decoration.line({ attributes: { class: 'cm-live-code-block-end' } }).range(lastLine.from));
      return false;
    }
    if (name === 'CodeBlock' || name === 'InlineCode' || name === 'URL') {
      mathSkip.push({ from, to });
    }
    if (name.startsWith('ATXHeading') || name.startsWith('SetextHeading')) {
      lineStyle(from, state.doc.lineAt(from).to, 'cm-live-heading cm-live-h' + name.at(-1));
      if (name.startsWith('Setext') && !touchesSelection(from, to)) {
        const underline = ref.node.getChild('HeaderMark');
        if (underline) hide(state.doc.lineAt(underline.from).from, underline.to, true);
      }
      return;
    }
    if (name === 'Blockquote' || name === 'CodeBlock') {
      lineStyle(from, to, name === 'Blockquote' ? 'cm-live-quote' : 'cm-live-code-block');
      return;
    }
    if (!revealableNodes.has(name) || touchesSelection(from, to)) return;
    const { node } = ref;
    switch (name) {
      case 'EmphasisMark':
      case 'StrikethroughMark':
        hide(from, to);
        break;
      case 'CodeMark':
        if (node.parent?.name === 'InlineCode') hide(from, to);
        break;
      case 'HeaderMark':
        if (node.parent?.name.startsWith('ATX')) hide(from, afterMarker(node));
        break;
      case 'QuoteMark':
        hide(from, afterMarker(node));
        break;
      case 'ListMark':
        if (node.parent?.getChild('Task')) hide(from, afterMarker(node));
        else if (node.parent?.parent?.name === 'BulletList') replaceText(node, new TextWidget('•', 'cm-live-bullet'));
        break;
      case 'TaskMarker':
        pending.push(Decoration.replace({
          widget: new TaskWidget(state.sliceDoc(from, to).toLowerCase() === '[x]', !state.readOnly),
        }).range(from, to));
        break;
      case 'HorizontalRule':
        lineStyle(from, to, 'cm-live-rule');
        hide(from, to);
        break;
      case 'WikiLink': {
        const [target, label] = state.sliceDoc(from + 2, to - 2).split('|', 2);
        replaceText(node, new TextWidget(label || target, 'cm-live-link', target, true, linkHint));
        return false;
      }
      case 'Link':
      case 'Image': {
        const url = node.getChild('URL');
        const [open, close] = node.getChildren('LinkMark');
        if (!url || !open || !close) return;
        const target = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '');
        if (name === 'Image') {
          const alt = state.sliceDoc(open.to, close.from);
          const line = state.doc.lineAt(from);
          const standalone = to <= line.to && !state.sliceDoc(line.from, from).trim() && !state.sliceDoc(to, line.to).trim();
          if (standalone) {
            pending.push(Decoration.replace({ block: true, widget: new ImageWidget(target, alt, document.loadImage) }).range(from, to));
          } else if (/^(https?:)?\/\//i.test(target)) {
            replaceText(node, new TextWidget(alt || target, 'cm-live-link', target, false, linkHint));
          } else {
            return;
          }
        } else {
          hide(open.from, open.to);
          hide(close.from, to);
          const file = isFileLink(target);
          if (close.from > open.to) pending.push(Decoration.mark({ class: file ? 'cm-live-link cm-live-file' : 'cm-live-link', attributes: {
            'data-markdown-link': target, ...(linkHint ? { title: linkHint } : {}),
            ...(file ? { 'data-ext': file } : {}),
          } }).range(open.to, close.from));
          return;
        }
        return false;
      }
      case 'Table': {
        if (to - from > 12000) return;
        const header = node.getChild('TableHeader');
        if (!header) return;
        const columns = tableCells(state, header, from);
        // As in the reading view, a short row is padded and cells past the header's columns are dropped.
        const rows = [columns, ...node.getChildren('TableRow').map(row => {
          const cells = tableCells(state, row, from).slice(0, columns.length);
          while (cells.length < columns.length) cells.push({ text: '', offset: row.to - from });
          return cells;
        })];
        const rule = node.getChildren('TableDelimiter').find(child => child.from > header.to);
        const align = rule ? tableAlignment(state.sliceDoc(rule.from, rule.to)) : [];
        pending.push(Decoration.replace({
          block: true, widget: new TableWidget(rows, align, linkHint, document.follow),
        }).range(from, to));
        return false;
      }
    }
  } });

  const scanFrom = state.doc.lineAt(Math.max(0, area.from)).from;
  const scanTo = state.doc.lineAt(Math.min(state.doc.length, area.to)).to;
  // Blocks come from the note-wide pairing; only inline `$…$`, which never leaves its line, is scanned here.
  const display = (state.field(displayMath, false) ?? []).filter(span => span.to > scanFrom && span.from < scanTo);
  for (const math of display) {
    const tex = state.sliceDoc(math.from + 2, math.to - 2);
    if (math.inline) {
      if (tex.trim() && !touchesSelection(math.from, math.to)) {
        pending.push(Decoration.replace({ widget: new InlineMathWidget(tex, true) }).range(math.from, math.to));
      }
      continue;
    }
    const isEditing = !state.readOnly && !!editingMath && editingMath.from <= math.to && editingMath.to >= math.from;
    const widget = isEditing ? new MathEditorWidget(tex, false) : new MathBlockWidget(tex, !state.readOnly);
    const entry = Decoration.replace({ block: true, widget }).range(math.from, math.to);
    pending.push(entry);
    blocks.push(entry);
  }
  // Scan a slice, not the whole note: flattening a long document on every keystroke is the costly part.
  const slice = state.sliceDoc(scanFrom, scanTo);
  const skip = [...mathSkip, ...display].map(span => ({ from: span.from - scanFrom, to: span.to - scanFrom }));
  for (const math of scanMathRanges(slice, 0, slice.length, skip)) {
    const from = math.from + scanFrom, to = math.to + scanFrom;
    if (!math.display && !touchesSelection(from, to)) {
      pending.push(Decoration.replace({ widget: new InlineMathWidget(math.tex) }).range(from, to));
    }
  }

  return { decorations: Decoration.set(pending, true), blocks: Decoration.set(blocks, true), revealable, frontmatter };
}

export function liveMarkdown(document: LiveDocument) {
  const setArea = StateEffect.define<Area>();
  const padding = 1600;
  // Keyed by the block's whole source, so every entry pins a copy of it. Keep the few in use and
  // drop the versions an edit left behind.
  const parsed = new Map<string, NoteBlock | null>();
  function decodeBlock(source: string) {
    let block = parsed.get(source);
    if (block === undefined) block = readBlockSource(source);
    parsed.delete(source);
    parsed.set(source, block);
    if (parsed.size > 6) parsed.delete(parsed.keys().next().value!);
    return block;
  }
  const following = (event: KeyboardEvent | MouseEvent, view: EditorView) =>
    view.dom.classList.toggle('cm-following-links', event.metaKey || event.ctrlKey);
  const field = StateField.define<ReturnType<typeof createDecorations> & {
    area: Area; caret: number; composing: boolean; editingMath: Span | null;
  }>({
    create(state) {
      const area = { from: 0, to: Math.min(state.doc.length, 4000), focused: false };
      const caret = state.selection.main.head;
      return { area, caret, composing: false, editingMath: null, ...createDecorations(state, area, caret, null, document, decodeBlock) };
    },
    update(previous, transaction) {
      const state = transaction.state;
      const effect = transaction.effects.find(effect => effect.is(setArea));
      const mathEffect = transaction.effects.find(effect => effect.is(openMathEditorEffect));
      const editingMath = state.readOnly
        ? null
        : mathEffect
          ? mathEffect.value
          : previous.editingMath
            ? {
                from: transaction.changes.mapPos(previous.editingMath.from, -1),
                to: transaction.changes.mapPos(previous.editingMath.to, 1),
              }
            : null;
      const selection = state.selection.main;
      // Keep the exposed Markdown stable while a selection is being extended.
      const caret = selection.empty ? selection.head : transaction.changes.mapPos(previous.caret);
      const area = effect?.value ?? {
        ...previous.area,
        from: transaction.changes.mapPos(previous.area.from, -1),
        to: transaction.changes.mapPos(previous.area.to, 1),
      };
      if (!effect && !mathEffect && (previous.composing || transaction.isUserEvent('input.type.compose'))) {
        return { ...previous, area, caret, editingMath, composing: true,
          decorations: previous.decorations.map(transaction.changes), blocks: previous.blocks.map(transaction.changes) };
      }
      if (!effect && !mathEffect && !transaction.docChanged && transaction.startState.readOnly === state.readOnly
        && syntaxTree(transaction.startState) === syntaxTree(state)) {
        if (caret === previous.caret && editingMath === previous.editingMath) return previous;
        if (area.focused && previous.revealable.length) {
          const before = state.doc.lineAt(previous.caret);
          const after = state.doc.lineAt(caret);
          const intersects = (span: Span, line: Span) => span.from <= line.to && span.to >= line.from;
          if (before.number !== after.number
            && previous.revealable.some(span => intersects(span, before) !== intersects(span, after))) {
            return { area, caret, composing: false, editingMath, ...createDecorations(state, area, caret, editingMath, document, decodeBlock) };
          }
        }
        return { ...previous, caret, editingMath };
      }
      return { area, caret, composing: false, editingMath, ...createDecorations(state, area, caret, editingMath, document, decodeBlock) };
    },
    provide: field => EditorView.decorations.from(field, value => value.decorations),
  });
  const viewport = ViewPlugin.fromClass(class {
    frame = 0;

    constructor(view: EditorView) { this.sync(view); }
    update({ view, viewportChanged, focusChanged, docChanged }: ViewUpdate) {
      if (viewportChanged || focusChanged || docChanged) this.sync(view);
    }
    sync(view: EditorView, force = false) {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => {
        if (view.compositionStarted) return;
        const { from, to } = view.viewport;
        const current = view.state.field(field, false);
        if (!current) return;
        const { area } = current;
        const focus = view.hasFocus;
        if (!force && !current.composing && from >= area.from && to <= area.to && focus === area.focused) return;
        view.dispatch({ effects: setArea.of({
          from: Math.max(0, from - padding), to: Math.min(view.state.doc.length, to + padding), focused: focus,
        }) });
      });
    }
    destroy() { cancelAnimationFrame(this.frame); }
  });
  // A table or board is one atomic range, so a single Backspace next to it would delete all of it.
  // The first press selects the block; deleting takes a second, deliberate one.
  const selectBlock = (forward: boolean) => (view: EditorView) => {
    const { main } = view.state.selection;
    if (!main.empty || view.state.readOnly) return false;
    let block: Span | null = null;
    const { blocks, frontmatter } = view.state.field(field);
    blocks.between(main.head, main.head, (from, to) => {
      // Hidden front matter is never selected this way; the change filter below keeps it whole.
      if (from === 0 && to === frontmatter) return;
      if (forward ? from === main.head : to === main.head) block = { from, to };
    });
    if (!block) return false;
    const { from, to } = block as Span;
    view.dispatch({ selection: EditorSelection.single(from, to), scrollIntoView: true });
    return true;
  };
  // While the front matter is hidden, no deletion from the body may reach into it: Backspace at the
  // start of the body used to join the closing `---` with the first line. Deleting it on purpose
  // takes a selection that covers all of it, or revealing it first by moving the caret onto it.
  const keepFrontmatter = EditorState.changeFilter.of(transaction => {
    const hidden = transaction.startState.field(field, false)?.frontmatter ?? 0;
    if (!hidden || !transaction.isUserEvent('delete')) return true;
    const { from, to } = transaction.startState.selection.main;
    return from <= 0 && to >= hidden ? true : [0, hidden];
  });
  return [displayMath, field, viewport, keepFrontmatter, EditorView.atomicRanges.of(view => view.state.field(field).blocks),
  Prec.high(keymap.of([{ key: 'Backspace', run: selectBlock(false) }, { key: 'Delete', run: selectBlock(true) }])),
  EditorView.domEventObservers({
    compositionend(_, view) { view.plugin(viewport)?.sync(view, true); },
    // Links open with the modifier held; show the hand while it is, so that is discoverable.
    keydown: following,
    keyup: following,
    mousemove: following,
    blur(_, view) { view.dom.classList.remove('cm-following-links'); },
  }), EditorView.domEventHandlers({
    // A plain click edits the link and a double click selects a word, as anywhere else in the text.
    click(event, view) {
      const link = displayedLink(event);
      if (!link || (!view.state.readOnly && !event.metaKey && !event.ctrlKey)) return false;
      document.follow(link.target, link.wiki);
      return true;
    },
  })];
}
