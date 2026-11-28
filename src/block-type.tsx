import { useEffect, useState } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import type { EditorView } from '@codemirror/view';
import { ChevronDown } from 'lucide-react';
import { watchEditor } from './editor-watch';
import { MenuContent, MenuItem } from './ui';

type Kind = 'text' | 'h1' | 'h2' | 'h3' | 'quote';
const kinds: [Kind, string, string][] = [
  ['text', '正文', ''], ['h1', '标题 1', '# '], ['h2', '标题 2', '## '], ['h3', '标题 3', '### '], ['quote', '引用', '> '],
];
const prefix = /^(?:#{1,6}[ \t]+|>[ \t]?)/;

function kindOf(text: string): Kind {
  const heading = /^(#{1,6})[ \t]/.exec(text);
  if (heading) return heading[1].length === 1 ? 'h1' : heading[1].length === 2 ? 'h2' : 'h3';
  return /^>/.test(text) ? 'quote' : 'text';
}

/** Turns every line the selection touches into one kind of block: body text, a heading level or a quote. */
function setKind(view: EditorView, kind: Kind) {
  if (view.composing || view.state.readOnly) return;
  const { state } = view;
  const { from, to } = state.selection.main;
  const mark = kinds.find(([value]) => value === kind)![2];
  const changes = [];
  for (let number = state.doc.lineAt(from).number, last = state.doc.lineAt(to).number; number <= last; number++) {
    const line = state.doc.line(number);
    const old = prefix.exec(line.text)?.[0] ?? '';
    if (old !== mark) changes.push({ from: line.from, to: line.from + old.length, insert: mark });
  }
  if (changes.length) view.dispatch({ changes, userEvent: 'input' });
  view.focus();
}

/** 「正文 ▾」 in the format bar: shows what the caret's line is and changes it, like a word processor's style menu. */
export function BlockTypeMenu({ view, disabled }: { view: () => EditorView | null; disabled?: boolean }) {
  const [kind, setCurrent] = useState<Kind>('text');
  useEffect(() => {
    const editor = view();
    if (!editor) return;
    const read = () => setCurrent(kindOf(editor.state.doc.lineAt(editor.state.selection.main.head).text));
    read();
    return watchEditor(editor, update => { if (update.selectionSet || update.docChanged) read(); });
    // The menu belongs to one editor and is remounted with the next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const label = kinds.find(([value]) => value === kind)![1];
  return <Menu.Root>
    <Menu.Trigger asChild disabled={disabled}>
      <button type="button" className="block-type-trigger" aria-label={'段落样式：' + label} onMouseDown={event => event.preventDefault()}>
        <span>{label}</span><ChevronDown size={13} />
      </button>
    </Menu.Trigger>
    <MenuContent align="start">
      {kinds.map(([value, text]) => <MenuItem key={value} selected={value === kind} onSelect={() => { const editor = view(); if (editor) setKind(editor, value); }}>
        {text}
      </MenuItem>)}
    </MenuContent>
  </Menu.Root>;
}
