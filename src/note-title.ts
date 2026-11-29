import { EditorSelection, EditorState, Prec, RangeSet, RangeSetBuilder, StateEffect, StateField, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { mac } from './desktop';
import { t } from './i18n';
import { frontmatterEnd } from './live-markdown';

/**
 * The note's title is its first line when that line is a level-one heading (`# 标题`), the same
 * line the catalog and the reading view take the title from. In the live editor it is drawn as a
 * title field: its `# ` never shows, an empty one shows 「标题」, and Enter goes on to the body.
 */
export type TitleLine = { number: number; from: number; to: number; text: number };

const titleMark = /^#(?:[ \t]+|$)/;

export function titleLine(state: EditorState): TitleLine | null {
  const cached = state.field(title, false);
  return cached ? cached.line : readTitle(state.doc);
}

function readTitle(doc: Text): TitleLine | null {
  const start = /^---[ \t]*$/.test(doc.line(1).text) ? frontmatterEnd(doc.sliceString(0, 8192)) : 0;
  if (start > doc.length) return null;
  const line = doc.lineAt(start);
  const mark = titleMark.exec(line.text);
  return mark ? { number: line.number, from: line.from, to: line.to, text: line.from + mark[0].length } : null;
}

/** Whether nothing but blank lines follows the title (or fills the note, when it has none). */
export function emptyBody(doc: Text, title: TitleLine | null, limit = 4096) {
  const from = title ? Math.min(doc.length, title.to + 1) : 0;
  return doc.length - from <= limit && !/\S/.test(doc.sliceString(from));
}

class Placeholder extends WidgetType {
  toDOM() {
    const hint = document.createElement('span');
    hint.className = 'cm-placeholder cm-title-placeholder';
    hint.setAttribute('aria-hidden', 'true');
    hint.textContent = t('editor.title');
    return hint;
  }
  ignoreEvent() { return true; }
}

const titleClass = Decoration.line({ attributes: { class: 'cm-note-title' } });
const hideMark = Decoration.replace({});
const emptyTitle = Decoration.widget({ widget: new Placeholder(), side: 1 });

type Title = { line: TitleLine | null; decorations: DecorationSet; atomic: DecorationSet };

function build(state: EditorState): Title {
  const line = readTitle(state.doc);
  if (!line) return { line, decorations: Decoration.none, atomic: Decoration.none };
  const decorations = new RangeSetBuilder<Decoration>();
  decorations.add(line.from, line.from, titleClass);
  if (line.text > line.from) decorations.add(line.from, line.text, hideMark);
  if (line.text === line.to) decorations.add(line.to, line.to, emptyTitle);
  const atomic = new RangeSetBuilder<Decoration>();
  if (line.text > line.from) atomic.add(line.from, line.text, hideMark);
  return { line, decorations: decorations.finish(), atomic: atomic.finish() };
}

const title = StateField.define<Title>({
  create: build,
  update(value, transaction) {
    if (!transaction.docChanged || (value.line && !transaction.changes.touchesRange(0, value.line.to))) return value;
    return build(transaction.state);
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic),
  ],
});

// WebKit copies the surrounding DOM's font runs on every IME context request.
// A plain title that fits on one line can paint the same type on its first line.
function selectionTouchesTitle(state: EditorState) {
  const line = state.field(title, false)?.line;
  return !!line && state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from);
}

const titlePresentation = ViewPlugin.fromClass(class {
  private heading: HTMLElement | null = null;
  private destroyed = false;
  private resize = new ResizeObserver(() => this.view.requestMeasure(this.measure));
  private measure = {
    read: (view: EditorView) => {
      const line = view.state.field(title, false)?.line;
      const heading = view.contentDOM.querySelector<HTMLElement>('.cm-note-title.cm-live-h1');
      const span = heading?.lastElementChild;
      const text = span?.firstChild;
      const single = !!line && !selectionTouchesTitle(view.state) && span?.className === 'md-h1' &&
        span.childNodes.length === 1 && text instanceof CharacterData && text.length === line.to - line.text &&
        span.getClientRects().length === 1;
      return { heading, single };
    },
    write: ({ heading, single }: { heading: HTMLElement | null; single: boolean }) => {
      if (this.destroyed) return;
      if (heading !== this.heading) {
        this.resize.disconnect();
        if (heading) this.resize.observe(heading);
        this.heading = heading;
      }
      this.view.dom.toggleAttribute('data-single-line-title', single);
    },
  };
  constructor(private view: EditorView) { view.requestMeasure(this.measure); }
  update(update: ViewUpdate) {
    if (update.viewportMoved || update.startState.field(title, false) !== update.state.field(title, false) ||
      selectionTouchesTitle(update.startState) !== selectionTouchesTitle(update.state)) {
      this.view.requestMeasure(this.measure);
    }
  }
  destroy() {
    this.destroyed = true;
    this.resize.disconnect();
    this.view.dom.removeAttribute('data-single-line-title');
  }
});

const bodyHeading = '.cm-live-heading:not(.cm-note-title)';
const boldLine = '.cm-line:not(.cm-live-heading, .cm-live-quote, .cm-live-code-block):has(.md-strong)';
const styledLine = bodyHeading + ', ' + boldLine;
const singleLineStyle = Decoration.line({ attributes: { 'data-single-line-heading': '' } });
const wrappedHeadingStyle = Decoration.line({ attributes: { 'data-wrapped-heading': '' } });
const boldLineStyle = Decoration.line({ attributes: { 'data-bold-preview': '' } });
let nextHeadingAnchor = 0;
const headingPreviews = new WeakMap<HTMLElement, HTMLElement>();

class LinePreview extends WidgetType {
  constructor(readonly content: string, readonly level: string | null) { super(); }
  eq(other: LinePreview) { return this.content === other.content && this.level === other.level; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const anchor = '--nolora-heading-' + (++nextHeadingAnchor);
    const slot = doc.createElement('span');
    slot.className = 'cm-wrapped-heading-slot';
    slot.setAttribute('aria-hidden', 'true');
    slot.style.setProperty('anchor-name', anchor);
    const preview = doc.createElement('div');
    preview.style.setProperty('position-anchor', anchor);
    preview.style.tabSize = String(view.state.tabSize);
    if (this.level) {
      preview.className = 'cm-wrapped-heading-preview cm-live-heading ' + this.level;
      preview.textContent = this.content;
    } else {
      preview.className = 'cm-bold-preview cm-line';
      preview.innerHTML = this.content;
    }
    headingPreviews.set(slot, preview);
    queueMicrotask(() => {
      if (view.contentDOM.contains(slot)) view.scrollDOM.append(preview);
    });
    return slot;
  }
  destroy(slot: HTMLElement) { headingPreviews.get(slot)?.remove(); }
}

const setHeadingStyles = StateEffect.define<DecorationSet>();
const headingStyles = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    const effect = transaction.effects.find(effect => effect.is(setHeadingStyles));
    if (effect) return effect.value;
    const styles = value.map(transaction.changes);
    if (!transaction.selection || styles === Decoration.none) return styles;
    const { ranges } = transaction.selection;
    const doc = transaction.newDoc;
    // Expose overlay-backed text before CodeMirror places a caret or selection on the line.
    return styles.update({
      filterFrom: doc.lineAt(ranges[0].from).from,
      filterTo: ranges[ranges.length - 1].to,
      filter: (from, _to, style) => style === singleLineStyle ||
        !ranges.some(range => range.to >= from && range.from <= doc.lineAt(from).to),
    });
  },
  provide: field => EditorView.decorations.from(field),
});

// Keep the typography while reducing the font runs in the IME context.
const headingPresentation = ViewPlugin.fromClass(class {
  private headings = new Set<HTMLElement>();
  private destroyed = false;
  private measureDeferred = false;
  private resize = new ResizeObserver(entries => {
    this.requestMeasure();
    if (this.destroyed || !this.measureDeferred) return;
    // A growing preedit can wrap before it commits. Restore the full heading style then,
    // without changing the composing text or measuring other lines.
    const { state } = this.view;
    const { from } = state.doc.lineAt(state.selection.main.head);
    const wrapped = entries.some(({ target, contentRect }) =>
      target.hasAttribute('data-single-line-heading') && this.view.contentDOM.contains(target) &&
      this.view.posAtDOM(target) === from &&
      contentRect.height > parseFloat(getComputedStyle(target, '::first-line').lineHeight) + .25);
    if (!wrapped) return;
    const current = state.field(headingStyles);
    const styles = current.update({
      filterFrom: from, filterTo: from, filter: (position, _to, style) => position !== from || style !== singleLineStyle,
    });
    if (styles !== current) this.view.dispatch({ effects: setHeadingStyles.of(styles) });
  });
  private mutations = new MutationObserver(records => {
    const isHeading = (node: Node) => node instanceof Element &&
      (node.matches(styledLine) || this.headings.has(node as HTMLElement));
    if (records.some(({ target, addedNodes, removedNodes }) =>
      isHeading(target) || addedNodes.length > 0 && Array.from(addedNodes).some(isHeading) ||
      removedNodes.length > 0 && Array.from(removedNodes).some(isHeading) ||
      (target instanceof Element ? target : target.parentElement)?.closest(styledLine))) {
      this.requestMeasure();
    }
  });
  private measure = {
    read: (view: EditorView) => {
      if (view.compositionStarted) {
        this.measureDeferred = true;
        return null;
      }
      const range = view.dom.ownerDocument.createRange();
      const canAnchor = CSS.supports('top: anchor(top)') && CSS.supports('width: anchor-size(width)');
      return Array.from(view.contentDOM.querySelectorAll<HTMLElement>(styledLine), heading => {
        const line = view.state.doc.lineAt(view.posAtDOM(heading));
        const selected = view.state.selection.ranges.some(range => range.from <= line.to && range.to >= line.from);
        const inlineMath = (node: Node) => node instanceof HTMLElement && !!node.shadowRoot &&
          node.matches('.cm-live-math-inline:not(.is-display)');
        if (heading.matches(boldLine)) {
          if (selected) return { heading, position: null };
          const elements = Array.from(heading.querySelectorAll('*'));
          if (!canAnchor || elements.some(element => !inlineMath(element) && (
              !element.matches('span, img.cm-widgetBuffer') || element.shadowRoot ||
              element.matches('.cm-searchMatch, .cm-searchMatch-selected, .cm-placeholder') ||
              element.getAttribute('contenteditable') === 'false' && element.textContent))) return { heading, position: null };
          const formulas = elements.filter(inlineMath);
          if (formulas.length) {
            // The copies do not have formula shadow trees. Trailing inline formulas on a single
            // regular-height line leave the preceding bold glyphs at their original positions.
            const style = getComputedStyle(heading);
            if (style.direction !== 'ltr' || heading.getBoundingClientRect().height > parseFloat(style.lineHeight) + .25) {
              return { heading, position: null };
            }
            const right = Math.max(...Array.from(heading.querySelectorAll('.md-strong'), run => run.getBoundingClientRect().right));
            if (formulas.some(formula => formula.getBoundingClientRect().left < right)) return { heading, position: null };
          }
          const copy = heading.cloneNode(true) as HTMLElement;
          copy.querySelector('.cm-wrapped-heading-slot')?.remove();
          return { heading, position: line.from, preview: { content: copy.innerHTML, level: null } };
        }
        const children = Array.from(heading.childNodes).filter(node => !(node instanceof HTMLElement) ||
          (!node.matches('.cm-widgetBuffer, .cm-wrapped-heading-slot') &&
            !(node.tagName === 'SPAN' && !node.className && node.contentEditable === 'false' && !node.firstChild)));
        const supported = children.length > 0 && children.every(node => node instanceof CharacterData || inlineMath(node) ||
          node instanceof HTMLElement && node.matches('.md-h1, .md-heading, .md-heading-text') &&
          node.childNodes.length === 1 && node.firstChild instanceof CharacterData);
        if (!supported) return { heading, position: null };
        if (children.some(inlineMath)) {
          if (selected) return { heading, position: null };
          // A fraction or a superscript can make one visual line taller than the heading's line-height.
          // Text and formula boxes on the same line still share a vertical interval.
          range.selectNodeContents(heading);
          let top = -Infinity, bottom = Infinity;
          for (const rect of range.getClientRects()) {
            if (!rect.width || !rect.height) continue;
            top = Math.max(top, rect.top);
            bottom = Math.min(bottom, rect.bottom);
          }
          return { heading, position: Number.isFinite(top) && top < bottom ? line.from : null };
        }
        const pseudo = heading.hasAttribute('data-single-line-heading') ? '::first-line' : null;
        const height = heading.getBoundingClientRect().height;
        const single = height > 0 && height <= parseFloat(getComputedStyle(heading, pseudo).lineHeight) + .25;
        if (single) return { heading, position: line.from };
        if (selected) return { heading, position: null };
        // Use the native wrap geometry. Only a single plain text span can be painted identically
        // by the preview, including its spaces and line breaks.
        const child = children[0];
        const level = Array.from(heading.classList).find(name => /^cm-live-h[1-6]$/.test(name));
        const preview = children.length === 1 && child instanceof HTMLElement && level && !heading.classList.contains('cm-live-quote') && canAnchor
          ? { content: child.textContent ?? '', level } : null;
        return { heading, position: preview === null ? null : line.from, preview };
      });
    },
    write: (measured: { heading: HTMLElement; position: number | null; preview?: { content: string; level: string | null } | null }[] | null) => {
      if (!measured || this.destroyed) return;
      const current = new Set<HTMLElement>();
      for (const { heading } of measured) {
        if (!this.headings.has(heading)) this.resize.observe(heading);
        current.add(heading);
      }
      for (const heading of this.headings) {
        if (!current.has(heading)) this.resize.unobserve(heading);
      }
      this.headings = current;
      const state = this.view.state;
      const decorations = Decoration.set(measured.flatMap(({ position, preview }) => {
        if (position === null) return [];
        if (preview == null) return [singleLineStyle.range(position)];
        return [(preview.level ? wrappedHeadingStyle : boldLineStyle).range(position),
          Decoration.widget({ widget: new LinePreview(preview.content, preview.level), side: -1 }).range(position)];
      }), true);
      if (RangeSet.eq([decorations], [state.field(headingStyles)])) return;
      // Keep the measured style in CodeMirror's line decorations so DOM updates preserve it.
      queueMicrotask(() => {
        if (this.destroyed) return;
        if (this.view.compositionStarted || this.view.state !== state) this.requestMeasure();
        else this.view.dispatch({ effects: setHeadingStyles.of(decorations) });
      });
    },
  };

  requestMeasure() {
    if (this.destroyed) return;
    this.measureDeferred = this.view.compositionStarted;
    if (!this.measureDeferred) this.view.requestMeasure(this.measure);
  }
  finishComposition() {
    if (this.measureDeferred) this.requestMeasure();
  }
  constructor(private view: EditorView) {
    this.mutations.observe(view.contentDOM, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['class'] });
    this.requestMeasure();
  }
  update({ startState, state, selectionSet }: ViewUpdate) {
    if (!selectionSet) return;
    const before = startState.selection.ranges, after = state.selection.ranges;
    if (before.length !== after.length || before.some(({ from, to }, i) =>
      startState.doc.lineAt(from).number !== state.doc.lineAt(after[i].from).number ||
      startState.doc.lineAt(to).number !== state.doc.lineAt(after[i].to).number)) this.requestMeasure();
  }
  destroy() {
    this.destroyed = true;
    this.mutations.disconnect();
    this.resize.disconnect();
  }
}, {
  eventObservers: {
    compositionend() {
      // CodeMirror clears the composing flag while handling the same event.
      queueMicrotask(() => this.finishComposition());
    },
  },
});

// The `# ` is invisible, so a caret in front of it looks exactly like one after it; typing there
// would push the mark aside and turn the title into plain text. Keep the caret after the mark.
const afterMark = EditorState.transactionFilter.of(transaction => {
  if (!transaction.selection) return transaction;
  const { main } = transaction.selection;
  if (!main.empty || transaction.newDoc.lineAt(main.head).from !== main.head) return transaction;
  const line = readTitle(transaction.newDoc);
  if (!line || line.text === line.from || main.head !== line.from) return transaction;
  return [transaction, { selection: EditorSelection.cursor(line.text), sequential: true }];
});

// Enter at the end of the title starts the body below it, with the blank line Markdown needs.
function enterBody(view: EditorView) {
  const { main } = view.state.selection;
  const line = view.state.field(title, false)?.line;
  return !!line && main.empty && main.head === line.to && toBody(view, true);
}

/**
 * From anywhere on the title, on to the start of the body. `open` (Enter) makes an empty paragraph
 * above text that is already there; without it (Tab) the caret just moves to that text. False off the title.
 */
export function toBody(view: EditorView, open = false) {
  const { state } = view;
  const { main } = state.selection;
  const line = titleLine(state);
  if (!line || main.from < line.from || main.to > line.to || state.readOnly || view.composing) return false;
  const { doc } = state;
  const next = line.number < doc.lines ? doc.line(line.number + 1) : null;
  if (!next) {
    view.dispatch({ changes: { from: line.to, insert: '\n\n' }, selection: { anchor: line.to + 2 }, scrollIntoView: true, userEvent: 'input' });
    return true;
  }
  const after = next.number < doc.lines ? doc.line(next.number + 1) : null;
  if (!next.text.trim() && (!after || !after.text.trim())) {
    // A blank line and then nothing yet: the body starts on the line after it.
    if (after) view.dispatch({ selection: { anchor: after.from }, scrollIntoView: true, userEvent: 'select' });
    else view.dispatch({ changes: { from: next.to, insert: '\n' }, selection: { anchor: next.to + 1 }, scrollIntoView: true, userEvent: 'input' });
    return true;
  }
  if (!open) {
    let body = next;
    while (!body.text.trim() && body.number < doc.lines) body = doc.line(body.number + 1);
    view.dispatch({ selection: { anchor: body.from }, scrollIntoView: true, userEvent: 'select' });
    return true;
  }
  // Text follows: open an empty paragraph between the title and it.
  const blank = !next.text.trim();
  const at = blank ? next.to : line.to;
  view.dispatch({ changes: { from: at, insert: blank ? '\n\n' : '\n\n\n' }, selection: { anchor: at + (blank ? 1 : 2) },
    scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** The title field of the live editor. */
export function noteTitle() {
  return [title, afterMark, mac ? [titlePresentation, headingStyles, headingPresentation] : [],
    Prec.high(keymap.of([{ key: 'Enter', run: enterBody }]))];
}
