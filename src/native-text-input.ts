import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import { mac, native } from './desktop';

type TextEdit = { from: number; to: number; text: string; selection: [number, number] };
type InputAction = TextEdit & { id: number; revision: number; serial: number; kind: 'mark' | 'insert' | 'cancel' | 'type' };
const editingCodes = { Enter: 13, '#': 51, ' ': 32, Backspace: 8, Delete: 46,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 } as const;
type EditingKey = { kind: 'key'; id: number; keyVersion: number; key: keyof typeof editingCodes };
type Geometry = { id: number; revision: number; serial: number; keyVersion: number; rect: number[] };
type Snapshot = Geometry & ({ kind: 'geometry' } | { kind: 'context'; from: number; text: string; selection: number[] });

type Mark = { from: number; to: number; widget: MarkedText };
const showMark = StateEffect.define<Mark | null>();
const markState = StateField.define<Mark | null>({
  create: () => null,
  update(mark, transaction) {
    for (const effect of transaction.effects) if (effect.is(showMark)) return effect.value;
    return transaction.docChanged || transaction.selection ? null : mark;
  },
  provide: field => EditorView.decorations.compute([field], state => {
    const mark = state.field(field);
    if (!mark) return Decoration.none;
    const { widget } = mark;
    return Decoration.set(mark.from === mark.to
      ? Decoration.widget({ widget, side: -1 }).range(mark.from)
      : Decoration.replace({ widget }).range(mark.from, mark.to));
  }),
});

class MarkedText extends WidgetType {
  private dom: HTMLElement | null = null;

  constructor(private edit: TextEdit) { super(); }

  toDOM(view: EditorView) {
    const dom = view.dom.ownerDocument;
    const span = dom.createElement('span');
    span.className = 'cm-ime-marked';
    span.append(dom.createTextNode(''), dom.createElement('span'), dom.createTextNode(''));
    this.dom = span;
    this.paint(span);
    return span;
  }

  destroy(dom: HTMLElement) {
    if (this.dom === dom) this.dom = null;
  }

  update(edit: TextEdit) {
    this.edit = edit;
    if (this.dom) this.paint(this.dom);
  }

  bounds() { return this.dom?.getClientRects()[0]; }

  private paint(span: HTMLElement) {
    const { from, selection: [start, end], text } = this.edit;
    const indicator = span.firstElementChild as HTMLElement;
    indicator.className = start === end ? 'cm-ime-caret' : 'cm-ime-selection';
    indicator.textContent = text.slice(start - from, end - from);
    span.firstChild!.nodeValue = text.slice(0, start - from);
    span.lastChild!.nodeValue = text.slice(end - from);
  }
}

const page = window as typeof window & {
  webkit?: { messageHandlers?: { noloraInput?: { postMessage(value: object): void } } };
  __noloraNativeInput?: (action: InputAction | EditingKey) => void;
  __noloraReadInput?: () => object;
};
const channel = () => page.webkit?.messageHandlers?.noloraInput;
let active: NativeInput | null = null;
let nextId = 0;

class NativeInput {
  readonly id = ++nextId;
  private revision = 0;
  private serial = 0;
  private syncText = true;
  private published = false;
  private applying = false;
  private webComposing = false;
  private webCommit: { text: string; time: number } | null = null;
  private keyVersion = 0;
  private publishedKeyVersion = 0;
  private headingHashes = -1;
  private handled = 0;
  private readonly resize = new ResizeObserver(() => this.measure());

  constructor(readonly view: EditorView) {
    view.scrollDOM.addEventListener('scroll', this.measure, { passive: true });
    view.contentDOM.ownerDocument.defaultView?.addEventListener('focus', this.windowFocus);
    view.contentDOM.addEventListener('keydown', this.webKeyDown, true);
    this.resize.observe(view.contentDOM);
    this.resize.observe(view.scrollDOM);
    if (view.hasFocus) this.focus();
  }

  focus() {
    if (!channel() || this.view.state.readOnly || !this.view.hasFocus) return;
    active = this;
    this.publishKeys(true);
    this.invalidate();
  }

  blur() {
    if (active !== this) return;
    active = null;
    this.webComposing = false;
    this.webCommit = null;
    channel()?.postMessage({ kind: 'blurKeys', id: this.id });
    this.clearContext();
    queueMicrotask(() => {
      if (this.view.dom.isConnected && active !== this && this.view.state.field(markState)) {
        this.view.dispatch({ effects: showMark.of(null) });
      }
    });
  }

  update(update: ViewUpdate) {
    if (active !== this) return;
    if (update.state.readOnly) return this.blur();
    if (this.webComposing) return;
    if (update.docChanged || update.selectionSet) {
      if (!this.applying) this.invalidate();
      else this.syncText = true;
      this.publishKeys();
    }
    if (this.syncText || update.geometryChanged || update.viewportChanged
      || update.startState.field(markState) !== update.state.field(markState)) this.measure();
  }

  private readonly windowFocus = () => this.focus();

  private readonly webKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || (event.isComposing && !/^[1-9 ]$/.test(event.key))) return;
    const handled = event.timeStamp;
    queueMicrotask(() => {
      if (active === this && this.view.hasFocus) {
        this.handled = Math.max(this.handled, handled);
        this.publishKeys(false, handled);
      }
    });
  };

  private hashesAtCaret() {
    const { state } = this.view;
    const { main, ranges } = state.selection;
    const from = state.doc.lineAt(main.head).from;
    return main.empty && ranges.length === 1 && main.head - from <= 9
      ? /^ {0,3}(#{0,6})$/.exec(state.sliceDoc(from, main.head))?.[1].length ?? -1 : -1;
  }

  readKeys() {
    if (!this.view.hasFocus || this.view.state.readOnly) return {};
    return { id: this.id, handled: this.handled, keyVersion: this.keyVersion,
      hashes: this.hashesAtCaret(), composing: this.webComposing || this.view.compositionStarted };
  }

  private publishKeys(focus = false, handled = 0, force = false) {
    const hashes = this.hashesAtCaret();
    const committed = this.committedWebText();
    if (!focus && !handled && !force && !committed
      && hashes === this.headingHashes && this.keyVersion === this.publishedKeyVersion) return;
    this.headingHashes = hashes;
    this.publishedKeyVersion = this.keyVersion;
    channel()?.postMessage({ id: this.id, kind: focus ? 'focusKeys' : 'keys', keyVersion: this.keyVersion,
      hashes, handled, committed, time: performance.now(), composing: this.webComposing });
  }

  private committedWebText() {
    const commit = this.webCommit;
    if (!commit || this.webComposing || this.view.compositionStarted) return 0;
    const { state } = this.view;
    const { main, ranges } = state.selection;
    // CodeMirror can receive the final DOM mutation after compositionend.
    if (!main.empty || ranges.length !== 1 || main.head < commit.text.length
      || state.sliceDoc(main.head - commit.text.length, main.head) !== commit.text) return 0;
    this.webCommit = null;
    return commit.time;
  }

  compositionStart() {
    if (active !== this) return;
    this.webCommit = null;
    this.webComposing = true;
    this.publishKeys(false, 0, true);
    this.clearContext();
    this.invalidate();
  }

  compositionEnd(event: CompositionEvent) {
    this.webCommit = active === this && this.webComposing && event.isTrusted && event.data
      ? { text: event.data, time: event.timeStamp } : null;
    this.webComposing = false;
    queueMicrotask(() => {
      if (this.view.dom.isConnected && this.view.hasFocus) this.focus();
    });
  }

  invalidate() {
    this.revision++;
    this.syncText = true;
    if (this.published) channel()?.postMessage({ kind: 'invalidate', id: this.id, revision: this.revision });
    this.measure();
  }

  private clearContext() {
    if (!this.published) return;
    this.published = false;
    channel()?.postMessage({ kind: 'clear', id: this.id });
  }

  private readonly measure = () => {
    if (active !== this || this.webComposing) return;
    const { state, contentDOM } = this.view;
    if (!this.published && !contentDOM.querySelector('.md-strong, .cm-board-slot')) {
      // The current selection may reach a styled line before its DOM has been updated.
      const node = syntaxTree(state).cursorAt(state.selection.main.head, -1);
      while (!node.name.startsWith('ATXHeading') && !node.name.startsWith('SetextHeading') &&
        node.name !== 'FencedCode' && node.name !== 'CodeBlock') {
        if (!node.parent()) return;
      }
    }
    this.view.requestMeasure(this.snapshot);
  };

  private readonly snapshot = {
    read: (view: EditorView): Snapshot | null => {
      const { state, hasFocus } = view;
      const { main, ranges } = state.selection;
      const row = state.doc.lineAt(main.from);
      if (!hasFocus || state.readOnly || view.compositionStarted || ranges.length !== 1
        || row.to < main.to || main.to - main.from > 512) return null;
      const mark = state.field(markState);
      let heading: HTMLElement | null = null;
      if (!mark) {
        const { node } = view.domAtPos(main.from);
        const element = node instanceof Element ? node : node.parentElement;
        const line = element?.closest<HTMLElement>('.cm-line');
        const code = line?.classList.contains('cm-live-code-block') && row.text.trim() !== '' &&
          !/^[ \t]*(?:`{3,}|~{3,})/.test(row.text);
        if (!code && !line?.querySelector('.md-strong') && !view.contentDOM.querySelector('.cm-board-slot')) {
          if (!line?.classList.contains('cm-live-heading')) return null;
          heading = line;
        }
      }
      const caret = mark?.widget.bounds() ?? view.coordsAtPos(main.from);
      const viewport = view.scrollDOM.getBoundingClientRect();
      if (!caret || caret.bottom <= viewport.top || caret.top >= viewport.bottom) return null;
      if (heading) {
        const rect = heading.getBoundingClientRect();
        const firstLine = heading.hasAttribute('data-single-line-heading') ? '::first-line' : null;
        const style = getComputedStyle(heading, firstLine);
        const remaining = style.direction === 'rtl' ? caret.left - rect.left : rect.right - caret.right;
        // Prepare before the next phrase can wrap a heading, so the same IME handles it through the wrap.
        if (rect.height <= parseFloat(style.lineHeight) + .25 && remaining > 6 * parseFloat(style.fontSize)) return null;
      }
      const rect = [caret.left, caret.top, caret.bottom - caret.top, view.dom.ownerDocument.documentElement.clientWidth];
      const info = { id: this.id, revision: this.revision, serial: this.serial, keyVersion: this.keyVersion, rect };
      if (!this.syncText || mark) return { ...info, kind: 'geometry' };
      const from = Math.max(0, main.from - 256), to = Math.min(state.doc.length, main.to + 256);
      return { ...info, kind: 'context', from, text: state.sliceDoc(from, to), selection: [main.from, main.to] };
    },
    write: (snapshot: Snapshot | null) => {
      if (active !== this) return;
      if (!snapshot) {
        this.clearContext();
        this.syncText = true;
        return;
      }
      channel()?.postMessage(snapshot);
      if (snapshot.kind === 'context') {
        this.published = true;
        this.syncText = false;
      }
    },
  };

  apply(action: InputAction | EditingKey) {
    if (action.kind === 'key') return this.applyKey(action);
    if (action.id !== this.id || action.revision !== this.revision || action.serial <= this.serial
      || this.view.state.readOnly || !this.view.hasFocus) return;
    this.serial = action.serial;
    if (action.kind === 'cancel') {
      this.view.dispatch({ effects: showMark.of(null) });
      this.syncText = true;
      this.measure();
      return;
    }
    const { from, to, text, selection: [anchor, head] } = action;
    if (from < 0 || to < from || to > this.view.state.doc.length) return this.invalidate();
    if (action.kind === 'mark') {
      // The pending text is display-only. Keep its inline node stable until the IME commits.
      const mark = this.view.state.field(markState);
      if (mark?.from === from && mark.to === to) {
        mark.widget.update(action);
        return;
      }
      this.view.dispatch({ effects: showMark.of({ from, to, widget: new MarkedText(action) }) });
      return;
    }
    this.applying = true;
    try {
      this.view.dispatch({
        changes: { from, to, insert: text },
        selection: { anchor, head }, effects: showMark.of(null),
        annotations: action.kind === 'insert' ? isolateHistory.of('full') : undefined,
        userEvent: 'input.type', scrollIntoView: true,
      });
    } finally {
      this.applying = false;
    }
  }

  private applyKey(action: EditingKey) {
    const { view } = this;
    if (action.id !== this.id || action.keyVersion <= this.keyVersion || view.state.readOnly || !view.hasFocus
      || this.webComposing || view.compositionStarted || view.state.field(markState)) return;
    this.keyVersion = action.keyVersion;
    const { key } = action;
    // This is a separate physical key routed by AppKit, even when WebKit still owes the IME's keydown.
    const event = Object.assign(new KeyboardEvent('keydown', {
      key, keyCode: editingCodes[key], shiftKey: key === '#', cancelable: true,
    }), { synthetic: true });
    this.applying = true;
    try {
      // Use the regular key handlers for title navigation, autocomplete and indentation.
      if (view.contentDOM.dispatchEvent(event) && (key === 'Enter' || key.length === 1)) {
        const text = key === 'Enter' ? '\n' : key;
        const insert = () => view.state.update({ ...view.state.replaceSelection(text),
          userEvent: 'input.type', scrollIntoView: true });
        const { from, to } = view.state.selection.main;
        if (!view.state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, insert))) {
          view.dispatch(insert());
        }
      }
    } finally {
      this.applying = false;
    }
    this.publishKeys();
    this.syncText = true;
    this.measure();
  }

  destroy() {
    this.blur();
    this.resize.disconnect();
    this.view.scrollDOM.removeEventListener('scroll', this.measure);
    this.view.contentDOM.ownerDocument.defaultView?.removeEventListener('focus', this.windowFocus);
    this.view.contentDOM.removeEventListener('keydown', this.webKeyDown, true);
  }
}

export const nativeTextInput: Extension = native && mac ? [
  markState,
  ViewPlugin.fromClass(NativeInput, {
    eventObservers: {
      focus() { this.focus(); },
      blur() { this.blur(); },
      compositionstart() { this.compositionStart(); },
      compositionend(event) { this.compositionEnd(event); },
      pointerup() {
        if (!this.view.hasFocus) return;
        if (this.view.state.field(markState)) this.view.dispatch({ effects: showMark.of(null) });
        this.focus();
      },
    },
  }),
  EditorView.editorAttributes.compute([markState], (state): Record<string, string> => state.field(markState)
    ? { 'data-ime-marked': '' } : {}),
  EditorView.baseTheme({
    '&[data-ime-marked] .cm-content': { caretColor: 'transparent' },
    '&[data-ime-marked] .cm-content ::selection': { backgroundColor: 'transparent' },
    '&[data-ime-marked] .cm-selectionLayer, &[data-ime-marked] .cm-cursorLayer': { visibility: 'hidden' },
    '.cm-ime-marked': { textDecoration: 'underline', textUnderlineOffset: '0.14em' },
    '.cm-ime-caret': { borderInlineStart: '1px solid currentColor', marginInlineEnd: '-1px' },
    '.cm-ime-selection': { backgroundColor: 'var(--selection, highlight)' },
  }),
] : [];

if (native && mac) {
  page.__noloraNativeInput = action => active?.apply(action);
  page.__noloraReadInput = () => ({ ...active?.readKeys(), time: performance.now() });
}
