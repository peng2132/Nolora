import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import { emptyBody, titleLine } from './note-title';

class HintWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: HintWidget) { return other.text === this.text; }
  toDOM() {
    const hint = document.createElement('span');
    hint.className = 'cm-placeholder';
    hint.setAttribute('aria-hidden', 'true');
    hint.textContent = this.text;
    return hint;
  }
  ignoreEvent() { return true; }
}

/**
 * CodeMirror's placeholder only shows on a completely empty document, but a note holding a title
 * and blank lines, or blank lines alone, looks just as empty. Show the hint on the line the body
 * starts on: the caret's line when it is in the body, else the line Enter on the title leads to.
 */
export function blankHint(text: string) {
  const hint = Decoration.widget({ widget: new HintWidget(text), side: 1 });
  const build = (view: EditorView): DecorationSet => {
    const { doc, selection } = view.state;
    const title = titleLine(view.state);
    if (!emptyBody(doc, title)) return Decoration.none;
    let line = doc.lineAt(selection.main.head);
    if (title && line.number <= title.number) {
      if (title.number >= doc.lines) return Decoration.none;
      line = doc.line(Math.min(doc.lines, title.number + 2));
    }
    if (line.length) return Decoration.none;
    const builder = new RangeSetBuilder<Decoration>();
    builder.add(line.from, line.from, hint);
    return builder.finish();
  };
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) this.decorations = build(update.view);
    }
  }, { decorations: plugin => plugin.decorations });
}
