import { t } from './i18n';
import { useEffect, useRef } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { IconButton } from './ui';
import { relationDefaults, wheelReader, type RelationPlot } from './relation-model';
import { startRelationMotion } from './relation-motion';

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const nodeColors = ['--accent', '--graph-green', '--graph-blue', '--graph-ochre', '--graph-mauve', '--graph-teal'];

interface CanvasControls {
  fit(): void;
  zoom(factor: number): void;
  locate(node: number): void;
  paint(): void;
}

export function RelationCanvas({ plot, positions, selected, locate, arrows, onSelect, onOpen }: {
  plot: RelationPlot; positions: Float32Array; selected: number; locate: { path: string } | null; arrows: boolean;
  onSelect: (index: number) => void; onOpen: (index: number) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const zoomReadout = useRef<HTMLOutputElement>(null);
  const controls = useRef<CanvasControls>(null);
  // Where the view was, anchored to a note so it survives a fresh layout of the same scope.
  const kept = useRef<{ center: string | null; anchor: string; x: number; y: number; scale: number } | null>(null);
  const seenLocate = useRef<{ path: string } | null>(null);
  const live = useRef({ selected, arrows, onSelect, onOpen });
  live.current = { selected, arrows, onSelect, onOpen };

  useEffect(() => {
    const canvas = canvasRef.current!;
    const context = canvas.getContext('2d');
    if (!context) return;
    const { nodes, edges, labels, connected, layout } = plot;
    const centerPath = layout.center >= 0 ? nodes[layout.center].path : null;
    const coordinates = positions.slice();
    const xs = new Float32Array(nodes.length);
    const ys = new Float32Array(nodes.length);
    const textWidths = new Float32Array(nodes.length);
    const swatches = nodeColors.map((_, index) => nodes.flatMap((node, i) => node.color === index ? [i] : []));
    let width = 0, height = 0, dpr = 1, frame = 0;
    let x = 0, y = 0, scale = 1, fitted = 1, minScale = 0.08;
    let point: { x: number; y: number } | null = null;
    let drag: {
      id: number; node: number; startX: number; startY: number; offsetX: number; offsetY: number; moved: boolean;
    } | null = null;
    let motion: ReturnType<typeof startRelationMotion> = null;
    let motionFrame: number | undefined;
    let tween: { fromX: number; fromY: number; fromScale: number; toX: number; toY: number; toScale: number; start: number; duration: number } | null = null;
    let zoomTarget: { scale: number; until: number } | null = null;
    let focusBlend = 0;
    let lastBlendTime: number | undefined;
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let lastClickNode = -1, doubleClickNode = -1;
    let density: MediaQueryList | null = null;
    let palette = nodeColors.map(() => '#466957');
    let ink = '#29342e', line = '#60746c', accent = '#466957', paper = '#fbfcfa';

    function cancelTween() {
      tween = null;
      zoomTarget = null;
    }

    function tweenTo(toX: number, toY: number, toScale: number, duration: number) {
      if (reduceMotion.matches || duration <= 0) {
        cancelTween();
        x = toX;
        y = toY;
        scale = toScale;
        schedule();
        return;
      }
      tween = { fromX: x, fromY: y, fromScale: scale, toX, toY, toScale, start: performance.now(), duration };
      schedule();
    }

    function readColors() {
      const style = getComputedStyle(canvas);
      const read = (name: string) => style.getPropertyValue(name).trim();
      palette = nodeColors.map(read);
      ink = read('--ink');
      line = read('--ink-muted');
      accent = read('--accent');
      paper = read('--paper');
      schedule();
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(draw);
    }

    function drawNow() {
      cancelAnimationFrame(frame);
      draw(performance.now());
    }

    /** Measures the graph against the stage and returns the camera that shows all of it. */
    function extent() {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < nodes.length; i++) {
        minX = Math.min(minX, coordinates[i * 2]);
        maxX = Math.max(maxX, coordinates[i * 2]);
        minY = Math.min(minY, coordinates[i * 2 + 1]);
        maxY = Math.max(maxY, coordinates[i * 2 + 1]);
      }
      const spaceX = Math.max(120, width - (nodes.length < 35 ? 164 : 84));
      const spaceY = Math.max(120, height - (nodes.length < 35 ? 218 : 110));
      fitted = Math.min(1.7, spaceX / Math.max(62, maxX - minX), spaceY / Math.max(62, maxY - minY));
      minScale = Math.min(0.12, fitted * 0.35);
      return { toScale: fitted, toX: width / 2 - (minX + maxX) * fitted / 2, toY: height / 2 - (minY + maxY) * fitted / 2 };
    }

    function fit(animate = false) {
      if (!width || !height) return;
      const { toX, toY, toScale } = extent();
      zoomTarget = null;
      tweenTo(toX, toY, toScale, animate ? 240 : 0);
    }

    function zoomAt(factor: number, px: number, py: number, duration = 0) {
      if (duration > 0 && !reduceMotion.matches) {
        const now = performance.now();
        const active = zoomTarget && now < zoomTarget.until;
        const baseScale = active ? zoomTarget!.scale : scale;
        const baseX = active && tween ? tween.toX : x;
        const baseY = active && tween ? tween.toY : y;
        const next = clamp(baseScale * factor, minScale, 6);
        const nextX = px - (px - baseX) * next / baseScale;
        const nextY = py - (py - baseY) * next / baseScale;
        zoomTarget = { scale: next, until: now + duration + 60 };
        tweenTo(nextX, nextY, next, duration);
        return;
      }
      cancelTween();
      const next = clamp(scale * factor, minScale, 6);
      x = px - (px - x) * next / scale;
      y = py - (py - y) * next / scale;
      scale = next;
      // A pan remembers where the pointer grabbed the view: keep that in step, or the next move jumps.
      if (drag && drag.node < 0 && drag.moved && point) {
        drag.offsetX = point.x - x;
        drag.offsetY = point.y - y;
      }
      schedule();
    }

    function radius(index: number) {
      return Math.max(1.25, layout.radii[index] * clamp(scale, 0.38, 1.25));
    }

    function hit(px: number, py: number) {
      let best = -1, distance = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        const dx = coordinates[i * 2] * scale + x - px;
        const dy = coordinates[i * 2 + 1] * scale + y - py;
        const square = dx * dx + dy * dy;
        const target = Math.max(8, radius(i) + 3);
        if (square <= target * target && square < distance) {
          best = i;
          distance = square;
        }
      }
      return best;
    }

    function draw(time: number) {
      frame = 0;
      if (tween) {
        const progress = reduceMotion.matches ? 1 : clamp((time - tween.start) / tween.duration, 0, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        x = tween.fromX + (tween.toX - tween.fromX) * eased;
        y = tween.fromY + (tween.toY - tween.fromY) * eased;
        scale = tween.fromScale * Math.pow(tween.toScale / tween.fromScale, eased);
        if (progress >= 1) tween = null;
        else schedule();
      }
      if (motion) {
        const seconds = motionFrame === undefined ? 1 / 60 : Math.min(0.05, (time - motionFrame) / 1000);
        if (!reduceMotion.matches && motion.advance(seconds, scale)) {
          motionFrame = time;
          schedule();
        } else {
          motionFrame = undefined;
          if (drag?.node !== motion.source || reduceMotion.matches) motion = null;
        }
      }
      const ctx = context!;
      const hover = drag?.node ?? (point ? hit(point.x, point.y) : -1);
      const focus = hover !== -1 ? hover : live.current.selected;
      const targetBlend = focus !== -1 ? 1 : 0;
      if (reduceMotion.matches) {
        focusBlend = targetBlend;
        lastBlendTime = undefined;
      } else if (Math.abs(targetBlend - focusBlend) > 0.004) {
        const dt = lastBlendTime === undefined ? 1 / 60 : Math.min(0.05, (time - lastBlendTime) / 1000);
        focusBlend += (targetBlend - focusBlend) * (1 - Math.exp(-dt * 15));
        lastBlendTime = time;
        schedule();
      } else {
        focusBlend = targetBlend;
        lastBlendTime = undefined;
      }
      const adjacent = connected[focus];
      const inFocus = (id: number) => id === focus || adjacent?.has(id);
      canvas!.style.cursor = drag ? 'grabbing' : hover !== -1 ? 'move' : 'grab';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      for (let id = 0; id < nodes.length; id++) {
        xs[id] = coordinates[id * 2] * scale + x;
        ys[id] = coordinates[id * 2 + 1] * scale + y;
      }

      function drawEdges(highlight: boolean) {
        ctx.beginPath();
        for (const [source, target] of edges) {
          if (highlight !== (source === focus || target === focus)) continue;
          const fromX = xs[source], fromY = ys[source], toX = xs[target], toY = ys[target];
          if (Math.max(fromX, toX) < 0 || Math.min(fromX, toX) > width
            || Math.max(fromY, toY) < 0 || Math.min(fromY, toY) > height) continue;
          ctx.moveTo(fromX, fromY);
          ctx.lineTo(toX, toY);
          if (live.current.arrows) {
            const dx = toX - fromX, dy = toY - fromY;
            const square = dx * dx + dy * dy;
            const gap = radius(target) + 2;
            const minimum = radius(source) + gap + 10;
            if (square < minimum * minimum) continue;
            const distance = Math.sqrt(square);
            const ux = dx / distance, uy = dy / distance;
            const arrowX = toX - ux * gap, arrowY = toY - uy * gap;
            ctx.moveTo(arrowX - ux * 6 + uy * 3, arrowY - uy * 6 - ux * 3);
            ctx.lineTo(arrowX, arrowY);
            ctx.lineTo(arrowX - ux * 6 - uy * 3, arrowY - uy * 6 + ux * 3);
          }
        }
        ctx.globalAlpha = highlight ? 0.72 * focusBlend : 0.24 - 0.175 * focusBlend;
        ctx.strokeStyle = highlight ? accent : line;
        ctx.lineWidth = relationDefaults.linkThickness * (highlight ? 1.4 : 1);
        ctx.stroke();
      }
      drawEdges(false);
      if (focus !== -1) drawEdges(true);

      function drawNodes(highlight: boolean) {
        ctx.globalAlpha = highlight ? 1 : 0.83 - 0.60 * focusBlend;
        swatches.forEach((ids, color) => {
          ctx.beginPath();
          for (const id of ids) {
            if (highlight !== Boolean(inFocus(id))) continue;
            const px = xs[id], py = ys[id];
            if (px < -16 || px > width + 16 || py < -16 || py > height + 16) continue;
            const r = radius(id);
            ctx.moveTo(px + r, py);
            ctx.arc(px, py, r, 0, 2 * Math.PI);
          }
          ctx.fillStyle = palette[color];
          ctx.fill();
        });
      }
      drawNodes(false);
      if (focus !== -1) drawNodes(true);
      ctx.globalAlpha = 1;
      const ring = focus !== -1 ? focus : layout.center;
      if (ring >= 0) {
        ctx.beginPath();
        ctx.arc(xs[ring], ys[ring], radius(ring) + 4, 0, 2 * Math.PI);
        ctx.globalAlpha = focus !== -1 ? Math.max(0.2, focusBlend) : 1;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.font = '12px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const placed: [number, number, number][] = [];
      const zoom = scale / fitted;
      const labelOpacity = 0.84 * clamp(1 + Math.log2(zoom) - relationDefaults.textFadeThreshold, 0, 1);
      const overview = nodes.length > 280 && zoom <= 1.25;
      const limit = focus !== -1 ? 28 : overview ? 16 : 42;
      function drawLabel(id: number) {
        const px = xs[id], py = ys[id] + radius(id) + 12;
        if (px < 0 || py < 0 || px > width || py > height) return;
        const measured = textWidths[id] || (textWidths[id] = ctx.measureText(nodes[id].label).width);
        const half = measured / 2 + 4;
        if (placed.some(([otherX, otherY, otherHalf]) => Math.abs(px - otherX) < half + otherHalf && Math.abs(py - otherY) < 17)) return;
        placed.push([px, py, half]);
        ctx.fillStyle = paper;
        ctx.globalAlpha = id === focus ? 1 : labelOpacity;
        ctx.fillRect(px - half, py - 8, half * 2, 16);
        ctx.fillStyle = id === focus ? accent : ink;
        ctx.fillText(nodes[id].label, px, py);
      }
      if (focus !== -1) drawLabel(focus);
      for (const id of labels) {
        if (!labelOpacity || placed.length >= limit) break;
        if (id === focus || (focus !== -1 && !inFocus(id))) continue;
        if (focus === -1 && overview && connected[id].size < 4) continue;
        drawLabel(id);
      }
      ctx.globalAlpha = 1;
      const text = Math.round(zoom * 100) + '%';
      if (zoomReadout.current && zoomReadout.current.value !== text) zoomReadout.current.value = text;
    }

    function onResize() {
      const first = !width || !height;
      const nextWidth = canvas!.clientWidth, nextHeight = canvas!.clientHeight, nextDpr = Math.min(2, devicePixelRatio);
      if (!nextWidth || !nextHeight) return;
      if (!first && nextWidth === width && nextHeight === height && nextDpr === dpr) return;
      if (!first) {
        x += (nextWidth - width) / 2;
        y += (nextHeight - height) / 2;
      }
      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      // Assigning a size clears the bitmap even when the value is the same.
      const backingWidth = Math.round(width * dpr), backingHeight = Math.round(height * dpr);
      if (canvas!.width !== backingWidth) canvas!.width = backingWidth;
      if (canvas!.height !== backingHeight) canvas!.height = backingHeight;
      if (first) {
        const saved = kept.current;
        kept.current = null;
        const anchor = saved && saved.center === centerPath ? nodes.findIndex(node => node.path === saved.anchor) : -1;
        if (saved && anchor >= 0) {
          // The same scope was laid out again: keep the note that was in view where it was, at the same zoom.
          extent();
          scale = clamp(saved.scale, minScale, 6);
          x = saved.x - coordinates[anchor * 2] * scale;
          y = saved.y - coordinates[anchor * 2 + 1] * scale;
        } else {
          fit();
        }
      }
      // The resize cleared the canvas; repaint before the browser presents the frame so it never shows blank.
      drawNow();
    }

    function densityChanged() {
      watchDensity();
      onResize();
    }
    // Moving the window to a display with another pixel ratio changes no CSS size, so no resize is observed.
    function watchDensity() {
      density?.removeEventListener('change', densityChanged);
      density = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)');
      density.addEventListener('change', densityChanged);
    }

    function pointerDown(event: PointerEvent) {
      if (event.button !== 0 || !event.isPrimary) return;
      cancelTween();
      const px = event.offsetX, py = event.offsetY;
      const node = hit(px, py);
      if (node >= 0 && motion?.source !== node) {
        motion = null;
        motionFrame = undefined;
      }
      drag = {
        id: event.pointerId, node, startX: px, startY: py, moved: false,
        offsetX: node >= 0 ? (px - x) / scale - coordinates[node * 2] : px - x,
        offsetY: node >= 0 ? (py - y) / scale - coordinates[node * 2 + 1] : py - y,
      };
      canvas!.setPointerCapture(event.pointerId);
      canvas!.focus({ preventScroll: true });
      schedule();
    }

    function moveDrag(event: PointerEvent) {
      if (drag?.id !== event.pointerId) return;
      const px = event.offsetX, py = event.offsetY;
      if (!drag.moved) {
        if (Math.abs(px - drag.startX) + Math.abs(py - drag.startY) < 4) return;
        drag.moved = true;
        if (drag.node >= 0 && motion?.source !== drag.node && !reduceMotion.matches) {
          motion = startRelationMotion(drag.node, coordinates, connected, layout.radii);
        }
      }
      if (drag.node >= 0) {
        coordinates[drag.node * 2] = (px - x) / scale - drag.offsetX;
        coordinates[drag.node * 2 + 1] = (py - y) / scale - drag.offsetY;
      } else {
        x = px - drag.offsetX;
        y = py - drag.offsetY;
      }
    }

    function pointerMove(event: PointerEvent) {
      moveDrag(event);
      point = { x: event.offsetX, y: event.offsetY };
      schedule();
    }
    function pointerUp(event: PointerEvent) {
      if (drag?.id !== event.pointerId) return;
      moveDrag(event);
      const clicked = drag.moved ? -1 : drag.node;
      doubleClickNode = clicked === lastClickNode ? clicked : -1;
      lastClickNode = clicked;
      if (!drag.moved) live.current.onSelect(clicked);
      drag = null;
      point = { x: event.offsetX, y: event.offsetY };
      schedule();
    }
    function clearPointer() {
      point = null;
      schedule();
    }
    function cancelPointer(event: PointerEvent) {
      if (drag?.id !== event.pointerId) return;
      drag = null;
      lastClickNode = doubleClickNode = -1;
      clearPointer();
    }
    function doubleClick(event: MouseEvent) {
      const id = hit(event.offsetX, event.offsetY);
      if (id >= 0 && id === doubleClickNode) live.current.onOpen(id);
    }
    const readWheel = wheelReader();
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const move = readWheel(event, height);
      if ('zoom' in move) { zoomAt(move.zoom, event.offsetX, event.offsetY); return; }
      cancelTween();
      x -= move.x;
      y -= move.y;
      // A drag in progress pans from where the pointer grabbed the view: keep that in step.
      if (drag && drag.node < 0 && drag.moved && point) {
        drag.offsetX = point.x - x;
        drag.offsetY = point.y - y;
      }
      schedule();
    }
    let gestureScale = 1;
    function pinchStart(event: Event) { event.preventDefault(); gestureScale = 1; }
    function pinch(event: Event) {
      event.preventDefault();
      const { scale: next, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (!(next > 0)) return;
      const rect = canvas!.getBoundingClientRect();
      zoomAt(next / gestureScale, clientX - rect.left, clientY - rect.top);
      gestureScale = next;
    }
    /** Steps the selection through the notes, most connected first, and brings each one into view. */
    function hop(step: 1 | -1) {
      if (!labels.length) return;
      const at = labels.indexOf(live.current.selected);
      const next = labels[at < 0 ? (step > 0 ? 0 : labels.length - 1) : (at + step + labels.length) % labels.length];
      live.current.onSelect(next);
      controls.current?.locate(next);
    }
    function keyboard(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        event.preventDefault();
        hop(event.code === 'BracketRight' ? 1 : -1);
        return;
      }
      // A held key repeats faster than one step eases in: add to where the view is heading, not to where it is.
      const toX = tween?.toX ?? x, toY = tween?.toY ?? y, toScale = tween?.toScale ?? scale;
      switch (event.key) {
        case 'ArrowLeft': tweenTo(toX + 44, toY, toScale, 120); break;
        case 'ArrowRight': tweenTo(toX - 44, toY, toScale, 120); break;
        case 'ArrowUp': tweenTo(toX, toY + 44, toScale, 120); break;
        case 'ArrowDown': tweenTo(toX, toY - 44, toScale, 120); break;
        case '+': case '=': zoomAt(1.22, width / 2, height / 2, 150); break;
        case '-': zoomAt(1 / 1.22, width / 2, height / 2, 150); break;
        case '0': fit(true); break;
        case 'Enter': if (live.current.selected >= 0) live.current.onOpen(live.current.selected); break;
        default: return;
      }
      event.preventDefault();
      schedule();
    }

    controls.current = {
      fit: () => fit(true), zoom: factor => zoomAt(factor, width / 2, height / 2, 150), paint: schedule,
      locate(node) {
        const nextScale = Math.max(scale, 0.88);
        point = null;
        zoomTarget = null;
        tweenTo(width / 2 - coordinates[node * 2] * nextScale, height / 2 - coordinates[node * 2 + 1] * nextScale, nextScale, 240);
      },
    };
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    canvas.addEventListener('pointerdown', pointerDown, options);
    canvas.addEventListener('pointermove', pointerMove, options);
    canvas.addEventListener('pointerup', pointerUp, options);
    canvas.addEventListener('pointercancel', cancelPointer, options);
    canvas.addEventListener('lostpointercapture', cancelPointer, options);
    canvas.addEventListener('pointerleave', clearPointer, options);
    canvas.addEventListener('dblclick', doubleClick, options);
    canvas.addEventListener('wheel', wheel, { ...options, passive: false });
    canvas.addEventListener('gesturestart', pinchStart, { ...options, passive: false });
    canvas.addEventListener('gesturechange', pinch, { ...options, passive: false });
    canvas.addEventListener('keydown', keyboard, options);
    const size = new ResizeObserver(onResize);
    size.observe(canvas);
    const theme = new MutationObserver(readColors);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    watchDensity();
    readColors();
    onResize();
    return () => {
      if (width && height && nodes.length) {
        let anchor = 0, nearest = Infinity;
        for (let i = 0; i < nodes.length; i++) {
          const dx = coordinates[i * 2] * scale + x - width / 2, dy = coordinates[i * 2 + 1] * scale + y - height / 2;
          if (dx * dx + dy * dy < nearest) { nearest = dx * dx + dy * dy; anchor = i; }
        }
        kept.current = { center: centerPath, anchor: nodes[anchor].path, scale,
          x: coordinates[anchor * 2] * scale + x, y: coordinates[anchor * 2 + 1] * scale + y };
      }
      cancelAnimationFrame(frame);
      listeners.abort();
      size.disconnect();
      theme.disconnect();
      density?.removeEventListener('change', densityChanged);
      controls.current = null;
    };
  }, [plot, positions]);

  // Each request is followed once: a refreshed layout must not pull the view back to an old search.
  useEffect(() => {
    if (!locate || locate === seenLocate.current) return;
    const id = plot.nodes.findIndex(node => node.path === locate.path);
    if (id === -1 || !controls.current) return;
    seenLocate.current = locate;
    controls.current.locate(id);
  }, [locate, plot, positions]);

  useEffect(() => { controls.current?.paint(); }, [selected, arrows]);

  return <>
    <canvas ref={canvasRef} className="relation-canvas" tabIndex={0}
      aria-label={t('relations.noteGraphArrowKeysPanPlusOr')} />
    <div className="relation-zoom" role="group" aria-label={t('relations.graphZoom')}>
      <IconButton label={t('relations.zoomOutLabel')} onClick={() => controls.current?.zoom(1 / 1.22)}><Minus /></IconButton>
      <output ref={zoomReadout} aria-label={t('relations.graphZoomLevel')}>100%</output>
      <IconButton label={t('relations.zoomInLabel')} onClick={() => controls.current?.zoom(1.22)}><Plus /></IconButton>
      <span />
      <IconButton label={t('relations.fitWindow')} shortcut="0" onClick={() => controls.current?.fit()}><Maximize /></IconButton>
    </div>
  </>;
}
