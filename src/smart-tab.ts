import { indentLess, indentMore } from '@codemirror/commands';
import { indentUnit, syntaxTree } from '@codemirror/language';
import type { KeyBinding } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { toBody } from './note-title';

/** What the caret is in, for deciding what Tab means there. */
function context(view: EditorView, pos: number): 'code' | 'list' | 'text' {
  for (let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(view.state).resolveInner(pos, -1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return 'code';
    if (node.name === 'ListItem') return 'list';
  }
  return 'text';
}

/**
 * In Markdown, four spaces in front of a paragraph or heading make it a code block, so indenting
 * every line on Tab (CodeMirror's default) turned a title or a paragraph into grey code. Tab now
 * nests list items, indents inside code, leaves the title for the body, and elsewhere only types a
 * tab within the line, never at its start.
 */
function tab(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return false;
  if (toBody(view)) return true;
  const { main } = state.selection;
  const where = context(view, main.head);
  if (where === 'list') return indentMore(view);
  if (where === 'code') {
    if (!main.empty) return indentMore(view);
    const unit = state.facet(indentUnit);
    view.dispatch(state.replaceSelection(unit), { userEvent: 'input', scrollIntoView: true });
    return true;
  }
  const line = state.doc.lineAt(main.head);
  // Swallowed rather than passed on, so Tab neither leaves the editor nor indents the paragraph.
  if (!main.empty || !state.sliceDoc(line.from, main.head).trim()) return true;
  view.dispatch(state.replaceSelection('\t'), { userEvent: 'input', scrollIntoView: true });
  return true;
}

function untab(view: EditorView) {
  if (view.state.readOnly) return false;
  const where = context(view, view.state.selection.main.head);
  if (where === 'list' || where === 'code') return indentLess(view);
  // A paragraph somebody indented by hand still gets its indentation back on ⇧Tab.
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  return /^[ \t]/.test(line.text) ? indentLess(view) : true;
}

export const smartTab: KeyBinding = { key: 'Tab', run: tab, shift: untab };
