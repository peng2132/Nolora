import { glideTo } from './editor-glide';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Compartment, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { frontmatterEnd } from './live-markdown';
import { scanOutline, sectionAt, type OutlineHeading } from './outline';

// The editor only reports changes while the panel is open: closing it empties this slot again.
const watcher = new Compartment();

function read(view: EditorView) {
  const { doc } = view.state;
  const skip = /^---[ \t]*$/.test(doc.line(1).text) ? frontmatterEnd(doc.sliceString(0, 8192)) : 0;
  return scanOutline(doc.iterLines(), skip);
}

/** The outline of the note being written, beside the editor. Mounted only while it is open. */
export function EditorOutline({ view: editor, header }: { view: () => EditorView | null; header: ReactNode }) {
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  const [active, setActive] = useState(-1);
  const live = useRef({ headings, stale: false });
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const view = editor();
    if (!view) return;
    let timer = 0, frame = 0;
    const locate = () => {
      frame = 0;
      const scroller = view.scrollDOM;
      const first = view.lineBlockAtHeight(scroller.scrollTop).from;
      const last = view.lineBlockAtHeight(scroller.scrollTop + scroller.clientHeight).to;
      const { head } = view.state.selection.main;
      // The caret's section while the caret is on screen; after scrolling away, the section at the top.
      setActive(sectionAt(live.current.headings,
        head >= first && head <= last ? head : view.lineBlockAtHeight(scroller.scrollTop + 48).from));
    };
    const scan = () => {
      timer = 0;
      live.current = { headings: read(view), stale: false };
      setHeadings(live.current.headings);
      locate();
    };
    const later = () => { if (!frame) frame = requestAnimationFrame(locate); };
    const listener = EditorView.updateListener.of(update => {
      if (update.docChanged) {
        live.current.stale = true;
        window.clearTimeout(timer);
        timer = window.setTimeout(scan, 240);
      } else if (update.selectionSet) later();
    });
    view.dispatch({ effects: watcher.get(view.state) ? watcher.reconfigure(listener) : StateEffect.appendConfig.of(watcher.of(listener)) });
    view.scrollDOM.addEventListener('scroll', later, { passive: true });
    scan();
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      view.scrollDOM.removeEventListener('scroll', later);
      // The editor may already be gone when its note was closed together with this panel.
      try { view.dispatch({ effects: watcher.reconfigure([]) }); } catch { /* destroyed */ }
    };
    // The panel is keyed by the editor it belongs to, so the view never changes under it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    panel.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function go(index: number) {
    const view = editor();
    if (!view || view.composing) return;
    const chosen = headings[index];
    // Typed since the last scan: the offsets on screen are old, so read them again before jumping.
    const list = live.current.stale ? read(view) : headings;
    const heading = list[index]?.text === chosen.text ? list[index]
      : list.find(item => item.text === chosen.text && item.level === chosen.level);
    if (!heading) return;
    view.dispatch({ selection: { anchor: Math.min(heading.to, view.state.doc.length) } });
    glideTo(view, Math.min(heading.from, view.state.doc.length));
    view.contentDOM.focus({ preventScroll: true });
  }

  const top = headings.reduce((level, heading) => Math.min(level, heading.level), 6);
  return <aside className="outline-panel editor-outline" aria-label="笔记大纲" ref={panel}>
    {header}
    {headings.length ? headings.map((heading, index) => <button type="button" key={index}
      aria-current={active === index ? 'location' : undefined}
      style={{ paddingInlineStart: 10 + (heading.level - top) * 12 }}
      onMouseDown={event => event.preventDefault()} onClick={() => go(index)}>{heading.text}</button>)
      : <p>暂无小标题</p>}
  </aside>;
}
