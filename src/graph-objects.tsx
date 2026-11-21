import { memo, useLayoutEffect, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { BaseEdge, EdgeLabelRenderer, Handle, Position, useStore, useUpdateNodeInternals, type Edge, type EdgeProps, type Node, type NodeHandle, type NodeProps } from '@xyflow/react';
import { ChevronLeft, ChevronRight, GitFork, Plus, RotateCw, Trash2, Type } from 'lucide-react';
import { BlockImage } from './block-image';
import type { BlockImages } from './block-workspace';
import { edgeGeometry, nodeCenter, nodePort, rotate, rotatedSize, shapeTextColor } from './graph-geometry';
import { ShapeArt } from './graph-shape-picker';
import { isGraphShape } from './graph-shapes';
import { topicLayout, topicLines, type LayoutNode, type TopicAction } from './mind-map';
import { topicKeys } from './graph-shortcuts';
import { CanvasToolbar, EdgeActions, NodeActions } from './graph-tools';
import { nodeSize, ports, stickyNoteColor, type GraphEdge, type GraphKind, type GraphNode, type Point } from './note-blocks';
import { IconButton } from './ui';

type LabelActions = { change(label: string): void; finish(label: string | null): void; insert?(action: TopicAction): void };
type PointerStart = ReactPointerEvent<HTMLButtonElement>;

export type CanvasNode = Node<{
  node: LayoutNode;
  loadImage: BlockImages['loadImage'];
  label?: LabelActions;
  editable: boolean;
  controls?: boolean;
  change(change: Partial<GraphNode>): void;
  edit(): void;
  duplicate(): void;
  stack(front: boolean): void;
  remove(): void;
  adjust(event: PointerStart, corner: Point | 'rotate'): void;
  topic?: { insert(action: TopicAction): void; fold(): void; layout(): void };
}, 'diagram' | 'edge-anchor'>;

export type CanvasEdge = Edge<{
  edge: GraphEdge;
  kind: GraphKind;
  controls: boolean;
  draft: boolean;
  label?: LabelActions;
  change(change: Partial<GraphEdge>): void;
  edit(): void;
  remove(): void;
  bend(event: PointerStart, at: Point): void;
}, 'connector'>;

function DiagramLabel({ value, actions, name, className, placeholder, multiline }: {
  value: string; actions: LabelActions; name: string; className: string; placeholder?: string; multiline?: boolean;
}) {
  const input = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const cancel = useRef(false);
  const composing = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  const Field = multiline ? 'textarea' : 'input';
  return <Field ref={(element: HTMLInputElement | HTMLTextAreaElement | null) => { input.current = element; }}
    className={className + ' nodrag nopan' + (multiline ? ' nowheel' : '')}
    aria-label={name} placeholder={placeholder} maxLength={160} defaultValue={value}
    onChange={event => { if (!composing.current) actions.change(event.currentTarget.value); }}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={event => { composing.current = false; actions.change(event.currentTarget.value); }}
    onBlur={event => actions.finish(cancel.current ? null : event.currentTarget.value)}
    onKeyDown={event => {
      event.stopPropagation();
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Tab' && actions.insert) {
        event.preventDefault();
        event.currentTarget.blur();
        actions.insert(event.shiftKey ? 'parent' : 'child');
        return;
      }
      if ((event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) || event.key === 'Escape') {
        event.preventDefault();
        cancel.current = event.key === 'Escape';
        event.currentTarget.blur();
      }
    }} />;
}

const corners = [
  { x: -1, y: -1, name: '左上' }, { x: 1, y: -1, name: '右上' },
  { x: 1, y: 1, name: '右下' }, { x: -1, y: 1, name: '左下' },
];

const position = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

export function modelHandles(node: GraphNode): NodeHandle[] {
  if (node.shape === 'ink') return [];
  return ports.map(port => {
    const at = nodePort(node, port);
    return { id: port, type: 'source', x: at.x - 4.5, y: at.y - 4.5, width: 9, height: 9, position: position[at.side] };
  });
}

export const freeHandle: NodeHandle = { id: 'anchor', type: 'source', position: Position.Right, x: 0, y: 0, width: 1, height: 1 };

function TransformControls({ node, adjust }: Pick<CanvasNode['data'], 'node' | 'adjust'>) {
  const zoom = useStore(state => state.transform[2]);
  const { width, height } = nodeSize(node);
  return <div className="diagram-transform" style={{ '--handle-scale': 1 / zoom } as CSSProperties}>
    {corners.map(corner => <button key={corner.name} type="button" className="diagram-resize nodrag nopan"
      aria-label={'调整' + corner.name + '角'} tabIndex={-1} onPointerDown={event => adjust(event, corner)}
      style={{ left: (corner.x + 1) * width / 2, top: (corner.y + 1) * height / 2,
        cursor: corner.x === corner.y ? 'nwse-resize' : 'nesw-resize' }} />)}
    <button type="button" className="diagram-rotate nodrag nopan" aria-label="旋转图形" tabIndex={-1}
      onPointerDown={event => adjust(event, 'rotate')}
      style={{ left: -19 / zoom, top: height + 19 / zoom }}><RotateCw size={13} /></button>
  </div>;
}

function TopicControls({ node, actions, selected }: {
  node: LayoutNode; actions: NonNullable<CanvasNode['data']['topic']>; selected: boolean;
}) {
  const zoom = useStore(state => state.transform[2]);
  const { side, children, descendants } = node.topicView!;
  const collapsed = !!node.topic?.collapsed;
  const Chevron = side === 'left' ? ChevronRight : ChevronLeft;
  return <div className="topic-controls" data-side={side} style={{ '--topic-zoom': 1 / zoom } as CSSProperties}>
    {selected && <IconButton label="添加子级" shortcut={topicKeys.child} onClick={event => {
      event.stopPropagation();
      actions.insert('child');
    }}><Plus size={14} /></IconButton>}
    {children > 0 && (selected || collapsed) && <IconButton label={collapsed ? '展开子级（' + descendants + '）' : '折叠子级'}
      shortcut={topicKeys.fold} className={collapsed ? 'topic-fold-count' : undefined} onClick={event => {
        event.stopPropagation();
        actions.fold();
      }}>{collapsed ? descendants : <Chevron size={13} />}</IconButton>}
  </div>;
}

const DiagramNode = memo(function DiagramNode({ data, id, selected, dragging, positionAbsoluteX, positionAbsoluteY }: NodeProps<CanvasNode>) {
  const { node, label, editable, loadImage } = data;
  const updateInternals = useUpdateNodeInternals();
  const { width, height } = nodeSize(node);
  useLayoutEffect(() => {
    updateInternals(id);
  }, [id, width, height, node.rotation, updateInternals]);
  const topic = node.topicView;
  const root = topic?.depth === 0;
  const note = node.shape === 'note' && !topic;
  const fill = note ? node.style?.fill ?? stickyNoteColor : node.style?.fill;
  const style = {
    '--diagram-fill': fill,
    '--diagram-stroke': node.style?.stroke,
    '--diagram-weight': node.style?.weight,
    '--diagram-dash': node.style?.dashed ? '5 4' : undefined,
    '--diagram-text': shapeTextColor(fill),
    '--note-shadow': fill === 'transparent' ? 'none' : undefined,
    '--topic-tone': topic?.color,
    transform: node.rotation ? 'rotate(' + node.rotation + 'deg)' : undefined,
  } as CSSProperties;
  const size = rotatedSize(node), center = nodeCenter({ ...node, x: positionAbsoluteX, y: positionAbsoluteY });
  return <>
    <div className={'diagram-node is-' + node.shape + (topic ? ' diagram-topic' + (root ? ' is-root' : '') : '')} style={style}>
      {node.shape === 'ink' && node.ink
        ? <svg className="diagram-ink" viewBox={'0 0 ' + node.ink.width + ' ' + node.ink.height} aria-hidden="true"><path d={node.ink.path} /></svg>
        : <>
          {topic ? <span className="diagram-topic-paper" /> : isGraphShape(node.shape)
            ? <ShapeArt shape={node.shape} className="diagram-shape-art" /> : <span className="diagram-shape" />}
          {label ? <DiagramLabel value={node.label} actions={label} name={topic ? '主题名称' : note ? '便签内容' : '节点名称'}
              placeholder={topic ? '新主题' : note ? '写点什么…' : undefined} multiline={note} className="diagram-label-input" />
            : node.shape === 'image' && node.image ? <BlockImage target={node.image} alt={node.label} load={loadImage} />
              : topic ? <span className="diagram-topic-text">{topicLines(node.label, width - (root ? 34 : 25)).join('\n')}</span>
              : <span className="diagram-label">{node.label}</span>}
        </>}
      {data.controls && selected && !label && (isGraphShape(node.shape) || note) && <TransformControls node={node} adjust={data.adjust} />}
      {topic && data.topic && !dragging && !label && (selected || node.topic?.collapsed) &&
        <TopicControls actions={data.topic} node={node} selected={!!selected} />}
    </div>
    {node.shape !== 'ink' && ports.map(port => {
      const at = nodePort(node, port);
      return <Handle key={port} className={'diagram-port' + (topic ? ' topic-port' : '')} type="source" id={port} position={position[at.side]} isConnectable={editable}
        aria-label={{ top: '上方连线端口', right: '右侧连线端口', bottom: '下方连线端口', left: '左侧连线端口' }[port]}
        style={{ left: at.x, top: at.y, right: 'auto', bottom: 'auto', transform: 'translate(-50%, -50%)' }} />;
    })}
    {editable && data.controls && selected && !dragging && !label && <CanvasToolbar
      at={{ x: center.x, y: center.y + size.height / 2 }} width={note ? 124 : 216} label={note ? '便签工具' : '图形工具'}>
      <NodeActions node={node} change={data.change} edit={data.edit} duplicate={data.duplicate} stack={data.stack} remove={data.remove} />
    </CanvasToolbar>}
    {topic && data.topic && selected && !dragging && !label && <CanvasToolbar
      at={{ x: center.x, y: center.y - height / 2 }} offset={-49} width={190} label="主题工具">
      <IconButton label="编辑主题" shortcut="F2" onClick={data.edit}><Type size={16} /></IconButton>
      <IconButton label="添加同级" shortcut={topicKeys.sibling} onClick={() => data.topic?.insert('sibling')}> <Plus size={16} /></IconButton>
      {root && <IconButton label={topicLayout(node) === 'both' ? '切换为向右展开' : '切换为双侧展开'}
        aria-pressed={topicLayout(node) === 'both'} onClick={data.topic.layout}><GitFork size={17} /></IconButton>}
      <span className="canvas-separator" />
      <IconButton label="删除主题" shortcut="Delete" onClick={data.remove}><Trash2 size={15} /></IconButton>
    </CanvasToolbar>}
  </>;
});

function FreeAnchor() {
  return <Handle type="source" id="anchor" className="diagram-free-anchor" position={Position.Right} isConnectable={false} />;
}

export const nodeTypes = { diagram: DiagramNode, 'edge-anchor': FreeAnchor };

function DiagramEdge({ data, id, selected, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }: EdgeProps<CanvasEdge>) {
  if (!data) return null;
  const { edge, kind, draft, controls, label } = data;
  const geometry = edgeGeometry(edge,
    { x: sourceX, y: sourceY, side: typeof edge.source === 'string' ? sourcePosition : undefined },
    { x: targetX, y: targetY, side: typeof edge.target === 'string' ? targetPosition : undefined }, kind);
  const color = edge.style?.stroke ?? 'var(--canvas-line)';
  const center = geometry.center;
  return <>
    {selected && <path className="diagram-edge-halo" d={geometry.path} fill="none" strokeWidth={geometry.weight + 4.5} />}
    <BaseEdge id={id} path={geometry.path} interactionWidth={edge.branch ? 0 : 18}
      style={{ stroke: color, strokeWidth: geometry.weight, strokeDasharray: draft || edge.style?.dashed ? '6 4' : undefined }} />
    {geometry.startArrow && <polygon points={geometry.startArrow} fill={color} className="diagram-arrow" />}
    {geometry.endArrow && <polygon points={geometry.endArrow} fill={color} className="diagram-arrow" />}
    {selected && controls && !label && geometry.bendAxis && <EdgeLabelRenderer>
      <button type="button" tabIndex={-1} aria-label="拖动连线拐点" className="diagram-bend nodrag nopan"
        style={{ left: center.x, top: center.y, cursor: geometry.bendAxis === 'x' ? 'ew-resize' : 'ns-resize' }}
        onPointerDown={event => data.bend(event, center)} />
    </EdgeLabelRenderer>}
    {(edge.label || label) && <EdgeLabelRenderer>
      <div className={'diagram-edge-label nodrag nopan' + (selected && !label ? ' is-selected' : '')}
        style={{ left: center.x, top: center.y }} onDoubleClick={event => { event.stopPropagation(); data.edit(); }}>
        {label ? <DiagramLabel value={edge.label ?? ''} actions={label} name="连线文字" className="diagram-edge-input" /> : edge.label}
      </div>
    </EdgeLabelRenderer>}
    {selected && controls && !label && <CanvasToolbar at={center} offset={-54} width={242} label="连线工具"
      avoid={[{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, center]}>
      <EdgeActions edge={edge} change={data.change} edit={data.edit} remove={data.remove} />
    </CanvasToolbar>}
  </>;
}

export const edgeTypes = { connector: DiagramEdge };

export function resizeNode(node: GraphNode, corner: Point, delta: Point, keepRatio: boolean): GraphNode {
  const { width, height } = nodeSize(node);
  const angle = node.rotation ?? 0;
  const local = rotate(delta, -angle);
  const minimum = node.shape === 'note' ? 48 : 24;
  let nextWidth = Math.max(minimum, width + corner.x * local.x);
  let nextHeight = Math.max(minimum, height + corner.y * local.y);
  if (keepRatio || node.shape === 'circle' || node.shape === 'connector') {
    const dW = nextWidth / width - 1, dH = nextHeight / height - 1;
    const ratio = Math.max(minimum / Math.min(width, height), 1 + (Math.abs(dW) > Math.abs(dH) ? dW : dH));
    nextWidth = width * ratio;
    nextHeight = height * ratio;
  }
  const shift = rotate({ x: corner.x * (nextWidth - width) / 2, y: corner.y * (nextHeight - height) / 2 }, angle);
  const center = nodeCenter(node);
  return { ...node, x: center.x + shift.x - nextWidth / 2, y: center.y + shift.y - nextHeight / 2,
    size: { width: nextWidth, height: nextHeight } };
}
