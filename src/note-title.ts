import { EditorSelection, EditorState, Prec, RangeSetBuilder, StateField, type Text } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { frontmatterEnd } from './live-markdown';

/**
 * The note's title is its first line when that line is a level-one heading (`# 标题`), the same
 * line the catalog and the reading view take the title from. In the live editor it is drawn as a
 * title field: its `# ` never shows, an empty one shows 「标题」, and Enter goes on to the body.
 */
export type TitleLine = { number: number; from: number; to: number; text: number };

const titleMark = /^#(?:[ \t]+|$)/;

export function titleLine(state: EditorState): TitleLine | null {
  const { doc } = state;
  const start = /^---[ \t]*$/.test(doc.line(1).text) ? frontmatterEnd(state.sliceDoc(0, 8192)) : 0;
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
  constructor(readonly text: string) { super(); }
  eq(other: Placeholder) { return other.text === this.text; }
  toDOM() {
    const hint = document.createElement('span');
    hint.className = 'cm-placeholder cm-title-placeholder';
    hint.setAttribute('aria-hidden', 'true');
    hint.textContent = this.text;
    return hint;
  }
  ignoreEvent() { return true; }
}

const titleClass = Decoration.line({ attributes: { class: 'cm-note-title' } });
const hideMark = Decoration.replace({});
const emptyTitle = Decoration.widget({ widget: new Placeholder('标题'), side: 1 });

type Title = { line: TitleLine | null; decorations: DecorationSet; atomic: DecorationSet };

function build(state: EditorState): Title {
  const line = titleLine(state);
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
  update: (value, transaction) => transaction.docChanged ? build(transaction.state) : value,
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic),
  ],
});

// The `# ` is invisible, so a caret in front of it looks exactly like one after it; typing there
// would push the mark aside and turn the title into plain text. Keep the caret after the mark.
const afterMark = EditorState.transactionFilter.of(transaction => {
  if (!transaction.selection) return transaction;
  const line = titleLine(transaction.state);
  const { main } = transaction.selection;
  if (!line || line.text === line.from || !main.empty || main.head !== line.from) return transaction;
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
  return [title, afterMark, Prec.high(keymap.of([{ key: 'Enter', run: enterBody }]))];
}
