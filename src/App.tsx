import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { openSearchPanel } from '@codemirror/search';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory, redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import * as Toolbar from '@radix-ui/react-toolbar';
import {
  ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Download, FileCode,
  Globe, Image, ImagePlus, Info, LoaderCircle, Maximize2, Minimize2,
  PanelRight, PanelTopClose, PanelTopOpen, Printer, Redo2, Settings2, Undo2,
  Bold, Italic, List, ListChecks, Quote, Code,
} from 'lucide-react';
import {
  CloseIcon, CopyIcon, EditIcon, FolderIcon, FolderOpenIcon, GraphIcon, HistoryIcon, LinkIcon,
  MoreIcon, NewNoteIcon, NoteIcon, OutlineIcon, ReadModeIcon, RestoreIcon, SearchIcon, SidebarIcon,
} from './icons';
import { attachmentUrl, clearAttachmentCache, refreshAttachments } from './attachment';
import { countWords } from './word-count';
import { watchEditor } from './editor-watch';
import { useNoteBuffer } from './buffer';
import { useAutoBackup } from './backups';
import { useBulkActions, type MoveBatch } from './bulk-actions';
import { applyCatalogPatch, moveCatalogNote, noteAt, placeNote, settleCatalog, shapeOf, useScopedNotes } from './catalog';
import { isFileLink } from './live-markdown';
import { readHeadings, tagCounts, type CompletionCatalog } from './link-complete';
import { desktop, mac, modifier, native, windowsNative } from './desktop';
import { useDesktopUpdate } from './desktop-update';
import { UpdateCard, UpdateDetails } from './update-prompt';
import { deferredView } from './deferred-view';
import { t } from './i18n';
import { applyMarkdown, Editor, emphasisAt, finishImageUpload, insertImageUploadPlaceholder, placeOf, restorePlace } from './editor';
import { exampleSession, exampleWorkspace } from './examples';
import { FolderPicker } from './folder-picker';
import { InsertMenu } from './insert-menu';
import { usePresence } from './motion';
import { useNavHistory, type Place } from './nav-history';
import { NoteList, Sidebar, type FolderAction, type RowClick } from './navigation';
import { createUntitled, ensureDailyNote, fillTemplate, readTemplate, templatesIn, untitledText } from './new-note';
import { editStoredNote, failureSummary } from './note-edits';
import { isPanel, NotePanel, type PanelKind } from './note-panels';
import { createBusySignal, markdownLink, NoteActions, useSpringOpen, type NoteActionOptions, type NoteTarget } from './note-actions';
import type { NoteExportFormat } from './note-export';
import { minWritingWidth, usePaneWidths } from './pane-resize';
import { useStored } from './persisted';
import type { RelationHistory } from './relations';
import { applyEdits, relinkEdits, type TextEdit } from './relink';
import { inboundEdits, relinkContext, type Moves } from './relink-notes';
import { useRelinkOffer } from './relink-offer';
import { TabStrip } from './tab-strip';
import { TagRow } from './tag-row';
import { StyleButton } from './style-controls';
import { BlockTypeMenu } from './block-type';
import { useTabs } from './use-tabs';
import { VersionHistory } from './version-history';
import { isShellCommand, shortcutCommand, type ShellCommand } from './shell-commands';
import { literalSearch, searchRange } from './search-match';
import { useSettings } from './use-settings';
import { IconButton, Menu, MenuContent, MenuItem, MenuSubmenu, Modal, TooltipProvider } from './ui';
import {
  baseFormat, emptyCatalog, emptyPreferences, fileName, folderName, joinPath, noteFromText, noteName, problem,
  type Catalog, type Draft, type ExportTarget, type Match, type Note, type NoteDocument, type Preferences, type Scope,
  type SearchScope, type Snapshot, type Vault, type Workspace,
} from './types';
import appIcon from '../src-tauri/icons/128x128@2x.png';
import './styles.css';
import './settings.css';
import './windows-workspace.css';

const Preview = deferredView(() => import('./preview').then(module => module.Preview));
// Let the window settle before preloading the reading view.
window.setTimeout(() => { void Preview.preload().catch(() => {}); }, 2000);
const RelationWorkspace = deferredView(() => import('./relations').then(module => module.RelationWorkspace));
const SearchDialog = deferredView(() => import('./search-dialog').then(module => module.SearchDialog));
const SettingsDialog = deferredView(() => import('./settings').then(module => module.SettingsDialog));

const formatGroups = [
  [['list', 'editor.list', List, ''], ['task', 'block.todo', ListChecks, ''], ['quote', 'block.quote', Quote, '']],
  [['code', 'editor.inlineCode', Code, ''], ['link', 'common.link', LinkIcon, '']],
] as const;
const all: Scope = { kind: 'all' };
type Form = { kind: 'note' | 'folder' | 'copy'; initial?: string; parent?: string }
  | { kind: 'rename'; initial: string; target: NoteTarget }
  | { kind: 'rename-folder'; initial: string; path: string };
type Removal = { kind: 'trash'; target: NoteTarget } | { kind: 'trash-folder'; path: string } | { kind: 'discard' } | { kind: 'overwrite' };
type View = 'write' | 'source' | 'read';
/** `travel` is set when going back or forward, which moves along the history instead of adding to it. */
type OpenOptions = { line?: number; query?: string; draftId?: string; travel?: { index: number; place?: Place }; afterOpen?: () => void };
const insideFolder = (path: string | undefined, folder: string) => path?.startsWith(folder + '/') ?? false;

type ToastAction = { label: string; run: () => void };

/** A callback whose identity never changes but which always runs the latest closure, so memoised children do not re-render. */
function useEvent<Args extends unknown[], Result>(handler: (...args: Args) => Result) {
  const latest = useRef(handler);
  latest.current = handler;
  return useCallback((...args: Args) => latest.current(...args), []);
}

const emphasisButtons = [
  ['bold', 'editor.bold', Bold, 'B'], ['italic', 'editor.italic', Italic, 'I'],
] as const;

function EmphasisButtons({ view, disabled }: { view: () => EditorView | null; disabled: boolean }) {
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  useEffect(() => {
    const editor = view();
    if (!editor) return;
    const read = () => {
      const { state } = editor;
      setBold(state.selection.ranges.every(range => emphasisAt(state, range, 'bold')));
      setItalic(state.selection.ranges.every(range => emphasisAt(state, range, 'italic')));
    };
    read();
    return watchEditor(editor, update => {
      if (update.selectionSet || update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) read();
    });
  }, [view]);
  return <div className="format-group">
    <Toolbar.Separator className="format-divider" />
    {emphasisButtons.map(([kind, label, Icon, shortcut]) => <Toolbar.Button key={kind} asChild disabled={disabled}>
      <IconButton label={t(label)} aria-pressed={kind === 'bold' ? bold : italic} shortcut={modifier + ' ' + shortcut}
        onMouseDown={event => event.preventDefault()} onClick={() => applyMarkdown(view(), kind)}><Icon size={16} /></IconButton>
    </Toolbar.Button>)}
  </div>;
}

function NoteWordCount({ view, text, mode }: { view: () => EditorView | null; text: string; mode: View }) {
  const [words, setWords] = useState(0);
  useEffect(() => {
    const editor = view();
    setWords(countWords(editor?.state.doc ?? text));
    if (!editor) return;
    let timer = 0;
    const stop = watchEditor(editor, update => {
      if (!update.docChanged) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!editor.composing) setWords(countWords(editor.state.doc));
      }, 480);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, [view, text, mode]);
  return <span>{t('editor.wordCount', { count: words })}</span>;
}

export default function App() {
  const buffer = useNoteBuffer();
  const [vault, setVault] = useState<Vault | null>(null);
  const [restoringLibrary, setRestoringLibrary] = useState(native);
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const fromHost = useRef(new WeakSet<Catalog>());
  const [preferences, setPreferences] = useState<Preferences>(emptyPreferences);
  const [scope, setScope] = useState<Scope>(all);
  const [graph, setGraph] = useState<{ center: string | null } | null>(null);
  const relationHistory = useRef<RelationHistory | null>(null);
  const [mode, setMode] = useState<View>('write');
  const settings = useSettings();
  const { showFormatBar, setShowFormatBar } = settings;
  const [preview, setPreview] = useState<Snapshot | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [focusEditor, setFocusEditor] = useState<boolean | 'resume'>(false);
  const [jump, setJump] = useState<{ line: number; query: string; path: string; column?: number } | null>(null);
  const [savedPanel, setSavedPanel] = useStored<PanelKind | ''>('nolora.side-panel', '', isPanel);
  const [readOutlineHost, setReadOutlineHost] = useState<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const findOnMenuClose = useRef(false);
  const nav = useNavHistory();
  const [focusMode, setFocusMode] = useState(false);
  const panel = focusMode ? '' : savedPanel;
  const [sidebar, setSidebar] = useState(false);
  const [hideSidebar, setHideSidebar] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [layout, setLayout] = useState<'full' | 'drawer' | 'single'>('full');
  const compact = layout !== 'full';
  const singlePane = layout === 'single';
  const [mobileNote, setMobileNote] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [name, setName] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const nameFieldBox = useRef<HTMLDivElement>(null);
  const [formError, setFormError] = useState('');
  const [formErrorCount, setFormErrorCount] = useState(0);
  const [remove, setRemove] = useState<Removal | null>(null);
  const [moving, setMoving] = useState<NoteTarget | null>(null);
  const [recover, setRecover] = useState<{ session: string; drafts: Draft[] } | null>(null);
  const [search, setSearch] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const [searchMode, setSearchMode] = useState<SearchScope>('all');
  const searchFocus = useRef<HTMLElement | null>(null);
  const [message, setMessage] = useState('');
  const [toastText, setToastText] = useState('');
  const [toastAction, setToastAction] = useState<ToastAction | null>(null);
  const [busy, setBusy] = useState(false);
  // The same, for note and folder menus: rows do not re-render when it changes.
  const [busySignal] = useState(createBusySignal);
  const notesRef = useRef(catalog.notes);
  notesRef.current = catalog.notes;
  const lastScan = useRef(0);
  // Only operations that save or replace the open note hold the editor; starring a note must not.
  const [locked, setLocked] = useState(false);
  const saveBarrier = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [blocked, setBlocked] = useState<{ text: string; next: () => Promise<void> } | null>(null);
  const currentSession = useRef<string | null>(null);
  const activeOperation = useRef(false);
  // What the user asked for while another operation was running; done as soon as it finishes.
  const queued = useRef<{ open?: { session: string; path: string; options?: OpenOptions }; close?: boolean }>({});
  const hasSwapped = useRef(false);
  const editingBlock = useRef<(() => boolean) | null>(null);
  const onBlockEditing = useCallback((finish: (() => boolean) | null) => {
    const returning = editingBlock.current && !finish;
    editingBlock.current = finish;
    if (finish) setMobileNote(true);
    if (returning) queueMicrotask(() => void events.current.check());
  }, []);
  const toastTimer = useRef(0);
  const toastDue = useRef(0);
  const toast = useRef<HTMLDivElement>(null);
  const refreshSequence = useRef(0);
  const catalogGeneration = useRef(0);
  const doc = buffer.loaded?.document;
  const formatEnabled = !!doc?.writable && !focusMode;
  const canFormat = mode !== 'read' && formatEnabled;
  const session = vault?.sessionId;
  const sample = session === exampleSession;
  const needsLibrary = native && !vault;
  const drawerOpen = !needsLibrary && compact && sidebar && !focusMode;
  const drawerPresence = usePresence(drawerOpen, 200);
  const toastPresence = usePresence(!!message, 150);
  const navigationVisible = !needsLibrary && !focusMode && (compact ? drawerPresence.mounted : !hideSidebar);
  const noteListVisible = !needsLibrary && !graph && !focusMode && (singlePane ? !(mobileNote && doc) : listOpen);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('mac-native-root', native && mac);
    document.documentElement.classList.toggle('windows-native-root', windowsNative);
  }, []);

  function focusSidebarToggle() {
    const toggle = document.querySelector<HTMLButtonElement>('.sidebar-reopen') ?? document.querySelector<HTMLButtonElement>('.list-sidebar-toggle');
    toggle?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!drawerOpen && !focusMode) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || editingBlock.current) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"], input, textarea')) return;
      event.preventDefault();
      if (drawerOpen) {
        setSidebar(false);
        requestAnimationFrame(focusSidebarToggle);
      } else setFocusMode(false);
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [drawerOpen, focusMode]);

  useEffect(() => {
    if (!formErrorCount || !nameFieldBox.current) return;
    const el = nameFieldBox.current;
    el.classList.remove('is-shaking');
    void el.offsetWidth;
    el.classList.add('is-shaking');
  }, [formErrorCount]);

  // Longer messages (errors, mostly) stay longer, and a message with an action waits to be used.
  function notify(text: string, action?: ToastAction, stay = false) {
    setToastText(text);
    setToastAction(action ?? null);
    setMessage(text);
    window.clearTimeout(toastTimer.current);
    toastDue.current = stay ? 0 : Math.min(12000, Math.max(action ? 8000 : 4300, 2200 + text.length * 170));
    if (!stay && !toast.current?.matches(':hover, :focus-within')) {
      toastTimer.current = window.setTimeout(() => setMessage(''), toastDue.current);
    }
  }

  function holdToast(held: boolean) {
    window.clearTimeout(toastTimer.current);
    if (!held && toastDue.current) toastTimer.current = window.setTimeout(() => setMessage(''), 2500);
  }

  async function handleExport(format: NoteExportFormat) {
    if (!doc || !session || exporting) return;
    setExporting(true);
    const cancel = new AbortController();
    const stop: ToastAction = { label: t('common.cancel'), run: () => cancel.abort() };
    try {
      const liveText = buffer.active.current?.view?.state.doc.toString() ?? doc.text;
      const host = document.documentElement;
      const path = doc.path;
      const { exportNote } = await import('./note-export');
      const result = await exportNote({
        format,
        title: note?.title || noteName(path),
        path,
        text: liveText,
        modified: note?.modified,
        tags: note?.tags,
        loadImage: target => attachmentUrl(session, path, target),
        // Bytes straight from the library or through the host: the page itself may not fetch them.
        loadImageBlob: async (target, signal) => {
          if (/^https?:\/\//i.test(target)) return desktop.fetchRemoteImage(target);
          if (/^(?:blob:|data:)/i.test(target)) return (await fetch(target, { signal })).blob();
          if (!native || sample) return (await fetch(await attachmentUrl(session, path, target), { signal })).blob();
          return desktop.asset(session, path, target);
        },
        onProgress: (text, cancellable = true) => { if (!cancel.signal.aborted) notify(text, cancellable ? stop : undefined, true); },
        signal: cancel.signal,
        host,
      });
      if (!result.savedPath) {
        setMessage('');
        return;
      }
      const target: ExportTarget | null = result.target;
      // A Markdown export is the text alone: its local images stay behind in the library.
      const notices = [t('export.savedTo', { path: result.savedPath })];
      if (result.skippedImages) notices.push(t(format === 'md' ? 'export.localImagesExcluded' : 'export.imagesUnavailable', { count: result.skippedImages }));
      if (result.rawFormulas > 0 && format !== 'html' && format !== 'md') {
        notices.push(t('export.rawFormulas', { count: result.rawFormulas }));
      }
      notify(notices.join(' '), native && target ? {
        label: mac ? t('common.revealInFinder') : t('common.openContainingFolder'),
        run: () => void desktop.revealExport(target).catch(error => notify(problem(error).message)),
      } : undefined);
    } catch (error) {
      if (cancel.signal.aborted) setMessage('');
      else notify(problem(error).message);
    } finally {
      setExporting(false);
    }
  }

  async function refresh(id: string) {
    const seq = ++refreshSequence.current;
    const shown = catalogRef.current;
    // An optimistic file operation can change the displayed list before its host generation arrives.
    const known = currentSession.current === id && fromHost.current.has(shown)
      && shown.generation === catalogGeneration.current ? shown.generation : undefined;
    let next = await desktop.catalog(id, known);
    if (!next) return;
    if (next.indexing && !next.notes.length) {
      const root = await desktop.directory(id, '');
      next = { ...next, notes: root.notes, folders: root.folders };
    }
    if (currentSession.current === id && seq === refreshSequence.current && (next.generation ?? 0) >= catalogGeneration.current) {
      catalogGeneration.current = next.generation ?? 0;
      setCatalog(previous => {
        const settled = settleCatalog(previous, next);
        if (!settled.indexing) fromHost.current.add(settled);
        return settled;
      });
    }
  }

  function activate(workspace: Workspace) {
    const { vault, document, notice } = workspace;
    if (!vault) {
      if (notice) notify(problem(notice).message);
      return;
    }
    clearAttachmentCache();
    const id = vault.sessionId;
    currentSession.current = id;
    catalogGeneration.current = 0;
    setVault(vault);
    setPreferences(vault.preferences);
    setCatalog(id === exampleSession ? emptyCatalog : { ...emptyCatalog, indexing: true });
    setScope(all);
    setListOpen(false);
    setGraph(null);
    setMobileNote(false);
    setFocusMode(false);
    nav.reset(document?.path);
    setForm(null);
    setRemove(null);
    setRecover(null);
    setBlocked(null);
    setFocusEditor(document?.writable && id !== exampleSession ? 'resume' : false);
    setMode('write');
    buffer.load(id, document);
    if (notice) notify(problem(notice).message);
    void refresh(id).catch(error => notify(problem(error).message));
  }

  /** Resolves true when `action` ran to the end. */
  async function run(action: () => Promise<void>, before: 'save' | 'allow-draft' | 'draft' | 'none' = 'none',
    onFailure = (error: unknown) => notify(problem(error).message)) {
    if (activeOperation.current) return false;
    let done = false;
    activeOperation.current = true;
    setBusy(true);
    busySignal.set(true);
    saveBarrier.current = before !== 'none';
    if (saveBarrier.current) setLocked(true);
    try {
      if (before === 'draft') await buffer.keepDraft();
      else if (before !== 'none') {
        try { await buffer.flush(); }
        catch (error) {
          if (before === 'allow-draft') {
            setBlocked({ text: problem(error).message, next: action });
            return false;
          }
          throw error;
        }
      }
      await action();
      done = true;
    } catch (error) { onFailure(error); }
    finally {
      activeOperation.current = false;
      saveBarrier.current = false;
      setBusy(false);
      busySignal.set(false);
      setLocked(false);
      const { open, close } = queued.current;
      queued.current = {};
      if (close) void events.current.close();
      else if (open && open.session === currentSession.current) void events.current.openNote(open.path, open.options);
    }
    return done;
  }

  async function openNote(path: string, options?: OpenOptions) {
    const id = currentSession.current;
    if (!id) return;
    // A second note clicked while the first is still loading wins; it is not thrown away.
    if (activeOperation.current) {
      queued.current.open = { session: id, path, options };
      return;
    }
    const action = async () => {
      if (buffer.active.current?.document.path !== path ||
        (options?.draftId && options.draftId !== buffer.active.current?.document.draftId)) {
        const next = await desktop.read(id, path, options?.draftId);
        if (currentSession.current !== id) return;
        const view = buffer.active.current?.view;
        const left = view ? placeOf(view) : undefined;
        if (options?.travel?.place) restorePlace(id, path, options.travel.place);
        setFocusEditor(false);
        buffer.load(id, next);
        if (options?.travel) nav.arrive(options.travel.index, path, left);
        else nav.visit(path, left);
        setPreferences(previous => ({ ...previous, recent: [path, ...previous.recent.filter(recent => recent !== path)].slice(0, 80) }));
      }
      if (options?.line) {
        setMode(previous => previous === 'read' ? 'write' : previous);
        setJump({ line: options.line, query: options.query ?? '', path });
      }
      setMobileNote(true);
      setSidebar(false);
      setGraph(null);
      options?.afterOpen?.();
    };
    if (buffer.active.current?.document.path === path && !options?.draftId) await action();
    else await run(action, 'allow-draft');
  }

  async function chooseVault(create = false) {
    if (!native) { notify(t('app.openLocalFolderInNoloraDesktopApp')); return; }
    if (restoringLibrary) return;
    await run(async () => {
      const workspace = await desktop.openVault();
      if (!workspace?.vault) return;
      activate(workspace);
      setSidebar(false);
      if (create && workspace.vault.writable) await addUntitled(workspace.vault.sessionId, '');
    }, 'allow-draft');
  }

  function openForm(next: Form) {
    setForm(next);
    setName(next.initial ?? '');
    setFormError('');
  }

  /** Creates 未命名.md in `folder` (or the folder on show) and opens it, ready for its title. */
  function newNote(folder?: string, template?: string) {
    if (!vault?.writable || !session) {
      if (sample || !vault) void chooseVault(true);
      else notify(t('library.readOnly'));
      return;
    }
    const id = session;
    const target = folder ?? (scope.kind === 'folder' && catalog.folders.includes(scope.value) ? scope.value : '');
    void run(() => addUntitled(id, target, folder !== undefined, template), 'save');
  }

  async function addUntitled(id: string, folder: string, showFolder = false, template?: string) {
    const source = template ? await readTemplate(id, template) : null;
    const { path, text, commit } = await createUntitled(id, folder, notesRef.current,
      stem => source === null ? untitledText : fillTemplate(source, stem));
    const document = await desktop.read(id, path);
    if (currentSession.current !== id) return;
    showCreated(id, path, text, commit.revision, document);
    if (showFolder) setScope({ kind: 'folder', value: folder });
    else setScope(previous => previous.kind === 'favorites' || previous.kind === 'tag' ? all : previous);
    const first = text.split('\n')[0];
    setJump(source === null || first === '# ' ? { path, line: 1, query: '', column: 2 } : { path, line: text.split('\n').length, query: '' });
  }

  /** Opens today's note, creating it (from the chosen template) the first time. */
  function openDaily() {
    if (!session) return;
    const id = session;
    if (!vault?.writable) { notify(sample ? t('app.exampleLibraryReadOnlyOpenYourOwn') : t('library.readOnly')); return; }
    void run(async () => {
      const template = settings.dailyTemplate;
      const daily = await ensureDailyNote(id, settings.dailyFolder, catalog.folders,
        () => template ? readTemplate(id, template).catch(() => null) : Promise.resolve(null));
      if (currentSession.current !== id) return;
      if (daily.created && daily.commit) {
        if (!catalog.folders.includes(folderName(daily.path))) {
          setCatalog(previous => ({ ...previous, folders: [...new Set([...previous.folders, ...folderName(daily.path).split('/')
            .map((_, index, parts) => parts.slice(0, index + 1).join('/'))])] }));
        }
        showCreated(id, daily.path, daily.text, daily.commit.revision, await desktop.read(id, daily.path));
        setJump({ path: daily.path, line: daily.text.split('\n').length, query: '' });
      } else {
        queued.current.open = { session: id, path: daily.path };
      }
    }, 'save');
  }

  function showCreated(id: string, path: string, text: string, revision: string, document: NoteDocument) {
    const view = buffer.active.current?.view;
    nav.visit(path, view ? placeOf(view) : undefined);
    setCatalog(previous => previous.notes.some(note => note.path === path && note.revision === revision)
      ? previous : { ...previous, notes: [
        noteFromText(path, text, Date.now(), revision),
        ...previous.notes.filter(note => note.path !== path),
      ] });
    setPreferences(previous => ({ ...previous, recent: [path, ...previous.recent.filter(recent => recent !== path)] }));
    setGraph(null);
    setSidebar(false);
    setMode('write');
    setFocusEditor(true);
    setMobileNote(true);
    buffer.load(id, document);
  }

  async function revisionFor(id: string, target: NoteTarget) {
    const current = buffer.active.current?.document;
    const revision = current?.path === target.path
      ? current.baseRevision : target.revision ?? await desktop.revision(id, target.path);
    if (!revision) throw new Error(t('error.noteMissingRefresh'));
    return revision;
  }

  async function submitName(event: FormEvent) {
    event.preventDefault();
    if (!form || !session || busy) return;
    const folderForm = form.kind === 'folder' || form.kind === 'rename-folder';
    const stem = folderForm ? name.trim() : name.trim().replace(/\.md$/i, '');
    if (!stem || stem === '.' || stem.startsWith('.') || /[<>:"/\\|?*\u0000-\u001f]/.test(stem) || stem.endsWith('.')) {
      setFormError(folderForm ? t('error.invalidFolderName') : t('error.invalidFileName'));
      setFormErrorCount(c => c + 1);
      return;
    }
    const before = notesRef.current;
    await run(async () => {
      try {
        const selectedFolder = scope.kind === 'folder' && catalog.folders.includes(scope.value) ? scope.value : '';
        const folder = form.kind === 'rename' ? folderName(form.target.path)
          : form.kind === 'rename-folder' ? folderName(form.path) : form.parent ?? selectedFolder;
        const extension = form.kind === 'rename' ? fileName(form.target.path).slice(-3) : '.md';
        const path = joinPath(folder, folderForm ? stem : stem + extension);
        if (form.kind === 'folder') {
          await desktop.createFolder(session, path);
          refreshSequence.current++;
          setCatalog(previous => previous.folders.includes(path) ? previous : { ...previous, folders: [...previous.folders, path] });
          setScope({ kind: 'folder', value: path });
        } else if (form.kind === 'rename-folder') {
          if (form.path !== path) {
            const from = form.path;
            const opened = buffer.active.current?.document.path;
            const moves = folderMoves(before, opened, from, path);
            const notice = await relocateFolder(session, from, path);
            const detail = await rewriteFolderLinks(session, before, moves, from, path);
            const warning = [notice, detail && t('note.movedWithLinkError', { path, detail })].filter(Boolean).join(' ');
            if (warning) notify(warning);
            void relink.offer(session, before, moves);
          }
        } else if (form.kind === 'rename') {
          const target = form.target;
          if (target.path !== path) {
            const renamed = await desktop.rename(session, target.path, path, await revisionFor(session, target));
            setCatalog(previous => moveCatalogNote(previous, target.path, path));
            setPreferences(previous => ({ ...previous,
              recent: previous.recent.map(item => item === target.path ? path : item),
              favorites: previous.favorites.map(item => item === target.path ? path : item),
            }));
            remapPaths(item => item === target.path ? path : item);
            if (buffer.active.current?.document.path === target.path) flushSync(() => buffer.rebase(session, renamed));
            const moves = new Map([[target.path, path]]);
            const context = relinkContext(before, moves);
            let relinkError = '';
            try {
              await rewriteNoteLinks(session, renamed, text => [
                ...relinkEdits(text, target.path, path),
                ...(text.includes('[[') ? inboundEdits(text, target.path, context, true) : []),
              ].sort((a, b) => a.from - b.from));
            } catch (error) { relinkError = t('note.movedWithLinkError', { path, detail: problem(error).message }); }
            const warning = [renamed.moveNotice && problem(renamed.moveNotice).message, relinkError].filter(Boolean).join(' ');
            if (warning) notify(warning);
            void relink.offer(session, before, moves);
          }
        } else {
          const text = form.kind === 'copy' ? buffer.capture()?.text ?? '' : '# ' + stem + '\n\n';
          const snapshot: Snapshot = { path, text, draftId: crypto.randomUUID(), editSeq: 1, baseRevision: null, format: baseFormat };
          // New names are only created by an exclusive Rust commit.
          const commit = await desktop.save(session, snapshot);
          await desktop.confirm(session, snapshot.draftId, commit.id);
          const document = await desktop.read(session, path);
          showCreated(session, path, text, commit.revision, document);
          if (form.kind === 'copy') setScope(all);
          else if (form.parent) setScope({ kind: 'folder', value: form.parent });
          setJump({ path, line: document.text.split('\n').length, query: '' });
        }
        setForm(null);
      } catch (error) {
        const issue = problem(error);
        setFormError(issue.code === 'conflict' || issue.code === 'exists' ? t('error.fileNameConflict') : issue.message);
        setFormErrorCount(c => c + 1);
      }
    }, form.kind === 'note' || (form.kind === 'rename' && form.target.path === buffer.active.current?.document.path)
      || (form.kind === 'rename-folder' && insideFolder(buffer.active.current?.document.path, form.path))
      ? 'save' : 'none');
  }

  async function relocateFolder(id: string, from: string, to: string | null, moveOrder?: string[]) {
    const { notice, generation } = await desktop.changeFolder(id, from, to, moveOrder);
    const mapPath = (path: string) => path === from || insideFolder(path, from)
      ? to === null ? null : to + path.slice(from.length) : path;
    const mapPaths = (paths: string[]) => paths.map(mapPath).filter(path => path !== null);
    refreshSequence.current++;
    if (generation !== null) catalogGeneration.current = Math.max(catalogGeneration.current, generation);
    remapPaths(mapPath);
    setCatalog(previous => {
      const folders = mapPaths(previous.folders);
      if (moveOrder) folders.sort();
      return { ...previous, folders, notes: previous.notes.flatMap(note => {
        const path = mapPath(note.path);
        return path === null ? [] : [path === note.path ? note : { ...note, path }];
      }) };
    });
    setPreferences(previous => ({ ...previous, recent: mapPaths(previous.recent),
      favorites: mapPaths(previous.favorites),
      folderOrder: to !== null && moveOrder
        ? [...mapPaths(previous.folderOrder ?? []).filter(path => folderName(path) !== folderName(to)), ...moveOrder]
        : previous.folderOrder && mapPaths(previous.folderOrder),
      lastPath: previous.lastPath ? mapPath(previous.lastPath) : null,
      draftId: insideFolder(previous.lastPath ?? undefined, from) ? null : previous.draftId,
    }));
    setScope(previous => {
      if (previous.kind !== 'folder') return previous;
      const path = mapPath(previous.value) ?? folderName(from);
      return path ? { kind: 'folder', value: path } : all;
    });
    const current = buffer.active.current?.document;
    if (current && insideFolder(current.path, from)) {
      const path = mapPath(current.path);
      setFocusEditor(false);
      if (path) {
        flushSync(() => buffer.rebase(id, { ...current, path, draftId: crypto.randomUUID(), editSeq: 0 }));
      }
      else buffer.load(id, null);
      if (!path) setMobileNote(false);
    }
    const warning = notice ? t('folder.preferencesSaveFailed', { detail: problem(notice).message }) : '';
    if (to === null) notify(warning || t('note.trashed'));
    return warning;
  }

  function folderMoves(before: Note[], open: string | undefined, from: string, to: string): Moves {
    const moves: Moves = new Map(before.filter(note => insideFolder(note.path, from))
      .map(note => [note.path, to + note.path.slice(from.length)]));
    if (open && insideFolder(open, from)) moves.set(open, to + open.slice(from.length));
    return moves;
  }

  async function applyEditorRelink(view: EditorView, edits: TextEdit[]) {
    if (!edits.length) return;
    view.dispatch({ changes: edits, userEvent: 'input', annotations: isolateHistory.of('full') });
    if (mode === 'read') setPreview(buffer.capture());
    await buffer.flush();
  }

  async function rewriteNoteLinks(id: string, document: NoteDocument, editsFor: (text: string) => TextEdit[]) {
    const current = buffer.active.current;
    if (current?.session === id && current.document.path === document.path && current.view) {
      await applyEditorRelink(current.view, editsFor(current.view.state.doc.toString()));
      return;
    }
    const edits = editsFor(document.text);
    if (!edits.length) return;
    const snapshot: Snapshot = { path: document.path, text: applyEdits(document.text, edits), draftId: document.draftId,
      editSeq: document.editSeq + 1, baseRevision: document.baseRevision, format: document.format };
    const commit = await desktop.save(id, snapshot);
    await desktop.confirm(id, snapshot.draftId, commit.id);
  }

  async function rewriteFolderLinks(id: string, before: Note[], moves: Moves, from: string, to: string) {
    const context = relinkContext(before, moves);
    const failed: { path: string; error: unknown }[] = [], drafts: string[] = [];
    for (const [source, destination] of moves) {
      const editsFor = (text: string) => [
        ...relinkEdits(text, source, destination, { from, to }),
        ...(text.includes('[[') ? inboundEdits(text, source, context, true) : []),
      ].sort((a, b) => a.from - b.from);
      try {
        const current = buffer.active.current;
        if (current?.session === id && current.document.path === destination && current.view) {
          await applyEditorRelink(current.view, editsFor(current.view.state.doc.toString()));
        } else {
          const result = await editStoredNote(id, destination, text => {
            const edits = editsFor(text);
            return edits.length ? applyEdits(text, edits) : null;
          });
          if (result === 'draft') drafts.push(destination);
        }
      } catch (error) { failed.push({ path: destination, error }); }
    }
    return failureSummary(failed, drafts);
  }

  async function moveFolder(from: string, to: string, order: string[]) {
    if (!session || sample || !vault?.writable) return false;
    const before = notesRef.current;
    const open = buffer.active.current?.document.path;
    const moves = folderMoves(before, open, from, to);
    return run(async () => {
      const notice = await relocateFolder(session, from, to, order);
      const detail = await rewriteFolderLinks(session, before, moves, from, to);
      const path = folderName(to) || vault.name;
      const summary = detail ? t('note.movedWithLinkError', { path, detail }) : t('note.movedTo', { path });
      notify([summary, notice].filter(Boolean).join(' '));
      if (moves.size) void relink.offer(session, before, moves);
      void refresh(session).catch(() => {});
    }, insideFolder(open, from) ? 'save' : 'none');
  }

  /**
   * Moves a note into `folder`. Alone it reports in a toast and offers to update links to it;
   * as part of several (`batch`), it only adds itself to the batch's moves.
   */
  async function moveNote(target: NoteTarget, folder: string, batch?: MoveBatch) {
    if (!session) return false;
    const from = target.path, to = joinPath(folder, fileName(from));
    if (to === from) { setMoving(null); return false; }
    const open = buffer.active.current?.document.path === from;
    const before = notesRef.current;
    let succeeded = false;
    await run(async () => {
      let revision: string;
      if (open) {
        revision = await revisionFor(session, target);
      } else {
        const original = await desktop.read(session, from, undefined, true);
        if (original.recovered || original.problem?.code === 'conflict') throw new Error(t('app.noteHasPendingDraftOpenNoteResolve'));
        revision = original.baseRevision ?? await revisionFor(session, target);
      }
      // Move the file first so a conflict (such as an existing note with the same name) never leaves
      // the source note with links rewritten for the destination.
      const moved = await desktop.move(session, from, to, revision);
      setCatalog(previous => moveCatalogNote(previous, from, to));
      setPreferences(previous => ({ ...previous,
        recent: previous.recent.map(item => item === from ? to : item),
        favorites: previous.favorites.map(item => item === from ? to : item),
        lastPath: previous.lastPath === from ? to : previous.lastPath,
      }));
      remapPaths(path => path === from ? to : path);
      succeeded = true;
      // Render the new path into the editor before its links are rewritten: images resolve against
      // the path the editor holds, and one resolved against the old folder would stay broken.
      if (open && buffer.active.current?.document.path === from) flushSync(() => buffer.rebase(session, moved));
      setMoving(null);
      let relinkError = '';
      try {
        await rewriteNoteLinks(session, moved, text => relinkEdits(text, from, to));
      } catch (error) {
        relinkError = problem(error).message;
      }
      const place = folder || vault?.name || t('library.name');
      const notice = moved.moveNotice && problem(moved.moveNotice).message;
      const warning = relinkError && t('note.movedWithLinkError', { path: place, detail: relinkError });
      if (batch) {
        batch.moves.set(from, to);
        if (notice) batch.warnings.push(notice);
        if (warning) batch.warnings.push(warning);
      } else {
        notify([warning || t('note.movedTo', { path: place }), notice].filter(Boolean).join(' '));
        void relink.offer(session, before, new Map([[from, to]]));
      }
    }, open ? 'save' : 'none');
    return succeeded;
  }

  function remapPaths(map: (path: string) => string | null) {
    nav.remap(map);
    tabs.remap(map);
  }

  function revealFolder(path: string) {
    if (session) void desktop.revealFolder(session, path).catch(error => notify(problem(error).message));
  }

  function folderAction(action: FolderAction, path: string) {
    switch (action) {
      case 'open': selectScope({ kind: 'folder', value: path }); break;
      case 'note': newNote(path); break;
      case 'folder': openForm({ kind: 'folder', parent: path }); break;
      case 'rename': openForm({ kind: 'rename-folder', initial: fileName(path), path }); break;
      case 'reveal': revealFolder(path); break;
      case 'trash': setRemove({ kind: 'trash-folder', path }); break;
    }
  }

  async function favorite(path: string) {
    if (!session) return false;
    if (sample) {
      setPreferences(previous => ({ ...previous, favorites: previous.favorites.includes(path)
        ? previous.favorites.filter(item => item !== path) : [path, ...previous.favorites] }));
      return true;
    }
    return run(async () => {
      const result = await desktop.favorite(session, path);
      setPreferences(previous => ({ ...previous, favorites: result.favorites }));
    });
  }

  /** Moves one note to the trash; the open note is saved first. */
  async function trashNote(target: NoteTarget, quiet = false) {
    if (!session) return false;
    const open = target.path === buffer.active.current?.document.path;
    return run(async () => {
      await desktop.trash(session, target.path, await revisionFor(session, target));
      setCatalog(previous => ({ ...previous, notes: previous.notes.filter(note => note.path !== target.path) }));
      setPreferences(previous => ({ ...previous, recent: previous.recent.filter(item => item !== target.path),
        favorites: previous.favorites.filter(item => item !== target.path) }));
      if (open) {
        buffer.load(session, null);
        setMobileNote(false);
      }
      if (!quiet) notify(t('note.trashed'));
    }, open ? 'save' : 'none');
  }

  async function removeNote() {
    if (!remove || !session) return;
    const activePath = buffer.active.current?.document.path;
    const removesActive = remove.kind === 'trash' ? remove.target.path === activePath
      : remove.kind === 'trash-folder' && insideFolder(activePath, remove.path);
    if (remove.kind === 'trash') {
      if (await trashNote(remove.target)) setRemove(null);
      return;
    }
    await run(async () => {
      if (remove.kind === 'trash-folder') {
        await relocateFolder(session, remove.path, null);
      } else if (remove.kind === 'overwrite') {
        await buffer.overwrite();
        notify(t('app.yourChangesWereKeptDiskVersionWas'));
      } else {
        const snapshot = buffer.capture();
        if (!snapshot) return;
        await buffer.keepDraft();
        await desktop.discard(session, snapshot.draftId, snapshot.editSeq);
        try { buffer.load(session, await desktop.read(session, snapshot.path, snapshot.draftId)); }
        catch (error) {
          if (problem(error).code !== 'missing') throw error;
          buffer.load(session, null);
        }
      }
      setRemove(null);
    }, removesActive ? 'save' : 'none');
  }

  const noteActionHandlers = useRef({
    favorite, openForm, notify, moveNote, openInTab: (path: string) => tabs.openInNew(path),
  });
  noteActionHandlers.current = { favorite, openForm, notify: (text: string) => notify(text), moveNote,
    openInTab: (path: string) => tabs.openInNew(path) };

  // Rows hold the catalog's shape, whose revisions can be a save behind: act on the current note.
  const noteActions: NoteActionOptions = useMemo(() => ({
    files: native && !sample,
    writable: !!vault?.writable,
    busy: busySignal,
    move(picked, folder) {
      void noteActionHandlers.current.moveNote(noteAt(notesRef.current, picked.path) ?? picked, folder);
    },
    select(action, picked) {
      if (!session) return;
      const target = noteAt(notesRef.current, picked.path) ?? picked;
      switch (action) {
        case 'tab':
          noteActionHandlers.current.openInTab(target.path);
          break;
        case 'favorite':
          void noteActionHandlers.current.favorite(target.path);
          break;
        case 'link':
          void desktop.copyText(markdownLink(target, buffer.active.current?.document.path))
            .then(() => noteActionHandlers.current.notify(t('note.markdownLinkCopied')))
            .catch(error => noteActionHandlers.current.notify(problem(error).message));
          break;
        case 'rename':
          noteActionHandlers.current.openForm({ kind: 'rename', initial: noteName(target.path), target });
          break;
        case 'move':
          setMoving(target);
          break;
        case 'reveal':
          void desktop.reveal(session, target.path).catch(error => noteActionHandlers.current.notify(problem(error).message));
          break;
        case 'trash':
          setRemove({ kind: 'trash', target });
          break;
      }
    },
  }), [sample, vault?.writable, busySignal, session, buffer.active]);

  // Where 「编辑」 in reading mode returns to: live writing or the Markdown source.
  const editMode = useRef<Exclude<View, 'read'>>('write');
  if (mode !== 'read') editMode.current = mode;

  function changeMode(to: View) {
    try {
      if (buffer.active.current?.view?.composing) return;
      if (to === 'read') setPreview(buffer.capture());
      setMode(to);
    } catch (error) { notify(problem(error).message); }
  }

  function resumeWriting() {
    setFocusEditor(buffer.active.current?.document.writable ? 'resume' : true);
    // A new editor takes focus on mount. The same note keeps its current editor and selection.
    if (mode !== 'read') getEditorView()?.focus();
  }

  function toggleFocusMode() {
    if (!focusMode) {
      setMobileNote(true);
      if (mode !== 'read') resumeWriting();
    }
    setFocusMode(!focusMode);
  }

  function setPanel(kind: PanelKind | '') {
    setFocusMode(false);
    setSavedPanel(kind);
  }

  function openSearch(kind: SearchScope = 'all', trigger?: HTMLElement) {
    if (!session) return;
    const active = document.activeElement;
    if (!search && !active?.closest('.search-dialog')) {
      searchFocus.current = trigger ?? (active instanceof HTMLElement ? active : null);
    }
    setSidebar(false);
    setSearchMode(kind);
    setSearchMounted(true);
    setSearch(true);
  }

  function selectScope(next: Scope) {
    hasSwapped.current = true;
    setScope(previous => (previous.kind === next.kind &&
      ('value' in previous ? previous.value : undefined) === ('value' in next ? next.value : undefined))
      ? previous : next);
    setGraph(null);
    setFocusMode(false);
    setSidebar(false);
    setListOpen(true);
    setMobileNote(false);
  }

  function openGraph(center: string | null = null) {
    if (!session) return;
    setGraph({ center });
    setSidebar(false);
    setFocusMode(false);
  }

  function toggleSidebar() {
    hasSwapped.current = true;
    if (focusMode) {
      setFocusMode(false);
      setHideSidebar(false);
      setSidebar(compact);
      return;
    }
    if (compact) setSidebar(value => !value);
    else setHideSidebar(value => !value);
  }

  function closeWorkspace() {
    // Closing while something else is finishing is remembered, not dropped.
    if (activeOperation.current) { queued.current = { close: true }; return; }
    if (editingBlock.current && !editingBlock.current()) return;
    return run(() => desktop.finishClose(), 'allow-draft');
  }

  function checkDisk() {
    if (editingBlock.current || activeOperation.current) return;
    return buffer.inspectDisk(() => !editingBlock.current && !activeOperation.current).catch(error => notify(problem(error).message));
  }

  function saveNote() {
    return buffer.flush().catch(error => notify(problem(error).message));
  }

  function findInNote() {
    if (mode === 'read') changeMode('write');
    window.setTimeout(() => {
      const view = buffer.active.current?.view;
      if (!view) return;
      openSearchPanel(view);
      window.requestAnimationFrame(() => {
        view.dom.querySelector<HTMLInputElement>('.cm-search [main-field]')?.focus();
      });
    }, 20);
  }

  function travel(direction: -1 | 1) {
    const notes = notesRef.current;
    // Until the library is read, a note missing from the catalog may just not be listed yet.
    const target = nav.peek(direction, path => catalog.indexing || !!noteAt(notes, path));
    if (target) void openNote(target.path, { travel: { index: target.index, place: target.place } });
  }

  /** A shortcut or an item of the native menu. */
  function command(action: ShellCommand) {
    const open = !!buffer.active.current?.document;
    switch (action) {
      case 'new-note': newNote(); break;
      case 'daily-note': openDaily(); break;
      case 'open-vault': void chooseVault(); break;
      case 'save': void saveNote(); break;
      case 'export-pdf': void handleExport('pdf'); break;
      case 'export-html': void handleExport('html'); break;
      case 'find': if (open) findInNote(); break;
      case 'search': openSearch(); break;
      case 'search-body': openSearch('body'); break;
      case 'toggle-sidebar': toggleSidebar(); break;
      case 'toggle-source': changeMode(mode === 'write' ? 'source' : 'write'); break;
      case 'read-mode': if (open) changeMode(mode === 'read' ? editMode.current : 'read'); break;
      case 'outline': if (open) setPanel(panel === 'outline' ? '' : 'outline'); break;
      case 'focus-mode': if (open) toggleFocusMode(); break;
      case 'back': travel(-1); break;
      case 'forward': travel(1); break;
      case 'settings': setSidebar(false); setSettingsMounted(true); setSettingsOpen(true); break;
      case 'history': if (open && !sample) setHistoryOpen(true); break;
      case 'close-tab': if (!tabs.close() && open) closeNote(); break;
      case 'reopen-tab': tabs.reopen(path => !!noteAt(notesRef.current, path)); break;
      case 'close-window': void desktop.requestWindowClose().catch(error => notify(problem(error).message)); break;
      default: if (action.startsWith('tab-')) {
        const index = Number(action.slice(4)) - 1;
        tabs.select(index === 8 ? tabs.tabs.length - 1 : index);
      }
    }
  }

  /** Closes the open note (its last tab was closed), saving or keeping its draft first. */
  function closeNote(afterClose?: () => void) {
    const id = session;
    if (!id) return;
    void run(async () => {
      if (id !== currentSession.current) return;
      buffer.load(id, null);
      setMobileNote(false);
      afterClose?.();
    }, 'allow-draft');
  }

  const events = useRef({ notify, activate, refresh, command, openNote,
    close: closeWorkspace,
    check: checkDisk,
  });
  events.current = { notify, activate, refresh, command, openNote,
    close: closeWorkspace,
    check: checkDisk,
  };

  useEffect(() => {
    let active = true;
    void desktop.restore().then(workspace => {
      if (active && !currentSession.current) events.current.activate(workspace);
    }).catch(error => {
      if (!active || currentSession.current) return;
      events.current.notify(problem(error).message);
    }).finally(() => {
      if (active) setRestoringLibrary(false);
    });
    function receiveCatalogUpdate(id: string, generation: number, apply: (previous: Catalog) => Catalog) {
      if (!active || currentSession.current !== id || generation <= catalogGeneration.current) return false;
      if (generation !== catalogGeneration.current + 1) {
        void events.current.refresh(id).catch(() => {});
      } else {
        catalogGeneration.current = generation;
        startTransition(() => setCatalog(previous => {
          if ((previous.generation ?? 0) >= generation) return previous;
          const next = apply(previous);
          if (fromHost.current.has(previous) && generation === (previous.generation ?? 0) + 1) fromHost.current.add(next);
          return next;
        }));
      }
      return true;
    }
    const unlisten = [
      desktop.onLibrary(id => {
        if (!active || currentSession.current !== id) return;
        void events.current.refresh(id).catch(() => {});
        void events.current.check();
      }),
      desktop.onNote(({ sessionId, generation, index, note }) => {
        if (!receiveCatalogUpdate(sessionId, generation, previous => placeNote(previous, note, index, generation))) return;
        const opened = buffer.active.current?.document;
        if (opened?.path === note.path && opened.baseRevision !== note.revision) void events.current.check();
      }),
      desktop.onCatalogPatch(patch => {
        if (!receiveCatalogUpdate(patch.sessionId, patch.generation, previous => applyCatalogPatch(previous, patch))) return;
        const opened = buffer.active.current?.document;
        if (opened && (patch.removed.includes(opened.path)
          || patch.updated.some(({ note }) => note.path === opened.path && opened.baseRevision !== note.revision))) void events.current.check();
      }),
      desktop.onAssets((id, paths) => {
        if (active && currentSession.current === id) refreshAttachments(id, paths);
      }),
      desktop.onClose(() => {
        if (!active) return;
        // Answer first: the host offers a forced quit when the window stays silent.
        void desktop.ackClose().catch(() => {});
        void events.current.close();
      }),
      desktop.onMenu(action => {
        if (active && isShellCommand(action) && !editingBlock.current) events.current.command(action);
      }),
    ];
    function onFocus() {
      const id = currentSession.current;
      if (!id || id === exampleSession) return;
      // The host's watcher reports changes as they happen; the rescan on focus only catches what it missed.
      if (Date.now() - lastScan.current > 30_000) {
        lastScan.current = Date.now();
        refreshAttachments(id, []);
        void desktop.refresh(id).catch(() => {});
      }
      void events.current.check();
    }
    function onKeyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      const action = shortcutCommand(event);
      if (!action) return;
      if (action === 'close-window') {
        event.preventDefault();
        if (!event.repeat) events.current.command(action);
        return;
      }
      if (editingBlock.current) return;
      const dialog = event.target instanceof Element ? event.target.closest('.modal') : null;
      if (dialog?.classList.contains('search-dialog') && action === 'search') {
        event.preventDefault();
        if (!event.repeat) {
          // Radix keeps the focused input mounted while the dialog animates out.
          if (dialog.getAttribute('data-state') === 'closed') events.current.command(action);
          else setSearch(false);
        }
        return;
      }
      // Inside a dialog only saving and settings still make sense.
      if (dialog && action !== 'save' && action !== 'settings') return;
      // Alt+arrows (back and forward outside macOS) keep their meaning in text fields.
      if ((action === 'back' || action === 'forward') && event.altKey && event.target instanceof Element
        && event.target.closest('input, textarea, select')) return;
      if (action === 'find' && !buffer.active.current?.document) return;
      event.preventDefault();
      events.current.command(action);
    }
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKeyboard);
    return () => {
      active = false;
      unlisten.forEach(pending => { void pending.then(stop => stop()); });
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKeyboard);
      window.clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!doc) { setPreview(null); setFocusMode(false); return; }
    if (mode === 'read') {
      try { setPreview(buffer.capture()); } catch { setPreview(doc); }
    }
    // A rename or move keeps the editor (same version) but starts a new draft under a new path;
    // the reading view only shows a snapshot that belongs to the current draft.
  }, [buffer.loaded?.version, mode, doc?.draftId, doc?.path]);

  useEffect(() => {
    if (!jump || mode === 'read' || doc?.path !== jump.path) return;
    const view = buffer.active.current?.view;
    if (!view) return;
    let line = Math.max(1, Math.min(jump.line, view.state.doc.lines));
    let match: ReturnType<typeof searchRange> = null;
    if (jump.query) {
      const pattern = literalSearch(jump.query);
      const find = (number: number) => searchRange(view.state.doc.line(number).text, pattern);
      match = find(line);
      if (!match) {
        for (let offset = 1; offset < view.state.doc.lines; offset++) {
          if (line - offset > 0 && (match = find(line - offset))) { line -= offset; break; }
          if (line + offset <= view.state.doc.lines && (match = find(line + offset))) { line += offset; break; }
        }
      }
    }
    const row = view.state.doc.line(line);
    const start = jump.column !== undefined ? Math.min(row.from + jump.column, row.to) : row.from + (match?.from ?? 0);
    const end = jump.column === undefined && match ? row.from + match.to : start;
    view.dispatch({
      selection: EditorSelection.single(start, end),
      effects: EditorView.scrollIntoView(start, { y: 'center' }),
    });
    view.focus();
    setJump(null);
  }, [jump, mode, buffer.loaded?.version, doc?.path]);

  const shape = shapeOf(catalog.notes);
  const tabs = useTabs(vault, doc?.path, shape, catalog.indexing, {
    open: (path, afterOpen) => void openNote(path, { afterOpen }), close: closeNote,
  });
  const relink = useRelinkOffer({
    session, isCurrent: id => id === currentSession.current,
    open: () => { const current = buffer.active.current; return current ? { path: current.document.path, view: current.view } : null; },
    flush: () => buffer.flush(), notify, run: action => run(action),
  });
  const bulk = useBulkActions({
    vaultName: vault?.name ?? t('library.name'), folders: catalog.folders, notify,
    target: path => noteAt(notesRef.current, path) ?? null,
    move: (target, folder, moves) => moveNote(target, folder, moves), trash: target => trashNote(target, true), favorite,
    favorites: () => preferences.favorites, catalog: () => notesRef.current,
    offerRelink: (before, moves) => { if (session) void relink.offer(session, before, moves); },
  });
  useAutoBackup(vault, () => buffer.flush(), notify);
  const templates = useMemo(() => templatesIn(shape, settings.templateFolder), [shape, settings.templateFolder]);
  const shown = useScopedNotes(catalog.notes, scope, preferences.favorites, preferences.recent);
  const note = doc ? noteAt(catalog.notes, doc.path) : undefined;
  const folder = doc ? folderName(doc.path) : '';
  const parents = folderName(folder);
  const currentTarget: NoteTarget | null = doc ? note ?? { path: doc.path, title: noteName(doc.path), revision: doc.baseRevision } : null;
  const liked = !!doc && preferences.favorites.includes(doc.path);

  function selectSearch(match: Match, query: string) {
    // The same note keeps its editor and caret. A different editor takes focus once its read succeeds.
    searchFocus.current = doc?.path === match.path && mode !== 'read' ? getEditorView()?.contentDOM ?? null : null;
    void openNote(match.path, { line: match.line ?? undefined, query, afterOpen: () => {
      if (scope.kind !== 'all' && scope.kind !== 'recent' && !shown.some(item => item.path === match.path)) {
        setScope(current => current === scope ? all : current);
      }
      if (match.line) setFocusEditor(true);
      else resumeWriting();
    } });
  }

  async function follow(target: string, wiki: boolean) {
    if (!doc || !session) return;
    if (/^(https?:\/\/|mailto:)/i.test(target)) await desktop.openExternal(target);
    // A link to a PDF, a spreadsheet, any file that is not a note: the system's application opens it.
    else if (!wiki && isFileLink(target)) await desktop.openAsset(session, doc.path, target.replace(/^<|>$/g, ''));
    else {
      const path = await desktop.resolveLink(session, doc.path, target, wiki);
      if (currentSession.current === session) await openNote(path);
    }
  }

  function updateHistory(view: EditorView | null) {
    setCanUndo(!!view && undoDepth(view.state) > 0);
    setCanRedo(!!view && redoDepth(view.state) > 0);
  }

  function attachEditor(view: EditorView | null) {
    buffer.attach(view);
    updateHistory(view);
  }

  function changeHistory(command: typeof undo) {
    const view = buffer.active.current?.view;
    if (!view || view.composing || view.state.readOnly) return;
    command(view);
    view.focus();
  }

  function changeText(view: EditorView) {
    if (!mobileNote && view.hasFocus) setMobileNote(true);
    updateHistory(view);
    buffer.changed(view);
  }


  function showDrafts() {
    if (!session || sample) return;
    void desktop.drafts(session).then(drafts => {
      if (currentSession.current === session) setRecover({ session, drafts });
    }).catch(error => {
      if (currentSession.current === session) notify(problem(error).message);
    });
  }

  const onNote = useEvent((path: string, click?: RowClick) => {
    if (click?.modifier || click?.middle) tabs.openInNew(path);
    else if (click?.edit || singlePane || drawerOpen) void openNote(path, { afterOpen: resumeWriting });
    else void openNote(path);
  });
  function returnToList() {
    setMobileNote(false);
    setFocusMode(false);
    requestAnimationFrame(() => {
      const list = document.querySelector('.note-list');
      const target = list?.querySelector<HTMLElement>('.note-row.active') ?? list?.querySelector<HTMLElement>('.note-row') ?? list?.querySelector<HTMLElement>('.new-note');
      target?.focus({ preventScroll: true });
    });
  }
  const onShowAll = useEvent(() => {
    setScope(all);
    returnToList();
  });
  const onTemplate = useEvent((path: string) => newNote(undefined, path));
  const onBulk = useEvent((action: Parameters<typeof bulk.start>[0], paths: string[]) => bulk.start(action, paths));
  const completions = useEvent((): CompletionCatalog | null => !session ? null : {
    notes: notesRef.current, recent: preferences.recent, path: buffer.active.current?.document.path ?? '',
    headings: path => readHeadings(session, path),
  });
  const onScope = useEvent(selectScope);
  const onGraph = useEvent(() => {
    if (graph && graph.center === null) setGraph(null);
    else openGraph();
  });
  const onSearch = useEvent((trigger: HTMLElement) => openSearch('all', trigger));
  const onSearchDismiss = useEvent((action: ShellCommand | null) => {
    if (search) return;
    setSearchMounted(false);
    const target = searchFocus.current;
    searchFocus.current = null;
    if (action) { command(action); return; }
    if (!target || document.querySelector('.modal[data-state="open"]')) return;
    target.focus({ preventScroll: true });
    if (document.activeElement === document.body) focusSidebarToggle();
  });
  const onOpenVault = useEvent(() => { void chooseVault(); });
  const onOpenRestored = useEvent((path: string) => {
    void run(async () => {
      const workspace = await desktop.openRestored(path);
      if (!workspace.vault) return;
      setSettingsOpen(false);
      activate(workspace);
    }, 'allow-draft');
  });
  const onNewFolder = useEvent(() => openForm({ kind: 'folder', parent: '' }));
  const onRevealVault = useEvent(() => revealFolder(''));
  const onFolderAction = useEvent(folderAction);
  const onFolderMove = useEvent(moveFolder);
  const onFolderOrder = useEvent(async (order: string[]) => {
    if (!session || sample || !vault?.writable) return false;
    return run(async () => {
      const folderOrder = await desktop.setFolderOrder(session, order);
      if (session === currentSession.current) setPreferences(previous => ({ ...previous, folderOrder }));
    });
  });
  const onSettings = useEvent(() => { setSidebar(false); setSettingsMounted(true); setSettingsOpen(true); });
  const onDrafts = useEvent(showDrafts);
  const onExample = useEvent(() => {
    void run(async () => { await desktop.closeVault(); activate(exampleWorkspace()); }, 'allow-draft');
  });
  const onToggleSidebar = useEvent(toggleSidebar);
  const sidebarSpring = useSpringOpen(onToggleSidebar);
  const onCloseList = useEvent(() => setListOpen(false));
  const onNewNote = useEvent(() => newNote());
  const flushNote = useEvent(() => buffer.flush());
  const installAfterSaving = useEvent((install: () => Promise<void>) => {
    if (editingBlock.current && !editingBlock.current()) return Promise.resolve(false);
    return run(install, 'save', error => { throw error; });
  });
  const updater = useDesktopUpdate(installAfterSaving);
  const [updateDetailsOpener, setUpdateDetailsOpener] = useState<HTMLButtonElement>();
  const updateCard = useMemo(() => updater?.noticeVersion
    ? <UpdateCard updater={updater} showDetails={setUpdateDetailsOpener} /> : null, [updater]);
  const dockUpdate = !!updateCard && !focusMode && (compact || !navigationVisible);
  useEffect(() => {
    if (!updater?.availableVersion) setUpdateDetailsOpener(undefined);
  }, [updater?.availableVersion]);
  const getEditorView = useEvent(() => buffer.active.current?.view ?? null);
  const canInsertUpload = useEvent((view: EditorView, id: string, path: string) => {
    const current = buffer.active.current;
    return !saveBarrier.current && current?.view === view && current.session === id && current.document.path === path;
  });
  const onOpenTag = useEvent((tag: string) => selectScope({ kind: 'tag', value: tag }));
  const onAttachEditor = useEvent(attachEditor);
  const onChangeText = useEvent(changeText);
  const onNotify = useEvent((text: string) => notify(text));
  const onSaveNote = useEvent(saveNote);
  const onEditorLink = useEvent((target: string, wiki: boolean) => void follow(target, wiki).catch(error => notify(problem(error).message)));

  const formTitle = form?.kind === 'folder' ? t('note.newFolder') : form?.kind === 'rename-folder' ? t('folder.rename')
    : form?.kind === 'rename' ? t('note.renameFile') : form?.kind === 'copy' ? t('note.duplicate') : t('note.new');
  const folderForm = form?.kind === 'folder' || form?.kind === 'rename-folder';
  const renameForm = form?.kind === 'rename' || form?.kind === 'rename-folder';
  const hasProblem = buffer.issue && buffer.issue.code !== 'format';
  const isRecovered = !!doc?.recovered && buffer.status !== 'clean';
  const status = sample || !doc ? '' : buffer.status === 'saving' ? 'editor.saving' : buffer.status === 'dirty' ? 'editor.unsaved'
    : buffer.status === 'error' ? 'editor.needsAttention' : doc?.writable ? 'editor.saved' : 'common.readOnly';

  const sidePanel = !!panel;
  const panes = usePaneWidths({ sidebar: !compact && !focusMode && navigationVisible, list: !compact && noteListVisible, note: sidePanel });
  // Keep the user's pane widths for a larger window. Only an explicitly opened list needs room.
  const compactWidth = panes.sidebarWidth + (listOpen ? panes.listWidth : 0) + minWritingWidth;
  useLayoutEffect(() => {
    const single = matchMedia('(max-width: 800px)');
    const drawer = matchMedia(`(max-width: ${compactWidth - 1}px)`);
    function resize() {
      setLayout(single.matches ? 'single' : drawer.matches ? 'drawer' : 'full');
      if (!single.matches && !drawer.matches) setSidebar(false);
    }
    resize();
    single.addEventListener('change', resize);
    drawer.addEventListener('change', resize);
    return () => {
      single.removeEventListener('change', resize);
      drawer.removeEventListener('change', resize);
    };
  }, [compactWidth]);
  const openAt = (path: string, line?: number) => void openNote(path, line ? { line, query: '' } : undefined);
  const knownTags = useMemo(() => tagCounts(shape), [shape]);
  const hasDoc = !!doc;
  const emptyLibrary = !!vault && !catalog.indexing && !catalog.skipped && !catalog.notes.length;
  const createInSidebar = !!vault?.writable && (compact || !!graph || !emptyLibrary);
  const docWritable = !!doc?.writable;
  const tagRow = useMemo(() => hasDoc
    ? <TagRow view={getEditorView} tags={note?.tags ?? []} known={knownTags} writable={docWritable && !locked && !sample} onOpenTag={onOpenTag} />
    : null, [hasDoc, docWritable, note?.tags, knownTags, locked, sample, getEditorView, onOpenTag]);
  // A single unpinned note already has a title in the breadcrumb.
  const noteTabs = !focusMode && (tabs.tabs.length > 1 || tabs.tabs.some(tab => tab.pinned)) &&
    <TabStrip tabs={tabs.tabs} activePath={doc?.path} title={path => noteAt(catalog.notes, path)?.title || noteName(path)}
      onSelect={tabs.select} onClose={index => { tabs.close(index); }} onPin={tabs.pin} onMove={tabs.move} />;

  return <TooltipProvider delayDuration={450} skipDelayDuration={200} disableHoverableContent>
    <div className={'app-shell' + (native && mac ? ' mac-native' : '') + (focusMode ? ' focus-mode' : '') +
      (hideSidebar && !compact ? ' sidebar-hidden' : '') + (noteListVisible && !singlePane ? ' with-list' : '') +
      (mobileNote && doc ? ' mobile-note' : '') + (graph ? ' graph-mode' : '') +
      (needsLibrary ? ' library-setup' : '') + (dockUpdate ? ' with-update-dock' : '')} data-compact-navigation={compact || undefined} style={panes.style}>
      {panes.separator}
      {drawerPresence.mounted && !focusMode && <button type="button" className="sidebar-shade" data-state={drawerPresence.state}
        tabIndex={-1} aria-label={t('app.closeNavigation')} onClick={() => setSidebar(false)} />}
      {!needsLibrary && <Sidebar vault={vault} notes={shape} folders={catalog.folders} folderOrder={preferences.folderOrder} onFolderOrder={onFolderOrder} onFolderMove={onFolderMove}
        indexing={catalog.indexing} favorites={preferences.favorites} scope={scope} onScope={onScope}
        activePath={graph ? undefined : doc?.path} onNote={onNote} actions={noteActions}
        graphOpen={!!graph} onGraph={onGraph}
        onSearch={onSearch} onOpenVault={onOpenVault} onFolder={onNewFolder}
        onRevealVault={onRevealVault} onFolderAction={onFolderAction}
        onSettings={onSettings} updateCard={dockUpdate ? null : updateCard} onDrafts={onDrafts} onExample={onExample} open={compact && drawerPresence.mounted && !focusMode}
        drawerState={compact ? drawerPresence.state : undefined}
        showCreate={createInSidebar} templates={templates} onTemplate={onTemplate}
        navigationVisible={navigationVisible} listOpen={noteListVisible} onToggle={onToggleSidebar} onNewNote={onNewNote} />}
      <NoteList notes={shown} scope={scope} activePath={doc?.path} favorites={preferences.favorites} actions={noteActions}
        onShowAll={catalog.notes.length && scope.kind !== 'all' ? onShowAll : undefined}
        indexing={catalog.indexing} skipped={catalog.skipped} visible={noteListVisible} inert={drawerOpen}
        swapMotion={!compact && hasSwapped.current} onNew={onNewNote} onSelect={onNote}
        showCreate={compact || hideSidebar || !createInSidebar} templates={templates} onTemplate={onTemplate} onBulk={onBulk}
        onClose={!singlePane ? onCloseList : undefined}
        showSidebarToggle={compact || hideSidebar}
        onToggleSidebar={onToggleSidebar} />
      <main className="work-area" aria-label={t(needsLibrary ? 'library.open' : 'common.note')} hidden={!!graph} inert={drawerOpen}>
        {windowsNative && noteTabs}
        {needsLibrary ? <header className="workspace-toolbar library-setup-toolbar" data-tauri-drag-region="deep">
          <IconButton label={t('settings.title')} onClick={onSettings}><Settings2 size={16} /></IconButton>
        </header> : <header className="workspace-toolbar" data-tauri-drag-region="deep">
          <div className="breadcrumbs">
            <IconButton className="back-to-list" label={t('app.backNoteList')} onClick={returnToList}><ArrowLeft size={18} /></IconButton>
            {(compact || hideSidebar) && !noteListVisible && !focusMode && (
              <IconButton className="sidebar-reopen" label={t('nav.showSidebar')} shortcut={modifier + ' \\'} onClick={onToggleSidebar} {...sidebarSpring}>
                <SidebarIcon />
              </IconButton>
            )}
            <div className="history-buttons">
              <IconButton label={t('nav.back')} shortcut={mac ? '⌘ [' : 'Alt ←'} disabled={!nav.canBack} onClick={() => travel(-1)}><ChevronLeft size={17} /></IconButton>
              <IconButton label={t('nav.forward')} shortcut={mac ? '⌘ ]' : 'Alt →'} disabled={!nav.canForward} onClick={() => travel(1)}><ChevronRight size={17} /></IconButton>
            </div>
            {doc && currentTarget && <>
              {parents && <Menu.Root>
                <Menu.Trigger asChild>
                  <IconButton className="crumb-parents" label={t('nav.showInList') + ' · ' + parents}>
                    <FolderIcon /><ChevronDown />
                  </IconButton>
                </Menu.Trigger>
                <MenuContent align="start">
                  {parents.split('/').map((part, index, parts) => {
                    const path = parts.slice(0, index + 1).join('/');
                    return <MenuItem key={path} title={path} icon={<FolderIcon />}
                      onSelect={() => selectScope({ kind: 'folder', value: path })}>{part}</MenuItem>;
                  })}
                </MenuContent>
              </Menu.Root>}
              {folder && <span className="crumb-folder">
                <button type="button" title={folder} onClick={() => selectScope({ kind: 'folder', value: folder })}>{fileName(folder)}</button>
                <ChevronRight size={13} />
              </span>}
              {noteActions.files && vault?.writable
                ? <button type="button" className="current-crumb" title={t('note.renameNamed', { path: doc.path })} disabled={busy}
                  onClick={() => noteActions.select('rename', currentTarget)}>{note?.title || noteName(doc.path)}</button>
                : <span className="current-crumb" title={doc.path}>{note?.title || noteName(doc.path)}</span>}
              {/* Beside the title, where the eye already is, rather than in the corner below. */}
              {status && <span className={'save-status crumb-status ' + buffer.status} data-writable={doc.writable || undefined} aria-live="polite" title={t(status)}>
                {buffer.status === 'saving' ? <LoaderCircle size={12} className="spin" /> : buffer.status === 'error' ? <CircleAlert size={12} />
                  : buffer.status === 'dirty' || !doc?.writable ? <span className="status-dot" /> : <CircleCheck size={12} className="save-check" />}<span>{t(status)}</span>
              </span>}
            </>}
          </div>
          {doc && currentTarget && <div className="workspace-actions">
            {/* One button flips between reading and editing, and says which one it leads to. */}
            <IconButton className="mode-toggle" label={mode === 'read' ? t('editor.backToEditing') : t('editor.readMode')} shortcut={modifier + ' ⇧ R'}
              aria-pressed={mode === 'read'} onMouseDown={event => event.preventDefault()}
              onClick={() => changeMode(mode === 'read' ? editMode.current : 'read')}>
              {mode === 'read' ? <EditIcon key="edit" className="icon-swap" /> : <ReadModeIcon key="read" className="icon-swap" />}
            </IconButton>
            <StyleButton settings={settings} />
            {canFormat && <IconButton label={showFormatBar ? t('app.hideFormattingToolbar') : t('app.showFormattingToolbar')} aria-expanded={showFormatBar}
              aria-controls="markdown-format-toolbar" onMouseDown={event => event.preventDefault()}
              onClick={() => setShowFormatBar(value => !value)}>
              {showFormatBar ? <PanelTopClose key="close" className="icon-swap" /> : <PanelTopOpen key="open" className="icon-swap" />}
            </IconButton>}
            <IconButton label={focusMode ? t('app.exitFocusMode') : t('editor.focusMode')} className="focus-button"
              shortcut={focusMode ? 'Esc' : mac ? '⌘ .' : 'Ctrl ⇧ .'} aria-pressed={focusMode}
              onMouseDown={event => event.preventDefault()} onClick={toggleFocusMode}>
              {focusMode ? <Minimize2 key="min" className="icon-swap" /> : <Maximize2 key="max" className="icon-swap" />}
            </IconButton>
            <Menu.Root>
              <Menu.Trigger asChild><IconButton label={t('app.moreNoteActions')}><MoreIcon /></IconButton></Menu.Trigger>
              <MenuContent onCloseAutoFocus={event => {
                if (!findOnMenuClose.current) return;
                findOnMenuClose.current = false;
                event.preventDefault();
                findInNote();
              }}>
                <MenuItem icon={<SearchIcon size={16} />} shortcut={modifier + ' F'}
                  onSelect={() => { findOnMenuClose.current = true; }}>{t('editor.findInNote')}</MenuItem>
                <NoteActions note={currentTarget} favorite={liked} options={noteActions} actions={['favorite', 'link']} />
                <Menu.Separator className="menu-separator" />
                <MenuSubmenu label={t('app.viewAndSidebars')} icon={<PanelRight size={16} />}>
                  <MenuItem icon={<OutlineIcon size={16} />} shortcut={modifier + ' ⇧ O'} selected={panel === 'outline'}
                    onSelect={() => setPanel('outline')}>{t('editor.outline')}</MenuItem>
                  <MenuItem icon={<LinkIcon size={16} />} selected={panel === 'backlinks'} onSelect={() => setPanel('backlinks')}>{t('editor.backlinks')}</MenuItem>
                  <MenuItem icon={<Code size={16} />} shortcut={modifier + ' E'} selected={mode === 'source'}
                    onSelect={() => changeMode(mode === 'source' ? 'write' : 'source')}>{t('editor.markdownSource')}</MenuItem>
                  <MenuItem icon={<GraphIcon />} onSelect={() => openGraph(doc.path)}>{t('app.viewLocalGraph')}</MenuItem>
                </MenuSubmenu>
                {!sample && <MenuItem icon={<HistoryIcon size={16} />} onSelect={() => setHistoryOpen(true)}>{t('native.history')}</MenuItem>}
                <MenuSubmenu label={t('export.note')} icon={<Download size={16} />} disabled={exporting}>
                  <MenuItem icon={<NoteIcon size={16} />} onSelect={() => void handleExport('docx')}>{t('app.wordDocumentDocx')}</MenuItem>
                  <MenuItem icon={<Printer size={16} />} onSelect={() => void handleExport('pdf')}>{t('app.pdfDocumentPdf')}</MenuItem>
                  <MenuItem icon={<Globe size={16} />} onSelect={() => void handleExport('html')}>{t('app.htmlPageHtml')}</MenuItem>
                  <MenuItem icon={<FileCode size={16} />} onSelect={() => void handleExport('md')}>Markdown (.md)</MenuItem>
                  <MenuItem icon={<Image size={16} />} onSelect={() => void handleExport('png')}>{t('app.imagePng')}</MenuItem>
                </MenuSubmenu>
                {!sample && <MenuSubmenu label={t('app.fileActions')} icon={<FolderIcon size={16} />}>
                  <MenuItem icon={<CopyIcon size={16} />} disabled={!vault?.writable || busy}
                    onSelect={() => openForm({ kind: 'copy', initial: noteName(doc.path) + ' 副本' })}>{t('note.duplicateAction')}</MenuItem>
                  <NoteActions note={currentTarget} favorite={liked} options={noteActions} actions={['rename', 'move', 'reveal']} />
                </MenuSubmenu>}
                {noteActions.files && <>
                  <Menu.Separator className="menu-separator" />
                  <NoteActions note={currentTarget} favorite={liked} options={noteActions} actions={['trash']} />
                </>}
              </MenuContent>
            </Menu.Root>
          </div>}
        </header>}
        {!windowsNative && noteTabs}
        {(buffer.issue || isRecovered) && doc && <div className={'document-notice' + (hasProblem ? ' warning' : '')}>
          {hasProblem ? <CircleAlert size={16} /> : <RestoreIcon size={16} />}
          <span>{buffer.issue ? problem(buffer.issue).message : t('editor.recovered')}</span>
          {vault?.writable && <div>
            {doc.writable && !hasProblem && <button onClick={() => void buffer.flush().catch(error => notify(problem(error).message))}>{t('common.save')}</button>}
            {hasProblem && buffer.issue?.code !== 'conflict' && <button onClick={() => void buffer.flush().catch(error => notify(problem(error).message))}>{t('common.retry')}</button>}
            {buffer.issue && <button onClick={() => openForm({ kind: 'copy', initial: noteName(doc.path) + ' 副本' })}>{t('note.saveAs')}</button>}
            {buffer.issue?.code === 'conflict' && doc.writable && <button onClick={() => setRemove({ kind: 'overwrite' })}>{t('note.keepMyVersion')}</button>}
            {(buffer.issue?.code === 'conflict' || isRecovered) && <button onClick={() => setRemove({ kind: 'discard' })}>{t('note.loadDiskVersion')}</button>}
          </div>}
        </div>}
        {sample && doc && <div className="document-notice">
          <ReadModeIcon size={16} />
          <span>{t('library.exampleReadOnly')}</span>
          <div><button onClick={() => void chooseVault()}>{t('library.openFolder')}</button></div>
        </div>}
        {doc ? <>
          {canFormat && <div className="format-bar-wrap" data-open={showFormatBar} inert={!showFormatBar}>
            <div className="format-bar-inner">
              <Toolbar.Root id="markdown-format-toolbar" className="format-bar" aria-label={t('app.markdownFormatting')}>
                <div className="format-group">
                  {mode === 'write' && <InsertMenu view={() => buffer.active.current?.view ?? null} notify={notify} disabled={busy} />}
                  {mode === 'write' && <Toolbar.Button asChild disabled={busy || !doc?.writable}>
                    <IconButton label={t('editor.insertImage')} onMouseDown={event => event.preventDefault()} onClick={() => {
                      const editorView = buffer.active.current?.view;
                      if (!editorView || !session || !doc) return;
                      void desktop.pickImage(session, doc.path, notify, pickedName => {
                        const cleanAlt = pickedName.replace(/\.[^.]+$/, '') || '图片';
                        const token = canInsertUpload(editorView, session, doc.path)
                          ? insertImageUploadPlaceholder(editorView, cleanAlt) : null;
                        return target => finishImageUpload(editorView, buffer.active.current?.view === editorView,
                          token, target, cleanAlt, notify, canInsertUpload(editorView, session, doc.path));
                      }).catch(error => notify(problem(error).message));
                    }}><ImagePlus size={16} /></IconButton>
                  </Toolbar.Button>}
                  <Toolbar.Button asChild disabled={busy || !canUndo}>
                    <IconButton label={t('common.undo')} shortcut={modifier + ' Z'} onMouseDown={event => event.preventDefault()}
                      onClick={() => changeHistory(undo)}><Undo2 size={16} /></IconButton>
                  </Toolbar.Button>
                  <Toolbar.Button asChild disabled={busy || !canRedo}>
                    <IconButton label={t('common.redo')} shortcut={modifier + ' ⇧ Z'} onMouseDown={event => event.preventDefault()}
                      onClick={() => changeHistory(redo)}><Redo2 size={16} /></IconButton>
                  </Toolbar.Button>
                </div>
                <div className="format-group">
                  <Toolbar.Separator className="format-divider" />
                  <BlockTypeMenu key={buffer.loaded!.version} view={() => buffer.active.current?.view ?? null} disabled={busy || !doc?.writable} />
                </div>
                <EmphasisButtons key={buffer.loaded!.version} view={getEditorView} disabled={busy || !doc?.writable} />
                {formatGroups.map(group => <div className="format-group" key={group[0][0]}>
                  <Toolbar.Separator className="format-divider" />
                  {group.map(([kind, label, Icon, key]) => <Toolbar.Button key={kind} asChild disabled={busy}>
                    <IconButton label={t(label)} shortcut={key ? modifier + ' ' + key : undefined} onMouseDown={event => event.preventDefault()}
                      onClick={() => applyMarkdown(buffer.active.current?.view ?? null, kind)}><Icon size={16} /></IconButton>
                  </Toolbar.Button>)}
                </div>)}
              </Toolbar.Root>
            </div>
          </div>}
          <div className={'document-view' + (sidePanel ? ' with-note-panel' : '')} key={buffer.loaded!.version}>
            {sidePanel && panes.noteSeparator}
            {session && <Editor text={doc.text} readOnly={!doc.writable || locked} visible={mode !== 'read'} focus={(!singlePane || mobileNote) && focusEditor}
              source={mode === 'source'} session={session} path={doc.path} attach={onAttachEditor} change={onChangeText}
              canInsertUpload={canInsertUpload}
              notify={onNotify} onBlockEditing={onBlockEditing} save={onSaveNote} status={status}
              saveIssue={buffer.issue ? problem(buffer.issue).message : undefined} catalog={completions} tagRow={tagRow}
              onLink={onEditorLink} />}
            {mode === 'read' && preview?.draftId === doc.draftId && session && <div className="preview-scroller"
              data-format-space={formatEnabled && showFormatBar}>
              <Preview session={session} snapshot={preview} note={note} outlineHost={panel === 'outline' ? readOutlineHost : null}
                fallback={<div className="preview-loading" role="status" aria-label={t('app.loadingReadingMode')}><LoaderCircle size={20} className="spin" /></div>}
                tagRow={tagRow}
                onTag={tag => selectScope({ kind: 'tag', value: tag })} onLink={follow} notify={notify} />
            </div>}
            {session && <NotePanel kind={panel} onClose={() => setPanel('')} reading={mode === 'read'} session={session} path={doc.path}
              onReadOutlineHost={setReadOutlineHost}
              notes={shape} title={note?.title || noteName(doc.path)} writable={!!vault?.writable && !sample}
              view={() => buffer.active.current?.view ?? null} onOpen={openAt} notify={notify} />}
          </div>
        </> : needsLibrary ? <section className="library-welcome" aria-labelledby="library-welcome-title" aria-busy={restoringLibrary || busy}>
          <div className="library-welcome-content">
            <img src={appIcon} alt="" width={92} height={92} draggable={false} />
            <h1 id="library-welcome-title">{t('library.welcomeTitle')}</h1>
            <p id="library-welcome-description">{t('library.welcomeDescription')}</p>
            {restoringLibrary ? <div className="library-welcome-loading" role="status">
              <LoaderCircle size={17} className="spin" />{t('common.opening')}
            </div> : <button type="button" className="button primary" aria-describedby="library-welcome-description"
              autoFocus disabled={busy} onClick={onOpenVault}>
              <FolderOpenIcon size={17} />{t('library.openFolder')}
            </button>}
          </div>
        </section> : <div className="empty-document" data-empty-library={emptyLibrary || undefined}>
          {emptyLibrary && <img src={appIcon} width={64} height={64} alt="" draggable={false} />}
          <h1>{emptyLibrary ? t('nav.thereNoNotesHereYet') : vault ? t('note.select') : t('library.open')}</h1>
          <div className="empty-document-actions">
            {(sample || vault?.writable) && <button type="button" className={emptyLibrary ? 'button primary' : 'button'} disabled={busy} onClick={onNewNote}>
              <NewNoteIcon size={15} />{t('note.new')}
              {native && <kbd aria-hidden="true">{mac ? '⌘ N' : 'Ctrl + N'}</kbd>}
            </button>}
            {vault && !emptyLibrary && <button type="button" className="button" onClick={event => onSearch(event.currentTarget)}>
              <SearchIcon size={15} />{t('search.notes')}
              {native && <kbd aria-hidden="true">{mac ? '⌘ K' : 'Ctrl + K'}</kbd>}
            </button>}
            {(!vault || (emptyLibrary && !vault.writable)) && <button type="button" className="button" onClick={onOpenVault}>
              <FolderOpenIcon size={15} />{t('library.openFolder')}
            </button>}
          </div>
        </div>}
        {doc && <footer className="status-bar">
          <NoteWordCount key={buffer.loaded?.version} view={getEditorView} text={doc.text} mode={mode} />
        </footer>}
      </main>
      {graph && session && <RelationWorkspace key={session} session={session} catalog={shape}
        fallback={<div className="preview-loading" role="status" aria-label={t('app.openingNoteGraph')}><LoaderCircle size={20} className="spin" /></div>}
        indexing={catalog.indexing} history={relationHistory} center={graph.center} activePath={doc?.path}
        inert={drawerOpen} onCenter={center => setGraph({ center })} onExit={() => setGraph(null)}
        onOpen={path => void openNote(path)} />}
      {dockUpdate && <div className="update-card-dock" inert={drawerOpen}>{updateCard}</div>}
    </div>
    {toastPresence.mounted && <div ref={toast} className="toast" data-state={toastPresence.state} role="status"
      onMouseEnter={() => holdToast(true)} onMouseLeave={event => holdToast(event.currentTarget.matches(':focus-within'))}
      onFocus={() => holdToast(true)} onBlur={event => holdToast(event.currentTarget.contains(event.relatedTarget) || event.currentTarget.matches(':hover'))}>
      <Info className="toast-icon" size={16} aria-hidden="true" />
      <span>{message || toastText}</span>
      {toastAction && <button type="button" className="toast-action" onClick={() => { toastAction.run(); setMessage(''); }}>{toastAction.label}</button>}
      <IconButton label={t('app.dismissNotification')} onClick={() => setMessage('')}><CloseIcon size={16} /></IconButton>
    </div>}
    {session && (search || searchMounted) && <SearchDialog open={search} onOpenChange={setSearch} session={session} notes={catalog.notes} preferences={preferences}
      canCreate={!!vault?.writable && !busy} hasDocument={!!doc} canExport={!!doc && !exporting && !busy}
      initialMode={searchMode} onSelect={selectSearch} onDismiss={onSearchDismiss} indexing={catalog.indexing} generation={catalog.generation} />}
    <Modal open={!!form} onOpenChange={value => { if (!value && !busy) setForm(null); }} title={formTitle}
      icon={folderForm ? <FolderIcon /> : renameForm ? <EditIcon /> : <NoteIcon />}
      description={form?.kind === 'rename' ? form.target.path : form?.kind === 'rename-folder' ? form.path : form?.parent || undefined}
      onOpenAutoFocus={event => {
        if (!nameInput.current) return;
        event.preventDefault();
        nameInput.current.focus();
        if (form?.initial) nameInput.current.select();
      }}>
      <form className="dialog-form" onSubmit={submitName}>
        <label htmlFor="item-name">{folderForm ? t('note.folderName') : t('note.fileName')}</label>
        <div className="name-input" ref={nameFieldBox}><input id="item-name" ref={nameInput} value={name} placeholder={folderForm ? t('app.newFolder') : t('note.untitled')}
          maxLength={180}
          onChange={event => { setName(event.target.value); setFormError(''); }} />
          {!folderForm && <span>{form?.kind === 'rename' ? fileName(form.target.path).slice(-3) : '.md'}</span>}
        </div>
        {formError && <p className="field-error" role="alert">{formError}</p>}
        <div className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={() => setForm(null)}>{t('common.cancel')}</button>
          <button type="submit" className="button primary" disabled={busy || !name.trim()}>{renameForm || form?.kind === 'copy' ? t('common.save') : t('common.create')}</button></div>
      </form>
    </Modal>
    <Modal open={!!blocked} onOpenChange={value => { if (!value) setBlocked(null); }} title={t('editor.saveIncomplete')} icon={<CircleAlert />} description={blocked?.text}>
      <div className="dialog-actions"><button className="button" onClick={() => setBlocked(null)}>{t('editor.continueEditing')}</button>
        <button className="button primary" disabled={busy} onClick={() => {
          if (blocked) void run(async () => { setBlocked(null); await blocked.next(); }, 'draft');
        }}>{t('note.keepDraft')}</button></div>
    </Modal>
    <Modal open={!!remove} onOpenChange={value => { if (!value && !busy) setRemove(null); }}
      icon={<CircleAlert />}
      title={remove?.kind === 'discard' ? t('note.loadDiskVersion') : remove?.kind === 'overwrite' ? t('note.keepMyVersion') : t('note.trash')}
      description={remove?.kind === 'trash' ? t('note.confirmTrash', { path: remove.target.path })
        : remove?.kind === 'trash-folder' ? t('folder.confirmTrash', { path: remove.path })
          : remove?.kind === 'overwrite' ? t('app.replaceDiskVersionYourCurrentEditsDisk') : t('app.discardUnsavedChangesNote')}>
      <div className="dialog-actions"><button className="button" disabled={busy} onClick={() => setRemove(null)}>{t('common.cancel')}</button>
        <button className="button destructive" disabled={busy} onClick={() => void removeNote()}>
          {remove?.kind === 'discard' ? t('note.discardEdits') : remove?.kind === 'overwrite' ? t('note.overwriteDisk') : t('note.trash')}</button></div>
    </Modal>
    {moving && <FolderPicker title={t('note.moveTo')} description={moving.path} folders={catalog.folders}
      root={vault?.name ?? t('library.name')} current={folderName(moving.path)} busy={busy}
      onPick={folder => void moveNote(moving, folder)} onClose={() => setMoving(null)} />}
    <Modal open={!!recover && recover.session === session} onOpenChange={value => { if (!value) setRecover(null); }} title={t('note.recoverDrafts')}>
      {recover?.drafts.length ? <div className="dialog-list">{recover.drafts.map(draft => <button key={draft.id}
        onClick={() => {
          setRecover(null);
          if (currentSession.current === recover.session) void openNote(draft.path, { draftId: draft.id });
        }}><NoteIcon size={17} />{noteName(draft.path)}<ChevronRight size={14} /></button>)}</div>
        : <p className="modal-description">{t('note.noDrafts')}</p>}
    </Modal>
    {relink.dialog}
    {bulk.dialogs}
    {session && doc && historyOpen && <VersionHistory open={historyOpen} onOpenChange={setHistoryOpen} session={session} path={doc.path}
      view={() => buffer.active.current?.view ?? null} writable={!!doc.writable && !locked} save={() => buffer.flush()} notify={notify} />}
    {(settingsOpen || settingsMounted) && <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings}
      vault={vault} session={session} onOpenVault={onOpenVault} onOpenRestored={onOpenRestored}
      onRevealVault={onRevealVault} notify={notify} flush={flushNote} updater={updater} showUpdateDetails={setUpdateDetailsOpener}
      templates={templates.map(item => item.path)} />}
    {updateDetailsOpener && updater?.availableVersion && <UpdateDetails updater={updater} opener={updateDetailsOpener}
      close={() => setUpdateDetailsOpener(undefined)} />}
  </TooltipProvider>;
}
