import { RangeSetBuilder } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';

const blank = Decoration.line({ attributes: { class: 'cm-blank' } });

/**
 * Markdown separates paragraphs with an empty line, and drawn as a full line of text that doubled
 * every gap compared with the reading view. Empty lines outside code are marked so the stylesheet
 * draws them as tall as a paragraph gap. The caret's own line is marked too: unmarking it would make
 * the text below jump each time the caret passed through a gap.
 */
function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      if (!line.text.trim()) {
        let code = false;
        for (let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(line.from, 1); node; node = node.parent) {
          if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'HTMLBlock') { code = true; break; }
        }
        if (!code) builder.add(line.from, line.from, blank);
      }
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const compactBlankLines = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = build(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = build(update.view);
    }
  }
}, { decorations: plugin => plugin.decorations });
