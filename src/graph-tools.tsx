import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDownToLine, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpToLine, Ban, ChevronDown,
  Check, Copy, CornerDownRight, Ellipsis, Minus, Shapes, Spline, Square, StickyNote, Trash2, Type,
} from 'lucide-react';
import { useStore } from '@xyflow/react';
import { isGraphShape } from './graph-shapes';
import { ShapeChoices } from './graph-shape-picker';
import { edgeArrows, edgeRoutes, stickyNoteColor, type GraphEdge, type GraphNode, type LineStyle, type Point } from './note-blocks';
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

function LineSettings({ label, style, onChange, allowHidden }: {
  label: string; style?: LineStyle; onChange(style: LineStyle): void; allowHidden?: boolean;
}) {
  const weights = allowHidden ? [0, 1.25, 2.5, 4] : [1.65, 2.5, 4];
  return <StylePanel label={label} icon={allowHidden ? <Square style={{ strokeWidth: style?.weight ?? 1.65 }} /> : <Swatch value={style?.stroke} />}>
    {() => <>
      <Colors label={label + '颜色'} value={style?.stroke} onPick={stroke => onChange({ ...style, stroke })} />
      <div className="canvas-style-row" role="group" aria-label="线宽">
        {weights.map(weight => <IconButton key={weight} label={weight ? '线宽 ' + weight : '无描边'}
          aria-pressed={(style?.weight ?? weights[allowHidden ? 1 : 0]) === weight}
          onClick={() => onChange({ ...style, weight })}>
          {weight ? <Minus style={{ strokeWidth: weight }} /> : <Ban />}
        </IconButton>)}
        <span className="canvas-separator" />
        <IconButton label={style?.dashed ? '改为实线' : '改为虚线'} aria-pressed={!!style?.dashed} onClick={() => onChange({ ...style, dashed: !style?.dashed })}>
          <svg viewBox="0 0 20 16" width="18" height="16" aria-hidden="true"><path d="M2 8h16" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" /></svg>
        </IconButton>
      </div>
    </>}
  </StylePanel>;
}

export function CanvasToolbar({ at, offset = 18, width, label, avoid = [], children }: {
  at: Point; offset?: number; width: number; label: string; avoid?: Point[]; children: ReactNode;
}) {
  const surface = useStore(state => state.domNode);
  const [x, y, zoom] = useStore(state => state.transform);
  const viewWidth = useStore(state => state.width);
  const viewHeight = useStore(state => state.height);
  const anchorX = at.x * zoom + x, anchorY = at.y * zoom + y;
  if (!surface || anchorX < 0 || anchorX > viewWidth || anchorY < 0 || anchorY > viewHeight) return null;
  const left = Math.max(width / 2 + 64, Math.min(anchorX, viewWidth - width / 2 - 10));
  const clamp = (value: number) => Math.max(8, Math.min(viewHeight - 46, value));
  const preferred = anchorY + offset + 38 < viewHeight ? anchorY + offset : anchorY - 54;
  const obstructed = avoid.filter(point => Math.abs(point.x * zoom + x - left) <= width / 2 + 12)
    .map(point => point.y * zoom + y);
  const candidates = [preferred, ...obstructed.flatMap(y => [y - 51, y + 13])]
    .map(clamp).sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred));
  const top = candidates.find(candidate => obstructed.every(y => y < candidate - 12 || y > candidate + 50)) ?? candidates[0];
  return createPortal(<div className="canvas-object-tools nodrag nopan" role="group" aria-label={label}
    style={{ left, top }} onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
    {children}
  </div>, surface);
}

export function NodeActions({ node, change, edit, duplicate, stack, remove }: {
  node: GraphNode; change(change: Partial<GraphNode>): void; edit(): void;
  duplicate(): void; stack(front: boolean): void; remove(): void;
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

export function EdgeActions({ edge, change, edit, remove }: {
  edge: GraphEdge; change(change: Partial<GraphEdge>): void; edit(): void; remove(): void;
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
    <LineSettings label="线条" style={edge.style} onChange={style => change({ style })} />
    <span className="canvas-separator" />
    <IconButton label="编辑连线文字" onClick={edit}><Type size={16} /></IconButton>
    <IconButton label="删除连线" onClick={remove}><Trash2 size={15} /></IconButton>
  </>;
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
