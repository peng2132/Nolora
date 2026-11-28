import { EditorView } from '@codemirror/view';
import { prefersReducedMotion } from './motion';

const glides = new WeakMap<EditorView, () => void>();
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Scrolls the editor so `pos` sits `margin` pixels below the top, gliding there instead of jumping so
 * the reader sees which way the note moved. Lines far off screen only have estimated heights until
 * they are drawn, so the destination is worked out again on every frame and the glide ends exactly on
 * the line; the browser's own smooth scrolling cannot do that. Reduced motion jumps straight there,
 * and scrolling, clicking or typing mid-glide stops it.
 */
export function glideTo(view: EditorView, pos: number, margin = 18) {
  glides.get(view)?.();
  const scroller = view.scrollDOM;
  const exact = () => view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: margin }) });
  const target = () => {
    const top = scroller.scrollTop + view.documentTop + view.lineBlockAt(pos).top - scroller.getBoundingClientRect().top - margin;
    return Math.max(0, Math.min(top, scroller.scrollHeight - scroller.clientHeight));
  };
  const from = scroller.scrollTop;
  const distance = Math.abs(target() - from);
  if (prefersReducedMotion() || distance < 2) { exact(); return; }
  // Longer trips take a little longer, never so long that the reader waits on it.
  const duration = Math.min(480, 220 + distance / 12);
  const start = performance.now();
  let frame = 0;
  // CodeMirror nudges scrollTop itself as it measures lines, so only real input counts as taking over.
  const stop = () => {
    cancelAnimationFrame(frame);
    scroller.removeEventListener('wheel', stop);
    scroller.removeEventListener('pointerdown', stop);
    view.dom.removeEventListener('keydown', stop);
    glides.delete(view);
  };
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / duration);
    scroller.scrollTop = from + (target() - from) * easeOut(t);
    if (t < 1) frame = requestAnimationFrame(step);
    else { stop(); exact(); }
  };
  scroller.addEventListener('wheel', stop, { passive: true });
  scroller.addEventListener('pointerdown', stop);
  view.dom.addEventListener('keydown', stop);
  glides.set(view, stop);
  frame = requestAnimationFrame(step);
}
