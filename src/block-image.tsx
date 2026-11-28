import { useEffect, useMemo, useRef } from 'react';
import { observeAssets } from './block-card';
import type { BlockImages } from './block-workspace';

// A missing file is asked for again every time its row scrolls back into view. Remember the miss for a short while;
// not for good, because the image may be added to the vault a moment later.
const missTime = 30_000;
const misses = new WeakMap<BlockImages['loadImage'], Map<string, number>>();

function rememberMisses(load: BlockImages['loadImage']) {
  return async (target: string, refresh = false) => {
    let missed = misses.get(load);
    if (!missed) misses.set(load, missed = new Map());
    const at = missed.get(target);
    if (!refresh && at !== undefined && Date.now() - at < missTime) throw new Error('missing');
    try {
      const url = await load(target);
      missed.delete(target);
      return url;
    } catch (error) {
      if (missed.size > 500) missed.clear();
      missed.set(target, Date.now());
      throw error;
    }
  };
}

export function BlockImage({ target, alt, load }: { target: string; alt: string; load: BlockImages['loadImage'] }) {
  const frame = useRef<HTMLDivElement>(null);
  const loader = useMemo(() => rememberMisses(load), [load]);
  useEffect(() => observeAssets(frame.current!, loader), [target, loader]);
  return <div className="block-image" ref={frame}>
    <img key={target} data-asset={target} alt={alt} />
  </div>;
}
