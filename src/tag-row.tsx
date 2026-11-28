import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { isolateHistory } from '@codemirror/commands';
import { StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { Plus } from 'lucide-react';
import { CloseIcon, TagIcon } from './icons';
import { mac } from './desktop';
import { watchEditor } from './editor-watch';
import { frontMatterTags, setFrontMatterTags } from './front-matter-tags';
import { fuzzyScore } from './link-complete';
import { frontmatterEnd } from './live-markdown';
import { titleLine } from './note-title';

class HostWidget extends WidgetType {
  private layers = new WeakMap<HTMLElement, { host: HTMLElement; size: ResizeObserver }>();
  constructor(readonly onHost: (element: HTMLElement, present: boolean) => void) { super(); }
  eq() { return true; }
  toDOM(view: EditorView) {
    const host = document.createElement('div');
    host.className = 'cm-tag-row-host';
    host.contentEditable = 'false';
    if (!mac || !CSS.supports('top: anchor(top)') || !CSS.supports('width: anchor-size(width)')) {
      queueMicrotask(() => { if (host.isConnected) this.onHost(host, true); });
      return host;
    }

    // WebKit includes controls inside the editable in its IME context queries.
    // Keep their place in the document and draw the controls in the same scroller.
    const slot = document.createElement('div');
    const anchor = '--note-tags-' + (++nextAnchor);
    slot.style.setProperty('anchor-name', anchor);
    host.style.setProperty('position-anchor', anchor);
    host.classList.add('cm-tag-row-layer');
    const size = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0]?.blockSize ?? host.getBoundingClientRect().height;
      if (slot.style.height !== height + 'px') {
        slot.style.height = height + 'px';
        view.requestMeasure();
      }
    });
    this.layers.set(slot, { host, size });
    queueMicrotask(() => {
      if (!slot.isConnected) return;
      view.scrollDOM.append(host);
      size.observe(host, { box: 'border-box' });
      this.onHost(host, true);
    });
    return slot;
  }
  destroy(slot: HTMLElement) {
    const layer = this.layers.get(slot);
    if (layer) {
      layer.size.disconnect();
      layer.host.remove();
    }
    this.onHost(layer?.host ?? slot, false);
  }
  ignoreEvent() { return true; }
}
let nextAnchor = 0;

/** Where the row goes: under the title line, or at the top of the body when the note has no title. */
function slotAt(state: EditorState) {
  const title = titleLine(state);
  if (title) return { at: title.to, side: 1 };
  const start = /^---[ \t]*$/.test(state.doc.line(1).text) ? frontmatterEnd(state.sliceDoc(0, 8192)) : 0;
  return { at: Math.min(start, state.doc.length), side: -1 };
}

/** A place in the live editor, under the title, where the tag row is drawn. */
export function tagRowSlot(onHost: (element: HTMLElement, present: boolean) => void): Extension {
  const widget = new HostWidget(onHost);
  const build = (state: EditorState) => {
    const { at, side } = slotAt(state);
    return Decoration.set(Decoration.widget({ widget, block: true, side }).range(at));
  };
  // Placed afresh on every change, never mapped: a widget after the title's end would be carried
  // along by text typed at that end (Enter, then the body), and the row would trail the caret.
  return StateField.define<DecorationSet>({
    create: build,
    update: (value, transaction) => transaction.docChanged ? build(transaction.state) : value,
    provide: field => EditorView.decorations.from(field),
  });
}

/** Dispatched on `window` to open the tag field of the note on screen. */
export const addTagEvent = 'nolora:add-tag';

/** The start of the note, where its front matter is. */
const head = (view: EditorView | null) => view ? view.state.doc.sliceString(0, Math.min(view.state.doc.length, 8192)) : '';

const cleanTag = (text: string) => text.trim().replace(/^#+/, '').replace(/\s+/g, '-').replace(/[,\[\]]/g, '');

/**
 * The note's tags as chips. Tags in the front matter can be removed and new ones are added there;
 * tags written in the body (`#标签`) show too but are edited in the text.
 */
export function TagRow({ view, tags, known, writable, onOpenTag }: {
  view: () => EditorView | null; tags: string[]; known: [string, number][]; writable: boolean; onOpenTag: (tag: string) => void;
}) {
  const [listed, setListed] = useState<string[]>(() => frontMatterTags(head(view())));
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [chosen, setChosen] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  // 「添加标签」 in the note menu asks the row to open its field.
  useEffect(() => {
    const open = () => { if (writable) setAdding(true); };
    window.addEventListener(addTagEvent, open);
    return () => window.removeEventListener(addTagEvent, open);
  }, [writable]);

  useEffect(() => {
    const editor = view();
    if (!editor) return;
    let timer = 0;
    const read = () => setListed(previous => {
      const next = frontMatterTags(head(editor));
      return next.join('\n') === previous.join('\n') ? previous : next;
    });
    read();
    const stop = watchEditor(editor, update => {
      if (!update.docChanged) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(read, 300);
    });
    return () => { stop(); window.clearTimeout(timer); };
    // The row belongs to one editor; it is remounted with the next one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shown = useMemo(() => [...new Set([...listed, ...tags])], [listed, tags]);
  const term = cleanTag(draft).normalize('NFC').toLowerCase();
  const suggestions = useMemo(() => !adding ? [] : known.flatMap(([tag, count]) => {
    const score = fuzzyScore(term, tag.normalize('NFC').toLowerCase());
    return score < 0 || shown.includes(tag) ? [] : [{ tag, count, score }];
  }).sort((a, b) => a.score - b.score || b.count - a.count).slice(0, 8), [adding, known, term, shown]);

  function write(next: string[]) {
    const editor = view();
    if (!editor || editor.state.readOnly || editor.composing) return;
    const edit = setFrontMatterTags(head(editor), next);
    editor.dispatch({ changes: edit, userEvent: 'input.tags', annotations: isolateHistory.of('full') });
    setListed(next);
  }

  function add(tag: string) {
    const value = cleanTag(tag);
    if (value && !listed.includes(value)) write([...listed, value]);
    setDraft('');
    setChosen(0);
    input.current?.focus();
  }

  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (suggestions.length) setChosen((chosen + (event.key === 'ArrowDown' ? 1 : suggestions.length - 1)) % suggestions.length);
    } else if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      add(suggestions[chosen] && (event.key === 'Enter' && (!term || suggestions[chosen].tag.toLowerCase().startsWith(term)))
        ? suggestions[chosen].tag : draft);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setAdding(false);
      setDraft('');
      view()?.focus();
    } else if (event.key === 'Backspace' && !draft && listed.length) {
      write(listed.slice(0, -1));
    }
  }

  if (!shown.length && !writable) return null;
  // Without tags the row stays out of sight until the pointer reaches it, like a page's 「添加图标」.
  return <div className={'note-tags' + (!shown.length && !adding ? ' is-empty' : '')} role="group" aria-label="标签">
    {shown.map(tag => <span key={tag} className="tag tag-chip">
      <button type="button" className="tag-chip-name" onClick={() => onOpenTag(tag)} title={'查看标签「' + tag + '」的笔记'}>
        <TagIcon size={12} />{tag}
      </button>
      {writable && listed.includes(tag) && <button type="button" className="tag-chip-remove" aria-label={'移除标签 ' + tag}
        onClick={() => write(listed.filter(item => item !== tag))}><CloseIcon size={11} /></button>}
    </span>)}
    {writable && (adding ? <span className="tag-add">
      <input ref={input} autoFocus value={draft} placeholder="添加标签" aria-label="添加标签" maxLength={60}
        role="combobox" aria-expanded={suggestions.length > 0} aria-autocomplete="list"
        onChange={event => { setDraft(event.target.value); setChosen(0); }} onKeyDown={keydown}
        onBlur={() => { if (draft.trim()) add(draft); setAdding(false); }} />
      {suggestions.length > 0 && <span className="tag-suggestions" role="listbox">
        {suggestions.map((item, index) => <button type="button" key={item.tag} role="option" aria-selected={index === chosen}
          onMouseDown={event => { event.preventDefault(); add(item.tag); }}>#{item.tag}<small>{item.count}</small></button>)}
      </span>}
    </span> : <button type="button" className="tag-add-button" onClick={() => setAdding(true)}>
      <Plus size={12} />{shown.length ? '' : '添加标签'}
    </button>)}
  </div>;
}
