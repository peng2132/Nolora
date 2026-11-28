import { mac, modifier } from './desktop';

/** What the window can be asked to do from a shortcut or from the native menu (`menu-action`). */
export const shellCommands = [
  'new-note', 'daily-note', 'open-vault', 'save', 'export-pdf', 'export-html', 'find', 'search', 'search-body',
  'toggle-sidebar', 'toggle-source', 'read-mode', 'outline', 'focus-mode', 'back', 'forward', 'settings',
  'close-tab', 'reopen-tab', 'history',
] as const;
type Digit = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
/** `tab-9` is the last tab, as in browsers. */
export type ShellCommand = (typeof shellCommands)[number] | `tab-${Digit}`;
export const isShellCommand = (value: unknown): value is ShellCommand => (shellCommands as readonly unknown[]).includes(value);

// `shift: undefined` accepts the key with or without Shift, as these always have.
const bindings: { command: ShellCommand; key: string; shift?: boolean }[] = [
  { command: 'search', key: 'k' }, { command: 'search-body', key: 'f', shift: true }, { command: 'find', key: 'f', shift: false },
  { command: 'new-note', key: 'n' }, { command: 'save', key: 's' }, { command: 'toggle-source', key: 'e' },
  { command: 'settings', key: ',' }, { command: 'toggle-sidebar', key: '\\', shift: false },
  { command: 'read-mode', key: 'r', shift: true }, { command: 'outline', key: 'o', shift: true },
  { command: 'daily-note', key: 'd', shift: true }, { command: 'close-tab', key: 'w', shift: false },
  { command: 'reopen-tab', key: 't', shift: true },
];

/** The command a key press asks for, if any. The caller has already ruled out text being composed. */
export function shortcutCommand(event: KeyboardEvent): ShellCommand | null {
  if (!mac && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    return event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : null;
  }
  // On a Mac the shortcuts use Command; Control+E/K/F/N stay the text-editing keys they are system-wide.
  const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!command || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (mac && !event.shiftKey) {
    if (key === '[') return 'back';
    if (key === ']') return 'forward';
    if (key === '.') return 'focus-mode';
  }
  if (!event.shiftKey && /^Digit[1-9]$/.test(event.code)) return `tab-${Number(event.code.slice(5)) as Digit}`;
  // Ctrl+. switches Chinese and English punctuation in Windows input methods, so focus mode adds Shift there.
  if (!mac && event.shiftKey && event.code === 'Period') return 'focus-mode';
  return bindings.find(binding => binding.key === key && (binding.shift === undefined || binding.shift === event.shiftKey))?.command ?? null;
}

const keys = (...parts: string[]) => [modifier, ...parts].join(' ');

/** Every shortcut, for the list in Settings. */
export const shortcutGroups: { name: string; items: [label: string, keys: string][] }[] = [
  { name: '导航', items: [
    ['搜索笔记', keys('K')], ['搜索正文', keys('⇧', 'F')], ['新建笔记', keys('N')],
    ['后退', mac ? '⌘ [' : 'Alt ←'], ['前进', mac ? '⌘ ]' : 'Alt →'],
    ['显示或隐藏侧栏', keys('\\')], ['打开设置', keys(',')], ['今天的日记', keys('⇧', 'D')],
    ['在新标签页打开', mac ? '⌘ 点击（侧栏）/ 中键点击' : 'Ctrl 点击（侧栏）/ 中键点击'], ['关闭标签页', keys('W')],
    ['重新打开关闭的标签页', keys('⇧', 'T')], ['切换到第 1–8 个 / 最后一个标签页', keys('1') + ' … ' + keys('9')],
    ['在列表中多选', (mac ? '⌘' : 'Ctrl') + ' 点击 / ⇧ 点击'],
  ] },
  { name: '视图', items: [
    ['切换 Markdown 源码', keys('E')], ['阅读模式', keys('⇧', 'R')], ['大纲', keys('⇧', 'O')],
    ['专注模式', mac ? '⌘ .' : 'Ctrl ⇧ .'],
  ] },
  { name: '编辑', items: [
    ['保存笔记', keys('S')], ['撤销', keys('Z')], ['重做', mac ? '⌘ ⇧ Z' : 'Ctrl Y'],
    ['粗体', keys('B')], ['斜体', keys('I')], ['删除线', keys('⇧', 'X')],
    ['粘贴为纯文本', keys('⇧', 'V')], ['增加或减少缩进', 'Tab / ⇧ Tab'], ['插入块', '/'],
    ['链接到笔记', '[['], ['插入标签', '#'],
    ['在笔记中查找', keys('F')], ['查找下一个 / 上一个', keys('G') + ' / ' + keys('⇧', 'G')],
  ] },
];
