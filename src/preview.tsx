import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { marked, Renderer } from 'marked';
import DOMPurify from 'dompurify';
import { CalendarDays, Hash, ListTree, X } from 'lucide-react';
import { attachmentUrl } from './attachment';
import { blockCard, observeAssets } from './block-card';
import { desktop } from './desktop';
import { exampleSession } from './examples';
import { blockLanguage, readBlock } from './note-blocks';
import { IconButton } from './ui';
import type { Note, Snapshot } from './types';
import { noteName, problem } from './types';

function escaped(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function exampleHtml(text: string) {
  const renderer = new Renderer();
  renderer.image = ({ href, text }) => '<img loading="lazy" data-asset="' + escaped(href) + '" alt="' + escaped(text) + '">';
  renderer.link = ({ href, tokens }) => {
    const wiki = href.startsWith('nolora-wiki:');
    return '<a href="#" data-wiki="' + wiki + '" data-link="' + escaped(wiki ? decodeURIComponent(href.slice(12)) : href)
      + '">' + renderer.parser.parseInline(tokens) + '</a>';
  };
  renderer.html = ({ text }) => escaped(text);
  return marked.parse(text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, path: string, title?: string) =>
      '[' + (title ?? path) + '](nolora-wiki:' + encodeURIComponent(path) + ')'), { renderer, async: false });
}

interface Rendered {
  title: string;
  html: string;
  headings: { id: string; text: string; level: number }[];
}

let previewQueue = Promise.resolve();

function headingId(text: string) {
  return text.toLowerCase().normalize('NFC').trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '');
}

function prepare(html: string, path: string): Rendered {
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(html, { FORBID_ATTR: ['src', 'srcset'], ADD_ATTR: ['loading'] });
  const first = template.content.firstElementChild;
  const title = first?.tagName === 'H1' ? first.textContent ?? noteName(path) : noteName(path);
  if (first?.tagName === 'H1') first.remove();
  const used = new Set<string>();
  const headings = [...template.content.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((heading, index) => {
    const text = heading.textContent ?? '';
    const slug = headingId(text) || 'heading';
    const id = used.has(slug) ? slug + '-' + index : slug;
    used.add(id);
    heading.id = id;
    return { id, text, level: Number(heading.tagName.slice(1)) };
  });
  template.content.querySelectorAll<HTMLImageElement>('img[data-asset]').forEach(image => {
    if (image.parentElement?.tagName === 'P' && image.parentElement.childNodes.length === 1) {
      image.parentElement.classList.add('image-block');
    }
  });
  template.content.querySelectorAll<HTMLElement>('pre > code.language-' + blockLanguage).forEach(code => {
    const block = readBlock(code.textContent ?? '');
    if (block) code.parentElement?.replaceWith(blockCard(block));
  });
  return { title, headings, html: template.innerHTML };
}

export function Preview({ session, snapshot, note, outline, onOutline, onTag, onLink, notify }: {
  session: string; snapshot: Snapshot; note?: Note; outline: boolean; onOutline: (value: boolean) => void;
  onTag: (tag: string) => void; onLink: (target: string, wiki: boolean) => Promise<void>; notify: (message: string) => void;
}) {
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const { path, text, editSeq } = snapshot;

  useEffect(() => {
    let current = true;
    previewQueue = previewQueue.then(async () => {
      if (!current) return;
      setError(null);
      try {
        const result = session === exampleSession ? exampleHtml(text) : (await desktop.render(session, path, editSeq, text)).html;
        if (current) setRendered(prepare(result, path));
      } catch (error) {
        if (current) setError(problem(error).message);
      }
    });
    return () => { current = false; };
  }, [session, path, editSeq, text, retry]);

  useEffect(() => {
    if (!rendered || !content.current) return;
    return observeAssets(content.current, target => attachmentUrl(session, path, target));
  }, [path, rendered, session]);

  function follow(event: MouseEvent) {
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
    if (!link) return;
    event.preventDefault();
    const target = link.dataset.link ?? link.getAttribute('href') ?? '';
    if (target.startsWith('#')) {
      let hash = target.slice(1);
      try { hash = decodeURIComponent(hash); } catch { return; }
      const id = headingId(hash);
      [...(content.current?.querySelectorAll<HTMLElement>('[id]') ?? [])].find(heading => heading.id === id || heading.id === hash)
        ?.scrollIntoView({ block: 'start' });
      return;
    }
    if (!target) return;
    void onLink(target, link.dataset.wiki === 'true').catch(error => notify(problem(error).message));
  }

  return <div className={'preview-layout' + (outline ? ' with-outline' : '')}>
    <article className="document">
      <h1 className="document-title">{rendered?.title ?? note?.title ?? noteName(path)}</h1>
      {note && <div className="document-meta">
        <span><CalendarDays size={14} />{new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' }).format(note.modified)}</span>
        {note.tags.length > 0 && <div className="document-tags">{note.tags.map(tag =>
          <button key={tag} className="tag" onClick={() => onTag(tag)}><Hash size={12} />{tag}</button>
        )}</div>}
      </div>}
      {error && <div className="preview-error">{error}<button className="button" onClick={() => setRetry(retry + 1)}>重试</button></div>}
      {rendered && <div className="prose" ref={content} onClick={follow} dangerouslySetInnerHTML={{ __html: rendered.html }} />}
      {rendered && !rendered.html && <p className="empty-preview">这篇笔记还是空的。</p>}
    </article>
    {outline && <aside className="outline-panel" aria-label="笔记大纲">
      <div className="outline-heading"><ListTree size={15} />大纲<IconButton label="关闭大纲" onClick={() => onOutline(false)}><X size={15} /></IconButton></div>
      {rendered?.headings.length ? rendered.headings.map(heading => <button key={heading.id}
        style={{ paddingInlineStart: 10 + Math.max(0, heading.level - 2) * 12 }}
        onClick={() => [...(content.current?.querySelectorAll<HTMLElement>('[id]') ?? [])]
          .find(node => node.id === heading.id)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>{heading.text}</button>)
        : <p>暂无小标题</p>}
    </aside>}
  </div>;
}
