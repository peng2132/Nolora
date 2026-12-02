import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { FolderIcon, SearchIcon } from './icons';
import { getLocale, t } from './i18n';
import { fileName, folderName } from './types';
import { Modal } from './ui';

const pageSize = 16;

/** The empty path denotes the library root, which is also a valid destination. */
export function FolderPicker({ title, description, folders, root, current, unavailable, busy = false, onPick, onClose }: {
  title: string; description?: string; folders: string[]; root: string; current?: string;
  unavailable?: (path: string) => boolean; busy?: boolean; onPick(path: string): void; onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const id = useId();
  const locale = getLocale();
  const paths = useMemo(() => ['', ...[...folders].sort(new Intl.Collator(locale, { numeric: true }).compare)], [folders, locale]);
  const term = query.trim().replaceAll('\\', '/').normalize('NFC').toLocaleLowerCase(locale);
  const matches = useMemo(() => paths.filter(path => (path || root).normalize('NFC').toLocaleLowerCase(locale).includes(term)), [paths, root, locale, term]);
  const choices = useMemo(() => matches.filter(path => path !== current && !unavailable?.(path)), [matches, current, unavailable]);
  const active = highlight !== undefined && choices.includes(highlight) ? highlight : choices[0];
  const index = active === undefined ? -1 : matches.indexOf(active);
  const [visible, setVisible] = useState(() => new Set([0]));
  const heights = useMemo(() => new Map<number, number>(), [matches]);
  const scrollTarget = useRef<string | null>(null);
  const pages = Math.ceil(matches.length / pageSize);
  const windowed = pages > 4 && typeof IntersectionObserver !== 'undefined';

  useLayoutEffect(() => {
    const root = list;
    if (!root || !windowed) return;
    // Measure whole groups so wrapped paths, font scaling and the current-location
    // label keep their natural heights. The keyboard selection is always mounted.
    const observer = new IntersectionObserver(entries => {
      const changes = entries.map(entry => {
        const element = entry.target as HTMLElement;
        const group = Number(element.dataset.group);
        if (element.childElementCount) heights.set(group, entry.boundingClientRect.height);
        return { group, shown: entry.isIntersecting };
      });
      setVisible(previous => {
        const next = new Set(previous);
        for (const { group, shown } of changes) {
          if (shown) next.add(group);
          else next.delete(group);
        }
        return next;
      });
    }, { root, rootMargin: '240px 0px' });
    for (const group of root.children) observer.observe(group);
    return () => observer.disconnect();
  }, [list, windowed, heights]);

  useLayoutEffect(() => {
    if (scrollTarget.current !== null) {
      document.getElementById(scrollTarget.current)?.scrollIntoView({ block: 'nearest' });
      scrollTarget.current = null;
    }
  }, [highlight]);

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (busy || active === undefined || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onPick(active);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = choices[(choices.indexOf(active) + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length];
      const target = id + '-' + matches.indexOf(next);
      const button = document.getElementById(target);
      if (button) button.scrollIntoView({ block: 'nearest' });
      else scrollTarget.current = target;
      setHighlight(next);
    }
  }

  return <Modal open title={title} description={description} closeDisabled={busy} onOpenChange={open => { if (!open && !busy) onClose(); }}
    onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}>
    <label className="folder-search"><SearchIcon aria-hidden="true" />
      <input ref={input} role="combobox" aria-label={t('folder.search')} placeholder={t('folder.search')} value={query}
        autoComplete="off" aria-expanded="true" aria-controls={id} aria-autocomplete="list" aria-activedescendant={index >= 0 ? id + '-' + index : undefined}
        onChange={event => {
          setQuery(event.target.value);
          setHighlight(undefined);
          if (list) list.scrollTop = 0;
        }} onKeyDown={navigate} />
    </label>
    <div ref={setList} className="folder-choices" id={id} role="listbox" aria-label={title}>
      {Array.from({ length: pages }, (_, group) => {
        const start = group * pageSize;
        const count = Math.min(pageSize, matches.length - start);
        const shown = !windowed || visible.has(group) || group === Math.floor(index / pageSize);
        return <div key={group} role="presentation" data-group={group}
          style={shown ? undefined : { height: heights.get(group) ?? count * 40 }}>
          {shown && matches.slice(start, start + count).map((path, offset) => {
            const i = start + offset;
            return <button type="button" role="option" tabIndex={-1} id={id + '-' + i} key={path}
              aria-posinset={i + 1} aria-setsize={matches.length}
              title={path || root} aria-label={path || root} aria-selected={i === index}
              disabled={busy || path === current || unavailable?.(path)} onMouseMove={() => setHighlight(path)}
              onMouseDown={event => event.preventDefault()} onClick={() => onPick(path)}>
              <FolderIcon aria-hidden="true" /><span><strong>{path ? fileName(path) : root}</strong>
                {folderName(path) && <small>{folderName(path)}</small>}</span>
              {path === current && <small>{t('app.currentLocation')}</small>}
            </button>;
          })}
        </div>;
      })}
    </div>
    {!matches.length && <p className="folder-search-empty" role="status">{t('folder.noMatch')}</p>}
  </Modal>;
}
