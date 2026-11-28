import * as Popover from '@radix-ui/react-popover';
import { CircleHelp, X } from 'lucide-react';
import { modifier } from './desktop';
import type { GraphKind } from './note-blocks';
import { IconButton } from './ui';

export const shapeKeys = {
  r: ['rounded', '圆角矩形'],
  s: ['process', '矩形'],
  o: ['circle', '圆形'],
  d: ['decision', '菱形'],
} as const;

export const canvasKeys = {
  select: 'V', hand: 'H', shapes: 'M', connect: 'A', line: 'L', pen: 'P', eraser: 'E', note: 'N', text: 'T',
  mindmap: '⇧ M', grid: '⇧ G', minimap: '⇧ O', fit: '⇧ 1', fitSelection: '⇧ 2',
  group: modifier + ' G', ungroup: modifier + ' ⇧ G', lock: modifier + ' ⇧ L',
} as const;

export const topicKeys = { child: 'Tab', sibling: 'Enter', parent: '⇧ Tab', fold: modifier + ' .' } as const;

export function CanvasShortcuts({ kind, open, onOpenChange }: {
  kind: GraphKind; open: boolean; onOpenChange(value: boolean): void;
}) {
  const edit = [
    ['全选', modifier + ' A'], ['复制 / 剪切 / 粘贴', modifier + ' C / X / V'],
    ['创建副本', modifier + ' D'], ['撤销 / 重做', modifier + ' Z / ' + modifier + ' ⇧ Z'],
    ['删除选中项', 'Delete'], ['编辑文字', 'F2 / 直接输入'], ['放弃文字修改', 'Esc'],
    ...(kind !== 'mind' ? [
      ['组合 / 取消组合', canvasKeys.group + ' / ' + canvasKeys.ungroup], ['进入组合编辑成员', '双击'],
      ['锁定 / 解锁', canvasKeys.lock],
    ] : []),
    ['对齐时临时不吸附', modifier + ' / ⌥ + 拖动'],
  ];
  const viewport = [
    ['临时平移', 'Space / 右键拖动'], ['缩放', modifier + ' + / −'], ['恢复 100%', modifier + ' 0'],
    ['画布全览', canvasKeys.fit], ['缩放到选中', canvasKeys.fitSelection], ['切换网格', canvasKeys.grid],
    ['切换小地图', canvasKeys.minimap], ['取消操作 / 取消选择', 'Esc'],
  ];
  const drawing = [
    ['选择 / 抓手', canvasKeys.select + ' / ' + canvasKeys.hand], ['图形库', canvasKeys.shapes],
    ...Object.entries(shapeKeys).map(([key, [, label]]) => [label, key.toUpperCase()]),
    ['折线 / 直线', canvasKeys.connect + ' / ' + canvasKeys.line],
    ...(kind === 'board' ? [
      ['文字 / 便签', canvasKeys.text + ' / ' + canvasKeys.note],
      ['画笔 / 橡皮擦', canvasKeys.pen + ' / ' + canvasKeys.eraser],
      ['插入思维导图', canvasKeys.mindmap],
    ] : []),
    ['方向键微调', '↑ ↓ ← →'], ['大步微调', '⇧ + 方向键'],
  ];
  const topics = [
    ['添加子级', topicKeys.child], ['添加同级', topicKeys.sibling], ['插入父级', topicKeys.parent],
    ['调整同级顺序', '⌥ ↑ / ↓ / ← / →'], ['在主题间移动', '↑ ↓ ← →'], ['展开或折叠', topicKeys.fold],
    ['新建自由主题', '双击空白画布'], ['搜索主题', modifier + ' F'],
  ];
  const groups = [
    ...(kind !== 'mind' ? [{ title: '绘图', values: drawing }] : []),
    { title: '选择与编辑', values: edit }, { title: '视图', values: viewport },
    ...(kind !== 'flow' ? [{ title: '思维导图', values: topics }] : []),
  ];

  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild><IconButton label="画板快捷键" shortcut="?"><CircleHelp size={17} /></IconButton></Popover.Trigger>
    <Popover.Content className="canvas-shortcuts" aria-label="画板快捷键" side="top" align="end" sideOffset={10} collisionPadding={16}>
      <div className="canvas-shortcuts-heading">
        <strong>快捷键</strong>
        <Popover.Close asChild><IconButton label="关闭快捷键"><X size={16} /></IconButton></Popover.Close>
      </div>
      <div className="canvas-shortcuts-list">
        {groups.map(({ title, values }) => <section key={title}>
          <h3>{title}</h3>
          <dl>{values.map(([label, keys]) => <div key={label}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
        </section>)}
      </div>
    </Popover.Content>
  </Popover.Root>;
}
