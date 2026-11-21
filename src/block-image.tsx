import { useEffect, useRef } from 'react';
import { observeAssets } from './block-card';
import type { BlockImages } from './block-workspace';

export function BlockImage({ target, alt, load }: { target: string; alt: string; load: BlockImages['loadImage'] }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => observeAssets(frame.current!, load), [target, load]);
  return <div className="block-image" ref={frame}>
    <img key={target} data-asset={target} alt={alt} />
  </div>;
}
