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
import calendar from 'lucide-static/icons/calendar-days.svg?raw';
import heading from 'lucide-static/icons/heading-2.svg?raw';
import checklist from 'lucide-static/icons/list-todo.svg?raw';
import list from 'lucide-static/icons/list.svg?raw';
import quote from 'lucide-static/icons/quote.svg?raw';
import code from 'lucide-static/icons/square-code.svg?raw';
import sigma from 'lucide-static/icons/sigma.svg?raw';
import paperclip from 'lucide-static/icons/paperclip.svg?raw';
import { frontmatterEnd, openMathEditorEffect } from './live-markdown';
import { blockSource, createBlock, type DataView, type GraphKind } from './note-blocks';

const groups = {
  graph: { name: '图形', rank: 0 },
  data: { name: '数据视图', rank: 1 },
  text: { name: '常用块', rank: 2 },
};
export type InsertCommand = Completion & {
  detail: string;
  subtitle?: string;
  section: { name: string; rank: number };
  icon: string;
  keywords: string;
  block?: GraphKind | DataView;
  action?: 'math' | 'attachment';
  text?: string;
  cursor?: number;
};

export const insertCommands: InsertCommand[] = [
  { label: '画板', detail: '/hb', subtitle: '自由绘制图形、便签与连线', keywords: 'board whiteboard huaban 便签 画布', icon: presentation, section: groups.graph, block: 'board' },
  { label: '思维导图', detail: '/swdt', subtitle: '梳理层级结构与灵感发散', keywords: 'mindmap mind map siweidaotu 脑图', icon: network, section: groups.graph, block: 'mind' },
  { label: '流程图', detail: '/lct', subtitle: '绘制步骤、分支与架构流程', keywords: 'flowchart liuchengtu 流程', icon: workflow, section: groups.graph, block: 'flow' },
  { label: '数据表', detail: '/sjb', subtitle: '结构化表格与多字段管理', keywords: 'table grid shujubiao 表格', icon: table, section: groups.data, block: 'grid' },
  { label: '画册', detail: '/hc', subtitle: '以卡片网格浏览图文内容', keywords: 'gallery album huace 图片', icon: images, section: groups.data, block: 'gallery' },
  { label: '看板', detail: '/kb', subtitle: '按状态分列管理任务进度', keywords: 'kanban kanbanboard 任务 状态', icon: columns, section: groups.data, block: 'kanban' },
  { label: '日历', detail: '/rl', subtitle: '按日期排期与追踪事项', keywords: 'calendar rili 日程 日期 排期', icon: calendar, section: groups.data, block: 'calendar' },
  { label: '代码块', detail: '/dmk', subtitle: '支持多种语言和主题切换', keywords: 'dmk code daima daimakuai 代码块 snippet', icon: code, section: groups.text, text: '\x60\x60\x60ts\n\n\x60\x60\x60\n', cursor: 6 },
  { label: 'TeX 公式', detail: '/gs', subtitle: '支持行内与块级 LaTeX 数学公式', keywords: 'gs tex math latex formula gongshi 公式 数学', icon: sigma, section: groups.text, text: '$$\n\n$$\n', cursor: 3, action: 'math' },
  { label: '二级标题', detail: '/h2', keywords: 'ejbt bt heading biaoti erjibiaoti 标题', icon: heading, section: groups.text, text: '## ' },
  { label: '待办', detail: '/todo', keywords: 'db task daiban 复选框 任务', icon: checklist, section: groups.text, text: '- [ ] ' },
  { label: '无序列表', detail: '/list', keywords: 'wxlb lb bullet liebiao wuxuliebiao 列表', icon: list, section: groups.text, text: '- ' },
  { label: '引用', detail: '/quote', keywords: 'yy yinyong blockquote', icon: quote, section: groups.text, text: '> ' },
  { label: '附件', detail: '/fj', subtitle: '选择任意文件，存入笔记库并插入链接', keywords: 'fj fujian file attachment wenjian 文件 上传', icon: paperclip, section: groups.text, text: '', action: 'attachment' },
];
const forbidden = new Set(['CodeBlock', 'FencedCode', 'InlineCode', 'Link', 'Image', 'URL', 'WikiLink']);
const openBlock = Facet.define<(view: EditorView, from: number, to: number) => void>();
/** Asks for a file and inserts it as an attachment where the caret is. */
export const attachFile = Facet.define<(view: EditorView) => void>();

function canInsert(state: EditorState, at: number) {
  if (state.readOnly || (at < 8192 && at < frontmatterEnd(state.sliceDoc(0, 8192)))) return false;
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
    if (forbidden.has(node.name)) return false;
  }
  return true;
}

const queryTerm = (query: string) => query.trim().replace(/^[/／、]/u, '').toLowerCase();
/** Text that ends in a Chinese, Japanese or Korean character or in full-width punctuation. */
const afterChinese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65“”‘’—…·]$/u;

/** How well a command answers what was typed: 0 exact, then prefix, then anywhere; -1 when it does not match at all. */
function commandScore(command: InsertCommand, term: string) {
  const names = [command.label.toLowerCase(), command.detail.slice(1).toLowerCase()];
  const words = command.keywords.toLowerCase().split(/\s+/);
  if (names.includes(term)) return 0;
  if (names.some(name => name.startsWith(term)) || words.includes(term)) return 1;
  if (words.some(word => word.startsWith(term))) return 2;
  if (names.some(name => name.includes(term))) return 3;
  if (words.some(word => word.includes(term))) return 4;
  return (command.subtitle ?? '').toLowerCase().includes(term) ? 5 : -1;
}

export function commandMatches(command: InsertCommand, query: string) {
  return commandScore(command, queryTerm(query)) >= 0;
}

/**
 * Commands for a query, best match first, so Enter after "/c" picks the code block and not a block that merely has
 * a "c" somewhere in its keywords. With nothing typed the list keeps its menu order.
 */
export function rankCommands<T extends InsertCommand>(commands: T[], query: string): T[] {
  const term = queryTerm(query);
  if (!term) return commands;
  return commands.map((command, index) => ({ command, index, score: commandScore(command, term) }))
    .filter(entry => entry.score >= 0)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(entry => entry.command);
}

/** Inserting a table, mind map or flowchart opens its editor; a board is drawn in place. */
export const opensWorkspace = (command: InsertCommand) => !!command.block && command.block !== 'board';

function writeCommand(view: EditorView, command: InsertCommand, from: number, to: number, picked?: Completion) {
  if (view.composing || !canInsert(view.state, from)) return false;
  if (command.action === 'attachment') {
    const attach = view.state.facet(attachFile)[0];
    if (!attach) return false;
    // Only the typed "/fj" goes; the file is inserted once it has been chosen and saved.
    if (to > from) view.dispatch({ changes: { from, to }, annotations: picked ? pickedCompletion.of(picked) : undefined, userEvent: 'delete' });
    attach(view);
    return true;
  }
  const doc = view.state.doc;
  const line = doc.lineAt(from);
  const before = view.state.sliceDoc(line.from, from);
  // A line holding only a list marker ("- /sjb") is replaced whole, so no empty bullet is left above the insert.
  const blank = !before.trim() || /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?$/.test(before);
  const lineStart = blank ? line.from : from;
  const previous = line.number > 1 && doc.line(line.number - 1).text.trim();
  const prefix = !blank ? '\n\n' : (command.block || command.action === 'math') && previous ? '\n' : '';
  const source = command.block ? blockSource(createBlock(command.block)) : command.text!;
  const insert = prefix + source + (command.block ? '\n\n' : '');
  const start = lineStart + prefix.length;
  const mathEnd = command.action === 'math' ? start + '$$\n\n$$'.length : 0;
  view.dispatch({
    changes: { from: lineStart, to, insert },
    selection: { anchor: command.cursor !== undefined ? start + command.cursor : lineStart + insert.length },
    effects: command.action === 'math' ? openMathEditorEffect.of({ from: start, to: mathEnd }) : undefined,
    annotations: picked ? [pickedCompletion.of(picked), isolateHistory.of('full')] : isolateHistory.of('full'),
    userEvent: 'input.complete',
    scrollIntoView: true,
  });
  if (opensWorkspace(command)) view.state.facet(openBlock)[0]?.(view, start, start + source.length);
  return true;
}

export function insertAtCursor(view: EditorView, command: InsertCommand) {
  const at = view.state.selection.main.to;
  return writeCommand(view, command, at, at);
}

/**
 * The `/` command menu. CodeMirror allows one autocompletion per editor, so other completions
 * (links, tags) join it as `extra` sources and share its look.
 */
export function slashMenu(open: (view: EditorView, from: number, to: number) => void, extra: CompletionSource[] = []) {
  const options: InsertCommand[] = insertCommands.map(command => ({
    ...command,
    apply(view, completion, from, to) {
      writeCommand(view, command, from, to, completion);
    },
  }));
  // CodeMirror orders by section before anything else, so a ranked list has to go without sections.
  const flat = options.map(option => ({ ...option, section: undefined })) as unknown as InsertCommand[];
  const source: CompletionSource = context => {
    const { state, pos } = context;
    if (state.readOnly || context.view?.composing) return null;
    // Chinese input sources can commit an enumeration comma for the slash key.
    const word = context.matchBefore(/[/／、][\p{L}\p{N}_-]{0,26}/u);
    if (!word) return null;
    const line = state.doc.lineAt(pos);
    const before = state.sliceDoc(line.from, word.from);
    const term = queryTerm(word.text);
    let pool = term ? flat : options;
    if (before && !/\s$/.test(before)) {
      // Chinese is written without spaces, so the slash also opens the menu right after a Chinese
      // character or punctuation mark. It stays shut where a slash is ordinary text: after Latin
      // letters and digits (and/or, 2024/11), inside a path or address (judged by the words since
      // the last space or Chinese punctuation mark), and for the enumeration comma, which belongs
      // to the sentence here.
      const phrase = before.slice(before.search(/[^\s\u3000-\u303f\uff00-\uffef“”‘’—…]*$/u));
      if (word.text[0] === '、' || !afterChinese.test(before) || /[/\\:~]/.test(phrase)) return null;
      // Mid-sentence the menu waits for a letter after the slash: open on the bare slash, Enter at
      // the end of "和/" would insert a block instead of starting a new line.
      if (!term) return null;
      // "标题/日期" is prose: Chinese typed after the slash must be the start of a command's name,
      // not merely one of its search words, or Enter at the end of the sentence would insert a block.
      if (/[^\x00-\x7f]/.test(term)) pool = pool.filter(command => command.label.toLowerCase().startsWith(term));
    }
    if (!canInsert(state, word.from)) return null;
    const visible = rankCommands(pool, word.text);
    return visible.length ? { from: word.from, options: visible, filter: false } : null;
  };
  return [
    openBlock.of(open),
    autocompletion({
      override: [source, ...extra],
      activateOnTypingDelay: 10,
      interactionDelay: 0,
      icons: false,
      tooltipClass: () => 'slash-palette',
      addToOptions: [
        {
          position: 15,
          render(option) {
            const svg = (option as Partial<InsertCommand>).icon;
            if (!svg) return null;
            const icon = document.createElement('span');
            icon.className = 'slash-icon';
            icon.setAttribute('aria-hidden', 'true');
            icon.innerHTML = svg;
            return icon;
          },
        },
        {
          position: 55,
          render(option) {
            const sub = (option as InsertCommand).subtitle;
            if (!sub) return null;
            const span = document.createElement('span');
            span.className = 'cm-completion-sub';
            span.textContent = sub;
            return span;
          },
        },
      ],
    }),
    Prec.high(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
  ];
}
