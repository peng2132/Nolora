import { t } from './i18n';
import { mac, modifier, windowsNative } from './desktop';

/** What the window can be asked to do from a shortcut or from the native menu (`menu-action`). */
export const shellCommands = [
  'new-note', 'daily-note', 'open-vault', 'save', 'export-pdf', 'export-html', 'find', 'search', 'search-body',
  'toggle-sidebar', 'toggle-source', 'read-mode', 'outline', 'focus-mode', 'back', 'forward', 'settings',
  'close-tab', 'reopen-tab', 'history', 'close-window',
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
  if (windowsNative && !event.shiftKey && key === 'q') return 'close-window';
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

export function commandKeys(command: ShellCommand) {
  const binding = bindings.find(item => item.command === command);
  if (!binding) return '';
  const key = binding.key.toUpperCase();
  return mac ? keys(...(binding.shift ? ['⇧', key] : [key])) : (binding.shift ? 'Ctrl+Shift+' : 'Ctrl+') + key;
}

/** Every shortcut, for the list in Settings. */
export const shortcutGroups = (): { name: string; items: [label: string, keys: string][] }[] => [
  { name: t('shortcuts.navigation'), items: [
    [t('search.notes'), keys('K')], [t('shortcuts.searchNoteText'), keys('⇧', 'F')], [t('note.new'), keys('N')],
    [t('nav.back'), mac ? '⌘ [' : 'Alt ←'], [t('nav.forward'), mac ? '⌘ ]' : 'Alt →'],
    [t('shortcuts.showOrHideSidebar'), keys('\\')], [t('shortcuts.openSettings'), keys(',')], [t('shortcuts.openTodayNote'), keys('⇧', 'D')],
    [t('tab.openInNew'), mac ? t('shortcuts.clickSidebarMiddleClick') : t('shortcuts.ctrlClickSidebarMiddleClick')], [t('tab.close'), keys('W')],
    [t('tab.reopen'), keys('⇧', 'T')], [t('shortcuts.switchTab18OrLastTab'), keys('1') + ' … ' + keys('9')],
    [t('shortcuts.selectMultipleNotesInList'), t('shortcuts.clickClick', { value: (mac ? '⌘' : 'Ctrl') })],
    ...(windowsNative ? [[t('native.quit'), keys('Q')] as [string, string]] : []),
  ] },
  { name: t('common.view'), items: [
    [t('native.toggleSource'), keys('E')], [t('editor.readMode'), keys('⇧', 'R')], [t('editor.outline'), keys('⇧', 'O')],
    [t('editor.focusMode'), mac ? '⌘ .' : 'Ctrl ⇧ .'],
  ] },
  { name: t('common.edit'), items: [
    [t('shortcuts.saveNote'), keys('S')], [t('common.undo'), keys('Z')], [t('common.redo'), mac ? '⌘ ⇧ Z' : 'Ctrl Y'],
    [t('editor.bold'), keys('B')], [t('editor.italic'), keys('I')], [t('editor.strike'), keys('⇧', 'X')],
    [t('shortcuts.pasteAsPlainText'), keys('⇧', 'V')], [t('shortcuts.increaseOrDecreaseIndent'), 'Tab / ⇧ Tab'], [t('editor.insertBlock'), '/'],
    [t('shortcuts.linkNote'), '[['], [t('shortcuts.insertTag'), '#'],
    [t('editor.findInNote'), keys('F')], [t('shortcuts.findNextPrevious'), keys('G') + ' / ' + keys('⇧', 'G')],
  ] },
];
