import { useCallback, useRef, useState } from 'react';

function load<T>(key: string | null, fallback: T, valid: (value: unknown) => value is T): T {
  if (!key) return fallback;
  try {
    const raw = localStorage.getItem(key);
    const value: unknown = raw === null ? undefined : JSON.parse(raw);
    return valid(value) ? value : fallback;
  } catch { return fallback; }
}

/**
 * State kept in localStorage as JSON. A changed key (another library) reads that key's value in the
 * same render, so one library's state is never shown, or saved, under another's. A null key keeps
 * the state in memory only.
 */
export function useStored<T>(key: string | null, fallback: T, valid: (value: unknown) => value is T) {
  const [entry, setEntry] = useState(() => ({ key, value: load(key, fallback, valid) }));
  let current = entry;
  if (entry.key !== key) {
    current = { key, value: load(key, fallback, valid) };
    setEntry(current);
  }
  const latest = useRef(current);
  latest.current = current;
  const set = useCallback((next: T | ((previous: T) => T)) => {
    const { key, value } = latest.current;
    const resolved = typeof next === 'function' ? (next as (previous: T) => T)(value) : next;
    if (resolved === value) return;
    latest.current = { key, value: resolved };
    setEntry(latest.current);
    // A full or disabled store only costs the memory of this choice.
    if (key) try { localStorage.setItem(key, JSON.stringify(resolved)); } catch { /* kept for this session */ }
  }, []);
  return [current.value, set] as const;
}

export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
export const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');
