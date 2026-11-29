import {
  acceptCompletion, autocompletion, pickedCompletion, type Completion, type CompletionSource,
} from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { Compartment, EditorState, Facet, Prec } from '@codemirror/state';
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
import { getLocale, t, type Locale } from './i18n';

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

const commandCache = new Map<Locale, InsertCommand[]>();

export function insertCommands(): InsertCommand[] {
  const locale = getLocale();
  const cached = commandCache.get(locale);
  if (cached) return cached;
  const groups = {
    graph: { name: t('slash.graphics'), rank: 0 },
    data: { name: t('slash.dataViews'), rank: 1 },
    text: { name: t('slash.basicBlocks'), rank: 2 },
  };
  const commands: InsertCommand[] = [
    { label: t('block.board'), detail: '/hb', subtitle: t('slash.boardHint'), keywords: 'board whiteboard huaban 画板 便签 画布', icon: presentation, section: groups.graph, block: 'board' },
    { label: t('block.mindMap'), detail: '/swdt', subtitle: t('slash.mindMapHint'), keywords: 'mindmap mind map siweidaotu 思维导图 脑图', icon: network, section: groups.graph, block: 'mind' },
    { label: t('block.flowchart'), detail: '/lct', subtitle: t('slash.flowchartHint'), keywords: 'flowchart liuchengtu 流程图 流程', icon: workflow, section: groups.graph, block: 'flow' },
    { label: t('block.dataTable'), detail: '/sjb', subtitle: t('slash.dataTableHint'), keywords: 'table grid shujubiao 数据表 表格', icon: table, section: groups.data, block: 'grid' },
    { label: t('block.gallery'), detail: '/hc', subtitle: t('slash.galleryHint'), keywords: 'gallery album huace 画册 图片', icon: images, section: groups.data, block: 'gallery' },
    { label: t('block.kanban'), detail: '/kb', subtitle: t('slash.kanbanHint'), keywords: 'kanban kanbanboard 看板 任务 状态', icon: columns, section: groups.data, block: 'kanban' },
    { label: t('block.calendar'), detail: '/rl', subtitle: t('slash.calendarHint'), keywords: 'calendar rili 日历 日程 日期 排期', icon: calendar, section: groups.data, block: 'calendar' },
    { label: t('block.code'), detail: '/dmk', subtitle: t('slash.codeHint'), keywords: 'dmk code daima daimakuai 代码块 snippet', icon: code, section: groups.text, text: '\x60\x60\x60ts\n\n\x60\x60\x60\n', cursor: 6 },
    { label: t('block.tex'), detail: '/gs', subtitle: t('slash.texHint'), keywords: 'gs tex math latex formula gongshi 公式 数学', icon: sigma, section: groups.text, text: '$$\n\n$$\n', cursor: 3, action: 'math' },
    { label: t('block.headingTwo'), detail: '/h2', keywords: 'ejbt bt heading biaoti erjibiaoti 标题', icon: heading, section: groups.text, text: '## ' },
    { label: t('block.todo'), detail: '/todo', keywords: 'db task daiban 待办 复选框 任务', icon: checklist, section: groups.text, text: '- [ ] ' },
    { label: t('block.bulletList'), detail: '/list', keywords: 'wxlb lb bullet liebiao wuxuliebiao 列表', icon: list, section: groups.text, text: '- ' },
    { label: t('block.quote'), detail: '/quote', keywords: 'yy yinyong blockquote 引用', icon: quote, section: groups.text, text: '> ' },
    { label: t('block.attachment'), detail: '/fj', subtitle: t('slash.attachmentHint'), keywords: 'fj fujian file attachment wenjian 附件 文件 上传', icon: paperclip, section: groups.text, text: '', action: 'attachment' },
  ];
  commandCache.set(locale, commands);
  return commands;
}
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
  const source: CompletionSource = context => {
    const { state, pos } = context;
    if (state.readOnly || context.view?.composing) return null;
    // Chinese input sources can commit an enumeration comma for the slash key.
    const word = context.matchBefore(/[/／、][\p{L}\p{N}_-]{0,26}/u);
    if (!word) return null;
    const line = state.doc.lineAt(pos);
    const before = state.sliceDoc(line.from, word.from);
    const term = queryTerm(word.text);
    let pool = insertCommands();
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
    const visible = rankCommands(pool, word.text).map<Completion>(command => ({
      ...command,
      // CodeMirror orders by section first. Preserve ranking when the user types a query.
      section: term ? undefined : command.section,
      apply(view, completion, from, to) { writeCommand(view, command, from, to, completion); },
    }));
    return visible.length ? { from: word.from, options: visible, filter: false } : null;
  };
  const activation = new Compartment();
  const manualOnly = autocompletion({ activateOnTyping: false });
  return [
    openBlock.of(open),
    activation.of(manualOnly),
    EditorState.transactionExtender.of(tr => {
      if (!tr.isUserEvent('input.type')) return null;
      // All three menus need a trigger on this line. Ordinary prose needs no completion query.
      const pos = tr.newSelection.main.head;
      const from = Math.max(tr.newDoc.lineAt(pos).from, pos - 250);
      const hasTrigger = /(?:[/／]\S*|(?:^|\s)[、#]\S*|\[\[[^\[\]|]*)$/u.test(tr.newDoc.sliceString(from, pos));
      if (hasTrigger === (activation.get(tr.startState) !== manualOnly)) return null;
      return { effects: activation.reconfigure(hasTrigger ? [] : manualOnly) };
    }),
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
