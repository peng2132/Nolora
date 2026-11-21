import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { openSearchPanel } from '@codemirror/search';
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import * as Toolbar from '@radix-ui/react-toolbar';
import {
  ArrowLeft, BookOpen, ChevronRight, CircleAlert, CircleCheck, FilePenLine, FilePlus2,
  FileText, FolderOpen, ListTree, LoaderCircle, Maximize2, Minimize2, MoreHorizontal, Network,
  PanelTopClose, PanelTopOpen, PencilLine, Redo2, Search, Undo2, X,
  Bold, Italic, Heading2, List, ListChecks, Quote, Code, Link2, Copy, RotateCcw,
} from 'lucide-react';
import { useNoteBuffer } from './buffer';
import { desktop, mac, modifier, native } from './desktop';
import { applyMarkdown, Editor } from './editor';
import { exampleSession, exampleWorkspace } from './examples';
import { InsertMenu } from './insert-menu';
import { NoteList, Sidebar, type FolderAction } from './navigation';
import { markdownLink, NoteActions, type NoteActionOptions, type NoteTarget } from './note-actions';
import { SearchDialog } from './search-dialog';
import { SettingsDialog, useSettings } from './settings';
import { IconButton, Menu, MenuContent, MenuItem, Modal, TooltipProvider } from './ui';
import {
  baseFormat, emptyCatalog, emptyPreferences, fileName, folderName, joinPath, noteFromText, noteName, problem,
  type Catalog, type Draft, type Match, type Note, type Preferences, type Scope, type SearchMode,
  type Snapshot, type Vault, type Workspace,
} from './types';
import './styles.css';
import './settings.css';

const Preview = lazy(() => import('./preview').then(module => ({ default: module.Preview })));
const Relations = lazy(() => import('./relations').then(module => ({ default: module.RelationWorkspace })));

const formatGroups = [
  [['heading', '小标题', Heading2], ['bold', '粗体', Bold], ['italic', '斜体', Italic]],
  [['list', '列表', List], ['task', '待办', ListChecks], ['quote', '引用', Quote]],
  [['code', '行内代码', Code], ['link', '链接', Link2]],
] as const;
const all: Scope = { kind: 'all' };
const compactNavigation = '(max-width: 1080px)';
type Form = { kind: 'note' | 'folder' | 'copy'; initial?: string; parent?: string }
  | { kind: 'rename'; initial: string; target: NoteTarget }
  | { kind: 'rename-folder'; initial: string; path: string };
type Removal = { kind: 'trash'; target: NoteTarget } | { kind: 'trash-folder'; path: string } | { kind: 'discard' };
type View = 'write' | 'source' | 'read';
const insideFolder = (path: string | undefined, folder: string) => path?.startsWith(folder + '/') ?? false;

function countWords(text: string) {
  const prose = text.replace(/^\x60{3}nolora-block\n[\s\S]*?\n\x60{3}(?=\n|$)/gm, '');
  const words = prose.match(/\p{Script=Han}|[\p{L}\p{N}]+/gu);
  return words?.length ?? 0;
}

export default function App() {
  const buffer = useNoteBuffer();
  const [vault, setVault] = useState<Vault | null>(null);
  const [catalog, setCatalog] = useState<Catalog>(emptyCatalog);
  const [preferences, setPreferences] = useState<Preferences>(emptyPreferences);
  const [scope, setScope] = useState<Scope>(all);
  const [graph, setGraph] = useState<{ center: string | null } | null>(null);
  const [mode, setMode] = useState<View>('write');
  const settings = useSettings();
  const { showFormatBar, setShowFormatBar } = settings;
  const [preview, setPreview] = useState<Snapshot | null>(null);
  const [wordCount, setWordCount] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [focusEditor, setFocusEditor] = useState(false);
  const [jump, setJump] = useState<{ line: number; query: string; path: string } | null>(null);
  const [outline, setOutline] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [sidebar, setSidebar] = useState(false);
  const [hideSidebar, setHideSidebar] = useState(false);
  const [compact, setCompact] = useState(() => matchMedia(compactNavigation).matches);
  const [mobileNote, setMobileNote] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [name, setName] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const [formError, setFormError] = useState('');
  const [remove, setRemove] = useState<Removal | null>(null);
  const [recover, setRecover] = useState<Draft[] | null>(null);
  const [backlinks, setBacklinks] = useState(false);
  const [search, setSearch] = useState(false);
  const [searchMode, setSearchMode] = useState<SearchMode>('name');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<{ text: string; next: () => Promise<void> } | null>(null);
  const currentSession = useRef<string | null>(null);
  const activeOperation = useRef(false);
  const editingBlock = useRef<(() => boolean) | null>(null);
  const onBlockEditing = useCallback((finish: (() => boolean) | null) => {
    const returning = editingBlock.current && !finish;
    editingBlock.current = finish;
    if (finish) setMobileNote(true);
    if (returning) queueMicrotask(() => void events.current.check());
  }, []);
  const toastTimer = useRef(0);
  const wordsTimer = useRef(0);
  const refreshSequence = useRef(0);
  const doc = buffer.loaded?.document;
  const canFormat = mode !== 'read' && !!doc?.writable;
  const session = vault?.sessionId;
  const sample = session === exampleSession;
  const drawerOpen = compact && sidebar && !focusMode;

  useEffect(() => {
    const media = matchMedia(compactNavigation);
    function resize() {
      setCompact(media.matches);
      if (!media.matches) setSidebar(false);
    }
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      setSidebar(false);
      document.querySelector<HTMLButtonElement>('[aria-controls="library-navigation"]')?.focus();
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [drawerOpen]);

  function notify(text: string) {
    setMessage(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setMessage(''), 4300);
  }

  async function refresh(id: string) {
    const seq = ++refreshSequence.current;
    let next = await desktop.catalog(id);
    if (next.indexing && !next.notes.length) {
      const root = await desktop.directory(id, '');
      next = { ...next, notes: root.notes, folders: root.folders };
    }
    if (currentSession.current === id && seq === refreshSequence.current) setCatalog(next);
  }

  function activate(workspace: Workspace) {
    const { vault, document } = workspace;
    const id = vault?.sessionId ?? exampleSession;
    currentSession.current = id;
    setVault(vault);
    setPreferences(vault?.preferences ?? emptyPreferences);
    setCatalog(id === exampleSession ? emptyCatalog : { ...emptyCatalog, indexing: true });
    setScope(all);
    setGraph(null);
    setMobileNote(false);
    setFocusMode(false);
    setOutline(false);
    setForm(null);
    setRemove(null);
    setFocusEditor(!!document?.writable && id !== exampleSession);
    setMode('write');
    buffer.load(id, document);
    if (workspace.notice) notify(workspace.notice.message);
    void refresh(id).catch(error => notify(problem(error).message));
  }

  async function run(action: () => Promise<void>, before: 'save' | 'allow-draft' | 'none' = 'none') {
    if (activeOperation.current) return;
    activeOperation.current = true;
    setBusy(true);
    try {
      if (before !== 'none') {
        try { await buffer.flush(); }
        catch (error) {
          if (before === 'allow-draft') {
            setBlocked({ text: problem(error).message, next: action });
            return;
          }
          throw error;
        }
      }
      await action();
    } catch (error) { notify(problem(error).message); }
    finally {
      activeOperation.current = false;
      setBusy(false);
    }
  }

  async function openNote(path: string, options?: { line?: number; query?: string; draftId?: string }) {
    const id = currentSession.current;
    if (!id) return;
    setMobileNote(true);
    setSidebar(false);
    const action = async () => {
      if (buffer.active.current?.document.path !== path ||
        (options?.draftId && options.draftId !== buffer.active.current?.document.draftId)) {
        const next = await desktop.read(id, path, options?.draftId);
        if (currentSession.current !== id) return;
        setFocusEditor(false);
        buffer.load(id, next);
        setPreferences(previous => ({ ...previous, recent: [path, ...previous.recent.filter(recent => recent !== path)].slice(0, 80) }));
      }
      if (options?.line) {
        setMode(previous => previous === 'read' ? 'write' : previous);
        setJump({ line: options.line, query: options.query ?? '', path });
      }
      setGraph(null);
    };
    if (buffer.active.current?.document.path === path && !options?.draftId) await action();
    else await run(action, 'allow-draft');
  }

  async function chooseVault(create = false) {
    if (!native) { notify('请在 Nolora 桌面版中打开本地文件夹'); return; }
    await run(async () => {
      const workspace = await desktop.openVault();
      if (!workspace?.vault) return;
      activate(workspace);
      setSidebar(false);
      if (create && workspace.vault.writable) openForm({ kind: 'note' });
    }, 'allow-draft');
  }

  function openForm(next: Form) {
    setForm(next);
    setName(next.initial ?? '');
    setFormError('');
  }

  function newNote() {
    if (!vault?.writable) {
      if (sample || !vault) void chooseVault(true);
      else notify('此笔记库当前为只读');
      return;
    }
    openForm({ kind: 'note' });
  }

  async function revisionFor(id: string, target: NoteTarget) {
    const current = buffer.active.current?.document;
    const revision = current?.path === target.path
      ? current.baseRevision : target.revision ?? await desktop.revision(id, target.path);
    if (!revision) throw new Error('找不到这篇笔记，请刷新后重试');
    return revision;
  }

  async function submitName(event: FormEvent) {
    event.preventDefault();
    if (!form || !session || busy) return;
    const folderForm = form.kind === 'folder' || form.kind === 'rename-folder';
    const stem = folderForm ? name.trim() : name.trim().replace(/\.md$/i, '');
    if (!stem || stem === '.' || stem.startsWith('.') || /[<>:"/\\|?*\u0000-\u001f]/.test(stem) || stem.endsWith('.')) {
      setFormError(folderForm ? '请输入有效的文件夹名称' : '请输入有效的文件名');
      return;
    }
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
          if (form.path !== path) await relocateFolder(session, form.path, path);
        } else if (form.kind === 'rename') {
          const target = form.target;
          if (target.path !== path) {
            const renamed = await desktop.rename(session, target.path, path, await revisionFor(session, target));
            setCatalog(previous => ({ ...previous, notes: previous.notes.map(note => note.path === target.path ? { ...note, path } : note) }));
            setPreferences(previous => ({ ...previous,
              recent: previous.recent.map(item => item === target.path ? path : item),
              favorites: previous.favorites.map(item => item === target.path ? path : item),
            }));
            if (buffer.active.current?.document.path === target.path) buffer.load(session, renamed);
          }
        } else {
          const text = form.kind === 'copy' ? buffer.capture()?.text ?? '' : '# ' + stem + '\n\n';
          const snapshot: Snapshot = { path, text, draftId: crypto.randomUUID(), editSeq: 1, baseRevision: null, format: baseFormat };
          // New names are only created by an exclusive Rust commit.
          const commit = await desktop.save(session, snapshot);
          await desktop.confirm(session, snapshot.draftId, commit.id);
          const document = await desktop.read(session, path);
          setCatalog(previous => ({ ...previous, notes: [
            noteFromText(path, text, Date.now(), commit.revision),
            ...previous.notes.filter(note => note.path !== path),
          ] }));
          setPreferences(previous => ({ ...previous, recent: [path, ...previous.recent.filter(recent => recent !== path)] }));
          if (form.kind === 'copy') setScope(all);
          else if (form.parent) setScope({ kind: 'folder', value: form.parent });
          setGraph(null);
          setMode('write');
          setFocusEditor(true);
          setMobileNote(true);
          buffer.load(session, document);
          setJump({ path, line: document.text.split('\n').length, query: '' });
        }
        setForm(null);
      } catch (error) {
        const issue = problem(error);
        setFormError(issue.code === 'conflict' || issue.code === 'exists' ? '这个名称已存在，或文件刚刚发生变化' : issue.message);
      }
    }, form.kind === 'note' || (form.kind === 'rename' && form.target.path === buffer.active.current?.document.path)
      || (form.kind === 'rename-folder' && insideFolder(buffer.active.current?.document.path, form.path))
      ? 'save' : 'none');
  }

  async function relocateFolder(id: string, from: string, to: string | null) {
    const notice = await desktop.changeFolder(id, from, to);
    const mapPath = (path: string) => path === from || insideFolder(path, from)
      ? to === null ? null : to + path.slice(from.length) : path;
    const mapPaths = (paths: string[]) => paths.map(mapPath).filter(path => path !== null);
    refreshSequence.current++;
    setCatalog(previous => ({ ...previous, folders: mapPaths(previous.folders), notes: previous.notes.flatMap(note => {
      const path = mapPath(note.path);
      return path === null ? [] : [path === note.path ? note : { ...note, path }];
    }) }));
    setPreferences(previous => ({ ...previous, recent: mapPaths(previous.recent),
      favorites: mapPaths(previous.favorites),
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
      buffer.load(id, path ? { ...current, path, draftId: crypto.randomUUID(), editSeq: 0 } : null);
      if (!path) setMobileNote(false);
    }
    if (notice) notify('文件夹已更新，笔记库偏好保存失败。' + notice.message);
    else if (to === null) notify('已移到废纸篓');
  }

  function revealFolder(path: string) {
    if (session) void desktop.revealFolder(session, path).catch(error => notify(problem(error).message));
  }

  function folderAction(action: FolderAction, path: string) {
    switch (action) {
      case 'open': selectScope({ kind: 'folder', value: path }); break;
      case 'note':
      case 'folder': openForm({ kind: action, parent: path }); break;
      case 'rename': openForm({ kind: 'rename-folder', initial: fileName(path), path }); break;
      case 'reveal': revealFolder(path); break;
      case 'trash': setRemove({ kind: 'trash-folder', path }); break;
    }
  }

  async function favorite(path: string) {
    if (!session) return;
    if (sample) {
      setPreferences(previous => ({ ...previous, favorites: previous.favorites.includes(path)
        ? previous.favorites.filter(item => item !== path) : [path, ...previous.favorites] }));
      return;
    }
    await run(async () => {
      const result = await desktop.favorite(session, path);
      setPreferences(previous => ({ ...previous, favorites: result.favorites }));
    });
  }

  async function removeNote() {
    if (!remove || !session) return;
    const activePath = buffer.active.current?.document.path;
    const removesActive = remove.kind === 'trash' ? remove.target.path === activePath
      : remove.kind === 'trash-folder' && insideFolder(activePath, remove.path);
    await run(async () => {
      if (remove.kind === 'trash') {
        const target = remove.target;
        await desktop.trash(session, target.path, await revisionFor(session, target));
        setCatalog(previous => ({ ...previous, notes: previous.notes.filter(note => note.path !== target.path) }));
        setPreferences(previous => ({ ...previous, recent: previous.recent.filter(item => item !== target.path),
          favorites: previous.favorites.filter(item => item !== target.path) }));
        if (removesActive) {
          buffer.load(session, null);
          setMobileNote(false);
        }
        notify('已移到废纸篓');
      } else if (remove.kind === 'trash-folder') {
        await relocateFolder(session, remove.path, null);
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

  const noteActions: NoteActionOptions = {
    files: native && !sample,
    writable: !!vault?.writable,
    busy,
    select(action, target) {
      if (!session) return;
      switch (action) {
        case 'favorite':
          void favorite(target.path);
          break;
        case 'link':
          void desktop.copyText(markdownLink(target, buffer.active.current?.document.path))
            .then(() => notify('已复制 Markdown 链接'))
            .catch(error => notify(problem(error).message));
          break;
        case 'rename':
          openForm({ kind: 'rename', initial: noteName(target.path), target });
          break;
        case 'reveal':
          void desktop.reveal(session, target.path).catch(error => notify(problem(error).message));
          break;
        case 'trash':
          setRemove({ kind: 'trash', target });
          break;
      }
    },
  };

  function changeMode(to: View) {
    try {
      if (buffer.active.current?.view?.composing) return;
      if (to === 'read') setPreview(buffer.capture());
      setMode(to);
    } catch (error) { notify(problem(error).message); }
  }

  function openSearch(kind: SearchMode = 'name') {
    if (!session) return;
    setSidebar(false);
    setSearchMode(kind);
    setSearch(true);
  }

  function selectScope(next: Scope) {
    setScope(next);
    setGraph(null);
    setSidebar(false);
    setMobileNote(false);
  }

  function openGraph(center: string | null = null) {
    if (!session) return;
    setGraph({ center });
    setSidebar(false);
    setFocusMode(false);
  }

  function toggleSidebar() {
    if (compact) setSidebar(value => !value);
    else setHideSidebar(value => !value);
  }

  function closeWorkspace() {
    if (activeOperation.current || (editingBlock.current && !editingBlock.current())) return;
    return run(() => desktop.finishClose(), 'allow-draft');
  }

  function checkDisk() {
    if (editingBlock.current || activeOperation.current) return;
    return buffer.inspectDisk(() => !editingBlock.current && !activeOperation.current).catch(error => notify(problem(error).message));
  }

  function saveNote() {
    return buffer.flush().catch(error => notify(problem(error).message));
  }

  const events = useRef({ notify, activate, refresh, openSearch, newNote, changeMode, run, mode,
    close: closeWorkspace,
    check: checkDisk, save: saveNote,
  });
  events.current = { notify, activate, refresh, openSearch, newNote, changeMode, run, mode,
    close: closeWorkspace,
    check: checkDisk, save: saveNote,
  };

  useEffect(() => {
    let active = true;
    void desktop.restore().then(workspace => {
      if (active && !currentSession.current) events.current.activate(workspace);
    }).catch(error => {
      if (!active || currentSession.current) return;
      events.current.activate(exampleWorkspace());
      events.current.notify(problem(error).message);
    });
    const unlisten = [
      desktop.onLibrary(id => {
        if (!active || currentSession.current !== id) return;
        void events.current.refresh(id).catch(() => {});
        void events.current.check();
      }),
      desktop.onClose(() => { if (active) void events.current.close(); }),
    ];
    function onFocus() {
      const id = currentSession.current;
      if (!id || id === exampleSession) return;
      void desktop.refresh(id).catch(() => {});
      void events.current.check();
    }
    function onKeyboard(event: KeyboardEvent) {
      if (editingBlock.current || event.isComposing || event.keyCode === 229 || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key === ',') { event.preventDefault(); setSettingsOpen(true); return; }
      if (event.target instanceof Element && event.target.closest('.settings-modal')) return;
      switch (event.key.toLowerCase()) {
        case 'k': event.preventDefault(); events.current.openSearch(); break;
        case 'f': if (event.shiftKey) { event.preventDefault(); events.current.openSearch('body'); } break;
        case 'n': event.preventDefault(); events.current.newNote(); break;
        case 's': event.preventDefault(); void events.current.save(); break;
        case 'e': event.preventDefault(); events.current.changeMode(events.current.mode === 'write' ? 'source' : 'write'); break;
      }
    }
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKeyboard);
    return () => {
      active = false;
      unlisten.forEach(pending => { void pending.then(stop => stop()); });
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKeyboard);
      window.clearTimeout(toastTimer.current);
      window.clearTimeout(wordsTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!doc) { setPreview(null); return; }
    setWordCount(countWords(doc.text));
    if (mode === 'read') {
      try { setPreview(buffer.capture()); } catch { setPreview(doc); }
    }
  }, [buffer.loaded?.version, mode]);

  useEffect(() => {
    if (!jump || mode === 'read' || doc?.path !== jump.path) return;
    const view = buffer.active.current?.view;
    if (!view) return;
    let line = Math.min(jump.line, view.state.doc.lines);
    if (jump.query) {
      const query = jump.query.normalize('NFC');
      const matches = (number: number) => view.state.doc.line(number).text.normalize('NFC').includes(query);
      if (!matches(line)) {
        for (let offset = 1; offset < view.state.doc.lines; offset++) {
          if (line - offset > 0 && matches(line - offset)) { line -= offset; break; }
          if (line + offset <= view.state.doc.lines && matches(line + offset)) { line += offset; break; }
        }
      }
    }
    const row = view.state.doc.line(line);
    const at = jump.query ? row.text.indexOf(jump.query) : 0;
    const start = row.from + Math.max(0, at);
    const end = at >= 0 && jump.query ? Math.min(start + jump.query.length, row.to) : start;
    view.dispatch({
      selection: EditorSelection.single(start, end),
      effects: EditorView.scrollIntoView(start, { y: 'center' }),
    });
    view.focus();
    setJump(null);
  }, [jump, mode, buffer.loaded?.version, doc?.path]);

  const byPath = useMemo(() => new Map(catalog.notes.map(note => [note.path, note])), [catalog.notes]);
  const shown = useMemo(() => {
    if (scope.kind === 'folder') return catalog.notes.filter(note => folderName(note.path) === scope.value);
    if (scope.kind === 'tag') return catalog.notes.filter(note => note.tags.includes(scope.value));
    if (scope.kind === 'favorites') return preferences.favorites.flatMap(path => byPath.get(path) ?? []);
    if (scope.kind === 'recent') return preferences.recent.flatMap(path => byPath.get(path) ?? []);
    return catalog.notes;
  }, [byPath, catalog.notes, scope, preferences]);
  const note = doc ? byPath.get(doc.path) : undefined;
  const liked = !!doc && preferences.favorites.includes(doc.path);

  function selectSearch(match: Match, query: string) {
    void openNote(match.path, { line: match.line ?? undefined, query });
  }

  async function follow(target: string, wiki: boolean) {
    if (!doc || !session) return;
    if (/^(https?:\/\/|mailto:)/i.test(target)) await desktop.openExternal(target);
    else await openNote(await desktop.resolveLink(session, doc.path, target, wiki));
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
    updateHistory(view);
    buffer.changed(view);
    window.clearTimeout(wordsTimer.current);
    wordsTimer.current = window.setTimeout(() => {
      if (buffer.active.current?.view === view && !view.composing) setWordCount(countWords(view.state.doc.toString()));
    }, 480);
  }

  const related = useMemo(() => {
    if (!backlinks || !doc) return [];
    const title = noteName(doc.path).normalize('NFC');
    const unique = catalog.notes.filter(note => noteName(note.path).normalize('NFC') === title).length === 1;
    return catalog.notes.filter(note => note.path !== doc.path && note.links.some(link => {
      try {
        const raw = decodeURIComponent(link.target.split('#')[0]);
        if (!raw || /^(https?:|mailto:)/i.test(raw)) return false;
        const parts = folderName(note.path).split('/').filter(Boolean);
        for (const part of raw.split('/')) {
          if (part === '..') parts.pop();
          else if (part !== '.') parts.push(part);
        }
        const relative = parts.join('/').normalize('NFC');
        return relative === doc.path.normalize('NFC') || relative + '.md' === doc.path.normalize('NFC') ||
          (link.wiki && unique && !raw.includes('/') && noteName(raw).normalize('NFC') === title);
      } catch { return false; }
    }));
  }, [backlinks, catalog.notes, doc]);

  function showDrafts() {
    if (!session || sample) return;
    void desktop.drafts(session).then(setRecover).catch(error => notify(problem(error).message));
  }

  const formTitle = form?.kind === 'folder' ? '新建文件夹' : form?.kind === 'rename-folder' ? '重命名文件夹'
    : form?.kind === 'rename' ? '重命名文件' : form?.kind === 'copy' ? '另存为笔记' : '新建笔记';
  const folderForm = form?.kind === 'folder' || form?.kind === 'rename-folder';
  const renameForm = form?.kind === 'rename' || form?.kind === 'rename-folder';
  const hasProblem = buffer.issue && buffer.issue.code !== 'format';
  const isRecovered = !!doc?.recovered && buffer.status !== 'clean';
  const status = sample || !doc ? '' : buffer.status === 'saving' ? '正在保存' : buffer.status === 'dirty' ? '待保存'
    : buffer.status === 'error' ? '需要处理' : doc?.writable ? '已保存' : '只读';

  return <TooltipProvider delayDuration={450} skipDelayDuration={200}>
    <div className={'app-shell' + (native && mac ? ' mac-native' : '') + (focusMode ? ' focus-mode' : '') +
      (hideSidebar ? ' sidebar-hidden' : '') + (mobileNote && doc ? ' mobile-note' : '') + (graph ? ' graph-mode' : '')}>
      {drawerOpen && <button type="button" className="sidebar-shade" tabIndex={-1} aria-label="关闭目录栏" onClick={() => setSidebar(false)} />}
      <Sidebar vault={vault} catalog={catalog} preferences={preferences} scope={scope} onScope={selectScope}
        activePath={graph ? undefined : doc?.path} onNote={path => void openNote(path)} actions={noteActions}
        graphOpen={!!graph} onGraph={() => openGraph()}
        onSearch={() => openSearch()} onOpenVault={() => void chooseVault()} onFolder={() => openForm({ kind: 'folder', parent: '' })}
        onRevealVault={() => revealFolder('')} onFolderAction={folderAction}
        onSettings={() => { setSidebar(false); setSettingsOpen(true); }} onDrafts={showDrafts} onExample={() => void run(async () => {
          await desktop.closeVault(); activate(exampleWorkspace());
        }, 'allow-draft')} open={drawerOpen} navigationVisible={!focusMode && (compact ? drawerOpen : !hideSidebar)} onToggle={toggleSidebar} />
      <NoteList notes={shown} scope={scope} activePath={doc?.path} favorites={preferences.favorites} actions={noteActions}
        indexing={catalog.indexing} skipped={catalog.skipped} inert={drawerOpen} onNew={newNote}
        onSelect={path => void openNote(path)} />
      <main className="work-area" aria-label="笔记" hidden={!!graph} inert={drawerOpen}>
        <header className="workspace-toolbar" data-tauri-drag-region="deep">
          <div className="breadcrumbs">
            <IconButton className="back-to-list" label="返回笔记列表" onClick={() => { setMobileNote(false); setFocusMode(false); }}><ArrowLeft size={18} /></IconButton>
            {doc && <>
              {folderName(doc.path).split('/').filter(Boolean).map((part, index, folders) =>
                <span className="crumb-folder" key={index}>
                  <button type="button" onClick={() => selectScope({ kind: 'folder', value: folders.slice(0, index + 1).join('/') })}>{part}</button>
                  <ChevronRight size={13} />
                </span>)}
              <span className="current-crumb" title={doc.path}>{note?.title || noteName(doc.path)}</span>
            </>}
          </div>
          {doc && <div className="workspace-actions">
            {mode === 'read' && <IconButton label="退出阅读模式" onClick={() => changeMode('write')}><PencilLine size={16} /></IconButton>}
            {canFormat && <IconButton label={showFormatBar ? '收起格式栏' : '展开格式栏'} aria-expanded={showFormatBar}
              aria-controls="markdown-format-toolbar" onMouseDown={event => event.preventDefault()}
              onClick={() => setShowFormatBar(value => !value)}>
              {showFormatBar ? <PanelTopClose /> : <PanelTopOpen />}
            </IconButton>}
            <IconButton label={focusMode ? '退出专注' : '专注模式'} className="focus-button" onClick={() => setFocusMode(!focusMode)}>
              {focusMode ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
            <Menu.Root>
              <Menu.Trigger asChild><IconButton label="更多笔记操作"><MoreHorizontal /></IconButton></Menu.Trigger>
              <MenuContent>
                <MenuItem icon={<Code size={16} />} selected={mode === 'source'} onSelect={() => changeMode(mode === 'source' ? 'write' : 'source')}>Markdown 源码</MenuItem>
                <MenuItem icon={<BookOpen size={16} />} selected={mode === 'read'} onSelect={() => changeMode(mode === 'read' ? 'write' : 'read')}>阅读模式</MenuItem>
                <MenuItem icon={<ListTree size={16} />} selected={outline && mode === 'read'}
                  onSelect={() => { setOutline(mode !== 'read' || !outline); changeMode('read'); }}>大纲</MenuItem>
                <MenuItem icon={<Link2 size={16} />} onSelect={() => setBacklinks(true)}>反向链接</MenuItem>
                <MenuItem icon={<Network />} onSelect={() => openGraph(doc.path)}>查看局部图谱</MenuItem>
                <MenuItem icon={<Search size={16} />} onSelect={() => {
                  if (mode === 'read') changeMode('write');
                  window.requestAnimationFrame(() => {
                    const view = buffer.active.current?.view;
                    if (view) openSearchPanel(view);
                  });
                }}>在笔记中查找</MenuItem>
                {!sample && <MenuItem icon={<Copy size={16} />} disabled={!vault?.writable || busy}
                  onSelect={() => openForm({ kind: 'copy', initial: noteName(doc.path) + ' 副本' })}>另存为…</MenuItem>}
                <Menu.Separator className="menu-separator" />
                <NoteActions note={note ?? { path: doc.path, title: noteName(doc.path), revision: doc.baseRevision }}
                  favorite={liked} options={noteActions} />
              </MenuContent>
            </Menu.Root>
          </div>}
        </header>
        {(buffer.issue || isRecovered) && doc && <div className={'document-notice' + (hasProblem ? ' warning' : '')}>
          {hasProblem ? <CircleAlert size={16} /> : <RotateCcw size={16} />}
          <span>{buffer.issue?.message ?? '已恢复上次的编辑'}</span>
          {vault?.writable && <div>
            {doc.writable && !hasProblem && <button onClick={() => void buffer.flush().catch(error => notify(problem(error).message))}>保存</button>}
            {hasProblem && buffer.issue?.code !== 'conflict' && <button onClick={() => void buffer.flush().catch(error => notify(problem(error).message))}>重试</button>}
            {buffer.issue && <button onClick={() => openForm({ kind: 'copy', initial: noteName(doc.path) + ' 副本' })}>另存为</button>}
            {(buffer.issue?.code === 'conflict' || isRecovered) && <button onClick={() => setRemove({ kind: 'discard' })}>载入磁盘版本</button>}
          </div>}
        </div>}
        {doc ? <>
          {canFormat && <Toolbar.Root id="markdown-format-toolbar" className="format-bar" aria-label="Markdown 格式" hidden={!showFormatBar}>
            <div className="format-group">
              {mode === 'write' && <InsertMenu view={() => buffer.active.current?.view ?? null} notify={notify} disabled={busy} />}
              <Toolbar.Button asChild disabled={busy || !canUndo}>
                <IconButton label="撤销" shortcut={modifier + ' Z'} onMouseDown={event => event.preventDefault()}
                  onClick={() => changeHistory(undo)}><Undo2 size={16} /></IconButton>
              </Toolbar.Button>
              <Toolbar.Button asChild disabled={busy || !canRedo}>
                <IconButton label="重做" shortcut={modifier + ' ⇧ Z'} onMouseDown={event => event.preventDefault()}
                  onClick={() => changeHistory(redo)}><Redo2 size={16} /></IconButton>
              </Toolbar.Button>
            </div>
            {formatGroups.map(group => <div className="format-group" key={group[0][0]}>
              <Toolbar.Separator className="format-divider" />
              {group.map(([kind, label, Icon]) => <Toolbar.Button key={kind} asChild disabled={busy}>
                <IconButton label={label} onMouseDown={event => event.preventDefault()}
                  onClick={() => applyMarkdown(buffer.active.current?.view ?? null, kind)}><Icon size={16} /></IconButton>
              </Toolbar.Button>)}
            </div>)}
          </Toolbar.Root>}
          <div className="document-view" key={buffer.loaded!.version}>
            {session && <Editor text={doc.text} readOnly={!doc.writable || busy} visible={mode !== 'read'} focus={focusEditor}
              source={mode === 'source'} session={session} path={doc.path} attach={attachEditor} change={changeText}
              notify={notify} onBlockEditing={onBlockEditing} save={saveNote} status={status}
              saveIssue={buffer.issue?.message}
              onLink={(target, wiki) => void follow(target, wiki).catch(error => notify(problem(error).message))} />}
            {mode === 'read' && preview?.draftId === doc.draftId && session && <div className="preview-scroller">
              <Suspense fallback={null}>
                <Preview session={session} snapshot={preview} note={note} outline={outline} onOutline={setOutline}
                  onTag={tag => selectScope({ kind: 'tag', value: tag })} onLink={follow} notify={notify} />
              </Suspense>
            </div>}
          </div>
        </> : <div className="empty-document">
          <span className="empty-document-icon">{vault ? <FilePenLine size={24} /> : <BookOpen size={24} />}</span>
          <h1>{vault ? '选择一篇笔记' : '打开笔记库'}</h1>
          {(!vault || (vault.writable && !catalog.notes.length && !catalog.indexing)) && <button type="button" className="button primary"
            onClick={vault?.writable ? newNote : () => void chooseVault()}>
            {vault?.writable ? <><FilePlus2 size={16} />新建笔记</> : <><FolderOpen size={16} />打开文件夹</>}
          </button>}
        </div>}
        {doc && <footer className="status-bar">
          <div aria-live="polite">
            {status && <span className={'save-status ' + buffer.status}>
              {buffer.status === 'saving' ? <LoaderCircle size={13} className="spin" /> : buffer.status === 'error' ? <CircleAlert size={13} />
                : buffer.status === 'dirty' || !doc?.writable ? <span className="status-dot" /> : <CircleCheck size={13} />}{status}
            </span>}
          </div>
          <span>{wordCount} 字</span>
        </footer>}
      </main>
      {graph && session && <Suspense fallback={<div className="graph-loading" role="status">正在打开图谱…</div>}>
        <Relations key={session} session={session} catalog={catalog.notes} indexing={catalog.indexing}
          center={graph.center} activePath={doc?.path} inert={drawerOpen} onCenter={center => setGraph({ center })}
          onExit={() => setGraph(null)} onOpen={path => void openNote(path)} />
      </Suspense>}
    </div>
    {message && <div className="toast" role="status"><span>{message}</span><IconButton label="关闭提示" onClick={() => setMessage('')}><X size={16} /></IconButton></div>}
    {session && <SearchDialog open={search} onOpenChange={setSearch} session={session} notes={catalog.notes} preferences={preferences}
      initialMode={searchMode} onSelect={selectSearch} indexing={catalog.indexing} />}
    <Modal open={!!form} onOpenChange={value => { if (!value && !busy) setForm(null); }} title={formTitle}
      description={form?.kind === 'rename' ? form.target.path : form?.kind === 'rename-folder' ? form.path : form?.parent || undefined}
      onOpenAutoFocus={event => {
        if (!nameInput.current) return;
        event.preventDefault();
        nameInput.current.focus();
        if (form?.initial) nameInput.current.select();
      }}>
      <form className="dialog-form" onSubmit={submitName}>
        <label htmlFor="item-name">{folderForm ? '文件夹名称' : '文件名'}</label>
        <div className="name-input"><input id="item-name" ref={nameInput} value={name} placeholder={folderForm ? '新文件夹' : '未命名'}
          maxLength={180}
          onChange={event => { setName(event.target.value); setFormError(''); }} />
          {!folderForm && <span>{form?.kind === 'rename' ? fileName(form.target.path).slice(-3) : '.md'}</span>}
        </div>
        {formError && <p className="field-error" role="alert">{formError}</p>}
        <div className="dialog-actions"><button type="button" className="button" disabled={busy} onClick={() => setForm(null)}>取消</button>
          <button type="submit" className="button primary" disabled={busy || !name.trim()}>{renameForm || form?.kind === 'copy' ? '保存' : '创建'}</button></div>
      </form>
    </Modal>
    <Modal open={!!blocked} onOpenChange={value => { if (!value) setBlocked(null); }} title="保存未完成" description={blocked?.text}>
      <div className="dialog-actions"><button className="button" onClick={() => setBlocked(null)}>继续编辑</button>
        <button className="button primary" disabled={busy} onClick={() => {
          if (blocked) void run(async () => { await buffer.keepDraft(); setBlocked(null); await blocked.next(); });
        }}>保留草稿并继续</button></div>
    </Modal>
    <Modal open={!!remove} onOpenChange={value => { if (!value && !busy) setRemove(null); }}
      title={remove?.kind === 'discard' ? '载入磁盘版本' : '移到废纸篓'}
      description={remove?.kind === 'trash' ? '将「' + remove.target.path + '」移到系统废纸篓。'
        : remove?.kind === 'trash-folder' ? '将「' + remove.path + '」及其中的内容移到系统废纸篓。' : '将放弃这篇笔记尚未提交的编辑。'}>
      <div className="dialog-actions"><button className="button" disabled={busy} onClick={() => setRemove(null)}>取消</button>
        <button className="button destructive" disabled={busy} onClick={() => void removeNote()}>{remove?.kind === 'discard' ? '放弃编辑' : '移到废纸篓'}</button></div>
    </Modal>
    <Modal open={recover !== null} onOpenChange={value => { if (!value) setRecover(null); }} title="恢复草稿">
      {recover?.length ? <div className="dialog-list">{recover.map(draft => <button key={draft.id}
        onClick={() => { setRecover(null); void openNote(draft.path, { draftId: draft.id }); }}><FileText size={17} />{noteName(draft.path)}<ChevronRight size={14} /></button>)}</div>
        : <p className="modal-description">没有待恢复的草稿。</p>}
    </Modal>
    <Modal open={backlinks} onOpenChange={setBacklinks} title="反向链接">
      {related.length ? <div className="dialog-list">{related.map((note: Note) => <button key={note.path}
        onClick={() => { setBacklinks(false); void openNote(note.path); }}><Link2 size={17} />{note.title || noteName(note.path)}<ChevronRight size={14} /></button>)}</div>
        : <p className="modal-description">还没有其他笔记链接到这里。</p>}
    </Modal>
    <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} settings={settings} />
  </TooltipProvider>;
}
