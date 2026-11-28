import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Popover from '@radix-ui/react-popover';
import {
  AlertTriangle, ArrowDownToLine, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpToLine, Ban, Check,
  CheckSquare, ChevronDown, Copy, CornerDownRight, Download, Ellipsis, Flag, HelpCircle, Lightbulb,
  Lock, Minus, Network, Pencil, Shapes, Spline, Square, Star, StickyNote, Tag as TagIcon, Trash2, Type, X,
} from 'lucide-react';
import { useStore, useStoreApi } from '@xyflow/react';
import { isGraphShape } from './graph-shapes';
import { ShapeChoices } from './graph-shape-picker';
import type { Rect } from './graph-geometry';
import { mindLayoutMeta } from './mind-map';
import {
  edgeArrows, edgeRoutes, mindLayouts, stickyNoteColor, topicMarkers,
  type GraphEdge, type GraphNode, type LineStyle, type MindLayout, type MindTopic, type Point, type TopicMarker,
} from './note-blocks';
import { IconButton, Menu, MenuContent, MenuItem } from './ui';

const palette = [
  ['深墨', '#24322a'], ['岩灰', '#667d70'], ['松绿', '#347359'], ['海蓝', '#3e69b2'], ['葡萄紫', '#7957a2'],
  ['陶橘', '#a65b43'], ['淡灰', '#dce4df'], ['浅绿', '#d9ebdf'], ['浅蓝', '#e0eafa'], ['浅紫', '#ece4f3'],
  ['暖白', '#ffffff'], ['杏黄', '#f5e4b9'], ['粉桃', '#f6ded5'],
] as const;

const noteColors = [
  ['麦黄', stickyNoteColor], ['杏橙', '#f6d7b9'], ['雾粉', '#f2d1d8'], ['丁香紫', '#e9dcf1'],
  ['青柠', '#e6ebc4'], ['薄荷绿', '#d5ebdc'], ['浅青', '#d2e9ec'], ['雾蓝', '#dbe3f7'],
];

function NoteColors({ value, onPick }: { value: string; onPick(value: string): void }) {
  return <div className="canvas-note-colors" role="group" aria-label="便签颜色">
    {noteColors.map(([name, color]) => <IconButton key={color} label={name} aria-pressed={value === color} onClick={() => onPick(color)}>
      <span className="canvas-note-swatch" style={{ backgroundColor: color }} aria-hidden="true">
        {value === color && <Check size={13} />}
      </span>
    </IconButton>)}
  </div>;
}

export function NotePicker({ open, active, shortcut, value, onOpenChange, onPick }: {
  open: boolean; active: boolean; shortcut: string; value: string; onOpenChange(open: boolean): void; onPick(value: string): void;
}) {
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild>
      <IconButton label="便签" shortcut={shortcut} aria-pressed={active}><StickyNote size={18} /></IconButton>
    </Popover.Trigger>
    <Popover.Content className="canvas-style-panel canvas-note-picker" aria-label="插入便签" side="right" align="start"
      sideOffset={12} collisionPadding={12} onOpenAutoFocus={event => event.preventDefault()}>
      <div className="canvas-note-picker-heading">便签<kbd>{shortcut}</kbd></div>
      <NoteColors value={value} onPick={onPick} />
    </Popover.Content>
  </Popover.Root>;
}

function Swatch({ value }: { value?: string }) {
  return value === 'transparent' ? <Ban size={14} /> : <span className="canvas-swatch" style={{ backgroundColor: value }} />;
}

function Colors({ label, value, onPick, fill }: {
  label: string; value?: string; onPick(value: string | undefined): void; fill?: boolean;
}) {
  return <div className="canvas-colors" role="group" aria-label={label}>
    <IconButton label={label + ' · 默认'} aria-pressed={value === undefined} onClick={() => onPick(undefined)}><Swatch /></IconButton>
    {fill && <IconButton label="无填充" aria-pressed={value === 'transparent'} onClick={() => onPick('transparent')}><Swatch value="transparent" /></IconButton>}
    {palette.map(([name, color]) => <IconButton key={color} label={label + ' · ' + name} aria-pressed={value === color}
      onClick={() => onPick(color)}><Swatch value={color} /></IconButton>)}
  </div>;
}

function StylePanel({ label, icon, children, wide }: {
  label: string; icon: ReactNode; children(close: () => void): ReactNode; wide?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <IconButton label={label} className="canvas-style-trigger">{icon}<ChevronDown size={10} className="canvas-control-chevron" /></IconButton>
    </Popover.Trigger>
    <Popover.Content className={wide ? 'canvas-shape-picker' : 'canvas-style-panel canvas-panel'} side="bottom" align="center"
      sideOffset={8} collisionPadding={12} aria-label={label} onOpenAutoFocus={event => event.preventDefault()}>
      {children(() => setOpen(false))}
    </Popover.Content>
  </Popover.Root>;
}

// Pen strokes default to 2.6 (see `.diagram-ink path`), connectors to 1.65, shape outlines to 1.25.
const penWeights = [1.5, 2.6, 4.5];
const penWeight = 2.6;

/**
 * `style` is what the item is drawn with, which for a mind-map relation includes defaults the layout projects onto
 * it. `onChange` therefore gets only the one property that was picked, to be merged into the stored style.
 */
function LineSettings({ label, style, onChange, allowHidden, ink }: {
  label: string; style?: LineStyle; onChange(change: LineStyle): void; allowHidden?: boolean; ink?: boolean;
}) {
  const weights = allowHidden ? [0, 1.25, 2.5, 4] : ink ? penWeights : [1.65, 2.5, 4];
  const base = weights[allowHidden || ink ? 1 : 0];
  return <StylePanel label={label} icon={allowHidden ? <Square style={{ strokeWidth: style?.weight ?? 1.65 }} /> : <Swatch value={style?.stroke} />}>
    {() => <>
      <Colors label={label + '颜色'} value={style?.stroke} onPick={stroke => onChange({ stroke })} />
      <div className="canvas-style-row" role="group" aria-label="线宽">
        {weights.map(weight => <IconButton key={weight} label={weight ? '线宽 ' + weight : '无描边'}
          aria-pressed={(style?.weight ?? base) === weight}
          onClick={() => onChange({ weight })}>
          {weight ? <Minus style={{ strokeWidth: weight }} /> : <Ban />}
        </IconButton>)}
        <span className="canvas-separator" />
        <IconButton label={style?.dashed ? '改为实线' : '改为虚线'} aria-pressed={!!style?.dashed} onClick={() => onChange({ dashed: !style?.dashed })}>
          <svg viewBox="0 0 20 16" width="18" height="16" aria-hidden="true"><path d="M2 8h16" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" /></svg>
        </IconButton>
      </div>
    </>}
  </StylePanel>;
}

/** Colour and width of the pen, set before drawing. Undefined values mean the default stroke. */
export type PenStyle = Pick<LineStyle, 'stroke' | 'weight'>;

/** The pen tool with its colour and width. Opening it picks up the pen; it stays open while both are adjusted. */
export function PenPicker({ open, active, shortcut, value, onOpenChange, onChange }: {
  open: boolean; active: boolean; shortcut: string; value: PenStyle; onOpenChange(open: boolean): void; onChange(value: PenStyle): void;
}) {
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild>
      <IconButton label="画笔" shortcut={shortcut} aria-pressed={active} className="canvas-pen-trigger">
        <Pencil size={18} />
        <span className="canvas-pen-dot" style={{ backgroundColor: value.stroke }} aria-hidden="true" />
      </IconButton>
    </Popover.Trigger>
    <Popover.Content className="canvas-style-panel canvas-panel canvas-pen-picker" aria-label="画笔颜色与粗细" side="right" align="start"
      sideOffset={12} collisionPadding={12} onOpenAutoFocus={event => event.preventDefault()}
      onCloseAutoFocus={event => event.preventDefault()}>
      <div className="canvas-note-picker-heading">画笔<kbd>{shortcut}</kbd></div>
      <Colors label="画笔颜色" value={value.stroke} onPick={stroke => onChange({ ...value, stroke })} />
      <div className="canvas-style-row" role="group" aria-label="画笔粗细">
        {penWeights.map(weight => <IconButton key={weight} label={'粗细 ' + weight}
          aria-pressed={(value.weight ?? penWeight) === weight}
          onClick={() => onChange({ ...value, weight: weight === penWeight ? undefined : weight })}>
          <Minus style={{ strokeWidth: weight }} />
        </IconButton>)}
      </div>
    </Popover.Content>
  </Popover.Root>;
}

export type Obstacles = { rects: Rect[]; points: Point[] };
type Reserve = { top?: number; bottom?: number; side?: number };

function overlap(a: Rect, b: Rect) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/**
 * Floating toolbar for the current selection. Prefers the space above the selection (clear of the rotate handle),
 * then below and the sides, picking the spot that covers the fewest nearby shapes, connectors and labels.
 */
export function CanvasToolbar({ rect, label, avoid, reserve = {}, className, children }: {
  rect: Rect; label: string; avoid?(near: Rect): Obstacles; reserve?: Reserve; className?: string; children: ReactNode;
}) {
  const surface = useStore(state => state.domNode);
  const [x, y, zoom] = useStore(state => state.transform);
  const viewWidth = useStore(state => state.width);
  const viewHeight = useStore(state => state.height);
  const toolbar = useRef<HTMLDivElement>(null);
  const scene = useStoreApi();
  const nearby = useRef<{ nodes: unknown; edges: unknown; area: string; found: Obstacles } | null>(null);
  const [size, setSize] = useState({ width: 200, height: 37 });
  useLayoutEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    const next = { width: element.offsetWidth, height: element.offsetHeight };
    if (next.width !== size.width || next.height !== size.height) setSize(next);
  });
  const outlineEl = surface?.parentElement?.querySelector<HTMLElement>('.canvas-outline[data-state="open"]');
  const rightEdge = outlineEl ? Math.min(viewWidth - 8, outlineEl.offsetLeft - 8) : viewWidth - 8;
  const screen = { x: rect.x * zoom + x, y: rect.y * zoom + y, width: rect.width * zoom, height: rect.height * zoom };
  if (!surface || screen.x + screen.width < 0 || screen.x > viewWidth || screen.y + screen.height < 0 || screen.y > viewHeight) return null;
  const { width, height } = size;
  const top = reserve.top ?? 6, bottom = reserve.bottom ?? 6, side = reserve.side ?? 6;
  const cx = screen.x + screen.width / 2, cy = screen.y + screen.height / 2;
  const gap = 10;
  const candidates = [
    { x: cx - width / 2, y: screen.y - top - gap - height },
    { x: cx - width / 2, y: screen.y + screen.height + bottom + gap },
    { x: screen.x + screen.width + side + gap, y: cy - height / 2 },
    { x: screen.x - side - gap - width, y: cy - height / 2 },
    { x: screen.x, y: screen.y - top - gap - height },
    { x: screen.x + screen.width - width, y: screen.y - top - gap - height },
  ].map(({ x: left, y: upper }) => ({
    x: Math.max(70, Math.min(Math.max(70, rightEdge - width), left)),
    y: Math.max(8, Math.min(viewHeight - height - 62, upper)),
  }));
  const keep = { x: screen.x - side, y: screen.y - top, width: screen.width + side * 2, height: screen.height + top + bottom };
  const near = { x: (keep.x - x) / zoom - 60, y: (keep.y - y) / zoom - 60, width: keep.width / zoom + 120, height: keep.height / zoom + 120 };
  // Obstacles live in flow space: panning the view changes none of them, so they are only collected again when
  // the scene or the area around the selection changes.
  const { nodes: sceneNodes, edges: sceneEdges } = scene.getState();
  const area = [near.x, near.y, near.width, near.height].map(Math.round).join(',');
  let cached = nearby.current;
  if (!cached || cached.nodes !== sceneNodes || cached.edges !== sceneEdges || cached.area !== area) {
    cached = { nodes: sceneNodes, edges: sceneEdges, area, found: avoid?.(near) ?? { rects: [], points: [] } };
    nearby.current = cached;
  }
  const found = cached.found;
  const rects = found.rects.map(item => ({ x: item.x * zoom + x, y: item.y * zoom + y, width: item.width * zoom, height: item.height * zoom }));
  const points = found.points.map(point => ({ x: point.x * zoom + x, y: point.y * zoom + y }));
  let best = candidates[0], bestScore = Infinity;
  candidates.forEach((candidate, index) => {
    const box = { ...candidate, width, height };
    const padded = { x: box.x - 4, y: box.y - 4, width: width + 8, height: height + 8 };
    let score = index * 40 + overlap(box, keep) * 1000;
    for (const item of rects) score += overlap(padded, item);
    for (const point of points) {
      if (point.x > padded.x && point.x < padded.x + padded.width && point.y > padded.y && point.y < padded.y + padded.height) score += 140;
    }
    if (score < bestScore) { best = candidate; bestScore = score; }
  });
  return createPortal(<div ref={toolbar} className={'canvas-object-tools nodrag nopan' + (className ? ' ' + className : '')} role="group" aria-label={label}
    style={{ left: best.x, top: best.y }} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    {children}
  </div>, surface);
}

export function NodeActions({ node, change, edit, duplicate, stack, remove, lock, onExport }: {
  node: GraphNode; change(change: Partial<GraphNode>): void; edit(): void;
  duplicate(): void; stack(front: boolean): void; remove(): void; lock?(): void; onExport?(mode: 'download' | 'copy'): void;
}) {
  const shape = isGraphShape(node.shape) ? node.shape : undefined;
  return <>
    {shape && <>
      <StylePanel label="更换图形" icon={<Shapes size={16} />} wide>{close =>
        <ShapeChoices current={shape} onPick={next => { change({ shape: next }); close(); }} />}
      </StylePanel>
      <span className="canvas-separator" />
    </>}
    {shape && <StylePanel label="填充" icon={<Swatch value={node.style?.fill} />}>
      {close => <Colors label="填充" fill value={node.style?.fill}
        onPick={fill => { change({ style: { ...node.style, fill } }); close(); }} />}
    </StylePanel>}
    {node.shape === 'note' && <StylePanel label="便签颜色" icon={<Swatch value={node.style?.fill ?? stickyNoteColor} />}>
      {close => <NoteColors value={node.style?.fill ?? stickyNoteColor}
        onPick={fill => { change({ style: { ...node.style, fill } }); close(); }} />}
    </StylePanel>}
    {shape && <LineSettings label="描边" allowHidden style={node.style}
      onChange={style => change({ style: { ...node.style, ...style } })} />}
    {node.shape === 'ink' && <LineSettings label="笔迹" ink style={node.style}
      onChange={style => change({ style: { ...node.style, ...style } })} />}
    {node.shape !== 'image' && node.shape !== 'ink' && <>
      <span className="canvas-separator" />
      <IconButton label="编辑文字" onClick={edit}><Type size={16} /></IconButton>
    </>}
    <Menu.Root>
      <Menu.Trigger asChild><IconButton label="图形操作"><Ellipsis size={17} /></IconButton></Menu.Trigger>
      <MenuContent align="end">
        <MenuItem icon={<Copy size={15} />} onSelect={duplicate}>创建副本</MenuItem>
        <MenuItem icon={<ArrowUpToLine size={15} />} onSelect={() => stack(true)}>移到顶层</MenuItem>
        <MenuItem icon={<ArrowDownToLine size={15} />} onSelect={() => stack(false)}>移到底层</MenuItem>
        {lock && <MenuItem icon={<Lock size={15} />} onSelect={lock}>锁定</MenuItem>}
        {onExport && <>
          <Menu.Separator className="menu-separator" />
          <MenuItem icon={<Download size={15} />} onSelect={() => onExport('download')}>下载为图片</MenuItem>
          <MenuItem icon={<Copy size={15} />} onSelect={() => onExport('copy')}>复制图片到粘贴板</MenuItem>
        </>}
        <Menu.Separator className="menu-separator" />
        <MenuItem icon={<Trash2 size={15} />} danger onSelect={remove}>删除</MenuItem>
      </MenuContent>
    </Menu.Root>
  </>;
}

const routeNames = { elbow: '折线', straight: '直线', curve: '曲线' };
const routeIcons = { elbow: CornerDownRight, straight: Minus, curve: Spline };
const arrowNames = { none: '无箭头', start: '起点箭头', end: '终点箭头', both: '双向箭头' };
const arrowIcons = { none: Minus, start: ArrowLeft, end: ArrowRight, both: ArrowLeftRight };

export function EdgeActions({ edge, change, restyle, edit, remove }: {
  edge: GraphEdge; change(change: Partial<GraphEdge>): void; restyle(change: LineStyle): void; edit(): void; remove(): void;
}) {
  const route = edge.route ?? 'elbow', arrows = edge.arrows ?? 'end';
  const Route = routeIcons[route], Arrow = arrowIcons[arrows];
  return <>
    <StylePanel label="连线走向" icon={<Route size={16} />}>{close =>
      <div className="canvas-style-row">
        {edgeRoutes.map(next => {
          const Icon = routeIcons[next];
          return <IconButton key={next} label={routeNames[next]} aria-pressed={next === route}
            onClick={() => { change({ route: next, bend: undefined }); close(); }}><Icon size={17} /></IconButton>;
        })}
      </div>}
    </StylePanel>
    <StylePanel label="箭头" icon={<Arrow size={16} />}>{close =>
      <div className="canvas-style-row">
        {edgeArrows.map(next => {
          const Icon = arrowIcons[next];
          return <IconButton key={next} label={arrowNames[next]} aria-pressed={next === arrows}
            onClick={() => { change({ arrows: next }); close(); }}><Icon size={17} /></IconButton>;
        })}
      </div>}
    </StylePanel>
    <LineSettings label="线条" style={edge.style} onChange={restyle} />
    <span className="canvas-separator" />
    <IconButton label="编辑连线文字" onClick={edit}><Type size={16} /></IconButton>
    <IconButton label="删除连线" onClick={remove}><Trash2 size={15} /></IconButton>
  </>;
}

const branchPalette = [
  ['默认', undefined], ['松绿', '#4e896d'], ['葡萄紫', '#746db0'], ['陶橘', '#bc785a'],
  ['湖蓝', '#478397'], ['莓紫', '#956e97'], ['琥珀', '#a18448'], ['海蓝', '#3e69b2'],
] as const;

export const topicMarkerInfo: Record<TopicMarker, { label: string; color: string; short?: string }> = {
  p1: { label: '优先级 P1', color: '#cf5246', short: 'P1' },
  p2: { label: '优先级 P2', color: '#dd7a30', short: 'P2' },
  p3: { label: '优先级 P3', color: '#4a7fc1', short: 'P3' },
  star: { label: '星标', color: '#c99a14' },
  flag: { label: '红旗', color: '#cf5246' },
  warn: { label: '风险提示', color: '#dd7a30' },
  idea: { label: '灵感', color: '#4c9a63' },
  question: { label: '疑问', color: '#8466c4' },
};

export function TopicMarkerGlyph({ marker, size = 12 }: { marker: TopicMarker; size?: number }) {
  const info = topicMarkerInfo[marker];
  if (info.short) {
    return <span className="topic-marker-pill" style={{ '--marker-color': info.color } as React.CSSProperties}>{info.short}</span>;
  }
  const Icon = marker === 'star' ? Star : marker === 'flag' ? Flag : marker === 'warn' ? AlertTriangle
    : marker === 'idea' ? Lightbulb : HelpCircle;
  return <span className="topic-marker-icon" style={{ color: info.color }} aria-hidden="true"><Icon size={size} /></span>;
}

function StructureGlyph({ layout }: { layout: MindLayout }) {
  switch (layout) {
    case 'both':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="9" y="6.5" width="6" height="5" rx="1.5" fill="currentColor" />
        <path d="M9 9H4M15 9H20M4 5V13M20 5V13" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>;
    case 'right':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="2" y="6.5" width="6" height="5" rx="1.5" fill="currentColor" />
        <path d="M8 9h5m0-4v8m0-8h7m-7 4h7m-7 4h7" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>;
    case 'left':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="16" y="6.5" width="6" height="5" rx="1.5" fill="currentColor" />
        <path d="M16 9h-5m0-4v8m0-8H4m7 4H4m7 4H4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>;
    case 'down':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="9" y="2" width="6" height="4.5" rx="1.5" fill="currentColor" />
        <path d="M12 6.5V10M5 10h14M5 10v4.5M12 10v4.5M19 10v4.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>;
    case 'tree':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="2.5" y="2" width="7" height="4" rx="1.2" fill="currentColor" />
        <path d="M6 6v8.5M6 10h4.5M6 14.5h4.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        <rect x="12" y="8" width="8.5" height="3.5" rx="1.2" fill="currentColor" opacity=".75" />
        <rect x="12" y="13" width="8.5" height="3.5" rx="1.2" fill="currentColor" opacity=".75" />
      </svg>;
    case 'fishbone':
      return <svg viewBox="0 0 24 18" width="22" height="16" aria-hidden="true">
        <rect x="16" y="6.5" width="6" height="5" rx="1.5" fill="currentColor" />
        <path d="M3 9h13M7 9l-3-5M11 9L8 4M7 9l-3 5M11 9l-3 5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
      </svg>;
  }
}

export function MindStructurePicker({ value, inherited, isRoot, onChange }: {
  value?: MindLayout; inherited?: MindLayout; isRoot?: boolean; onChange(next: MindLayout | undefined): void;
}) {
  const [open, setOpen] = useState(false);
  const effective = value ?? inherited ?? 'right';
  const choices = isRoot ? mindLayouts : mindLayouts.filter(layout => layout !== 'fishbone');
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <IconButton label={value ? '导图结构 · ' + mindLayoutMeta[value].label : '分支结构 · 跟随父级（' + mindLayoutMeta[effective].short + '）'} className="canvas-style-trigger">
        <Network size={16} /><ChevronDown size={10} className="canvas-control-chevron" />
      </IconButton>
    </Popover.Trigger>
    <Popover.Content className="canvas-style-panel canvas-panel canvas-structure-popover" side="bottom" align="center"
      sideOffset={8} collisionPadding={12} aria-label="导图结构" onOpenAutoFocus={event => event.preventDefault()}>
      {!isRoot && <button type="button" className="canvas-structure-item is-inherit" aria-pressed={value === undefined}
        onClick={() => { onChange(undefined); setOpen(false); }}>
        <span>跟随父级（默认）</span>
      </button>}
      <div className="canvas-structure-grid" role="group" aria-label="选择导图结构">
        {choices.map(layout => <button key={layout} type="button" className="canvas-structure-item"
          aria-pressed={value === layout} onClick={() => { onChange(layout); setOpen(false); }}>
          <StructureGlyph layout={layout} />
          <span>{mindLayoutMeta[layout].label}</span>
        </button>)}
      </div>
    </Popover.Content>
  </Popover.Root>;
}

/** True while an IME is composing: Enter and Esc then belong to the candidate window, not the field. */
const composingKey = (event: ReactKeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

export function TopicMetaPanel({ topic, canSummarize, onPatch }: {
  topic?: MindTopic; canSummarize: boolean; onPatch(change: Partial<MindTopic>): void;
}) {
  const [open, setOpen] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState(topic?.note ?? '');
  const [linkDraft, setLinkDraft] = useState(topic?.link ?? '');
  const [boundaryDraft, setBoundaryDraft] = useState(topic?.boundary?.label ?? '');
  const [summaryDraft, setSummaryDraft] = useState(topic?.summary ?? '');

  function syncDrafts(nextOpen: boolean) {
    if (nextOpen) {
      setNoteDraft(topic?.note ?? '');
      setLinkDraft(topic?.link ?? '');
      setBoundaryDraft(topic?.boundary?.label ?? '');
      setSummaryDraft(topic?.summary ?? '');
      setTagDraft('');
    }
    setOpen(nextOpen);
  }

  function addTag() {
    const clean = tagDraft.trim().replace(/^#/, '').slice(0, 24);
    if (!clean) return;
    const current = topic?.tags ?? [];
    if (!current.includes(clean)) onPatch({ tags: [...current, clean] });
    setTagDraft('');
  }

  const normalizedLink = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    return /^[a-z]+:/i.test(trimmed) ? trimmed : 'https://' + trimmed;
  };

  // Blur follows Enter, so both go through one check and an unchanged field adds no undo step.
  function saveBoundary() {
    const label = boundaryDraft.trim() || undefined;
    if (topic?.boundary && label !== topic.boundary.label) onPatch({ boundary: { ...topic.boundary, label } });
  }

  function saveSummary() {
    const text = summaryDraft.trim();
    // An emptied field is not a request to delete the summary; 「移除概要」 does that.
    if (!text) setSummaryDraft(topic?.summary ?? '');
    else if (text !== topic?.summary) onPatch({ summary: text });
  }

  return <Popover.Root open={open} onOpenChange={syncDrafts}>
    <Popover.Trigger asChild>
      <IconButton label="标记与属性" className="canvas-style-trigger">
        <TagIcon size={15} /><ChevronDown size={10} className="canvas-control-chevron" />
      </IconButton>
    </Popover.Trigger>
    <Popover.Content className="canvas-style-panel canvas-topic-meta" side="bottom" align="center" sideOffset={8}
      collisionPadding={12} aria-label="主题标记与属性" onOpenAutoFocus={event => event.preventDefault()}
      onPointerDown={event => event.stopPropagation()}>
      <div className="topic-meta-section">
        <div className="topic-meta-head">
          <span>标记与任务</span>
          <button type="button" className="topic-meta-toggle" aria-pressed={!!topic?.todo}
            onClick={() => onPatch({ todo: topic?.todo ? undefined : 'open' })}>
            <CheckSquare size={13} />{topic?.todo ? '取消待办' : '设为待办'}
          </button>
        </div>
        <div className="topic-meta-markers" role="group" aria-label="主题标记">
          <IconButton label="无标记" aria-pressed={!topic?.marker} onClick={() => onPatch({ marker: undefined })}>
            <Ban size={13} />
          </IconButton>
          {topicMarkers.map(marker => <IconButton key={marker} label={topicMarkerInfo[marker].label}
            aria-pressed={topic?.marker === marker} onClick={() => onPatch({ marker: topic?.marker === marker ? undefined : marker })}>
            <TopicMarkerGlyph marker={marker} size={14} />
          </IconButton>)}
        </div>
      </div>

      <div className="topic-meta-section">
        <div className="topic-meta-head"><span>分支配色</span></div>
        <div className="topic-meta-colors" role="group" aria-label="分支配色">
          {branchPalette.map(([name, value]) => <IconButton key={name} label={name} aria-pressed={topic?.color === value}
            onClick={() => onPatch({ color: value })}>
            <Swatch value={value} />
          </IconButton>)}
        </div>
      </div>

      <div className="topic-meta-section">
        <div className="topic-meta-head"><span>标签</span></div>
        <div className="topic-meta-tags">
          {(topic?.tags ?? []).map(tag => <span key={tag} className="topic-tag is-editable">
            #{tag}
            <button type="button" aria-label={'移除标签 ' + tag} onClick={() => {
              const next = (topic?.tags ?? []).filter(item => item !== tag);
              onPatch({ tags: next.length ? next : undefined });
            }}><X size={10} /></button>
          </span>)}
          <div className="topic-meta-tag-input">
            <input type="text" value={tagDraft} placeholder="输入标签按回车" maxLength={24}
              onChange={event => setTagDraft(event.target.value)}
              onKeyDown={event => {
                event.stopPropagation();
                if (composingKey(event)) return;
                if (event.key === 'Enter') { event.preventDefault(); addTag(); }
              }} />
            {tagDraft.trim() && <button type="button" className="text-button" onClick={addTag}>添加</button>}
          </div>
        </div>
      </div>

      <div className="topic-meta-section topic-meta-fields">
        <label>
          <span>备注</span>
          <textarea rows={2} value={noteDraft} placeholder="补充说明、细节或会议纪要…" maxLength={600}
            onChange={event => setNoteDraft(event.target.value)}
            onBlur={() => {
              const next = noteDraft.trim() || undefined;
              if (next !== topic?.note) onPatch({ note: next });
            }}
            onKeyDown={event => {
              event.stopPropagation();
              if (composingKey(event)) return;
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                const next = noteDraft.trim() || undefined;
                if (next !== topic?.note) onPatch({ note: next });
                setOpen(false);
              }
            }} />
        </label>
        <label>
          <span>超链接</span>
          <input type="url" value={linkDraft} placeholder="https://example.com" maxLength={400}
            onChange={event => setLinkDraft(event.target.value)}
            onBlur={() => {
              const next = normalizedLink(linkDraft);
              if (next !== topic?.link) onPatch({ link: next });
            }}
            onKeyDown={event => {
              event.stopPropagation();
              if (composingKey(event)) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                const next = normalizedLink(linkDraft);
                if (next !== topic?.link) onPatch({ link: next });
              }
            }} />
        </label>
        <div className="topic-meta-extras">
          <div className="topic-meta-extra-row">
            <button type="button" className="topic-meta-toggle" aria-pressed={!!topic?.boundary}
              onClick={() => onPatch({ boundary: topic?.boundary ? undefined : { label: boundaryDraft.trim() || '重点区域' } })}>
              {topic?.boundary ? '移除外框' : '添加外框'}
            </button>
            {topic?.boundary && <input type="text" value={boundaryDraft} placeholder="外框名称" maxLength={40}
              onChange={event => setBoundaryDraft(event.target.value)}
              onBlur={saveBoundary}
              onKeyDown={event => {
                event.stopPropagation();
                if (composingKey(event)) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  saveBoundary();
                }
              }} />}
          </div>
          {canSummarize && <div className="topic-meta-extra-row">
            <button type="button" className="topic-meta-toggle" aria-pressed={!!topic?.summary}
              onClick={() => onPatch({ summary: topic?.summary ? undefined : (summaryDraft.trim() || '阶段小结') })}>
              {topic?.summary ? '移除概要' : '添加概要'}
            </button>
            {topic?.summary !== undefined && <input type="text" value={summaryDraft} placeholder="概要文案" maxLength={60}
              onChange={event => setSummaryDraft(event.target.value)}
              onBlur={saveSummary}
              onKeyDown={event => {
                event.stopPropagation();
                if (composingKey(event)) return;
                if (event.key === 'Enter') {
                  event.preventDefault();
                  saveSummary();
                }
              }} />}
          </div>}
        </div>
      </div>
    </Popover.Content>
  </Popover.Root>;
}

export function QuickShapes({ at, onPick, onClose }: {
  at: Point; onPick(shape: GraphNode['shape']): void; onClose(keepLine: boolean): void;
}) {
  return <Popover.Root open onOpenChange={open => { if (!open) onClose(true); }}>
    <Popover.Anchor asChild><span className="canvas-quick-anchor" style={{ left: at.x, top: at.y }} /></Popover.Anchor>
    <Popover.Content className="canvas-shape-picker canvas-quick-picker" side="right" align="start" sideOffset={12}
      collisionPadding={14} aria-label="插入并连接" onEscapeKeyDown={event => { event.preventDefault(); onClose(false); }}
      onCloseAutoFocus={event => event.preventDefault()}>
      <ShapeChoices onPick={onPick} />
      <div className="canvas-quick-actions">
        <IconButton label="插入便签并连接" onClick={() => onPick('note')}><StickyNote size={15} /></IconButton>
        <IconButton label="插入文字并连接" onClick={() => onPick('text')}><Type size={15} /></IconButton>
        <button type="button" className="canvas-quick-keep" onClick={() => onClose(true)}>保留连线</button>
      </div>
    </Popover.Content>
  </Popover.Root>;
}
