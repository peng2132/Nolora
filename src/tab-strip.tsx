import { t } from './i18n';
import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { Pin, X } from 'lucide-react';
import { modifier } from './desktop';
import { prefersReducedMotion } from './motion';
import { ContextMenu, ContextMenuContent, MenuItem } from './ui';
import type { Tab } from './use-tabs';

const tabDrag = 'application/x-nolora-tab';

/** The open notes as tabs above the editor. */
export function TabStrip({ tabs, activePath, title, onSelect, onClose, onPin, onMove }: {
  tabs: Tab[]; activePath?: string; title: (path: string) => string;
  onSelect: (index: number) => void; onClose: (index: number) => void; onPin: (index: number) => void; onMove: (from: number, to: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const focusAfterClose = useRef<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  // A tab being closed shrinks away first, then leaves the list, so its neighbours slide over instead of jumping.
  const [closing, setClosing] = useState<string[]>([]);
  const latest = useRef(tabs);
  latest.current = tabs;
  function close(index: number) {
    const path = tabs[index]?.path;
    if (!path || closing.includes(path)) return;
    focusAfterClose.current = strip.current?.contains(document.activeElement) ? path : null;
    if (prefersReducedMotion()) { onClose(index); return; }
    setClosing(paths => [...paths, path]);
    window.setTimeout(() => {
      setClosing(paths => paths.filter(item => item !== path));
      const at = latest.current.findIndex(tab => tab.path === path);
      if (at >= 0) onClose(at);
    }, 150);
  }
  useLayoutEffect(() => {
    const selected = strip.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const removed = focusAfterClose.current && !tabs.some(tab => tab.path === focusAfterClose.current);
    focusAfterClose.current = null;
    if ((removed && document.activeElement === document.body) || strip.current?.contains(document.activeElement)) {
      selected?.focus({ preventScroll: true });
    }
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePath, tabs.length]);
  if (!tabs.length) return null;

  const dragOver = (event: DragEvent, index: number) => {
    if (!Array.from(event.dataTransfer.types).includes(tabDrag)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setOver(index);
  };
  return <div className="tab-strip" role="tablist" aria-label={t('tab.openNotes')} ref={strip}
    onWheel={event => { if (event.deltaY && !event.deltaX && strip.current) strip.current.scrollLeft += event.deltaY; }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null); }}>
    {tabs.map((tab, index) => {
      const active = tab.path === activePath;
      const name = title(tab.path);
      return <ContextMenu.Root key={tab.path}>
        <ContextMenu.Trigger asChild>
          <div className={'tab' + (active ? ' active' : '') + (tab.pinned ? ' pinned' : '') + (over === index ? ' drop' : '') + (closing.includes(tab.path) ? ' closing' : '')}
            role="tab" aria-label={name} aria-selected={active} tabIndex={active ? 0 : -1} title={tab.path}
            draggable onDragStart={event => { event.dataTransfer.setData(tabDrag, String(index)); event.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={event => dragOver(event, index)}
            onDrop={event => {
              const from = Number(event.dataTransfer.getData(tabDrag));
              setOver(null);
              if (Number.isInteger(from)) { event.preventDefault(); onMove(from, index); }
            }}
            onClick={() => { if (!active) onSelect(index); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); close(index); } }}
            onKeyDown={event => {
              if (event.target !== event.currentTarget || event.nativeEvent.isComposing || event.keyCode === 229 ||
                event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
                event.key === 'ArrowRight' ? (index + 1) % tabs.length :
                event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1;
              if (next < 0) return;
              event.preventDefault();
              if (next !== index) onSelect(next);
            }}>
            {tab.pinned && <Pin size={11} className="tab-pin" aria-label={t('tab.pinned')} />}
            <span className="tab-name">{name}</span>
            <button type="button" className="tab-close" aria-label={t('tab.closeNamed', { name })} tabIndex={-1}
              onClick={event => { event.stopPropagation(); close(index); }}><X size={12} /></button>
          </div>
        </ContextMenu.Trigger>
        <ContextMenuContent label={t('tab.named', { name })}>
          <MenuItem context icon={<Pin />} onSelect={() => onPin(index)}>{tab.pinned ? t('tab.unpin') : t('tab.pinTab')}</MenuItem>
          <MenuItem context icon={<X />} onSelect={() => close(index)}>{t('tab.close')}<kbd className="menu-kbd">{modifier} W</kbd></MenuItem>
        </ContextMenuContent>
      </ContextMenu.Root>;
    })}
  </div>;
}
