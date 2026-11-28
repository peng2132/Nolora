import { Compartment, StateEffect } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';

// One listener slot per editor, filled only while something outside the editor watches it, so an
// editor nobody watches pays nothing.
const slot = new Compartment();
const watchers = new WeakMap<EditorView, Set<(update: ViewUpdate) => void>>();

function install(view: EditorView, active: boolean) {
  const listeners = watchers.get(view);
  const extension = active ? EditorView.updateListener.of(update => listeners?.forEach(listener => listener(update))) : [];
  try {
    view.dispatch({ effects: slot.get(view.state) !== undefined ? slot.reconfigure(extension) : StateEffect.appendConfig.of(slot.of(extension)) });
  } catch { /* the editor is gone */ }
}

/** Calls `listener` on every update of `view` until the returned function is called. */
export function watchEditor(view: EditorView, listener: (update: ViewUpdate) => void) {
  let listeners = watchers.get(view);
  if (!listeners) watchers.set(view, listeners = new Set());
  const first = !listeners.size;
  listeners.add(listener);
  if (first) install(view, true);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) install(view, false);
  };
}
