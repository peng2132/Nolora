import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { closeCompletion } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { search } from '@codemirror/search';
import {
  Annotation, Compartment, EditorSelection, EditorState, StateField, Transaction, type Extension,
} from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, keymap } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { tags } from '@lezer/highlight';
import { GFM } from '@lezer/markdown';
import { attachmentUrl } from './attachment';
import { BlockWorkspace } from './block-workspace';
import { desktop, mac, native } from './desktop';
import { t, type MessageKey } from './i18n';
import { useLocale } from './i18n/use-locale';
import { loadImageBedConfig } from './image-bed';
import { createPortal } from 'react-dom';
import { frontmatterEnd, liveMarkdown, wikiLinks } from './live-markdown';
import { blockSource, maxBlockSource, readBlockSource, type NoteBlock } from './note-blocks';
import { createNoteSearchPanel, editorPhrases, noteSearchKeymap } from './editor-search';
import { uploadField, uploadFiles, type UploadHandlers } from './editor-upload';
import { htmlToMarkdown } from './html-to-markdown';
import { linkCompletion, tagCompletion, type CompletionCatalog } from './link-complete';
import type { Place } from './nav-history';
import { attachFile, slashMenu } from './slash-menu';
import { tagRowSlot } from './tag-row';
import { blankHint } from './blank-hint';
import { noteTitle, titleLine } from './note-title';
import { smartTab } from './smart-tab';
import { compactBlankLines } from './blank-lines';
import { nativeTextInput } from './native-text-input';
import { uploadConfirmation } from './upload-confirm';
import { problem } from './types';
import './blocks.css';

const highlighting = HighlightStyle.define([
  { tag: tags.heading1, class: 'md-h1' },
  { tag: [tags.heading2, tags.heading3], class: 'md-heading' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'md-heading-text' },
  { tag: tags.strong, class: 'md-strong' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent)' },
  { tag: tags.monospace, color: 'var(--code-ink)', fontFamily: 'var(--mono)' },
  { tag: [tags.quote, tags.processingInstruction, tags.meta], color: 'var(--ink-muted)' },
]);
const sourceAppearance = [drawSelection(), highlightActiveLine()];

function isPlainLine(element: Element | null | undefined) {
  return element?.className === 'cm-line'
    && (element.childElementCount === 0
      || (element.childElementCount === 1 && element.firstElementChild?.tagName === 'BR'));
}

export { finishImageUpload, insertImageUploadPlaceholder, resolveImageUploadPlaceholder } from './editor-upload';

/** Text worth pasting as text even though the clipboard also offers a picture of it (Excel, Word, Keynote). */
function richClipboardText(data: DataTransfer | null) {
  const text = data?.getData('text/plain') ?? '';
  if (!data || !text.trim()) return false;
  const types = Array.from(data.types);
  if (types.includes('text/rtf') || types.includes('application/rtf')) return true;
  // A copied web image arrives as a bare <img>; a copied table or paragraph has words in it.
  return data.getData('text/html').replace(/<[^>]*>/g, '').trim().length > 0;
}

/** Files carried by a paste or a drop. Images come first, so a screenshot with a stray file is still a screenshot. */
function droppedFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  let files = Array.from(data.files);
  if (!files.length) files = Array.from(data.items).flatMap(item => item.kind === 'file' ? item.getAsFile() ?? [] : []);
  return files.sort((a, b) => Number(b.type.startsWith('image/')) - Number(a.type.startsWith('image/')));
}

const carriesFiles = (data: DataTransfer | null | undefined) => Array.from(data?.items ?? []).some(item => item.kind === 'file');

/** Asks for any file; resolves null when the dialog is dismissed. */
function pickFile() {
  return new Promise<File | null>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.style.display = 'none';
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => finish(null), { once: true });
    document.body.append(input);
    input.click();
  });
}

// Where each note was left, so coming back to it does not start again at the top.
const places = new Map<string, Place>();
const defaultCarets = new WeakSet<EditorView>();
const placeKey = (session: string, path: string) => session + '\0' + path;

/** Where the caret and the scroll position of an editor are now. */
export function placeOf(view: EditorView): Place {
  const { anchor, head } = view.state.selection.main;
  return { anchor, head, top: view.lineBlockAtHeight(view.scrollDOM.scrollTop).from, defaultCaret: defaultCarets.has(view) };
}

/** Where the editor of a note opens next time: the place it was left at. */
export function restorePlace(session: string, path: string, place: Place) {
  const key = placeKey(session, path);
  places.delete(key);
  places.set(key, place);
  if (places.size > 200) places.delete(places.keys().next().value!);
}

const rememberPlace = (session: string, path: string, view: EditorView) => restorePlace(session, path, placeOf(view));

function insideCode(state: EditorState, at: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, -1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') return true;
  }
  return false;
}

/** Puts text in place of the selection as one undo step of its own. */
function pasteText(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), {
    userEvent: 'input.paste', annotations: isolateHistory.of('full'), scrollIntoView: true,
  });
}

/**
 * Markdown for a paste that carries formatting (a web page, Word, a WeChat article), or null when
 * the plain text is the right paste: a copy from a code editor, a paste into code, nothing but an image.
 */
function richPaste(view: EditorView, data: DataTransfer) {
  if (!richClipboardText(data) || Array.from(data.types).includes('vscode-editor-data')) return null;
  const { main } = view.state.selection;
  if (insideCode(view.state, main.from) || insideCode(view.state, main.to)) return null;
  return htmlToMarkdown(data.getData('text/html'));
}

/** ⌘⇧V: the clipboard's plain text, whatever else it holds. */
function pastePlain(view: EditorView) {
  if (view.state.readOnly || view.composing) return true;
  void desktop.pasteText().then(text => {
    if (text && !view.state.readOnly && !view.composing) pasteText(view, text.replace(/\r\n?/g, '\n'));
  }).catch(() => {});
  return true;
}

// Marks the transactions that write an open block back into the note.
const blockWrite = Annotation.define<boolean>();

const formatKeys = [
  { key: 'Mod-b', run: (view: EditorView) => { applyMarkdown(view, 'bold'); return true; } },
  { key: 'Mod-i', run: (view: EditorView) => { applyMarkdown(view, 'italic'); return true; } },
  { key: 'Mod-Shift-x', run: (view: EditorView) => { applyMarkdown(view, 'strike'); return true; } },
  { key: 'Mod-Shift-v', run: pastePlain },
];

// ⌘[ and ⌘] (Alt+← and Alt+→ elsewhere) go back and forward between notes; Tab and Shift+Tab indent.
const historyKeys = new Set(mac ? ['Mod-[', 'Mod-]'] : ['Mod-[', 'Mod-]', 'Alt-ArrowLeft', 'Alt-ArrowRight']);

const editingKeys = defaultKeymap.flatMap(binding => {
  const { key, shift } = binding;
  if (key && historyKeys.has(key)) return shift ? [{ ...binding, run: undefined }] : [];
  if (!native || !mac || !shift || (key !== 'ArrowUp' && key !== 'ArrowDown')) return [binding];
  return [
    { ...binding, shift: undefined },
    { key: 'Shift-' + key, run(view: EditorView) {
      if (view.dom.closest('.live-editor')) {
        const { node } = view.domAtPos(view.state.selection.main.head);
        const line = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line');
        const next = key === 'ArrowDown' ? line?.nextElementSibling : line?.previousElementSibling;
        // Let WebKit extend ordinary text selections without scanning character rectangles.
        if (isPlainLine(line) && isPlainLine(next)) return false;
      }
      shift(view);
      return true;
    } },
  ];
});

function editorLanguage() {
  return [
    EditorState.phrases.of(editorPhrases()),
    blankHint(t('editor.bodyPlaceholder')),
    EditorView.contentAttributes.of({ 'aria-label': t('editor.bodyLabel'), spellcheck: 'false', autocapitalize: 'off' }),
  ];
}

export const Editor = memo(function Editor({ text, readOnly, visible, focus, source, session, path, attach, change, canInsertUpload, onLink, notify, onBlockEditing, save, status, saveIssue, catalog, tagRow }: {
  text: string;
  readOnly: boolean;
  visible: boolean;
  focus: boolean | 'resume';
  source: boolean;
  session: string;
  path: string;
  attach: (view: EditorView | null) => void;
  change: (view: EditorView) => void;
  canInsertUpload?: (view: EditorView, session: string, path: string) => boolean;
  onLink: (target: string, wiki: boolean) => void;
  notify: (message: string) => void;
  onBlockEditing: (finish: (() => boolean) | null) => void;
  save: () => Promise<void>;
  status: MessageKey | '';
  saveIssue?: string;
  /** The library, for `[[` and `#` completion. */
  catalog: () => CompletionCatalog | null;
  /** Drawn under the note's title in the live view. */
  tagRow?: ReactNode;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const locale = useLocale();
  const appliedLocale = useRef(locale);
  const language = useRef(new Compartment());
  const lock = useRef(new Compartment());
  const appearance = useRef(new Compartment());
  const presentation = useRef<Extension | null>(null);
  const blockRange = useRef<{ from: number; to: number; text: string } | null>(null);
  // One visit to a block: its writes share a timestamp so undo treats them as a single step.
  const blockSession = useRef<{ time: number; first: boolean } | null>(null);
  const writingBlock = useRef(false);
  const [activeBlock, setActiveBlock] = useState<NoteBlock | null>(null);
  const [dragging, setDragging] = useState<'image' | 'file' | null>(null);
  const [tagHost, setTagHost] = useState<HTMLElement | null>(null);
  const dragDepth = useRef(0);
  const loadImage = useCallback((target: string) => attachmentUrl(session, path, target), [session, path]);
  const initial = useRef({ text, readOnly, source, session, path });
  // A rename keeps the editor mounted; attachments must resolve against the new path.
  initial.current.session = session;
  initial.current.path = path;
  const events = useRef({ attach, change, onLink, notify, catalog });
  events.current = { attach, change, onLink, notify, catalog };
  const pickImage = useCallback(async () => {
    try { return await desktop.pickImage(session, path, message => events.current.notify(message)); }
    catch (error) { events.current.notify(problem(error).message); return null; }
  }, [session, path]);
  const saveImage = useCallback(async (file: Blob, name?: string) => {
    try { return await desktop.saveImage(session, path, file, name, message => events.current.notify(message)); }
    catch (error) { events.current.notify(problem(error).message); return null; }
  }, [session, path]);
  const uploader = useRef<UploadHandlers>(null!);
  uploader.current = {
    async saveImage(file, local) {
      try { return await desktop.saveImage(session, path, file, file.name, message => events.current.notify(message), local); }
      catch (error) { events.current.notify(problem(error).message); return null; }
    },
    async saveFile(file) {
      try { return await desktop.saveFile(session, path, file, file.name); }
      catch (error) { events.current.notify(problem(error).message); return null; }
    },
    remote: uploadConfirmation,
    live: () => !!view.current,
    canInsert: editor => canInsertUpload?.(editor, session, path) ?? true,
    notify: message => events.current.notify(message),
  };

  useLayoutEffect(() => {
    let compositionChanged = false;
    let frame = 0;
    function openBlock(editor: EditorView, from: number, to: number) {
      if (editor.state.readOnly || editor.composing) return;
      const text = editor.state.sliceDoc(from, to);
      const block = readBlockSource(text);
      if (block) {
        blockRange.current = { from, to, text };
        blockSession.current = { time: Date.now(), first: true };
        setActiveBlock(block);
      }
    }
    const place = places.get(placeKey(initial.current.session, initial.current.path));
    const length = initial.current.text.length;
    const bodyStart = initial.current.source ? 0 : frontmatterEnd(initial.current.text);
    // In front of the hidden `# ` of the title the caret would type outside it: start at its end.
    const titleText = /^#(?:[ \t]+[^\n]*|)(?=\n|$)/.exec(initial.current.text.slice(bodyStart));
    const startAt = titleText && !initial.current.source ? bodyStart + titleText[0].length : bodyStart;
    presentation.current = [
      noteTitle(),
      compactBlankLines,
      liveMarkdown({
        loadImage: target => attachmentUrl(initial.current.session, initial.current.path, target),
        follow: (target, wiki) => events.current.onLink(target, wiki),
        openBlock,
      }),
      slashMenu(openBlock, [linkCompletion(() => events.current.catalog()), tagCompletion(() => events.current.catalog())]),
      attachFile.of(editor => {
        void pickFile().then(file => {
          if (file && view.current === editor && !editor.state.readOnly) {
            void uploadFiles(editor, [file], undefined, { ...uploader.current, live: () => view.current === editor });
          }
        });
      }),
      tagRowSlot((element, present) => setTagHost(previous => present ? element : previous === element ? null : previous)),
    ];
    const editor = new EditorView({
      parent: mount.current!,
      scrollTo: place ? EditorView.scrollIntoView(Math.min(place.top, length), { y: 'start' }) : undefined,
      state: EditorState.create({
        doc: initial.current.text,
        selection: place ? EditorSelection.single(Math.min(place.anchor, length), Math.min(place.head, length))
          : EditorSelection.single(startAt),
        extensions: [
          history({ joinToEvent: (transaction, adjacent) => adjacent || transaction.annotation(blockWrite) === true }),
          indentOnInput(), bracketMatching(), uploadField, pendingEmphasis,
          markdown({ extensions: [GFM, wikiLinks] }),
          language.current.of(editorLanguage()),
          syntaxHighlighting(highlighting), search({ top: true, createPanel: createNoteSearchPanel }),
          EditorView.lineWrapping,
          lock.current.of(EditorState.readOnly.of(initial.current.readOnly)),
          appearance.current.of(initial.current.source ? sourceAppearance : presentation.current),
          nativeTextInput,
          keymap.of([...formatKeys, ...editingKeys, ...historyKeymap, ...noteSearchKeymap, smartTab]),
          EditorView.updateListener.of(update => {
            if (update.selectionSet || update.docChanged) defaultCarets.delete(update.view);
            if (!update.docChanged) return;
            // Text can change around an open block (an upload finishing above it): follow the block.
            const range = blockRange.current;
            if (range && !writingBlock.current) {
              const from = update.changes.mapPos(range.from, 1);
              blockRange.current = { ...range, from, to: Math.max(from, update.changes.mapPos(range.to, -1)) };
            }
            if (update.view.compositionStarted) {
              compositionChanged = true;
            } else {
              compositionChanged = false;
              events.current.change(update.view);
            }
          }),
          EditorView.domEventHandlers({
            paste(event, editor) {
              if (editor.state.readOnly) return false;
              const url = event.clipboardData?.getData('text/plain').trim() ?? '';
              const { main } = editor.state.selection;
              const selected = editor.state.sliceDoc(main.from, main.to);
              // Pasting an address over selected words links them instead of replacing them.
              if (/^https?:\/\/\S+$/i.test(url) && selected.trim() && !/[\n\[\]]/.test(selected) && !/^https?:\/\//i.test(selected.trim())
                && editor.state.selection.ranges.length === 1) {
                event.preventDefault();
                const insert = '[' + selected + '](' + url + ')';
                editor.dispatch({
                  changes: { from: main.from, to: main.to, insert },
                  selection: { anchor: main.from + insert.length },
                  userEvent: 'input.paste',
                });
                return true;
              }
              const markdown = event.clipboardData && richPaste(editor, event.clipboardData);
              if (markdown) {
                event.preventDefault();
                pasteText(editor, markdown);
                return true;
              }
              if (richClipboardText(event.clipboardData)) return false;
              const files = droppedFiles(event.clipboardData);
              if (!files.length) return false;
              event.preventDefault();
              void uploadFiles(editor, files, undefined, { ...uploader.current, live: () => view.current === editor });
              return true;
            },
            dragover(event) {
              if (!carriesFiles(event.dataTransfer)) return false;
              event.preventDefault();
              return true;
            },
            drop(event, editor) {
              setDragging(null);
              dragDepth.current = 0;
              if (editor.state.readOnly) return false;
              const files = droppedFiles(event.dataTransfer);
              if (!files.length) return false;
              event.preventDefault();
              const at = editor.posAtCoords({ x: event.clientX, y: event.clientY }) ?? editor.state.selection.main.to;
              void uploadFiles(editor, files, at, { ...uploader.current, live: () => view.current === editor });
              return true;
            },
          }),
          EditorView.domEventObservers({
            focus(event, view) {
              // Tab can initially put the DOM caret before hidden front matter. Sync it before the first input.
              if (event.target === view.contentDOM && !view.composing) view.focus();
            },
            compositionend(_, view) {
              cancelAnimationFrame(frame);
              frame = requestAnimationFrame(() => {
                if (compositionChanged && !view.compositionStarted) {
                  compositionChanged = false;
                  events.current.change(view);
                }
              });
            },
          }),
        ],
      }),
    });
    // Browsing a note doesn't place a caret. Keep that distinction across visits and history.
    // A title followed only by its final newline still opens for naming.
    if ((!place || place.defaultCaret) && (titleText ? length > startAt + 1 && titleText[0].slice(1).trim() : length > startAt)) {
      defaultCarets.add(editor);
    }
    view.current = editor;
    events.current.attach(editor);
    return () => {
      cancelAnimationFrame(frame);
      rememberPlace(initial.current.session, initial.current.path, editor);
      events.current.attach(null);
      editor.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || appliedLocale.current === locale) return;
    appliedLocale.current = locale;
    const scroll = editor.scrollSnapshot();
    // A phrase change redraws CodeMirror's UI using the same document, selection and history.
    closeCompletion(editor);
    editor.dispatch({ effects: language.current.reconfigure(editorLanguage()) });
    editor.dispatch({ effects: scroll });
  }, [locale]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: lock.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useLayoutEffect(() => {
    if (!presentation.current) return;
    view.current?.dispatch({ effects: appearance.current.reconfigure(source ? sourceAppearance : presentation.current) });
  }, [source]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!visible || !editor) return;
    editor.requestMeasure();
    // Continue a short note at the end. In a long note keep the paragraph the reader was looking at.
    if (focus === 'resume' && defaultCarets.has(editor) && !source) {
      const { scrollTop, scrollHeight, clientHeight } = editor.scrollDOM;
      const title = titleLine(editor.state);
      const start = title ? title.to + 1 : editor.state.selection.main.head;
      const anchor = scrollHeight <= clientHeight ? editor.state.doc.length
        : Math.max(start, editor.lineBlockAtHeight(scrollTop).from);
      editor.dispatch({ selection: { anchor } });
    }
    if (focus) editor.focus();
  }, [visible, focus]);

  function closeBlock() {
    const range = blockRange.current;
    blockRange.current = null;
    blockSession.current = null;
    setActiveBlock(null);
    requestAnimationFrame(() => {
      const editor = view.current;
      if (!editor) return;
      if (activeBlock?.kind === 'board' && range && editor.state.sliceDoc(range.to, range.to + 1) === '\n') {
        editor.dispatch({ selection: { anchor: range.to + 1 }, scrollIntoView: true });
      }
      editor.requestMeasure();
      editor.focus();
    });
  }

  function writeBlock(block: NoteBlock) {
    const editor = view.current;
    const range = blockRange.current;
    if (!editor || !range || editor.state.readOnly || editor.state.sliceDoc(range.from, range.to) !== range.text) {
      notify(t('editor.noteChangedReopenBlock'));
      return false;
    }
    const insert = blockSource(block);
    if (insert.length > maxBlockSource) { notify(t('editor.blockHasReachedItsSizeLimitRemove')); return false; }
    if (insert !== range.text) {
      // Send only the part that differs: the history then keeps a small patch, not a copy of the block.
      const old = range.text;
      const limit = Math.min(old.length, insert.length);
      let same = 0;
      while (same < limit && old.charCodeAt(same) === insert.charCodeAt(same)) same++;
      let oldEnd = old.length, newEnd = insert.length;
      while (oldEnd > same && newEnd > same && old.charCodeAt(oldEnd - 1) === insert.charCodeAt(newEnd - 1)) { oldEnd--; newEnd--; }
      const high = (code: number) => code >= 0xd800 && code <= 0xdbff, low = (code: number) => code >= 0xdc00 && code <= 0xdfff;
      if (same > 0 && high(old.charCodeAt(same - 1))) same--;
      if (oldEnd < old.length && low(old.charCodeAt(oldEnd))) { oldEnd++; newEnd++; }
      const changes = [{ from: range.from + same, to: range.from + oldEnd, insert: insert.slice(same, newEnd) }];
      if (block.kind === 'board' && range.to === editor.state.doc.length) changes.push({ from: range.to, to: range.to, insert: '\n' });
      const session = blockSession.current ?? { time: Date.now(), first: true };
      const annotations: Annotation<unknown>[] = [blockWrite.of(true), Transaction.time.of(session.time)];
      if (session.first) annotations.push(isolateHistory.of('before'));
      session.first = false;
      writingBlock.current = true;
      try { editor.dispatch({ changes, annotations }); }
      finally { writingBlock.current = false; }
      blockRange.current = { from: range.from, to: range.from + insert.length, text: insert };
    }
    return true;
  }

  // During a drag only the types of the files can be read, not the files.
  const dragKind = (items: DataTransferItemList | undefined) => {
    const files = Array.from(items ?? []).filter(item => item.kind === 'file');
    return !files.length ? null : files.every(item => item.type.startsWith('image/')) ? 'image' : 'file';
  };

  return <>
    <div className="editor-shell" hidden={!visible}
      onDragEnter={event => {
        const kind = dragKind(event.dataTransfer?.items);
        if (readOnly || !kind) return;
        dragDepth.current++;
        setDragging(kind);
      }}
      onDragLeave={() => {
        if (dragDepth.current <= 0) return;
        dragDepth.current--;
        if (dragDepth.current === 0) setDragging(null);
      }}
      onDrop={() => {
        dragDepth.current = 0;
        setDragging(null);
      }}>
      {source && tagRow && <div className="source-tag-row">{tagRow}</div>}
      <div className={'editor-mount' + (source ? '' : ' live-editor')} ref={mount} />
      {dragging && !readOnly && <div className="editor-drop-overlay" aria-hidden="true">
        <span>{dragging === 'file' ? t('editor.dropSaveFileLibraryAndInsertLink')
          : loadImageBedConfig().provider !== 'local' ? t('editor.dropUploadImage') : t('editor.dropInsertImage')}</span>
      </div>}
    </div>
    {tagHost && tagRow && !source && createPortal(tagRow, tagHost)}
    {activeBlock && visible && !source &&
      <BlockWorkspace block={activeBlock} onReturn={closeBlock} write={writeBlock} save={save} status={status} saveIssue={saveIssue}
        onSession={onBlockEditing} loadImage={loadImage} pickImage={pickImage} saveImage={saveImage} />
    }
  </>;
});

type Format = 'bold' | 'italic' | 'strike' | 'heading' | 'list' | 'task' | 'quote' | 'code' | 'link';

// Empty delimiter pairs become Markdown emphasis only after the first character is typed.
const formatAtCaret = Annotation.define<boolean>();
const pendingEmphasis = StateField.define<boolean>({
  create: () => false,
  update: (active, tr) => tr.annotation(formatAtCaret) ?? (tr.docChanged || tr.selection ? false : active),
});

function adjacentEmphasis(state: EditorState, range: { from: number; to: number }, kind: 'bold' | 'italic') {
  let before = 0, after = 0;
  while (before < 3 && range.from > before && state.sliceDoc(range.from - before - 1, range.from - before) === '*') before++;
  while (after < 3 && state.sliceDoc(range.to + after, range.to + after + 1) === '*') after++;
  const stars = Math.min(before, after), size = kind === 'bold' ? 2 : 1;
  if (kind === 'bold' ? stars < 2 : stars % 2 !== 1) return null;
  return { container: null, start: { from: range.from - size, to: range.from }, end: { from: range.to, to: range.to + size } };
}

/** The enclosing Markdown delimiter pair, including nested asterisks and underscores. */
export function emphasisAt(state: EditorState, range: { from: number; to: number }, kind: 'bold' | 'italic') {
  if (range.from === range.to && state.field(pendingEmphasis, false) && !insideCode(state, range.from)) {
    const empty = adjacentEmphasis(state, range, kind);
    if (empty) return empty;
  }
  const name = kind === 'bold' ? 'StrongEmphasis' : 'Emphasis';
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(range.from, 1); node; node = node.parent) {
    if (node.name !== name) continue;
    const start = node.firstChild, end = node.lastChild;
    if (!start || !end || start.to > range.from || range.to > end.from) continue;
    // In ***text*** either style can be split as the innermost delimiter.
    const inner = start.nextSibling;
    if (inner?.name === 'StrongEmphasis' && inner.from === start.to && inner.to === end.from
      && inner.firstChild && inner.lastChild && inner.firstChild.to <= range.from && range.to <= inner.lastChild.from
      && state.sliceDoc(start.from, inner.firstChild.to) === state.sliceDoc(start.from, start.to).repeat(3)) {
      return { container: inner, start: { from: inner.firstChild.to - 1, to: inner.firstChild.to }, end: { from: inner.lastChild.from, to: inner.lastChild.from + 1 } };
    }
    return { container: node, start, end };
  }
  return null;
}

export function applyMarkdown(view: EditorView | null, kind: Format) {
  if (!view || view.composing || view.state.readOnly) return;
  const { state } = view;
  if (kind === 'bold' || kind === 'italic') {
    const size = kind === 'bold' ? 2 : 1;
    const marker = '*'.repeat(size);
    view.dispatch(state.changeByRange(range => {
      const pair = emphasisAt(state, range, kind) ?? adjacentEmphasis(state, range, kind);
      if (pair) {
        const opening = { from: pair.start.from, to: pair.start.to }, closing = { from: pair.end.from, to: pair.end.to };
        // Keep the rest of a formatted run when only part of its text was selected.
        if (!range.empty && (range.from > opening.to || range.to < closing.from)) {
          // A cut through a link or another inline token must leave that token intact.
          const first = pair.container?.childAfter(range.from), last = pair.container?.childBefore(range.to);
          const leftEdge = first && first.from < range.from ? first.from : range.from;
          const rightEdge = last && last.to > range.to ? last.to : range.to;
          const left = state.sliceDoc(opening.to, leftEdge).trimEnd();
          const right = state.sliceDoc(rightEdge, closing.from).trimStart();
          const from = opening.to + left.length, to = closing.from - right.length;
          const changes = state.changes([
            { ...opening, insert: left ? marker : '' }, ...(left ? [{ from, insert: marker }] : []),
            ...(right ? [{ from: to, insert: marker }] : []), { ...closing, insert: right ? marker : '' },
          ]);
          const start = changes.mapPos(range.from, 1);
          return { changes, range: EditorSelection.range(start + range.anchor - range.from, start + range.head - range.from) };
        }
        const changes = state.changes([opening, closing]);
        return { changes, range: range.map(changes) };
      }
      return {
        changes: [{ from: range.from, insert: marker }, { from: range.to, insert: marker }],
        range: EditorSelection.range(range.anchor + size, range.head + size),
      };
    }), { annotations: formatAtCaret.of(state.selection.ranges.every(range => range.empty)) });
    view.focus();
    return;
  }
  if (kind === 'heading' || kind === 'list' || kind === 'task' || kind === 'quote') {
    const range = state.selection.main;
    const start = state.doc.lineAt(range.from).number;
    const end = state.doc.lineAt(range.to > range.from ? range.to - 1 : range.to).number;
    const changes = [];
    for (let number = start; number <= end; number++) {
      const line = state.doc.line(number);
      const heading = line.text.match(/^#{1,6}[ \t]+/)?.[0];
      const task = line.text.match(/^[-*+] \[[ xX]\] /)?.[0];
      const bullet = task ? undefined : line.text.match(/^[-*+] /)?.[0];
      const quote = line.text.match(/^> ?/)?.[0];
      // Pressing a button again takes the mark off; a different mark of the same family is swapped.
      const [remove, insert] = kind === 'heading' ? [heading ?? '', heading === '## ' ? '' : '## ']
        : kind === 'list' ? [task ?? bullet ?? '', bullet ? '' : '- ']
          : kind === 'task' ? [task ?? bullet ?? '', task ? '' : '- [ ] ']
            : [quote ?? '', quote ? '' : '> '];
      if (remove !== insert) changes.push({ from: line.from, to: line.from + remove.length, insert });
    }
    if (changes.length) view.dispatch({ changes, userEvent: 'input' });
    view.focus();
    return;
  }
  const wrappers = { strike: ['~~', '~~'], code: ['\x60', '\x60'], link: ['[', '](https://)'] } as const;
  {
    const [before, after] = wrappers[kind];
    view.dispatch(view.state.changeByRange(range => {
      const text = view.state.sliceDoc(range.from, range.to);
      const exact = view.state.sliceDoc(Math.max(0, range.from - before.length), range.from) === before
        && view.state.sliceDoc(range.to, range.to + after.length) === after;
      const insert = exact ? text : before + text + after;
      const from = exact ? range.from - before.length : range.from;
      const to = exact ? range.to + after.length : range.to;
      const cursor = from + (exact ? 0 : before.length);
      return {
        changes: { from, to, insert },
        range: EditorSelection.range(cursor, cursor + text.length),
      };
    }));
  }
  view.focus();
}
