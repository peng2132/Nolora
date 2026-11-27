import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, keymap, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { GFM } from '@lezer/markdown';
import { attachmentUrl } from './attachment';
import { BlockWorkspace } from './block-workspace';
import { desktop, mac, native } from './desktop';
import { loadImageBedConfig } from './image-bed';
import { frontmatterEnd, liveMarkdown, wikiLinks } from './live-markdown';
import { blockSource, maxBlockSource, readBlockSource, type NoteBlock } from './note-blocks';
import { createNoteSearchPanel, editorPhrases } from './editor-search';
import { slashMenu } from './slash-menu';
import { problem } from './types';
import './blocks.css';

const highlighting = HighlightStyle.define([
  { tag: tags.heading1, class: 'md-h1' },
  { tag: [tags.heading2, tags.heading3], class: 'md-heading' },
  { tag: tags.strong, fontWeight: '680' },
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

export function insertImageMarkdown(view: EditorView, target: string, alt = '图片', at?: number) {
  const pos = at ?? view.state.selection.main.from;
  const end = at ?? view.state.selection.main.to;
  const cleanAlt = alt.replace(/[\[\]\r\n]/g, '').trim() || '图片';
  const line = view.state.doc.lineAt(pos);
  const needsNewline = pos > line.from && view.state.sliceDoc(line.from, pos).trim().length > 0;
  const text = (needsNewline ? '\n' : '') + `![${cleanAlt}](${target})\n`;
  view.dispatch({
    changes: { from: pos, to: end, insert: text },
    selection: { anchor: pos + text.length },
    userEvent: 'input',
  });
  view.focus();
}

export function insertImageUploadPlaceholder(view: EditorView, alt = '图片', at?: number): string {
  const token = `nolora-uploading://${crypto.randomUUID()}`;
  const pos = at ?? view.state.selection.main.from;
  const end = at ?? view.state.selection.main.to;
  const cleanAlt = alt.replace(/[\[\]\r\n]/g, '').trim() || '图片';
  const line = view.state.doc.lineAt(pos);
  const needsNewline = pos > line.from && view.state.sliceDoc(line.from, pos).trim().length > 0;
  const text = (needsNewline ? '\n' : '') + `![正在上传 ${cleanAlt}…](${token})\n`;
  view.dispatch({
    changes: { from: pos, to: end, insert: text },
    selection: { anchor: pos + text.length },
    userEvent: 'input',
  });
  view.focus();
  return token;
}

export function resolveImageUploadPlaceholder(view: EditorView, token: string, target: string | null, alt = '图片') {
  const doc = view.state.doc.toString();
  const marker = `(${token})`;
  const markerEnd = doc.indexOf(marker);
  if (markerEnd === -1) {
    if (target) insertImageMarkdown(view, target, alt);
    return;
  }
  const start = doc.lastIndexOf('![', markerEnd);
  if (start === -1) {
    if (target) insertImageMarkdown(view, target, alt);
    return;
  }
  const end = markerEnd + marker.length;
  const cleanAlt = alt.replace(/[\[\]\r\n]/g, '').trim() || '图片';
  if (target) {
    view.dispatch({
      changes: { from: start, to: end, insert: `![${cleanAlt}](${target})` },
      userEvent: 'input',
    });
  } else {
    const removeTo = doc[end] === '\n' ? end + 1 : end;
    view.dispatch({
      changes: { from: start, to: removeTo, insert: '' },
      userEvent: 'input',
    });
  }
}

function droppedImageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const file of Array.from(data.files)) {
    if (file.type.startsWith('image/')) files.push(file);
  }
  if (!files.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

const editingKeys = defaultKeymap.flatMap(binding => {
  const { key, shift } = binding;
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

export function Editor({ text, readOnly, visible, focus, source, session, path, attach, change, onLink, notify, onBlockEditing, save, status, saveIssue }: {
  text: string;
  readOnly: boolean;
  visible: boolean;
  focus: boolean;
  source: boolean;
  session: string;
  path: string;
  attach: (view: EditorView | null) => void;
  change: (view: EditorView) => void;
  onLink: (target: string, wiki: boolean) => void;
  notify: (message: string) => void;
  onBlockEditing: (finish: (() => boolean) | null) => void;
  save: () => Promise<void>;
  status: string;
  saveIssue?: string;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lock = useRef(new Compartment());
  const appearance = useRef(new Compartment());
  const presentation = useRef<Extension | null>(null);
  const blockRange = useRef<{ from: number; to: number; text: string } | null>(null);
  const [activeBlock, setActiveBlock] = useState<NoteBlock | null>(null);
  const [draggingImage, setDraggingImage] = useState(false);
  const dragDepth = useRef(0);
  const loadImage = useCallback((target: string) => attachmentUrl(session, path, target), [session, path]);
  const initial = useRef({ text, readOnly, source, session, path });
  const events = useRef({ attach, change, onLink, notify });
  events.current = { attach, change, onLink, notify };
  const pickImage = useCallback(async () => {
    try { return await desktop.pickImage(session, path, message => events.current.notify(message)); }
    catch (error) { events.current.notify(problem(error).message); return null; }
  }, [session, path]);
  const saveImage = useCallback(async (file: Blob, name?: string) => {
    try { return await desktop.saveImage(session, path, file, name, message => events.current.notify(message)); }
    catch (error) { events.current.notify(problem(error).message); return null; }
  }, [session, path]);
  const imageSaver = useRef(saveImage);
  imageSaver.current = saveImage;

  useLayoutEffect(() => {
    let compositionChanged = false;
    let frame = 0;
    function openBlock(editor: EditorView, from: number, to: number) {
      if (editor.state.readOnly || editor.composing) return;
      const text = editor.state.sliceDoc(from, to);
      const block = readBlockSource(text);
      if (block) {
        blockRange.current = { from, to, text };
        setActiveBlock(block);
      }
    }
    presentation.current = [
      liveMarkdown({
        loadImage: target => attachmentUrl(initial.current.session, initial.current.path, target),
        follow: (target, wiki) => events.current.onLink(target, wiki),
        openBlock,
      }),
      slashMenu(openBlock),
    ];
    const editor = new EditorView({
      parent: mount.current!,
      state: EditorState.create({
        doc: initial.current.text,
        selection: EditorSelection.single(initial.current.source ? 0 : frontmatterEnd(initial.current.text)),
        extensions: [
          history(), indentOnInput(), bracketMatching(),
          markdown({ extensions: [GFM, wikiLinks] }),
          EditorState.phrases.of(editorPhrases),
          syntaxHighlighting(highlighting), search({ top: true, createPanel: createNoteSearchPanel }), placeholder('写下你的第一个念头…'),
          EditorView.lineWrapping,
          lock.current.of(EditorState.readOnly.of(initial.current.readOnly)),
          appearance.current.of(initial.current.source ? sourceAppearance : presentation.current),
          EditorView.contentAttributes.of({ 'aria-label': '笔记正文', spellcheck: 'false', autocapitalize: 'off' }),
          keymap.of([...editingKeys, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.updateListener.of(update => {
            if (!update.docChanged) return;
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
              const files = droppedImageFiles(event.clipboardData);
              if (!files.length) return false;
              event.preventDefault();
              void (async () => {
                for (const file of files) {
                  const alt = file.name.replace(/\.[^.]+$/, '') || '截图';
                  const token = insertImageUploadPlaceholder(editor, alt);
                  const target = await imageSaver.current(file, file.name);
                  if (view.current === editor) {
                    resolveImageUploadPlaceholder(editor, token, target, alt);
                  }
                }
              })();
              return true;
            },
            dragover(event) {
              if (!Array.from(event.dataTransfer?.items ?? []).some(item => item.kind === 'file' && item.type.startsWith('image/'))) return false;
              event.preventDefault();
              return true;
            },
            drop(event, editor) {
              setDraggingImage(false);
              dragDepth.current = 0;
              if (editor.state.readOnly) return false;
              const files = droppedImageFiles(event.dataTransfer);
              if (!files.length) return false;
              event.preventDefault();
              let at = editor.posAtCoords({ x: event.clientX, y: event.clientY }) ?? editor.state.selection.main.to;
              const placeholders = files.map(file => {
                const alt = file.name.replace(/\.[^.]+$/, '') || '图片';
                const token = insertImageUploadPlaceholder(editor, alt, at);
                at = editor.state.selection.main.to;
                return { file, alt, token };
              });
              void (async () => {
                for (const item of placeholders) {
                  const target = await imageSaver.current(item.file, item.file.name);
                  if (view.current === editor) {
                    resolveImageUploadPlaceholder(editor, item.token, target, item.alt);
                  }
                }
              })();
              return true;
            },
          }),
          EditorView.domEventObservers({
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
    view.current = editor;
    events.current.attach(editor);
    return () => {
      cancelAnimationFrame(frame);
      events.current.attach(null);
      editor.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: lock.current.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);

  useLayoutEffect(() => {
    if (!presentation.current) return;
    view.current?.dispatch({ effects: appearance.current.reconfigure(source ? sourceAppearance : presentation.current) });
  }, [source]);

  useLayoutEffect(() => {
    if (!visible) return;
    view.current?.requestMeasure();
    if (focus) view.current?.focus();
  }, [visible, focus]);

  function closeBlock() {
    const range = blockRange.current;
    blockRange.current = null;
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
      notify('笔记已更新，请重新打开这个块');
      return false;
    }
    const insert = blockSource(block);
    if (insert.length > maxBlockSource) { notify('这个块已达到大小上限'); return false; }
    if (insert !== range.text) {
      const trailing = block.kind === 'board' && range.to === editor.state.doc.length ? '\n' : '';
      editor.dispatch({
        changes: { from: range.from, to: range.to, insert: insert + trailing },
        annotations: isolateHistory.of('full'),
        userEvent: 'input',
      });
      blockRange.current = { from: range.from, to: range.from + insert.length, text: insert };
    }
    return true;
  }

  function hasImageDrag(items: DataTransferItemList | undefined) {
    return Array.from(items ?? []).some(item => item.kind === 'file' && item.type.startsWith('image/'));
  }

  return <>
    <div className="editor-shell" hidden={!visible}
      onDragEnter={event => {
        if (readOnly || !hasImageDrag(event.dataTransfer?.items)) return;
        dragDepth.current++;
        setDraggingImage(true);
      }}
      onDragLeave={() => {
        if (dragDepth.current <= 0) return;
        dragDepth.current--;
        if (dragDepth.current === 0) setDraggingImage(false);
      }}
      onDrop={() => {
        dragDepth.current = 0;
        setDraggingImage(false);
      }}>
      <div className={'editor-mount' + (source ? '' : ' live-editor')} ref={mount} />
      {draggingImage && !readOnly && <div className="editor-drop-overlay" aria-hidden="true">
        <span>{loadImageBedConfig().provider !== 'local' ? '松开即可上传图片到图床' : '松开即可插入图片'}</span>
      </div>}
    </div>
    {activeBlock && visible && !source &&
      <BlockWorkspace block={activeBlock} onReturn={closeBlock} write={writeBlock} save={save} status={status} saveIssue={saveIssue}
        onSession={onBlockEditing} loadImage={loadImage} pickImage={pickImage} saveImage={saveImage} />
    }
  </>;
}

export function applyMarkdown(view: EditorView | null, kind: 'bold' | 'italic' | 'heading' | 'list' | 'task' | 'quote' | 'code' | 'link') {
  if (!view || view.composing || view.state.readOnly) return;
  const wrappers = { bold: ['**', '**'], italic: ['*', '*'], code: ['\x60', '\x60'], link: ['[', '](https://)'] } as const;
  if (kind === 'bold' || kind === 'italic' || kind === 'code' || kind === 'link') {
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
  } else {
    const prefixes = { heading: '## ', list: '- ', task: '- [ ] ', quote: '> ' };
    const before = prefixes[kind];
    const range = view.state.selection.main;
    const start = view.state.doc.lineAt(range.from).number;
    const end = view.state.doc.lineAt(range.to > range.from ? range.to - 1 : range.to).number;
    const changes = [];
    for (let line = start; line <= end; line++) {
      const current = view.state.doc.line(line);
      changes.push(current.text.startsWith(before)
        ? { from: current.from, to: current.from + before.length, insert: '' }
        : { from: current.from, to: current.from, insert: before });
    }
    view.dispatch({ changes });
  }
  view.focus();
}
