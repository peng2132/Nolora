import { createElement, useEffect, useState, type ComponentType, type ReactNode } from 'react';

/** Load an optional view without delaying its first render once the module is ready. */
export function deferredView<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  let loaded: ComponentType<Props> | undefined;
  let pending: Promise<ComponentType<Props>> | undefined;
  const preload = () => pending ??= Promise.resolve().then(load).then(view => (loaded = view), error => {
    pending = undefined;
    throw error;
  });

  function DeferredView({ fallback, ...props }: Props & { fallback?: ReactNode }) {
    const [result, setResult] = useState<{ view: ComponentType<Props> } | { error: unknown }>();
    const View = result && 'view' in result ? result.view : loaded;
    useEffect(() => {
      if (View) return;
      let active = true;
      void preload().then(view => {
        if (active) setResult({ view });
      }, error => {
        if (active) setResult({ error });
      });
      return () => { active = false; };
    }, [View]);

    if (result && 'error' in result) throw result.error;
    return View ? createElement(View, props as Props) : fallback ?? null;
  }

  return Object.assign(DeferredView, { preload });
}
