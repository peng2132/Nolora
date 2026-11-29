import { useState, type CSSProperties } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Shapes } from 'lucide-react';
import { graphShape, shapeGroups, type GraphShape } from './graph-shapes';
import { IconButton } from './ui';
import { t } from './i18n';

export function ShapeArt({ shape, className }: { shape: GraphShape; className?: string }) {
  const { outline, detail } = graphShape(shape);
  return <svg className={className} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <path d={outline} vectorEffect="non-scaling-stroke" />
    {detail && <path d={detail} vectorEffect="non-scaling-stroke" fill="none" />}
  </svg>;
}

type Category = keyof typeof shapeGroups;
const categories: Category[] = ['基础图形', '流程图'];

export function ShapeChoices({ value, onCategory, current, onPick }: {
  value?: Category; onCategory?(category: Category): void; current?: GraphShape; onPick(shape: GraphShape): void;
}) {
  const [local, setLocal] = useState<Category>('基础图形');
  const category = value ?? local;
  return <>
    <div className="canvas-shape-categories" role="group" aria-label={t('graph.shapeCategories')}
      style={{ '--seg-index': Math.max(0, categories.indexOf(category)) } as CSSProperties}>
      {categories.map(name => <button key={name} type="button" aria-pressed={category === name} onClick={() => (onCategory ?? setLocal)(name)}>{t(name === '基础图形' ? 'graph.basicShapes' : 'block.flowchart')}</button>)}
    </div>
    <div className="canvas-shape-grid" role="group" aria-label={t(category === '基础图形' ? 'graph.basicShapes' : 'block.flowchart')}>
      {shapeGroups[category].map(shape => {
        const { name, width, height } = graphShape(shape);
        const ratio = Math.min(1.65, Math.max(1, width / height));
        return <IconButton key={shape} label={name} aria-current={current === shape ? true : undefined} onClick={() => onPick(shape)}>
          <span className="canvas-shape-swatch" style={{ width: ratio * 17, height: 17 }}><ShapeArt shape={shape} /></span>
        </IconButton>;
      })}
    </div>
  </>;
}

export function ShapePicker({ open, active, defaultCategory, onOpenChange, onPick }: {
  open: boolean;
  active: boolean;
  defaultCategory: Category;
  onOpenChange(open: boolean): void;
  onPick(shape: GraphShape): void;
}) {
  const [category, setCategory] = useState(defaultCategory);
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild>
      <IconButton label={t('slash.graphics')} shortcut="M" aria-pressed={active}><Shapes size={18} /></IconButton>
    </Popover.Trigger>
    <Popover.Content className="canvas-shape-picker" aria-label={t('graph.shapeLibrary')} side="right" align="start" sideOffset={12} collisionPadding={12}>
      <ShapeChoices value={category} onCategory={setCategory} onPick={onPick} />
    </Popover.Content>
  </Popover.Root>;
}
