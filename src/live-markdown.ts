import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import type { MarkdownConfig } from '@lezer/markdown';
import { blockCard, observeAssets } from './block-card';
import { blockLanguage, readBlockSource, type NoteBlock } from './note-blocks';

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

function displayedLink(event: MouseEvent): LinkAddress | undefined {
  const element = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-markdown-link]') : null;
  const target = element?.dataset.markdownLink;
  return target ? { target, wiki: element.dataset.wiki === 'true' } : undefined;
}

function linkAtPointer(view: EditorView, event: MouseEvent): LinkAddress | undefined {
  const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (at === null) return;
  const { state } = view;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (node.name === 'WikiLink') {
      const [target] = state.sliceDoc(node.from + 2, node.to - 2).split('|', 1);
      return { target, wiki: true };
    }
    if (node.name === 'Link') {
      const url = node.getChild('URL');
      if (url) return { target: state.sliceDoc(url.from, url.to).replace(/^<|>$/g, ''), wiki: false };
    }
  }
}

function editWidget(view: EditorView, element: HTMLElement, offset = 0) {
  view.dispatch({ selection: { anchor: view.posAtDOM(element) + offset } });
  view.focus();
}

class TextWidget extends WidgetType {
  constructor(readonly label: string, readonly className: string, readonly target?: string, readonly wiki = false) { super(); }
  eq(other: TextWidget) {
    return this.label === other.label && this.className === other.className && this.target === other.target && this.wiki === other.wiki;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.className;
    span.textContent = this.label;
    if (this.target) {
      span.dataset.markdownLink = this.target;
      span.dataset.wiki = String(this.wiki);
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
      frame.classList.add('uploading');
      const spinner = document.createElement('span');
      spinner.className = 'cm-live-image-spin';
      spinner.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'cm-live-image-label';
      label.textContent = this.alt || '正在上传图片…';
      frame.append(spinner, label);
      frame.addEventListener('mousedown', event => event.preventDefault());
      return frame;
    }
    const image = document.createElement('img');
    image.alt = this.alt;
    image.decoding = 'async';
    const fallback = document.createElement('span');
    fallback.textContent = this.alt || '图片';
    frame.append(image, fallback);
    image.addEventListener('load', () => { frame.classList.add('loaded'); view.requestMeasure(); }, { once: true });
    image.addEventListener('error', () => { frame.classList.add('missing'); view.requestMeasure(); }, { once: true });
    frame.addEventListener('mousedown', event => event.preventDefault());
    frame.addEventListener('click', () => editWidget(view, frame));
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void this.load(this.target).then(url => {
        if (frame.isConnected) image.src = url;
      }).catch(() => { frame.classList.add('missing'); view.requestMeasure(); });
    }, { rootMargin: '100px' });
    observer.observe(frame);
    imageObservers.set(frame, observer);
    return frame;
  }
  destroy(dom: HTMLElement) {
    imageObservers.get(dom)?.disconnect();
  }
}
const imageObservers = new WeakMap<HTMLElement, IntersectionObserver>();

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
class TableWidget extends WidgetType {
  constructor(readonly rows: Cell[][]) { super(); }
  eq(other: TableWidget) {
    return this.rows.length === other.rows.length && this.rows.every((row, index) =>
      row.length === other.rows[index].length && row.every((cell, col) =>
        cell.text === other.rows[index][col].text && cell.offset === other.rows[index][col].offset));
  }
  toDOM(view: EditorView) {
    const frame = document.createElement('div');
    frame.className = 'cm-live-table';
    const table = document.createElement('table');
    for (const [index, cells] of this.rows.entries()) {
      const row = table.insertRow();
      for (const cell of cells) {
        const element = document.createElement(index === 0 ? 'th' : 'td');
        element.textContent = cell.text;
        element.dataset.offset = String(cell.offset);
        row.append(element);
      }
    }
    frame.append(table);
    frame.addEventListener('mousedown', event => event.preventDefault());
    frame.addEventListener('click', event => {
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
type Span = { from: number; to: number };
type Area = Span & { focused: boolean };

export function frontmatterEnd(source: string) {
  return source.slice(0, 8192).match(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n(?:[ \t]*\n)*|$)/)?.[0].length ?? 0;
}

function createDecorations(state: EditorState, area: Area, caret: number, document: LiveDocument, decodeBlock: typeof readBlockSource) {
  const range: Range<Decoration>[] = [];
  const blocks: Range<Decoration>[] = [];
  const revealable: Span[] = [];
  const active = area.focused ? state.doc.lineAt(caret) : null;
  function touchesSelection(from: number, to: number) {
    revealable.push({ from, to });
    return active !== null && from <= active.to && to >= active.from;
  }
  function hide(from: number, to: number, block = false) {
    if (to > from) range.push((block ? hideBlock : hidden).range(from, to));
  }
  function lineStyle(from: number, to: number, className: string) {
    const style = Decoration.line({ attributes: { class: className } });
    const start = state.doc.lineAt(Math.max(from, area.from)).number;
    const end = state.doc.lineAt(Math.min(to, area.to)).number;
    for (let number = start; number <= end; number++) range.push(style.range(state.doc.line(number).from));
  }
  function afterMarker(node: SyntaxNode) {
    const rest = state.sliceDoc(node.to, state.doc.lineAt(node.to).to);
    return node.to + (rest.match(skipTrailingSpace)?.[0].length ?? 0);
  }
  function replaceText(node: SyntaxNode, widget: TextWidget, to = node.to) {
    range.push(Decoration.replace({ widget }).range(node.from, to));
  }

  const metadata = area.from < 8192 && /^---[ \t]*$/.test(state.doc.line(1).text)
    ? frontmatterEnd(state.sliceDoc(0, 8192)) : 0;
  if (metadata && !touchesSelection(0, metadata - 1)) hide(0, metadata, true);
  syntaxTree(state).iterate({ from: area.from, to: area.to, enter(ref) {
    const { from, to, name } = ref;
    if (to <= metadata) return false;
    if (name === 'FencedCode' && ref.node.parent?.name === 'Document') {
      const info = ref.node.getChild('CodeInfo');
      if (info && state.sliceDoc(info.from, info.to) === blockLanguage) {
        const source = state.sliceDoc(from, to);
        const block = decodeBlock(source);
        if (block) {
          const entry = Decoration.replace({
            block: true, widget: new NoteBlockWidget(source, block, document, !state.readOnly),
          }).range(from, to);
          range.push(entry);
          blocks.push(entry);
          return false;
        }
      }
    }
    if (name.startsWith('ATXHeading') || name.startsWith('SetextHeading')) {
      lineStyle(from, state.doc.lineAt(from).to, 'cm-live-heading cm-live-h' + name.at(-1));
      if (name.startsWith('Setext') && !touchesSelection(from, to)) {
        const underline = ref.node.getChild('HeaderMark');
        if (underline) hide(state.doc.lineAt(underline.from).from, underline.to, true);
      }
      return;
    }
    if (name === 'Blockquote' || name === 'FencedCode' || name === 'CodeBlock') {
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
        range.push(Decoration.replace({
          widget: new TaskWidget(state.sliceDoc(from, to).toLowerCase() === '[x]', !state.readOnly),
        }).range(from, to));
        break;
      case 'HorizontalRule':
        lineStyle(from, to, 'cm-live-rule');
        hide(from, to);
        break;
      case 'WikiLink': {
        const [target, label] = state.sliceDoc(from + 2, to - 2).split('|', 2);
        replaceText(node, new TextWidget(label || target, 'cm-live-link', target, true));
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
            range.push(Decoration.replace({ block: true, widget: new ImageWidget(target, alt, document.loadImage) }).range(from, to));
          } else if (/^(https?:)?\/\//i.test(target)) {
            replaceText(node, new TextWidget(alt || target, 'cm-live-link', target));
          } else {
            return;
          }
        } else {
          hide(open.from, open.to);
          hide(close.from, to);
          if (close.from > open.to) range.push(Decoration.mark({ class: 'cm-live-link', attributes: {
            'data-markdown-link': target,
          } }).range(open.to, close.from));
          return;
        }
        return false;
      }
      case 'Table': {
        if (to - from > 12000) return;
        const header = node.getChild('TableHeader');
        if (!header) return;
        const rows = [header, ...node.getChildren('TableRow')].map(row =>
          row.getChildren('TableCell').map(cell => ({ text: state.sliceDoc(cell.from, cell.to), offset: cell.from - from })));
        range.push(Decoration.replace({ block: true, widget: new TableWidget(rows) }).range(from, to));
        return false;
      }
    }
  } });
  return { decorations: Decoration.set(range, true), blocks: Decoration.set(blocks, true), revealable };
}

export function liveMarkdown(document: LiveDocument) {
  let firstClickLink: LinkAddress | undefined;
  const setArea = StateEffect.define<Area>();
  const padding = 1600;
  const parsed = new Map<string, NoteBlock | null>();
  function decodeBlock(source: string) {
    if (parsed.has(source)) return parsed.get(source)!;
    const block = readBlockSource(source);
    if (parsed.size >= 16) parsed.delete(parsed.keys().next().value!);
    parsed.set(source, block);
    return block;
  }
  const field = StateField.define<ReturnType<typeof createDecorations> & { area: Area; caret: number; composing: boolean }>({
    create(state) {
      const area = { from: 0, to: Math.min(state.doc.length, 4000), focused: false };
      const caret = state.selection.main.head;
      return { area, caret, composing: false, ...createDecorations(state, area, caret, document, decodeBlock) };
    },
    update(previous, transaction) {
      const state = transaction.state;
      const effect = transaction.effects.find(effect => effect.is(setArea));
      const selection = state.selection.main;
      // Keep the exposed Markdown stable while a selection is being extended.
      const caret = selection.empty ? selection.head : transaction.changes.mapPos(previous.caret);
      const area = effect?.value ?? {
        ...previous.area,
        from: transaction.changes.mapPos(previous.area.from, -1),
        to: transaction.changes.mapPos(previous.area.to, 1),
      };
      if (!effect && (previous.composing || transaction.isUserEvent('input.type.compose'))) {
        return { ...previous, area, caret, composing: true,
          decorations: previous.decorations.map(transaction.changes), blocks: previous.blocks.map(transaction.changes) };
      }
      if (!effect && !transaction.docChanged && transaction.startState.readOnly === state.readOnly
        && syntaxTree(transaction.startState) === syntaxTree(state)) {
        if (caret === previous.caret) return previous;
        if (area.focused && previous.revealable.length) {
          const before = state.doc.lineAt(previous.caret);
          const after = state.doc.lineAt(caret);
          const intersects = (span: Span, line: Span) => span.from <= line.to && span.to >= line.from;
          if (before.number !== after.number
            && previous.revealable.some(span => intersects(span, before) !== intersects(span, after))) {
            return { area, caret, composing: false, ...createDecorations(state, area, caret, document, decodeBlock) };
          }
        }
        return { ...previous, caret };
      }
      return { area, caret, composing: false, ...createDecorations(state, area, caret, document, decodeBlock) };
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
  return [field, viewport, EditorView.atomicRanges.of(view => view.state.field(field).blocks),
  EditorView.domEventObservers({
    compositionend(_, view) { view.plugin(viewport)?.sync(view, true); },
    mousedown(event) {
      // Keep the original link when the first click reveals Markdown syntax.
      if (event.button === 0 && event.detail === 1) firstClickLink = displayedLink(event);
    },
  }), EditorView.domEventHandlers({
    click(event, view) {
      const link = displayedLink(event);
      if (!link || (!view.state.readOnly && !event.metaKey && !event.ctrlKey)) return false;
      document.follow(link.target, link.wiki);
      return true;
    },
    mousedown(event, view) {
      if (event.button !== 0 || event.detail !== 2 || event.metaKey || event.ctrlKey || view.state.readOnly || view.composing) return false;
      const link = firstClickLink ?? displayedLink(event) ?? linkAtPointer(view, event);
      firstClickLink = undefined;
      if (!link?.target || /^[a-z][a-z\d+.-]*:|^\/\//i.test(link.target)) return false;
      document.follow(link.target, link.wiki);
      return true;
    },
  })];
}
