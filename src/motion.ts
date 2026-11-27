import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

/** Whether the user prefers reduced motion in OS accessibility settings. */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Keeps an element mounted through its CSS exit animation, while staying
 * immediately interruptible if `present` flips back to `true` mid-exit.
 */
export function usePresence(present: boolean, exitMs = 150): { mounted: boolean; state: 'open' | 'closed' } {
  const [mounted, setMounted] = useState(present);
  const [state, setState] = useState<'open' | 'closed'>(present ? 'open' : 'closed');
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (present) {
      setMounted(true);
      setState('open');
      return;
    }
    if (!mounted) return;
    setState('closed');
    const delay = prefersReducedMotion() ? 0 : exitMs;
    if (delay <= 0) {
      setMounted(false);
      return;
    }
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      setMounted(false);
    }, delay);
  }, [present, exitMs, mounted]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { mounted: present || mounted, state: present ? 'open' : state };
}

/**
 * Tracks the active item's horizontal geometry inside a container for a smooth
 * sliding pill or underline indicator. Snaps on first paint and animates after.
 */
export function useSlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeSelector: string,
  deps: readonly unknown[],
): { style: CSSProperties; ready: boolean; animated: boolean } {
  const [rect, setRect] = useState<{ left: number; width: number } | null>(null);
  const [animated, setAnimated] = useState(false);
  const hasMeasured = useRef(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let frame = 0;
    const measure = () => {
      const target = container.querySelector<HTMLElement>(activeSelector);
      if (!target) {
        setRect(null);
        return;
      }
      const next = { left: target.offsetLeft, width: target.offsetWidth };
      setRect(previous => (previous && previous.left === next.left && previous.width === next.width ? previous : next));
      if (!hasMeasured.current) {
        hasMeasured.current = true;
        frame = requestAnimationFrame(() => setAnimated(true));
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    const active = container.querySelector<HTMLElement>(activeSelector);
    if (active) observer.observe(active);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return {
    ready: rect !== null,
    animated,
    style: rect
      ? { transform: `translateX(${rect.left}px)`, width: `${rect.width}px` }
      : { width: 0 },
  };
}
