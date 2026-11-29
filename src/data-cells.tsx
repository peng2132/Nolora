import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CalendarDays, CircleChevronDown, CircleUserRound, Hash, Image as ImageIcon, Link2, ListChecks, Percent, Sigma, SquareCheck, Star, Type, X,
} from 'lucide-react';
import { BlockImage } from './block-image';
import { formatDate as localDate, formatNumber as localNumber, t } from './i18n';
import { useLocale } from './i18n/use-locale';
import type { BlockImages } from './block-workspace';
import {
  cellText, formatNumber, isFormulaError, optionsOf, ratingMax, ratingOf, validDate,
  type CellValue, type DataField, type FieldType, type SelectOption,
} from './data-model';

/**
 * True while a key press belongs to an input method. WebKit reports the Enter or Escape that ends a composition
 * after `compositionend`, with keyCode 229 and isComposing already false, so both have to be checked.
 */
export const composing = (event: { nativeEvent: { isComposing?: boolean }; keyCode: number }) =>
  !!event.nativeEvent.isComposing || event.keyCode === 229;

export const fieldIcons: Record<FieldType, typeof Type> = {
  text: Type, number: Hash, select: CircleChevronDown, multi: ListChecks, date: CalendarDays, checkbox: SquareCheck,
  url: Link2, rating: Star, progress: Percent, image: ImageIcon, person: CircleUserRound, formula: Sigma,
};

export function FieldIcon({ type, size = 14 }: { type: FieldType; size?: number }) {
  const Icon = fieldIcons[type];
  return <Icon size={size} className="field-icon" aria-hidden="true" />;
}

export function Avatar({ option, size = 20 }: { option: SelectOption; size?: number }) {
  return <span className="data-avatar" data-color={option.color} style={{ width: size, height: size, fontSize: size * .5 }} aria-hidden="true">
    {Array.from(option.name.trim())[0] ?? '?'}
  </span>;
}

export function Tag({ option, onRemove, person }: { option: SelectOption; onRemove?: () => void; person?: boolean }) {
  if (person) return <span className="data-person">
    <Avatar option={option} />{option.name}
    {onRemove && <button type="button" aria-label={t('data.remove', { name: option.name })} onMouseDown={event => event.preventDefault()}
      onClick={event => { event.stopPropagation(); onRemove(); }}><X size={11} /></button>}
  </span>;
  return <span className="data-tag" data-color={option.color}>
    {option.name}
    {onRemove && <button type="button" aria-label={t('data.remove', { name: option.name })} onMouseDown={event => event.preventDefault()}
      onClick={event => { event.stopPropagation(); onRemove(); }}><X size={11} /></button>}
  </span>;
}

export function formatDate(value: string) {
  if (!validDate(value)) return value;
  const [year, month, day] = value.split('-').map(Number);
  return localDate(new Date(year, month - 1, day), {
    year: year === new Date().getFullYear() ? undefined : 'numeric', month: 'numeric', day: 'numeric',
  });
}

export function Rating({ value, max, onChange }: { value: number; max: number; onChange?: (value: number) => void }) {
  return <span className="data-rating" role={onChange ? 'radiogroup' : undefined} aria-label={t('data.rating', { value, max })}>
    {Array.from({ length: max }, (_, i) => onChange
      ? <button key={i} type="button" role="radio" aria-checked={value === i + 1} aria-label={t('data.stars', { count: i + 1 })} className={i < value ? 'on' : ''}
        onMouseDown={event => event.preventDefault()}
        onClick={event => { event.stopPropagation(); onChange(value === i + 1 ? 0 : i + 1); }}><Star size={14} /></button>
      : <Star key={i} size={13} className={i < value ? 'on' : ''} aria-hidden="true" />)}
  </span>;
}

function Checkbox({ checked, label, onToggle }: { checked: boolean; label: string; onToggle?: () => void }) {
  const previous = useRef(checked);
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    if (checked && !previous.current) {
      setAnimate(true);
      const timer = window.setTimeout(() => setAnimate(false), 200);
      previous.current = checked;
      return () => window.clearTimeout(timer);
    }
    previous.current = checked;
    if (!checked) setAnimate(false);
  }, [checked]);
  return <span className={'data-check' + (checked ? ' on' : '')} data-animate={animate || undefined}
    role="checkbox" aria-checked={checked} aria-label={label} tabIndex={onToggle ? 0 : undefined}
    onMouseDown={onToggle ? event => event.stopPropagation() : undefined}
    onClick={onToggle ? event => { event.stopPropagation(); onToggle(); } : undefined}
    onKeyDown={onToggle ? event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      event.preventDefault();
      event.stopPropagation();
      onToggle();
    } : undefined}>
    {checked && <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.2 5 8.6l4.6-5" /></svg>}
  </span>;
}

/** Read-only rendering of a value, shared by the grid, cards and the record drawer. */
export const CellView = memo(function CellView({ field, value, images, onToggle, onRate }: {
  field: DataField; value: CellValue | undefined; images?: BlockImages['loadImage'];
  onToggle?: () => void; onRate?: (value: number) => void;
}): ReactNode {
  const locale = useLocale();
  switch (field.type) {
    case 'select': case 'multi':
      return <span className="data-tags">{optionsOf(field, value).map(item => <Tag key={item.id} option={item} />)}</span>;
    case 'person':
      return <span className="data-tags">{optionsOf(field, value).map(item => <Tag key={item.id} option={item} person />)}</span>;
    case 'formula':
      if (isFormulaError(value)) return <span className="data-formula-error" title={cellText(field, value).slice(1)}>{cellText(field, value)}</span>;
      if (typeof value === 'boolean') return <span className={'data-formula-bool' + (value ? ' on' : '')}>{value ? t('data.yes') : t('data.no')}</span>;
      return <span className={typeof value === 'number' ? 'data-number' : 'data-text'}>{
        typeof value === 'number' ? formatNumber(field, value, false, locale) : cellText(field, value)
      }</span>;
    case 'checkbox':
      return <Checkbox checked={value === true} label={field.name} onToggle={onToggle} />;
    case 'number':
      return typeof value === 'number' ? <span className="data-number">{formatNumber(field, value, true, locale)}</span> : null;
    case 'date':
      return typeof value === 'string' && value ? <span className="data-date">{formatDate(value)}</span> : null;
    case 'url':
      return typeof value === 'string' && value ? <span className="data-url">{value.replace(/^https?:\/\//, '')}</span> : null;
    case 'rating':
      return <Rating value={ratingOf(field, value)} max={ratingMax(field)} onChange={onRate} />;
    case 'progress': {
      if (typeof value !== 'number') return null;
      const percent = Math.round(value * 100);
      return <span className="data-progress"><span><span style={{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }} data-done={percent >= 100 || undefined} /></span>{localNumber(value, { style: 'percent' })}</span>;
    }
    case 'image':
      return Array.isArray(value) && value.length && images
        ? <span className="data-thumbs">{value.slice(0, 4).map((path, index) => <BlockImage key={index + ':' + path} target={path} alt="" load={images} />)}</span>
        : null;
    default:
      return <span className="data-text">{cellText(field, value)}</span>;
  }
});
