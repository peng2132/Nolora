import * as Popover from '@radix-ui/react-popover';
import { CircleHelp, X } from 'lucide-react';
import { modifier } from './desktop';
import { t } from './i18n';
import type { GraphKind } from './note-blocks';
import { IconButton } from './ui';

export const shapeKeys = {
  r: ['rounded', 'graph.roundedRectangle'],
  s: ['process', 'graph.rectangle'],
  o: ['circle', 'graph.circle'],
  d: ['decision', 'graph.diamond'],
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
    [t('common.selectAll'), modifier + ' A'], [t('shortcuts.copyCutPaste'), modifier + ' C / X / V'],
    [t('note.duplicate'), modifier + ' D'], [t('shortcuts.undoRedo'), modifier + ' Z / ' + modifier + ' ⇧ Z'],
    [t('shortcuts.deleteSelection'), 'Delete'], [t('shortcuts.editText'), t('shortcuts.f2StartTyping')], [t('shortcuts.discardTextChanges'), 'Esc'],
    ...(kind !== 'mind' ? [
      [t('shortcuts.groupUngroup'), canvasKeys.group + ' / ' + canvasKeys.ungroup], [t('shortcuts.editInsideGroup'), t('shortcuts.doubleClick')],
      [t('shortcuts.lockUnlock'), canvasKeys.lock],
    ] : []),
    [t('shortcuts.temporarilyDisableSnapping'), t('shortcuts.drag', { shortcut: modifier })],
  ];
  const viewport = [
    [t('shortcuts.panTemporarily'), t('shortcuts.spaceRightDrag')], [t('native.maximize'), modifier + ' + / −'], [t('shortcuts.reset100'), modifier + ' 0'],
    [t('shortcuts.fitCanvas'), canvasKeys.fit], [t('shortcuts.zoomSelection'), canvasKeys.fitSelection], [t('shortcuts.toggleGrid'), canvasKeys.grid],
    [t('shortcuts.toggleMinimap'), canvasKeys.minimap], [t('shortcuts.cancelActionClearSelection'), 'Esc'],
  ];
  const drawing = [
    [t('shortcuts.selectPan'), canvasKeys.select + ' / ' + canvasKeys.hand], [t('graph.shapeLibrary'), canvasKeys.shapes],
    ...Object.entries(shapeKeys).map(([key, [, label]]) => [t(label), key.toUpperCase()]),
    [t('shortcuts.elbowStraightConnector'), canvasKeys.connect + ' / ' + canvasKeys.line],
    ...(kind === 'board' ? [
      [t('shortcuts.textStickyNote'), canvasKeys.text + ' / ' + canvasKeys.note],
      [t('shortcuts.penEraser'), canvasKeys.pen + ' / ' + canvasKeys.eraser],
      [t('shortcuts.insertMindMap'), canvasKeys.mindmap],
    ] : []),
    [t('shortcuts.nudgeArrowKeys'), '↑ ↓ ← →'], [t('shortcuts.nudgeInLargerSteps'), t('shortcuts.arrowKeys')],
  ];
  const topics = [
    [t('graph.addChildTopic'), topicKeys.child], [t('graph.addSiblingTopic'), topicKeys.sibling], [t('shortcuts.insertParentTopic'), topicKeys.parent],
    [t('shortcuts.reorderSiblingTopics'), '⌥ ↑ / ↓ / ← / →'], [t('shortcuts.moveBetweenTopics'), '↑ ↓ ← →'], [t('shortcuts.expandOrCollapse'), topicKeys.fold],
    [t('shortcuts.addFloatingTopic'), t('shortcuts.doubleClickEmptyCanvas')], [t('shortcuts.searchTopics'), modifier + ' F'],
  ];
  const groups = [
    ...(kind !== 'mind' ? [{ title: t('shortcuts.drawing'), values: drawing }] : []),
    { title: t('shortcuts.selectionAndEditing'), values: edit }, { title: t('common.view'), values: viewport },
    ...(kind !== 'flow' ? [{ title: t('block.mindMap'), values: topics }] : []),
  ];

  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild><IconButton label={t('shortcuts.canvasShortcuts')} shortcut="?"><CircleHelp size={17} /></IconButton></Popover.Trigger>
    <Popover.Content className="canvas-shortcuts" aria-label={t('shortcuts.canvasShortcuts')} side="top" align="end" sideOffset={10} collisionPadding={16}>
      <div className="canvas-shortcuts-heading">
        <strong>{t('settings.shortcuts')}</strong>
        <Popover.Close asChild><IconButton label={t('shortcuts.closeShortcuts')}><X size={16} /></IconButton></Popover.Close>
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
