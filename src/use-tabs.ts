import { useEffect, useMemo, useRef } from 'react';
import { useStored } from './persisted';
import { exampleSession } from './examples';
import type { Note, Vault } from './types';

export interface Tab { path: string; pinned?: boolean }
const isTabs = (value: unknown): value is Tab[] => Array.isArray(value)
  && value.every(tab => !!tab && typeof tab === 'object' && typeof (tab as Tab).path === 'string');
const noTabs: Tab[] = [];
const limit = 40;

/**
 * Notes open as tabs, like a browser's. Opening a note replaces the active tab unless that tab is
 * pinned or the note is opened as a new tab; the editor itself still holds one note at a time.
 */
export function useTabs(vault: Vault | null, activePath: string | undefined, notes: Note[], indexing: boolean, actions: {
  open: (path: string, afterOpen?: () => void) => void;
  /** Closes the open note, for when its tab was the last. */
  close: (afterClose?: () => void) => void;
}) {
  const key = vault && vault.sessionId !== exampleSession ? 'nolora.tabs.' + vault.vaultId : null;
  const [tabs, setTabs] = useStored<Tab[]>(key, noTabs, isTabs);
  const last = useRef<string | undefined>(undefined);
  const nextIsNew = useRef(false);
  const closed = useRef<string[]>([]);
  const latest = useRef(actions);
  latest.current = actions;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  useEffect(() => { closed.current = []; last.current = undefined; nextIsNew.current = false; }, [key]);
  // Tabs of notes that were deleted, or moved away outside Nolora, close once the library is read.
  useEffect(() => {
    if (indexing) return;
    const present = new Set(notes.map(note => note.path));
    setTabs(previous => previous.every(tab => present.has(tab.path) || tab.path === activePath) ? previous
      : previous.filter(tab => present.has(tab.path) || tab.path === activePath));
  }, [notes, indexing, activePath, setTabs]);

  useEffect(() => {
    if (!activePath) return;
    const asNew = nextIsNew.current;
    nextIsNew.current = false;
    setTabs(previous => {
      if (previous.some(tab => tab.path === activePath)) return previous;
      const at = previous.findIndex(tab => tab.path === last.current);
      if (at < 0) return [...previous, { path: activePath }].slice(-limit);
      if (asNew || previous[at].pinned) return [...previous.slice(0, at + 1), { path: activePath }, ...previous.slice(at + 1)].slice(-limit);
      const next = previous.slice();
      next[at] = { path: activePath };
      return next;
    });
    last.current = activePath;
  }, [activePath, setTabs]);

  const controls = useMemo(() => ({
    /** Opens a note in a tab of its own (or the tab it already has). */
    openInNew(path: string) {
      latest.current.open(path, () => {
        if (!tabsRef.current.some(tab => tab.path === path)) nextIsNew.current = true;
      });
    },
    select(index: number) {
      const tab = tabsRef.current[index];
      if (tab) latest.current.open(tab.path);
    },
    /** Closes the tab at `index`, the active one by default; another tab takes its place. */
    close(index?: number) {
      const list = tabsRef.current;
      const at = index ?? list.findIndex(tab => tab.path === last.current);
      const tab = list[at];
      if (!tab) return false;
      const remove = () => {
        closed.current = [...closed.current.filter(path => path !== tab.path), tab.path].slice(-20);
        setTabs(previous => previous.filter(item => item.path !== tab.path));
      };
      if (tab.path === last.current) {
        const neighbour = list[at + 1] ?? list[at - 1];
        if (neighbour) latest.current.open(neighbour.path, remove);
        else latest.current.close(remove);
      } else remove();
      return true;
    },
    /** Opens the tab closed last again, skipping notes that are gone. */
    reopen(exists: (path: string) => boolean) {
      while (closed.current.length) {
        const path = closed.current[closed.current.length - 1];
        closed.current = closed.current.slice(0, -1);
        if (exists(path)) { controls.openInNew(path); return; }
      }
    },
    pin(index: number) {
      setTabs(previous => previous.map((tab, position) => position === index ? { ...tab, pinned: !tab.pinned } : tab));
    },
    move(from: number, to: number) {
      setTabs(previous => {
        if (from === to || !previous[from]) return previous;
        const next = previous.slice();
        const [tab] = next.splice(from, 1);
        next.splice(Math.min(to, next.length), 0, tab);
        return next;
      });
    },
    /** Follows renames and moves; tabs of notes that are gone (null) close. */
    remap(map: (path: string) => string | null) {
      setTabs(previous => {
        const next = previous.flatMap(tab => { const path = map(tab.path); return path === null ? [] : [{ ...tab, path }]; });
        return next.every((tab, index) => tab.path === previous[index]?.path) && next.length === previous.length ? previous : next;
      });
      if (last.current) last.current = map(last.current) ?? undefined;
      closed.current = closed.current.flatMap(path => map(path) ?? []);
    },
  }), [setTabs]);

  return { tabs, ...controls };
}
