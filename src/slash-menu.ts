import {
  acceptCompletion, autocompletion, pickedCompletion, type Completion, type CompletionSource,
} from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { Facet, Prec, type EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import presentation from 'lucide-static/icons/presentation.svg?raw';
import network from 'lucide-static/icons/network.svg?raw';
import workflow from 'lucide-static/icons/workflow.svg?raw';
import table from 'lucide-static/icons/table-2.svg?raw';
import images from 'lucide-static/icons/images.svg?raw';
import columns from 'lucide-static/icons/columns-3.svg?raw';
import heading from 'lucide-static/icons/heading-2.svg?raw';
import checklist from 'lucide-static/icons/list-todo.svg?raw';
import list from 'lucide-static/icons/list.svg?raw';
import quote from 'lucide-static/icons/quote.svg?raw';
import code from 'lucide-static/icons/square-code.svg?raw';
import { frontmatterEnd } from './live-markdown';
import { blockSource, createBlock, type DataView, type GraphKind } from './note-blocks';

const groups = {
  graph: { name: '图形', rank: 0 },
  data: { name: '数据视图', rank: 1 },
  text: { name: '常用块', rank: 2 },
};
export type InsertCommand = Completion & {
  detail: string; section: { name: string; rank: number }; icon: string; keywords: string;
  block?: GraphKind | DataView; text?: string; cursor?: number;
};

export const insertCommands: InsertCommand[] = [
  { label: '画板', detail: '/hb', keywords: 'board whiteboard huaban 便签 画布', icon: presentation, section: groups.graph, block: 'board' },
  { label: '思维导图', detail: '/swdt', keywords: 'mindmap mind map siweidaotu 脑图', icon: network, section: groups.graph, block: 'mind' },
  { label: '流程图', detail: '/lct', keywords: 'flowchart liuchengtu 流程', icon: workflow, section: groups.graph, block: 'flow' },
  { label: '数据表', detail: '/sjb', keywords: 'table grid shujubiao 表格', icon: table, section: groups.data, block: 'grid' },
  { label: '画册', detail: '/hc', keywords: 'gallery album huace 图片', icon: images, section: groups.data, block: 'gallery' },
  { label: '看板', detail: '/kb', keywords: 'kanban kanbanboard 任务 状态', icon: columns, section: groups.data, block: 'kanban' },
  { label: '二级标题', detail: '/h2', keywords: 'heading biaoti 标题', icon: heading, section: groups.text, text: '## ' },
  { label: '待办', detail: '/todo', keywords: 'task daiban 复选框', icon: checklist, section: groups.text, text: '- [ ] ' },
  { label: '无序列表', detail: '/list', keywords: 'bullet liebiao 列表', icon: list, section: groups.text, text: '- ' },
  { label: '引用', detail: '/quote', keywords: 'yinyong', icon: quote, section: groups.text, text: '> ' },
  { label: '代码块', detail: '/code', keywords: 'daima 代码', icon: code, section: groups.text, text: '\x60\x60\x60\n\n\x60\x60\x60\n', cursor: 4 },
];
const forbidden = new Set(['CodeBlock', 'FencedCode', 'InlineCode', 'Link', 'Image', 'URL', 'WikiLink']);
const openBlock = Facet.define<(view: EditorView, from: number, to: number) => void>();

function canInsert(state: EditorState, at: number) {
  if (state.readOnly || (at < 8192 && at < frontmatterEnd(state.sliceDoc(0, 8192)))) return false;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (forbidden.has(node.name)) return false;
  }
  return true;
}

export function commandMatches(command: InsertCommand, query: string) {
  const term = query.trim().replace(/^[/／、]/u, '').toLowerCase();
  return [command.label, command.detail.slice(1), command.keywords].some(label => label.includes(term));
}

function writeCommand(view: EditorView, command: InsertCommand, from: number, to: number, picked?: Completion) {
  if (view.composing || !canInsert(view.state, from)) return false;
  const doc = view.state.doc;
  const line = doc.lineAt(from);
  const before = view.state.sliceDoc(line.from, from);
  const lineStart = before.trim() ? from : line.from;
  const previous = line.number > 1 && doc.line(line.number - 1).text.trim();
  const prefix = before.trim() ? '\n\n' : command.block && previous ? '\n' : '';
  const source = command.block ? blockSource(createBlock(command.block)) : command.text!;
  const insert = prefix + source + (command.block ? '\n\n' : '');
  const start = lineStart + prefix.length;
  view.dispatch({
    changes: { from: lineStart, to, insert },
    selection: { anchor: command.cursor !== undefined ? start + command.cursor : lineStart + insert.length },
    annotations: picked ? [pickedCompletion.of(picked), isolateHistory.of('full')] : isolateHistory.of('full'),
    userEvent: 'input.complete',
    scrollIntoView: true,
  });
  if (command.block && command.block !== 'board') view.state.facet(openBlock)[0]?.(view, start, start + source.length);
  return true;
}

export function insertAtCursor(view: EditorView, command: InsertCommand) {
  const at = view.state.selection.main.to;
  return writeCommand(view, command, at, at);
}

export function slashMenu(open: (view: EditorView, from: number, to: number) => void) {
  const options: InsertCommand[] = insertCommands.map(command => ({
    ...command,
    apply(view, completion, from, to) {
      writeCommand(view, command, from, to, completion);
    },
  }));
  const source: CompletionSource = context => {
    const { state, pos } = context;
    if (state.readOnly || context.view?.composing) return null;
    // Chinese input sources can commit an enumeration comma for the slash key.
    const word = context.matchBefore(/[/／、][\p{L}\p{N}_-]{0,26}/u);
    if (!word) return null;
    const line = state.doc.lineAt(pos);
    if (word.from > line.from && !/\s/.test(state.sliceDoc(word.from - 1, word.from))) return null;
    if (!canInsert(state, word.from)) return null;
    const visible = options.filter(option => commandMatches(option, word.text));
    return visible.length ? { from: word.from, options: visible, filter: false } : null;
  };
  return [
    openBlock.of(open),
    autocompletion({
      override: [source],
      activateOnTypingDelay: 10,
      interactionDelay: 0,
      icons: false,
      tooltipClass: () => 'slash-palette',
      addToOptions: [{
        position: 15,
        render(option) {
          const icon = document.createElement('span');
          icon.className = 'slash-icon';
          icon.setAttribute('aria-hidden', 'true');
          icon.innerHTML = (option as InsertCommand).icon;
          return icon;
        },
      }],
    }),
    Prec.high(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
  ];
}
