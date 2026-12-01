import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { marked, Renderer } from 'marked';
import DOMPurify from 'dompurify';
import { CalendarDays, Hash, X } from 'lucide-react';
import { attachmentUrl } from './attachment';
import { blockCard, observeAssets } from './block-card';
import { renderCodeCard } from './code-highlight';
import { formatDate, t } from './i18n';
import { useLocale } from './i18n/use-locale';
import { desktop } from './desktop';
import { exampleSession } from './examples';
import { LruCache } from './lru';
import { scanMathRanges } from './math-render';
import { prefersReducedMotion } from './motion';
import { blockLanguage, readBlock } from './note-blocks';
import { headingIds, headingSlug } from './outline';
import type { Note, Snapshot } from './types';
import { noteName, problem } from './types';
import { useToday } from './use-today';

function escaped(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function exampleHtml(text: string) {
  const body = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
  const skip: Array<{ from: number; to: number }> = [];
  for (const match of body.matchAll(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1[ \t]*$/gm)) {
    skip.push({ from: match.index ?? 0, to: (match.index ?? 0) + match[0].length });
  }
  for (const match of body.matchAll(/`+[^`\n]+`+/g)) {
    const start = match.index ?? 0;
    if (!skip.some(s => start >= s.from && start < s.to)) {
      skip.push({ from: start, to: start + match[0].length });
    }
  }
  const mathRanges = scanMathRanges(body, 0, body.length, skip);
  const tokens: Array<{ key: string; html: string }> = [];
  let substituted = '';
  let last = 0;
  for (let i = 0; i < mathRanges.length; i++) {
    const item = mathRanges[i];
    const key = `NOLORAMATHTOKEN${i}END`;
    substituted += body.slice(last, item.from) + (item.display ? `\n\n${key}\n\n` : key);
    tokens.push({
      key,
      html: item.display
        ? `<div class="math-block" data-math="${escaped(item.tex)}"></div>`
        : `<span class="math-inline" data-math="${escaped(item.tex)}"></span>`,
    });
    last = item.to;
  }
  substituted += body.slice(last);

  const renderer = new Renderer();
  renderer.image = ({ href, text }) => '<img loading="lazy" data-asset="' + escaped(href) + '" alt="' + escaped(text) + '">';
  renderer.link = ({ href, tokens }) => {
    const wiki = href.startsWith('nolora-wiki:');
    return '<a href="#" data-wiki="' + wiki + '" data-link="' + escaped(wiki ? decodeURIComponent(href.slice(12)) : href)
      + '">' + renderer.parser.parseInline(tokens) + '</a>';
  };
  renderer.html = ({ text }) => escaped(text);
  let html = marked.parse(
    substituted.replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, path: string, title?: string) =>
      '[' + (title ?? path) + '](nolora-wiki:' + encodeURIComponent(path) + ')'),
    { renderer, async: false },
  );
  for (const token of tokens) {
    html = html.replace(`<p>${token.key}</p>`, token.html).replace(token.key, token.html);
  }
  return html;
}

interface Rendered {
  title: string;
  html: string;
  headings: { id: string; text: string; level: number }[];
}

let previewQueue = Promise.resolve();
const previews = new LruCache<Rendered>(5, 3_000_000);

async function prepare(html: string, path: string): Promise<Rendered> {
  const template = document.createElement('template');
  template.innerHTML = DOMPurify.sanitize(html, { FORBID_ATTR: ['src', 'srcset'], ADD_ATTR: ['loading', 'data-math'] });
  const first = template.content.firstElementChild;
  const title = first?.tagName === 'H1' ? first.textContent ?? noteName(path) : noteName(path);
  if (first?.tagName === 'H1') first.remove();
  const headingNodes = [...template.content.querySelectorAll('h1,h2,h3,h4,h5,h6')];
  const ids = headingIds(headingNodes.map(heading => heading.textContent ?? ''));
  const headings = headingNodes.map((heading, index) => {
    const text = heading.textContent ?? '';
    const id = ids[index];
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
  const formulas = template.content.querySelectorAll<HTMLElement>('pre > code.language-math, pre > code.language-latex, [data-math]');
  if (formulas.length) {
    const { renderKatex } = await import('./math-engine');
    formulas.forEach(node => {
      if (node.hasAttribute('data-math')) {
        node.innerHTML = renderKatex(node.getAttribute('data-math') ?? '', node.classList.contains('math-block')).html;
        node.removeAttribute('data-math');
      } else {
        const box = document.createElement('div');
        box.className = 'math-block';
        box.innerHTML = renderKatex(node.textContent ?? '', true).html;
        node.parentElement?.replaceWith(box);
      }
    });
  }
  return { title, headings, html: template.innerHTML };
}

export function Preview({ session, snapshot, note, outlineHost, onTag, onLink, notify, tagRow }: {
  session: string; snapshot: Snapshot; note?: Note; outlineHost: HTMLDivElement | null;
  onTag: (tag: string) => void; onLink: (target: string, wiki: boolean) => Promise<void>; notify: (message: string) => void;
  /** Replaces the plain list of tags under the title. */
  tagRow?: ReactNode;
}) {
  const locale = useLocale();
  const [rendered, setRendered] = useState<Rendered | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const { path, text, editSeq } = snapshot;
  const today = useToday();
  const renderDay = text.includes(blockLanguage) ? today : '';

  useEffect(() => {
    let current = true;
    const key = locale + '\0' + session + '\0' + path + '\0' + renderDay + '\0' + text;
    const cached = previews.get(key);
    if (cached) {
      setError(null);
      setRendered(cached);
      return;
    }
    previewQueue = previewQueue.then(async () => {
      if (!current) return;
      setError(null);
      try {
        const result = session === exampleSession ? exampleHtml(text) : (await desktop.render(session, path, editSeq, text)).html;
        if (!current) return;
        const prepared = await prepare(result, path);
        if (current) {
          previews.set(key, prepared, key.length + prepared.html.length);
          setRendered(prepared);
        }
      } catch (error) {
        if (current) setError(problem(error).message);
      }
    });
    return () => { current = false; };
  }, [session, path, editSeq, text, retry, locale, renderDay]);

  useEffect(() => {
    if (!rendered || !content.current) return;
    const cleanups: Array<() => void> = [];
    content.current.querySelectorAll<HTMLElement>('pre > code').forEach(codeEl => {
      const pre = codeEl.parentElement;
      if (!pre || pre.closest('.code-card') || codeEl.classList.contains('language-' + blockLanguage)) return;
      const langClass = Array.from(codeEl.classList).find(cls => cls.startsWith('language-'));
      const lang = langClass ? langClass.slice('language-'.length) : 'plaintext';
      const raw = (codeEl.textContent ?? '').replace(/\n$/, '');
      const card = renderCodeCard({ code: raw, lang, editable: false });
      pre.replaceWith(card.element);
      cleanups.push(card.destroy);
    });
    const stopAssets = observeAssets(content.current, target => attachmentUrl(session, path, target));
    return () => {
      stopAssets();
      for (const fn of cleanups) fn();
    };
  }, [path, rendered, session]);

  useEffect(() => {
    if (!outlineHost || !rendered?.headings.length || !content.current) return;
    const scroller = content.current.closest<HTMLElement>('.preview-scroller');
    if (!scroller) return;
    const nodes = content.current.querySelectorAll<HTMLElement>('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]');
    if (!nodes.length) return;
    const buttons = new Map([...outlineHost.querySelectorAll<HTMLButtonElement>('[data-heading-id]')]
      .map(button => [button.dataset.headingId, button]));
    let active: HTMLButtonElement | undefined;
    let frame = 0;
    const sync = () => {
      frame = 0;
      const top = scroller.getBoundingClientRect().top + 92;
      let from = 0, to = nodes.length;
      while (from < to) {
        const middle = (from + to) >>> 1;
        if (nodes[middle].getBoundingClientRect().top <= top) from = middle + 1;
        else to = middle;
      }
      const next = buttons.get(nodes[Math.max(0, from - 1)].id);
      if (next !== active) {
        active?.removeAttribute('aria-current');
        next?.setAttribute('aria-current', 'location');
        active = next;
      }
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(sync); };
    sync();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', onScroll);
      active?.removeAttribute('aria-current');
    };
  }, [outlineHost, rendered]);

  useEffect(() => {
    if (!lightbox) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setLightbox(null);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightbox]);

  function follow(event: MouseEvent) {
    const img = (event.target as HTMLElement).closest<HTMLImageElement>('img[data-asset]');
    if (img?.src && img.classList.contains('loaded')) {
      event.preventDefault();
      setLightbox({ src: img.src, alt: img.alt });
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a');
    if (!link) return;
    event.preventDefault();
    const target = link.dataset.link ?? link.getAttribute('href') ?? '';
    if (target.startsWith('#')) {
      let hash = target.slice(1);
      try { hash = decodeURIComponent(hash); } catch { return; }
      const ids = [...(content.current?.querySelectorAll<HTMLElement>('[id]') ?? [])];
      (ids.find(heading => heading.id === hash) ?? ids.find(heading => heading.id === headingSlug(hash)))
        ?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      return;
    }
    if (!target) return;
    void onLink(target, link.dataset.wiki === 'true').catch(error => notify(problem(error).message));
  }

  return <div className="preview-layout">
    <article className="document">
      <h1 className="document-title">{rendered?.title ?? note?.title ?? noteName(path)}</h1>
      {note && <div className="document-meta">
        <span><CalendarDays size={14} />{formatDate(note.modified, { dateStyle: 'long' })}</span>
        {tagRow ?? (note.tags.length > 0 && <div className="document-tags">{note.tags.map(tag =>
          <button key={tag} className="tag" onClick={() => onTag(tag)}><Hash size={12} />{tag}</button>
        )}</div>)}
      </div>}
      {error && <div className="preview-error">{error}<button className="button" onClick={() => setRetry(retry + 1)}>{t('common.retry')}</button></div>}
      {rendered && <div className="prose" ref={content} onClick={follow} dangerouslySetInnerHTML={{ __html: rendered.html }} />}
      {rendered && !rendered.html && <p className="empty-preview">{t('preview.noteEmpty')}</p>}
    </article>
    {outlineHost && rendered && createPortal(
      rendered.headings.length ? rendered.headings.map(heading => <button type="button" key={heading.id}
        title={heading.text} data-heading-id={heading.id}
        style={{ paddingInlineStart: 10 + Math.max(0, heading.level - 2) * 12 }}
        onClick={() => content.current?.querySelector('#' + CSS.escape(heading.id))
          ?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })}>{heading.text}</button>)
        : <p>{t('editor.noHeadingsYet')}</p>, outlineHost)}
    {lightbox && <div className="image-lightbox" role="dialog" aria-modal="true" aria-label={lightbox.alt || t('preview.imagePreview')}
      onClick={() => setLightbox(null)}>
      <button type="button" className="image-lightbox-close" aria-label={t('preview.closeImagePreview')} onClick={() => setLightbox(null)}>
        <X size={18} />
      </button>
      <div className="image-lightbox-body" onClick={event => event.stopPropagation()}>
        <img src={lightbox.src} alt={lightbox.alt} />
        {lightbox.alt && <p>{lightbox.alt}</p>}
      </div>
    </div>}
  </div>;
}
