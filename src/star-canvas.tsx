import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ArrowLeft, Maximize, Minus, Plus } from 'lucide-react';
import type { RelationPlot } from './relation-model';
import { clamp, mix, starLight, type LabelBox, type Look } from './star-light';
import { constellationEdges, starSystem, type LinkPaths, type Point, type StarEdge, type StarMap, type StarSystem } from './star-map';
import { IconButton } from './ui';

type Camera = { x: number; y: number; scale: number };
type View = { camera: Camera; system: StarSystem | null };
type Flight = { from: Camera; to: View; start: number; duration: number; arriving: boolean };
type OrbitTransition = { from: Map<number, Point>; started: number };
export type LinkBurst = { at: number; links: LinkPaths[] };
export type StarCanvasHandle = { fit(): void; focus(): void };
type Controls = { fit(): void; back(): void; zoom(factor: number): void; locate(id: number): void; paint(): void };
const noTags = new Set<number>();
const orbitDuration = 340;

export function StarCanvas({ ref, plot, map, depth, locate, preview, tagged, noteTags, fresh, arrows, onSelect, onOpen }: {
  ref?: Ref<StarCanvasHandle>;
  plot: RelationPlot; map: StarMap; depth: number; locate: { path: string } | null; preview: number;
  tagged?: ReadonlySet<number>; noteTags?: ReadonlyMap<string, string[]>; fresh: LinkBurst | null; arrows: boolean;
  onSelect(index: number): void; onOpen(index: number): void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const readout = useRef<HTMLOutputElement>(null);
  const controls = useRef<Controls>(null);
  const [canBack, setCanBack] = useState(false);
  const opened = useRef(performance.now());
  const live = useRef({ locate, preview, tagged, noteTags, fresh, arrows, onSelect, onOpen });
  live.current = { locate, preview, tagged, noteTags, fresh, arrows, onSelect, onOpen };

  useImperativeHandle(ref, () => ({
    fit: () => controls.current?.fit(),
    focus: () => canvasRef.current?.focus({ preventScroll: true }),
  }), []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const xs = new Float32Array(plot.nodes.length), ys = new Float32Array(plot.nodes.length);
    const history: View[] = [];
    // The sky follows the app theme: a printed atlas on light paper, a glowing night sky in the dark.
    const look = (): Look => document.documentElement.dataset.theme === 'dark' ? 'night' : 'paper';
    let light = starLight(context, plot, map, look(), live.current.noteTags);
    const theme = new MutationObserver(() => { light = starLight(context, plot, map, look(), live.current.noteTags); schedule(); });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    let width = 0, height = 0, ratio = 1, frame = 0, ambientTimer = 0, fitted = 1, disposed = false;
    let overview: Camera = { x: 0, y: 0, scale: 1 };
    let camera = overview, system: StarSystem | null = null, flight: Flight | null = null, arrived = -Infinity;
    let zoomUntil = 0;
    let orbit: OrbitTransition | null = null, paintedAt = performance.now();
    let pointer: Point | null = null;
    let parallaxX = 0, parallaxY = 0, targetParallaxX = 0, targetParallaxY = 0;
    let press: { id: number; button: number; at: Point; camera: Camera; node: number; moved: boolean } | null = null;
    let lastClick = -1, lastClickAt = 0, suppressContext = false, lastPreview = -1, previewAt = 0;
    let tags: ReadonlySet<number> = noTags, constellation: StarEdge[] = [];
    let lastBurst: LinkBurst | null = null, linkEdges: StarEdge[] = [], labels: LabelBox[] = [];

    function schedule() {
      if (ambientTimer) {
        window.clearTimeout(ambientTimer);
        ambientTimer = 0;
      }
      if (!frame && !disposed) frame = requestAnimationFrame(paint);
    }

    function bounds() {
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
      for (const [x, y] of map.positions) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      // Leave room for star names on the right and folder names underneath.
      fitted = Math.min(plot.nodes.length < 40 ? 1.3 : 1.08, Math.max(80, width - 300) / Math.max(110, right - left),
        Math.max(80, height - 230) / Math.max(95, bottom - top));
      overview = { x: (left + right) / 2 + 55 / fitted, y: (top + bottom) / 2 + 12 / fitted, scale: fitted };
    }

    function localSystem(id: number, origin: Point, scale: number) {
      return starSystem(plot, map, id, origin, Math.min(width * .40, height * .39) / scale, plot.layout.center >= 0 ? depth : 2);
    }

    function fit(selectCenter = true) {
      if (!width || !height) return;
      const center = plot.layout.center;
      const targetView: View = center >= 0
        ? { camera: { x: map.positions[center][0], y: map.positions[center][1], scale: fitted }, system: localSystem(center, map.positions[center], fitted) }
        : { camera: overview, system: null };
      history.length = 0;
      setCanBack(false);
      arrived = -Infinity;
      pointer = null;
      zoomUntil = 0;
      if (selectCenter) live.current.onSelect(center);
      if (selectCenter && !reducedMotion.matches) {
        moveCamera(targetView, 420, false);
        return;
      }
      flight = null;
      orbit = null;
      camera = targetView.camera;
      system = targetView.system;
      schedule();
    }

    function orbitProgress(time: number) {
      if (!orbit) return 1;
      const t = clamp((time - orbit.started) / orbitDuration);
      return t * t * (3 - 2 * t);
    }

    function viewAt(id: number, progress = orbitProgress(paintedAt)): Point {
      const to = system?.positions.get(id) ?? map.positions[id];
      const from = orbit?.from.get(id);
      return from && progress < 1 ? [mix(from[0], to[0], progress), mix(from[1], to[1], progress)] : to;
    }

    function settle(next: StarSystem | null, time: number) {
      if (reducedMotion.matches) {
        system = next;
        orbit = null;
        return;
      }
      const ids = new Set(orbit?.from.keys());
      for (const id of system?.positions.keys() ?? []) ids.add(id);
      for (const id of next?.positions.keys() ?? []) ids.add(id);
      const progress = orbitProgress(time);
      const from = new Map<number, Point>();
      for (const id of ids) {
        const current = viewAt(id, progress);
        const to = next?.positions.get(id) ?? map.positions[id];
        if (current[0] !== to[0] || current[1] !== to[1]) from.set(id, current);
      }
      system = next;
      orbit = from.size ? { from, started: time } : null;
    }

    function locate(id: number) {
      if (id < 0 || !width || flight?.to.system?.center === id) return;
      const origin = viewAt(id);
      const scale = Math.max(camera.scale, Math.min(3.4, fitted * 2.65));
      const distance = Math.hypot(origin[0] - camera.x, origin[1] - camera.y) * camera.scale;
      if (system?.center === id && distance < 2 && Math.abs(camera.scale - scale) < .01) return;
      history.push({ camera, system });
      if (history.length > 20) history.shift();
      setCanBack(true);
      const target = { camera: { x: origin[0], y: origin[1], scale }, system: localSystem(id, origin, scale) };
      moveCamera(target, clamp(710 + distance * .59, 820, 1750), true);
    }

    function moveCamera(to: View, duration: number, arriving: boolean) {
      pointer = null;
      if (reducedMotion.matches) {
        camera = to.camera;
        settle(to.system, performance.now());
        flight = null;
        arrived = -Infinity;
      } else {
        flight = { from: camera, to, duration, start: performance.now(), arriving };
      }
      schedule();
    }

    function back() {
      const previous = history.pop();
      if (!previous) return;
      live.current.onSelect(previous.system?.center ?? -1);
      setCanBack(history.length > 0);
      moveCamera(previous, 520, false);
    }

    function interrupt() {
      zoomUntil = 0;
      if (!flight) return;
      flight = null;
      live.current.onSelect(system?.center ?? -1);
    }

    function project(progress: number) {
      for (let id = 0; id < plot.nodes.length; id++) {
        const [x, y] = viewAt(id, progress);
        xs[id] = (x - camera.x) * camera.scale + width / 2;
        ys[id] = (y - camera.y) * camera.scale + height / 2;
      }
    }

    function hit(x: number, y: number) {
      let result = -1, distance = 13 ** 2;
      for (let i = 0; i < xs.length; i++) {
        const square = (xs[i] - x) ** 2 + (ys[i] - y) ** 2;
        if (square < distance) {
          result = i;
          distance = square;
        }
      }
      if (result >= 0) return result;
      return labels.find(box => x >= box.x - 3 && x <= box.x + box.w + 3 && y >= box.y - 3 && y <= box.y + box.h + 3)?.id ?? -1;
    }

    function paint(time: number) {
      frame = 0;
      if (!width || !height) return;
      paintedAt = time;
      const current = live.current;
      let velocity = 0, shift = 0;
      if (flight) {
        const progress = reducedMotion.matches ? 1 : clamp((time - flight.start) / flight.duration);
        const accel = progress ** 3 * (10 + progress * (6 * progress - 15));
        const from = flight.from, to = flight.to.camera;
        velocity = Math.sin(progress * Math.PI) ** 2;
        shift = Math.min(1.4, Math.hypot(to.x - from.x, to.y - from.y) * camera.scale / Math.max(240, width));
        camera = { x: mix(from.x, to.x, accel), y: mix(from.y, to.y, accel), scale: from.scale * (to.scale / from.scale) ** accel };
        if (progress === 1) {
          arrived = flight.arriving && !reducedMotion.matches ? time : -Infinity;
          settle(flight.to.system, time);
          flight = null;
        }
      }
      const orbitBlend = reducedMotion.matches ? 1 : orbitProgress(time);
      if (orbitBlend === 1) orbit = null;
      project(orbitBlend);
      if (tags !== (current.tagged ?? noTags)) {
        tags = current.tagged ?? noTags;
        constellation = constellationEdges(tags, map.positions);
      }
      if (lastBurst !== current.fresh) {
        lastBurst = current.fresh;
        linkEdges = (current.fresh?.links ?? []).flatMap(([from, to]) => {
          const a = map.ids.get(from), b = map.ids.get(to);
          return a === undefined || b === undefined ? [] : [[a, b] as const];
        });
      }
      if (current.preview !== lastPreview) {
        lastPreview = current.preview;
        previewAt = time;
      }
      parallaxX = mix(parallaxX, targetParallaxX, reducedMotion.matches ? 1 : .12);
      parallaxY = mix(parallaxY, targetParallaxY, reducedMotion.matches ? 1 : .12);
      const parallaxActive = Math.abs(parallaxX - targetParallaxX) > .08 || Math.abs(parallaxY - targetParallaxY) > .08;
      const hover = pointer && !press?.moved && !flight ? hit(...pointer) : -1;
      const age = reducedMotion.matches ? Infinity : time - arrived;
      const freshAge = reducedMotion.matches ? Infinity : time - (current.fresh?.at ?? -Infinity);
      const lock = reducedMotion.matches ? 1 : clamp((time - previewAt) / 280);
      const intro = reducedMotion.matches ? Infinity : time - opened.current;
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
      labels = light({ width, height, ...camera, fitted, screenX: xs, screenY: ys, system: flight ? null : system, arrival: age,
        flight: velocity, shift, preview: current.preview, lock, hover, tagged: tags, constellation,
        fresh: freshAge < 2750 && !flight ? linkEdges : [], freshAge, arrows: current.arrows, intro,
        time, parallaxX, parallaxY });
      canvas.style.cursor = press?.moved ? 'grabbing' : hover >= 0 ? 'pointer' : 'grab';
      const text = Math.round(camera.scale / fitted * 100) + '%';
      if (readout.current && readout.current.value !== text) readout.current.value = text;
      if (flight || orbit || parallaxActive || intro < 2100 || (system && age < 1630) || (current.preview >= 0 && lock < 1)
        || (linkEdges.length && freshAge < 2750)) {
        schedule();
      } else if (!reducedMotion.matches && !document.hidden && look() === 'night') {
        ambientTimer = window.setTimeout(() => { ambientTimer = 0; schedule(); }, 33);
      }
    }

    function resize() {
      const first = !width || !height;
      const nextWidth = canvas.clientWidth, nextHeight = canvas.clientHeight;
      if (!nextWidth || !nextHeight) return;
      width = nextWidth; height = nextHeight;
      ratio = Math.min(2, devicePixelRatio);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      bounds();
      if (first) {
        fit(false);
        const target = locateAtMount && map.ids.get(locateAtMount.path);
        if (typeof target === 'number') locate(target);
      } else {
        if (system) system = localSystem(system.center, system.origin, camera.scale);
        if (flight?.to.system) {
          const target = flight.to.system;
          flight.to.system = localSystem(target.center, target.origin, flight.to.camera.scale);
        }
        schedule();
      }
    }

    function zoomAt(factor: number, x: number, y: number) {
      interrupt();
      const previous = camera.scale;
      const scale = clamp(previous * factor, fitted * .31, Math.max(6, fitted * 6));
      camera = { scale,
        x: camera.x + (x - width / 2) * (1 / previous - 1 / scale),
        y: camera.y + (y - height / 2) * (1 / previous - 1 / scale) };
      schedule();
    }

    function zoomStep(factor: number, x: number, y: number) {
      if (reducedMotion.matches) { zoomAt(factor, x, y); return; }
      const now = performance.now();
      const base = flight && now < zoomUntil ? flight.to.camera : camera;
      const scale = clamp(base.scale * factor, fitted * .31, Math.max(6, fitted * 6));
      const target: Camera = {
        scale,
        x: base.x + (x - width / 2) * (1 / base.scale - 1 / scale),
        y: base.y + (y - height / 2) * (1 / base.scale - 1 / scale),
      };
      zoomUntil = now + 210;
      moveCamera({ camera: target, system }, 150, false);
    }

    function down(event: PointerEvent) {
      if (!event.isPrimary || (event.button !== 0 && event.button !== 2)) return;
      const at: Point = [event.offsetX, event.offsetY];
      press = { id: event.pointerId, button: event.button, at, camera, node: event.button === 0 ? hit(...at) : -1, moved: false };
      canvas.setPointerCapture(event.pointerId);
      canvas.focus({ preventScroll: true });
    }

    function move(event: PointerEvent) {
      pointer = [event.offsetX, event.offsetY];
      if (!reducedMotion.matches && width && height) {
        targetParallaxX = ((event.offsetX / width) - .5) * -18;
        targetParallaxY = ((event.offsetY / height) - .5) * -18;
      }
      if (press?.id === event.pointerId) {
        const dx = event.offsetX - press.at[0], dy = event.offsetY - press.at[1];
        if (press.moved || Math.abs(dx) + Math.abs(dy) > 4) {
          if (!press.moved) {
            interrupt();
            press.camera = camera;
            press.moved = true;
            if (press.button === 2) suppressContext = true;
          }
          camera = { ...press.camera, x: press.camera.x - dx / press.camera.scale, y: press.camera.y - dy / press.camera.scale };
        }
      }
      schedule();
    }

    function up(event: PointerEvent) {
      if (press?.id !== event.pointerId) return;
      const { node, moved, button } = press;
      press = null;
      if (!moved && button === 0) {
        if (node >= 0) {
          const now = performance.now();
          if (lastClick === node && now - lastClickAt < 420) {
            interrupt();
            lastClick = -1;
            lastClickAt = 0;
            live.current.onOpen(node);
          } else {
            lastClick = node;
            lastClickAt = now;
            live.current.onSelect(node);
            locate(node);
          }
        } else {
          lastClick = -1;
          lastClickAt = 0;
          if (system || flight?.to.system) {
            if (history.length > 0) back();
            else fit(true);
          } else {
            live.current.onSelect(-1);
          }
        }
      } else {
        lastClick = -1;
        lastClickAt = 0;
      }
      schedule();
    }

    function clear() {
      pointer = null;
      targetParallaxX = 0;
      targetParallaxY = 0;
      schedule();
    }
    function cancel(event: PointerEvent) {
      if (press?.id === event.pointerId) { press = null; clear(); }
    }
    function contextMenu(event: MouseEvent) {
      if (!suppressContext) return;
      event.preventDefault();
      suppressContext = false;
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
      const zoomGesture = event.ctrlKey || event.metaKey || event.deltaMode !== 0
        || (event.deltaX === 0 && Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 40);
      if (zoomGesture) {
        zoomAt(Math.exp(-clamp(event.deltaY * factor, -160, 160) * (event.ctrlKey ? .009 : .0025)), event.offsetX, event.offsetY);
      } else {
        interrupt();
        camera = {
          ...camera,
          x: camera.x + (event.deltaX * factor) / camera.scale,
          y: camera.y + (event.deltaY * factor) / camera.scale,
        };
        schedule();
      }
    }
    let gestureScale = 1;
    function pinchStart(event: Event) { event.preventDefault(); gestureScale = 1; }
    function pinch(event: Event) {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (!(scale > 0)) return;
      const rect = canvas.getBoundingClientRect();
      zoomAt(scale / gestureScale, clientX - rect.left, clientY - rect.top);
      gestureScale = scale;
    }
    function hopStar(step: 1 | -1) {
      const currentCenter = flight?.to.system?.center ?? system?.center ?? -1;
      let target = -1;
      if (currentCenter >= 0) {
        const origin = map.positions[currentCenter];
        const neighbors = [...plot.connected[currentCenter]].sort((a, b) =>
          Math.atan2(map.positions[a][1] - origin[1], map.positions[a][0] - origin[0])
          - Math.atan2(map.positions[b][1] - origin[1], map.positions[b][0] - origin[0]));
        if (neighbors.length) {
          const prev = history.at(-1)?.system?.center;
          const idx = prev !== undefined ? neighbors.indexOf(prev) : -1;
          target = idx >= 0
            ? neighbors[(idx + step + neighbors.length) % neighbors.length]
            : neighbors[step > 0 ? 0 : neighbors.length - 1];
        }
      } else {
        const candidates = map.systems.length ? map.systems.map(item => item.sun) : map.labels;
        target = candidates[step > 0 ? 0 : candidates.length - 1] ?? -1;
      }
      if (target >= 0) {
        live.current.onSelect(target);
        locate(target);
      }
    }
    function keyboard(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Tab') {
        event.preventDefault();
        hopStar(event.shiftKey ? -1 : 1);
        schedule();
        return;
      }
      const direction: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      const delta = direction[event.key];
      if (delta) {
        interrupt();
        camera = { ...camera, x: camera.x + delta[0] * 44 / camera.scale, y: camera.y + delta[1] * 44 / camera.scale };
      } else {
        switch (event.key) {
          case '+': case '=': zoomStep(1.22, width / 2, height / 2); break;
          case '-': zoomStep(1 / 1.22, width / 2, height / 2); break;
          case '0': fit(); break;
          case 'Escape': back(); break;
          case 'Enter': {
            const id = flight?.to.system?.center ?? system?.center;
            if (id !== undefined) live.current.onOpen(id);
            break;
          }
          default: return;
        }
      }
      event.preventDefault();
      schedule();
    }

    const locateAtMount = live.current.locate;
    controls.current = { fit, back, zoom: factor => zoomStep(factor, width / 2, height / 2), locate, paint: schedule };
    const events = new AbortController();
    const options = { signal: events.signal };
    canvas.addEventListener('pointerdown', down, options);
    canvas.addEventListener('pointermove', move, options);
    canvas.addEventListener('pointerup', up, options);
    canvas.addEventListener('pointercancel', cancel, options);
    canvas.addEventListener('lostpointercapture', cancel, options);
    canvas.addEventListener('pointerleave', clear, options);
    canvas.addEventListener('contextmenu', contextMenu, options);
    canvas.addEventListener('wheel', wheel, { ...options, passive: false });
    canvas.addEventListener('gesturestart', pinchStart, { ...options, passive: false });
    canvas.addEventListener('gesturechange', pinch, { ...options, passive: false });
    canvas.addEventListener('keydown', keyboard, options);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && ambientTimer) { window.clearTimeout(ambientTimer); ambientTimer = 0; }
      else if (!document.hidden) schedule();
    }, options);
    const size = new ResizeObserver(resize);
    size.observe(canvas);
    resize();
    return () => {
      events.abort();
      size.disconnect();
      theme.disconnect();
      cancelAnimationFrame(frame);
      if (ambientTimer) window.clearTimeout(ambientTimer);
      controls.current = null;
      disposed = true;
    };

  }, [plot, map, depth]);

  useEffect(() => {
    if (!locate) return;
    const id = map.ids.get(locate.path);
    if (id !== undefined) controls.current?.locate(id);
  }, [locate, map]);

  useEffect(() => { controls.current?.paint(); }, [arrows, preview, tagged, fresh]);

  return <>
    <canvas ref={canvasRef} className="relation-canvas" tabIndex={0} aria-label="星空画布" />
    <div className="relation-zoom" role="group" aria-label="图谱缩放">
      {canBack && <><IconButton label="返回上一个星图视角" shortcut="Esc" onClick={() => controls.current?.back()}><ArrowLeft /></IconButton><span /></>}
      <IconButton label="缩小图谱" onClick={() => controls.current?.zoom(1 / 1.22)}><Minus /></IconButton>
      <output ref={readout} aria-label="图谱缩放比例">100%</output>
      <IconButton label="放大图谱" onClick={() => controls.current?.zoom(1.22)}><Plus /></IconButton>
      <span />
      <IconButton label="适应窗口" shortcut="0" onClick={() => controls.current?.fit()}><Maximize /></IconButton>
    </div>
  </>;
}
