import { t } from './i18n';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ArrowLeft, Maximize, Minus, Plus } from 'lucide-react';
import { wheelReader, type RelationPlot } from './relation-model';
import { clamp, meteorAt, mix, releaseStarBackdrops, starLight, type LabelBox, type Look } from './star-light';
import {
  constellationEdges, orbitSpeed, orbitTurn, ringTurn, starSystem, tilt, type LinkPaths, type Point, type StarEdge, type StarMap, type StarSystem,
} from './star-map';
import { IconButton } from './ui';

type Camera = { x: number; y: number; scale: number };
type View = { camera: Camera; system: StarSystem | null };
/** `plain` is a zoom step: the camera eases but the scene stays as it is. `revert` undoes the history change if the flight is cut short. */
type Flight = { from: Camera; to: View; start: number; duration: number; arriving: boolean; plain: boolean; revert: 'pop' | View | null };
type OrbitTransition = { from: Map<number, Point>; started: number };
/** Where the camera was, in terms that survive a new layout of the same scope. */
type Kept = { center: string | null; anchor: string; dx: number; dy: number; scale: number; system: string | null };
export type LinkBurst = { at: number; links: LinkPaths[] };
export type StarCanvasHandle = { fit(): void; focus(): void };
type Controls = { fit(): void; back(): void; zoom(factor: number): void; locate(id: number): boolean; paint(): void };
const noTags = new Set<number>();
const orbitDuration = 340;
/**
 * After the last input the sky keeps moving for a while (planets on their orbits, light along the links, the odd
 * meteor) at a calm frame rate, then eases to a stop until it is touched again. A meteor runs at full rate.
 */
const ambientStep = 33, ambientSpan = 20000;
/** At first sight the planets sweep in along their orbits, as if the sky had been wound back this many seconds. */
const windBack = 16, windDuration = 2600;
const ease = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };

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
  // Sky time only runs while the view is awake, so planets carry on from where they stopped instead of jumping.
  const skyClock = useRef(0);
  const kept = useRef<Kept | null>(null);
  const seenLocate = useRef<{ path: string } | null>(null);
  const live = useRef({ plot, locate, preview, tagged, noteTags, fresh, arrows, onSelect, onOpen });
  live.current = { plot, locate, preview, tagged, noteTags, fresh, arrows, onSelect, onOpen };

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
    const noteTagsNow = () => live.current.noteTags;
    const centerPath = plot.layout.center >= 0 ? plot.nodes[plot.layout.center].path : null;
    let light = starLight(context, plot, map, look(), noteTagsNow, schedule);
    const theme = new MutationObserver(() => {
      light.release();
      light = starLight(context, plot, map, look(), noteTagsNow, schedule);
      schedule();
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    let width = 0, height = 0, ratio = 1, frame = 0, ambientTimer = 0, fitted = 1, disposed = false;
    let overview: Camera = { x: 0, y: 0, scale: 1 };
    let camera = overview, system: StarSystem | null = null, flight: Flight | null = null, arrived = -Infinity;
    let zoomUntil = 0;
    let orbit: OrbitTransition | null = null, paintedAt = performance.now();
    let pointer: Point | null = null;
    let parallaxX = 0, parallaxY = 0, targetParallaxX = 0, targetParallaxY = 0;
    let press: { id: number; button: number; at: Point; camera: Camera; node: number; again: boolean; moved: boolean } | null = null;
    let lastClick = -1, lastClickAt = 0, lastClickPlace: Point = [0, 0], lastPreview = -1, previewAt = 0;
    let lastInput = performance.now();
    const readWheel = wheelReader();
    let held: { box: LabelBox; x: number; y: number } | null = null;
    let density: MediaQueryList | null = null;
    let tags: ReadonlySet<number> = noTags, constellation: StarEdge[] = [];
    let lastBurst: LinkBurst | null = null, linkEdges: StarEdge[] = [], labels: LabelBox[] = [];
    let tickedAt = performance.now();
    // How long a frame takes to draw, smoothed. The idle sky waits at least three times that between frames, so on a
    // huge library it slows down rather than keep the main thread busy.
    let cost = 4;

    // Bodies that circle something, parents before their moons, with their resting offset on the untilted plane.
    const count = plot.nodes.length;
    const bodies = Array.from({ length: count }, (_, i) => i).filter(i => map.anchors[i] >= 0)
      .sort((a, b) => map.roles[a] - map.roles[b]);
    const restX = new Float32Array(count), restY = new Float32Array(count), spin = new Float32Array(count);
    for (const id of bodies) {
      const anchor = map.anchors[id];
      restX[id] = map.positions[id][0] - map.positions[anchor][0];
      restY[id] = (map.positions[id][1] - map.positions[anchor][1]) / tilt;
      const sun = map.roles[anchor] === 1 ? anchor : map.anchors[anchor];
      spin[id] = orbitSpeed(Math.hypot(restX[id], restY[id])) * orbitTurn(map.seeds[sun]);
    }
    // Where every star is in this frame, in world units. A focused system starts turning from the moment it is shown.
    const placeX = new Float32Array(count), placeY = new Float32Array(count);
    const born = new WeakMap<StarSystem, number>();
    /** A system laid out again for a new window size keeps turning from where it was. */
    const relaid = (before: StarSystem, after: StarSystem) => {
      const at = born.get(before);
      if (at !== undefined) born.set(after, at);
      return after;
    };
    place(skyClock.current, reducedMotion.matches || performance.now() - opened.current > windDuration ? 0 : -windBack);

    function schedule() {
      if (ambientTimer) {
        window.clearTimeout(ambientTimer);
        ambientTimer = 0;
      }
      if (!frame && !disposed) frame = requestAnimationFrame(paint);
    }

    function paintNow() {
      if (disposed) return;
      cancelAnimationFrame(frame);
      paint(performance.now());
    }

    function touch() { lastInput = performance.now(); }
    // The idle sky (orbits, twinkling, meteors) repaints everything, so it only runs while someone can see it and has
    // recently used it.
    const awake = () => !reducedMotion.matches && !document.hidden && document.hasFocus() && !canvas.closest('[inert]')
      && performance.now() - lastInput < ambientSpan;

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

    /**
     * Moves every body to where it is at this moment of sky time: planets around their suns, moons around their
     * planets, and the rings of a focused system about its centre. `wound` is extra time, in seconds, for the opening.
     */
    function place(clock: number, wound: number) {
      for (let id = 0; id < count; id++) {
        placeX[id] = map.positions[id][0];
        placeY[id] = map.positions[id][1];
      }
      for (const id of bodies) {
        const anchor = map.anchors[id];
        const angle = spin[id] * (clock / 1000 + wound), cos = Math.cos(angle), sin = Math.sin(angle);
        placeX[id] = placeX[anchor] + restX[id] * cos - restY[id] * sin;
        placeY[id] = placeY[anchor] + (restX[id] * sin + restY[id] * cos) * tilt;
      }
      if (!system) return;
      if (!born.has(system)) born.set(system, clock);
      const age = (clock - born.get(system)!) / 1000;
      const [ox, oy] = system.origin;
      for (const [id, [x, y]] of system.positions) {
        const level = system.levels.get(id) ?? 0;
        const angle = level ? ringTurn[Math.min(level, ringTurn.length) - 1] * age : 0;
        const dx = x - ox, dy = (y - oy) / .72, cos = Math.cos(angle), sin = Math.sin(angle);
        placeX[id] = ox + dx * cos - dy * sin;
        placeY[id] = oy + (dx * sin + dy * cos) * .72;
      }
    }

    function viewAt(id: number, progress = orbitProgress(paintedAt)): Point {
      const from = orbit?.from.get(id);
      return from && progress < 1 ? [mix(from[0], placeX[id], progress), mix(from[1], placeY[id], progress)] : [placeX[id], placeY[id]];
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
      // Every star that joins or leaves the system eases from where it is now to wherever its new place has moved on to.
      const from = new Map<number, Point>();
      for (const id of ids) from.set(id, viewAt(id, progress));
      system = next;
      orbit = from.size ? { from, started: time } : null;
    }

    /** Returns false only when the canvas has no size yet, so the caller can try again. */
    function locate(id: number) {
      if (!width) return false;
      const cruise = flight && !flight.plain ? flight : null;
      if (id < 0 || cruise?.to.system?.center === id) return true;
      const origin = viewAt(id);
      const scale = Math.max(camera.scale, Math.min(3.4, fitted * 2.65));
      const distance = Math.hypot(origin[0] - camera.x, origin[1] - camera.y) * camera.scale;
      if (system?.center === id && distance < 2 && Math.abs(camera.scale - scale) < .01) return true;
      // A flight that is still under way already left its departure in the history; a detour keeps that one entry.
      if (cruise?.revert !== 'pop') {
        history.push(cruise ? cruise.to : { camera, system });
        if (history.length > 20) history.shift();
      }
      setCanBack(true);
      const target = { camera: { x: origin[0], y: origin[1], scale }, system: localSystem(id, origin, scale) };
      moveCamera(target, clamp(710 + distance * .59, 820, 1750), true, 'pop');
      return true;
    }

    function moveCamera(to: View, duration: number, arriving: boolean, revert: Flight['revert'] = null) {
      pointer = null;
      if (reducedMotion.matches) {
        camera = to.camera;
        settle(to.system, performance.now());
        flight = null;
        arrived = -Infinity;
      } else {
        flight = { from: camera, to, duration, start: performance.now(), arriving, plain: false, revert };
      }
      schedule();
    }

    function back() {
      const previous = history.pop();
      if (!previous) return;
      live.current.onSelect(previous.system?.center ?? -1);
      setCanBack(history.length > 0);
      moveCamera(previous, 520, false, previous);
    }

    function interrupt() {
      zoomUntil = 0;
      if (!flight) return;
      const { plain, revert } = flight;
      flight = null;
      if (plain) return;
      // The flight never arrived: the view it left is still the current one, so the history goes back to match.
      if (revert === 'pop') history.pop();
      else if (revert) history.push(revert);
      setCanBack(history.length > 0);
      live.current.onSelect(system?.center ?? -1);
    }

    function project(progress: number) {
      for (let id = 0; id < count; id++) {
        const from = progress < 1 ? orbit?.from.get(id) : undefined;
        const x = from ? mix(from[0], placeX[id], progress) : placeX[id];
        const y = from ? mix(from[1], placeY[id], progress) : placeY[id];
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
      if (result >= 0) {
        held = null;
        return result;
      }
      const inside = (box: LabelBox) => x >= box.x - 3 && x <= box.x + box.w + 3 && y >= box.y - 3 && y <= box.y + box.h + 3;
      // A hovered star trades its name for a card, which takes its box out of the next frame's list. Hold on to
      // the box that was hit for as long as the pointer stays in it and the star has not moved.
      if (held && inside(held.box) && Math.abs(xs[held.box.id] - held.x) < 1 && Math.abs(ys[held.box.id] - held.y) < 1) return held.box.id;
      const box = labels.find(inside);
      held = box ? { box, x: xs[box.id], y: ys[box.id] } : null;
      return box?.id ?? -1;
    }

    function paint(time: number) {
      frame = 0;
      if (ambientTimer) {
        window.clearTimeout(ambientTimer);
        ambientTimer = 0;
      }
      const current = live.current;
      // Props are swapped during render, a moment before this effect is replaced; never mix them with the old plot.
      if (!width || !height || current.plot !== plot) return;
      paintedAt = time;
      let velocity = 0, shift = 0;
      if (flight) {
        const progress = reducedMotion.matches ? 1 : clamp((time - flight.start) / flight.duration);
        const accel = progress ** 3 * (10 + progress * (6 * progress - 15));
        const from = flight.from, to = flight.to.camera;
        if (!flight.plain) {
          velocity = Math.sin(progress * Math.PI) ** 2;
          shift = Math.min(1.4, Math.hypot(to.x - from.x, to.y - from.y) * camera.scale / Math.max(240, width));
        }
        camera = { x: mix(from.x, to.x, accel), y: mix(from.y, to.y, accel), scale: from.scale * (to.scale / from.scale) ** accel };
        if (progress === 1) {
          if (!flight.plain) {
            arrived = flight.arriving && !reducedMotion.matches ? time : -Infinity;
            settle(flight.to.system, time);
          }
          flight = null;
        }
      }
      // Only a real flight hides the system, the names and the hover card; a zoom step keeps the scene as it is.
      const cruising = !!flight && !flight.plain;
      const intro = reducedMotion.matches ? Infinity : time - opened.current;
      // Planets, light and meteors ease out over the last moments before the sky goes to sleep, rather than freeze.
      const motion = reducedMotion.matches ? 0 : clamp((ambientSpan - (time - lastInput)) / 1500);
      // Sky time holds still during a flight: the star being flown to stays where the camera is heading.
      if (!cruising) skyClock.current += clamp(time - tickedAt, 0, 100) * motion;
      tickedAt = time;
      place(skyClock.current, -windBack * (1 - ease(intro / windDuration)) ** 2);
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
      const hover = pointer && !press?.moved && !cruising ? hit(...pointer) : -1;
      const age = reducedMotion.matches ? Infinity : time - arrived;
      const freshAge = reducedMotion.matches ? Infinity : time - (current.fresh?.at ?? -Infinity);
      const lock = reducedMotion.matches ? 1 : clamp((time - previewAt) / 280);
      context!.setTransform(ratio, 0, 0, ratio, 0, 0);
      const drawing = performance.now();
      labels = light({ width, height, ...camera, fitted, screenX: xs, screenY: ys, system: cruising ? null : system, arrival: age,
        flight: velocity, shift, preview: current.preview, lock, hover, tagged: tags, constellation,
        fresh: freshAge < 2750 && !cruising ? linkEdges : [], freshAge, arrows: current.arrows, intro,
        // With reduced motion the sky is a still picture: twinkling and breathing suns hold their phase on every repaint.
        time: reducedMotion.matches ? 0 : time, parallaxX, parallaxY, motion, clock: skyClock.current });
      cost = mix(cost, performance.now() - drawing, .2);
      canvas.style.cursor = press?.moved ? 'grabbing' : hover >= 0 ? 'pointer' : 'grab';
      const text = Math.round(camera.scale / fitted * 100) + '%';
      if (readout.current && readout.current.value !== text) readout.current.value = text;
      if (flight || orbit || parallaxActive || intro < windDuration || (system && age < 1630) || (current.preview >= 0 && lock < 1)
        || (linkEdges.length && freshAge < 2750)) {
        schedule();
      } else if (awake()) {
        const pace = Math.min(120, Math.max(ambientStep, cost * 3));
        const step = look() === 'night' && (meteorAt(time) || meteorAt(time + pace)) ? 0 : pace;
        ambientTimer = window.setTimeout(() => { ambientTimer = 0; if (awake()) schedule(); }, step);
      }
    }

    function resize() {
      const first = !width || !height;
      const nextWidth = canvas.clientWidth, nextHeight = canvas.clientHeight, nextRatio = Math.min(2, devicePixelRatio);
      if (!nextWidth || !nextHeight) return;
      if (!first && nextWidth === width && nextHeight === height && nextRatio === ratio) return;
      width = nextWidth; height = nextHeight; ratio = nextRatio;
      // Assigning a size clears the bitmap even when the value is the same.
      const backingWidth = Math.round(width * ratio), backingHeight = Math.round(height * ratio);
      if (canvas.width !== backingWidth) canvas.width = backingWidth;
      if (canvas.height !== backingHeight) canvas.height = backingHeight;
      bounds();
      if (first) {
        const saved = kept.current;
        kept.current = null;
        const anchor = saved && saved.center === centerPath ? map.ids.get(saved.anchor) : undefined;
        if (saved && anchor !== undefined) {
          // The same scope was laid out again (a link or a note changed): stay where the camera was.
          const scale = clamp(saved.scale, fitted * .31, Math.max(6, fitted * 6));
          const focus = saved.system === null ? undefined : map.ids.get(saved.system);
          if (focus !== undefined) {
            camera = { x: map.positions[focus][0], y: map.positions[focus][1], scale };
            system = localSystem(focus, map.positions[focus], scale);
          } else {
            camera = { x: map.positions[anchor][0] + saved.dx, y: map.positions[anchor][1] + saved.dy, scale };
          }
          setCanBack(false);
        } else {
          fit(false);
        }
        const pending = live.current.locate;
        const target = pending && pending !== seenLocate.current ? map.ids.get(pending.path) : undefined;
        if (target !== undefined) {
          seenLocate.current = pending;
          locate(target);
        }
      } else {
        if (system) system = relaid(system, localSystem(system.center, system.origin, camera.scale));
        if (flight?.plain) {
          flight.to.system = system;
        } else if (flight?.to.system) {
          const target = flight.to.system;
          flight.to.system = relaid(target, localSystem(target.center, target.origin, flight.to.camera.scale));
        }
      }
      // The resize cleared the canvas; repaint before the browser presents the frame so it never shows blank.
      paintNow();
    }

    function densityChanged() {
      watchDensity();
      resize();
    }
    // Moving the window to a display with another pixel ratio changes no CSS size, so no resize is observed.
    function watchDensity() {
      density?.removeEventListener('change', densityChanged);
      density = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)');
      density.addEventListener('change', densityChanged);
    }

    function zoomAt(factor: number, x: number, y: number) {
      interrupt();
      const previous = camera.scale;
      const scale = clamp(previous * factor, fitted * .31, Math.max(6, fitted * 6));
      camera = { scale,
        x: camera.x + (x - width / 2) * (1 / previous - 1 / scale),
        y: camera.y + (y - height / 2) * (1 / previous - 1 / scale) };
      // A drag pans from the camera it started on: move that reference along, or the next move undoes the zoom.
      if (press?.moved && pointer) {
        press.camera = camera;
        press.at = pointer;
      }
      schedule();
    }

    function zoomStep(factor: number, x: number, y: number) {
      if (reducedMotion.matches) { zoomAt(factor, x, y); return; }
      if (flight && !flight.plain) interrupt();
      const now = performance.now();
      const base = flight && now < zoomUntil ? flight.to.camera : camera;
      const scale = clamp(base.scale * factor, fitted * .31, Math.max(6, fitted * 6));
      const target: Camera = {
        scale,
        x: base.x + (x - width / 2) * (1 / base.scale - 1 / scale),
        y: base.y + (y - height / 2) * (1 / base.scale - 1 / scale),
      };
      zoomUntil = now + 210;
      flight = { from: camera, to: { camera: target, system }, duration: 150, start: now, arriving: false, plain: true, revert: null };
      schedule();
    }

    function down(event: PointerEvent) {
      if (!event.isPrimary || (event.button !== 0 && event.button !== 2)) return;
      touch();
      const at: Point = [event.offsetX, event.offsetY];
      // The first click sends the camera flying, so the star is no longer under a second press. Match the second
      // click of a double-click by place and time instead of by what is under the pointer now.
      const again = event.button === 0 && lastClick >= 0 && performance.now() - lastClickAt < 420
        && Math.hypot(at[0] - lastClickPlace[0], at[1] - lastClickPlace[1]) < 8;
      press = { id: event.pointerId, button: event.button, at, camera, again, moved: false,
        node: event.button !== 0 ? -1 : again ? lastClick : hit(...at) };
      canvas.setPointerCapture(event.pointerId);
      canvas.focus({ preventScroll: true });
    }

    function move(event: PointerEvent) {
      touch();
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
          }
          camera = { ...press.camera, x: press.camera.x - dx / press.camera.scale, y: press.camera.y - dy / press.camera.scale };
        }
      }
      schedule();
    }

    function up(event: PointerEvent) {
      if (press?.id !== event.pointerId) return;
      const { node, moved, button, again, at } = press;
      press = null;
      if (!moved && button === 0) {
        if (node >= 0) {
          const now = performance.now();
          if (again || (lastClick === node && now - lastClickAt < 420)) {
            lastClick = -1;
            lastClickAt = 0;
            live.current.onOpen(node);
          } else {
            lastClick = node;
            lastClickAt = now;
            lastClickPlace = at;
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
    // The right button pans, and macOS asks for the menu on press rather than on release: never show one here.
    function contextMenu(event: MouseEvent) { event.preventDefault(); }
    function blurred() {
      press = null;
      if (ambientTimer) {
        window.clearTimeout(ambientTimer);
        ambientTimer = 0;
      }
    }
    function wheel(event: WheelEvent) {
      event.preventDefault();
      touch();
      const move = readWheel(event, height);
      if ('zoom' in move) {
        zoomAt(move.zoom, event.offsetX, event.offsetY);
        return;
      }
      interrupt();
      camera = { ...camera, x: camera.x + move.x / camera.scale, y: camera.y + move.y / camera.scale };
      if (press?.moved && pointer) {
        press.camera = camera;
        press.at = pointer;
      }
      schedule();
    }
    let gestureScale = 1;
    function pinchStart(event: Event) { event.preventDefault(); gestureScale = 1; }
    function pinch(event: Event) {
      event.preventDefault();
      touch();
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (!(scale > 0)) return;
      const rect = canvas.getBoundingClientRect();
      zoomAt(scale / gestureScale, clientX - rect.left, clientY - rect.top);
      gestureScale = scale;
    }
    /**
     * `[` and `]` walk the stars linked to the focused one. With nothing linked to walk (the overview, a lone star), or
     * with Shift held, they step through every note instead, in the order the sky names them: suns first, then planets,
     * moons and unlinked notes, each by how linked it is. That reaches every note, disconnected ones included.
     */
    function hopStar(step: 1 | -1, everywhere: boolean) {
      const currentCenter = flight?.to.system?.center ?? system?.center ?? -1;
      let target = -1;
      if (currentCenter >= 0 && !everywhere) {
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
      }
      if (target < 0 && map.labels.length) {
        const at = currentCenter >= 0 ? map.labels.indexOf(currentCenter) : -1;
        target = map.labels[at < 0 ? (step > 0 ? 0 : map.labels.length - 1) : (at + step + map.labels.length) % map.labels.length];
      }
      if (target >= 0) {
        live.current.onSelect(target);
        locate(target);
      }
    }
    function keyboard(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      touch();
      // Tab is left alone so focus can move on to the zoom buttons and the toolbar.
      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        event.preventDefault();
        hopStar(event.code === 'BracketRight' ? 1 : -1, event.shiftKey);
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
    window.addEventListener('blur', blurred, options);
    window.addEventListener('focus', () => { touch(); schedule(); }, options);
    const size = new ResizeObserver(resize);
    size.observe(canvas);
    watchDensity();
    resize();
    return () => {
      if (width && height && plot.nodes.length) {
        const view = flight && !flight.plain ? flight.to : { camera, system };
        let anchor = 0, nearest = Infinity;
        for (let id = 0; id < plot.nodes.length; id++) {
          const distance = (map.positions[id][0] - view.camera.x) ** 2 + (map.positions[id][1] - view.camera.y) ** 2;
          if (distance < nearest) { nearest = distance; anchor = id; }
        }
        kept.current = { center: centerPath, anchor: plot.nodes[anchor].path, scale: view.camera.scale,
          dx: view.camera.x - map.positions[anchor][0], dy: view.camera.y - map.positions[anchor][1],
          system: view.system ? plot.nodes[view.system.center].path : null };
      }
      events.abort();
      size.disconnect();
      theme.disconnect();
      density?.removeEventListener('change', densityChanged);
      cancelAnimationFrame(frame);
      if (ambientTimer) window.clearTimeout(ambientTimer);
      controls.current = null;
      light.release();
      disposed = true;
    };

  }, [plot, map, depth]);

  // Each request is followed once: a new layout of the same sky must not pull the camera back to an old search.
  useEffect(() => {
    if (!locate || locate === seenLocate.current) return;
    const id = map.ids.get(locate.path);
    if (id !== undefined && controls.current?.locate(id)) seenLocate.current = locate;
  }, [locate, map]);

  useEffect(() => { controls.current?.paint(); }, [arrows, preview, tagged, fresh]);
  // A new layout keeps the backdrop; leaving the star view gives its memory back.
  useEffect(() => releaseStarBackdrops, []);

  return <>
    <canvas ref={canvasRef} className="relation-canvas" tabIndex={0}
      aria-label={t('relations.starMapArrowKeysPanPlusOr')} />
    <div className="relation-zoom" role="group" aria-label={t('relations.graphZoom')}>
      {canBack && <><IconButton label={t('relations.backPreviousStarMapView')} shortcut="Esc" onClick={() => controls.current?.back()}><ArrowLeft /></IconButton><span /></>}
      <IconButton label={t('relations.zoomOutLabel')} onClick={() => controls.current?.zoom(1 / 1.22)}><Minus /></IconButton>
      <output ref={readout} aria-label={t('relations.graphZoomLevel')}>100%</output>
      <IconButton label={t('relations.zoomInLabel')} onClick={() => controls.current?.zoom(1.22)}><Plus /></IconButton>
      <span />
      <IconButton label={t('relations.fitWindow')} shortcut="0" onClick={() => controls.current?.fit()}><Maximize /></IconButton>
    </div>
  </>;
}
