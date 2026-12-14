import { useMemo, useRef, useState } from 'react';

/** Where a note was left: the selection and the first visible line, as the editor remembers them. */
export interface Place { anchor: number; head: number; top: number; defaultCaret: boolean }
interface Visit { path: string; place?: Place }

const limit = 100;

/**
 * The notes opened in this window, in order, like a browser's history. The stack lives in a ref:
 * only whether there is somewhere to go back or forward to is state.
 */
export function useNavHistory() {
  const visits = useRef<Visit[]>([]);
  const at = useRef(-1);
  const [can, setCan] = useState({ back: false, forward: false });

  const controls = useMemo(() => {
    function sync() {
      const back = at.current > 0, forward = at.current < visits.current.length - 1;
      setCan(previous => previous.back === back && previous.forward === forward ? previous : { back, forward });
    }
    function leave(place?: Place) {
      const current = visits.current[at.current];
      if (current && place) current.place = place;
    }
    function visit(path: string, left?: Place) {
      leave(left);
      if (visits.current[at.current]?.path === path) return;
      visits.current = [...visits.current.slice(Math.max(0, at.current + 2 - limit), at.current + 1), { path }];
      at.current = visits.current.length - 1;
      sync();
    }
    return {
      /** Starts over with the note a library opens on, if any. */
      reset(path?: string) {
        visits.current = path ? [{ path }] : [];
        at.current = visits.current.length - 1;
        sync();
      },
      /** A note was opened by navigating to it; `left` is where the note before it was left. */
      visit,
      /**
       * The nearest visit in a direction whose note still exists. Visits to notes that are gone
       * are dropped on the way, so the buttons never lead to them again.
       */
      peek(direction: -1 | 1, exists: (path: string) => boolean): (Visit & { index: number }) | null {
        const list = visits.current;
        for (let index = at.current + direction; index >= 0 && index < list.length; index += direction) {
          const here = list[at.current]?.path;
          if (exists(list[index].path) && list[index].path !== here) {
            sync();
            return { ...list[index], index };
          }
          list.splice(index, 1);
          if (index < at.current) at.current--;
          if (direction === 1) index--;
        }
        sync();
        return null;
      },
      /** The note at `index` (from `peek`) is now open. If the history changed meanwhile, it counts as a new visit. */
      arrive(index: number, path: string, left?: Place) {
        if (visits.current[index]?.path !== path) { visit(path, left); return; }
        leave(left);
        at.current = index;
        sync();
      },
      /** Notes that were renamed or moved keep their visits; `map` returns null for a note that is gone. */
      remap(map: (path: string) => string | null) {
        for (const visit of visits.current) visit.path = map(visit.path) ?? visit.path;
      },
    };
  }, []);

  return { ...controls, canBack: can.back, canForward: can.forward };
}
