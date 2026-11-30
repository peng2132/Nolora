import * as THREE from 'three';

export function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
}

/** Roughly normal, unit deviation. */
export function gauss(random) {
  return (random() + random() + random() + random() - 2) * 1.7320508;
}

const scratch = new THREE.Color();
/** sRGB components (0..1) to the renderer's linear working space. */
export function linear([r, g, b]) {
  scratch.setRGB(r, g, b, THREE.SRGBColorSpace);
  return [scratch.r, scratch.g, scratch.b];
}

export const clamp = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = t => { const x = clamp(t); return x * x * (3 - 2 * x); };
export const damp = (current, target, lambda, dt) => mix(current, target, 1 - Math.exp(-lambda * dt));
