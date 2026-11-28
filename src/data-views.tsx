import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, ImageIcon, Inbox, Plus, Trash2, X } from 'lucide-react';
import { BlockImage } from './block-image';
import { useCommitOnSave, type BlockImages } from './block-workspace';
import { CellView, composing, FieldIcon, Rating, Tag } from './data-cells';
import { OptionPicker, optionCount, pickAt } from './data-editors';
import { editImages, ImageList, setValues, type Notify, type Update, type ViewUpdate } from './data-grid';
import {
  cellText, groupRecords, isEmpty, manyOptions, option, optionsOf, parseCell, ratingMax, ratingOf, statusOptions, uid, validDate,
  type CellValue, type DataBlock, type DataField, type DataRecord, type DataViewConfig, type SelectOption,
} from './data-model';
import { today } from './data-formula';
import { desktop } from './desktop';
import { usePresence } from './motion';
import { IconButton } from './ui';

/**
 * Shows the first items and a button for the rest. Cards, unlike grid rows, have no fixed height to window by,
 * and a lane with thousands of them would otherwise mount them all.
 */
function Paged<T>({ items, step, children }: { items: T[]; step: number; children(item: T): ReactNode }) {
  const [limit, setLimit] = useState(step);
  const rest = items.length - limit;
  return <>
    {(rest > 0 ? items.slice(0, limit) : items).map(children)}
    {rest > 0 && <button type="button" className="data-more" onClick={() => setLimit(limit + step * 2)}>
      再显示 {Math.min(step * 2, rest)} 条<span>还有 {rest} 条</span>
    </button>}
  </>;
}

/** Memoised on stable props (field list, record, callbacks taking the id), so an edit re-renders one card, not the board. */
const Card = memo(function Card({ fields, hidden, record, load, cover, onOpen, skip, draggable, onDragStart, onDragEnd }: {
  fields: DataField[]; hidden: string[]; record: DataRecord; load: BlockImages['loadImage']; cover?: DataField; onOpen(id: string): void;
  skip?: string; draggable?: boolean; onDragStart?: (id: string) => void; onDragEnd?: () => void;
}) {
  const name = cellText(fields[0], record.values[fields[0].id]);
  const shown = fields.slice(1).filter(field => !hidden.includes(field.id) && field.id !== skip && field.type !== 'image'
    && !isEmpty(record.values[field.id])).slice(0, 4);
  const image = cover && Array.isArray(record.values[cover.id]) ? (record.values[cover.id] as string[])[0] : '';
  return <article className="data-card" draggable={draggable} tabIndex={0} aria-label={name || '未命名记录'}
    onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-nolora-record', record.id); onDragStart?.(record.id); }}
    onDragEnd={onDragEnd} onClick={() => onOpen(record.id)}
    onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(record.id); } }}>
    {cover && <div className="data-card-cover">{image ? <BlockImage target={image} alt="" load={load} /> : <ImageIcon size={22} />}</div>}
    <strong className={name ? '' : 'untitled'}>{name || '未命名记录'}</strong>
    {shown.length > 0 && <div className="data-card-fields">
      {shown.map(field => <span key={field.id} title={field.name} className={'data-card-field' + (field.type === 'progress' || field.type === 'text' ? ' wide' : '')}>
        <CellView field={field} value={record.values[field.id]} images={load} />
      </span>)}
    </div>}
  </article>;
});

export function DataKanban({ block, view, rows, update, updateView, images, onExpand }: {
  block: DataBlock; view: DataViewConfig; rows: DataRecord[]; update: Update; updateView: ViewUpdate; images: BlockImages; onExpand(id: string): void;
}) {
  const stack = block.fields.find(field => field.id === view.stack && field.type === 'select');
  const cover = block.fields.find(field => field.id === view.cover && field.type === 'image');
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<{ group: string; before: string | null } | null>(null);
  const [newColumn, setNewColumn] = useState<string | null>(null);
  const endDrag = useCallback(() => { setDragging(null); setOver(null); }, []);
  if (!stack) {
    const selects = block.fields.filter(field => field.type === 'select');
    return <div className="data-empty">
      <p>看板按「单选」字段把记录分成几列。</p>
      {selects.length ? <div className="data-empty-actions">{selects.map(field => <button key={field.id} type="button" className="button"
        onClick={() => updateView(current => ({ ...current, stack: field.id }))}>按「{field.name}」分组</button>)}</div>
        : <button type="button" className="button primary" onClick={() => {
          const field: DataField = { id: uid(), name: '状态', type: 'select', options: statusOptions() };
          update(current => ({ ...current, fields: [...current.fields, field] }));
          updateView(current => ({ ...current, stack: field.id }));
        }}>创建「状态」字段</button>}
    </div>;
  }
  const groups = groupRecords(stack, rows).filter(group => group.option || group.records.length);

  function drop(groupKey: string, before: string | null) {
    if (!dragging || !stack) return;
    const id = dragging;
    update(current => {
      const moving = current.records.find(record => record.id === id);
      if (!moving) return current;
      const records = current.records.filter(record => record.id !== id);
      const target = before ? records.findIndex(record => record.id === before) : -1;
      const placed = { ...moving, values: { ...moving.values, [stack.id]: groupKey || null } };
      if (target >= 0) records.splice(target, 0, placed);
      else {
        const lastInGroup = records.map(record => optionsOf(stack, record.values[stack.id])[0]?.id ?? '').lastIndexOf(groupKey);
        records.splice(lastInGroup >= 0 ? lastInGroup + 1 : records.length, 0, placed);
      }
      return { ...current, records };
    });
    setDragging(null);
    setOver(null);
  }

  function add(groupKey: string) {
    const record: DataRecord = { id: uid(), values: groupKey ? { [stack!.id]: groupKey } : {} };
    update(current => ({ ...current, records: [...current.records, record] }));
    onExpand(record.id);
  }

  return <div className="data-kanban">
    {groups.map(group => <section key={group.key} className={'kanban-lane' + (over?.group === group.key ? ' drag-over' : '')}
      onDragOver={event => {
        if (!dragging) return;
        event.preventDefault();
        const card = (event.target as HTMLElement).closest<HTMLElement>('[data-card]');
        let before = over?.group === group.key ? over.before : null;
        if (card && card.dataset.card !== dragging) {
          // "After this card" means before the next one that is not the card being dragged.
          let next = card.nextElementSibling;
          while (next?.getAttribute('data-card') === dragging) next = next.nextElementSibling;
          before = event.clientY < card.getBoundingClientRect().top + card.offsetHeight / 2 ? card.dataset.card! : next?.getAttribute('data-card') ?? null;
        }
        setOver(current => current?.group === group.key && current.before === before ? current : { group: group.key, before });
      }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null); }}
      onDrop={event => { event.preventDefault(); drop(group.key, over?.before ?? null); }}>
      <header>
        {group.option ? <Tag option={group.option} /> : <span className="kanban-none">未分组</span>}
        <span className="kanban-count">{group.records.length}</span>
        <IconButton label={'在「' + group.label + '」中添加记录'} onClick={() => add(group.key)}><Plus size={15} /></IconButton>
      </header>
      <div className="kanban-cards">
        <Paged items={group.records} step={50}>{record => <div key={record.id} data-card={record.id}
          className={(dragging === record.id ? 'dragging' : '') + (over?.group === group.key && over.before === record.id ? ' drop-before' : '')}>
          <Card fields={block.fields} hidden={view.hidden} record={record} load={images.loadImage} cover={cover} skip={stack.id} onOpen={onExpand}
            draggable onDragStart={setDragging} onDragEnd={endDrag} />
        </div>}</Paged>
        {over?.group === group.key && over.before === null && dragging && <div className="kanban-drop-end" />}
        <button type="button" className="kanban-add" onClick={() => add(group.key)}><Plus size={14} />添加记录</button>
      </div>
    </section>)}
    <section className="kanban-lane kanban-new">
      {newColumn === null ? <button type="button" className="kanban-add" onClick={() => setNewColumn('')}><Plus size={14} />新建分组</button>
        : <form onSubmit={event => {
          event.preventDefault();
          const name = newColumn.trim();
          if (name && !stack.options?.some(item => item.name === name)) {
            update(current => ({ ...current, fields: current.fields.map(field => field.id === stack.id
              ? { ...field, options: [...(field.options ?? []), option(name, field.options?.length ?? 0)] } : field) }));
          }
          setNewColumn(null);
        }}>
          <input className="block-control" autoFocus placeholder="分组名称" value={newColumn} maxLength={40}
            onChange={event => setNewColumn(event.target.value)} onBlur={() => setNewColumn(null)}
            onKeyDown={event => {
              // Keys that end an input-method composition neither submit the name nor cancel it.
              if (composing(event)) { if (event.key === 'Enter') event.preventDefault(); return; }
              if (event.key === 'Escape') setNewColumn(null);
            }} />
        </form>}
    </section>
  </div>;
}

export function DataGallery({ block, view, rows, update, images, onExpand }: {
  block: DataBlock; view: DataViewConfig; rows: DataRecord[]; update: Update; images: BlockImages; onExpand(id: string): void;
}) {
  const cover = block.fields.find(field => field.id === view.cover && field.type === 'image');
  return <div className="data-gallery">
    <Paged items={rows} step={60}>{record => <Card key={record.id} fields={block.fields} hidden={view.hidden} record={record} load={images.loadImage}
      cover={cover} onOpen={onExpand} />}</Paged>
    <button type="button" className="data-card data-card-add" onClick={() => {
      const record: DataRecord = { id: uid(), values: {} };
      update(current => ({ ...current, records: [...current.records, record] }));
      onExpand(record.id);
    }}><Plus size={20} /><span>添加记录</span></button>
  </div>;
}

function OptionField({ field, value, onChange, onOptions }: {
  field: DataField; value: CellValue | undefined; onChange(value: CellValue): void; onOptions(options: SelectOption[]): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const chosen = optionsOf(field, value);
  function pick(item: SelectOption | string) {
    let target = typeof item === 'string' ? field.options?.find(entry => entry.name === item) : item;
    if (!target) {
      target = option(item as string, field.options?.length ?? 0);
      onOptions([...(field.options ?? []), target]);
    }
    const ids = chosen.map(entry => entry.id);
    if (manyOptions(field.type)) onChange(ids.includes(target.id) ? ids.filter(id => id !== target!.id) : [...ids, target.id]);
    else { onChange(ids[0] === target.id ? null : target.id); setOpen(false); }
    setQuery('');
  }
  return <Popover.Root open={open} onOpenChange={next => { setOpen(next); setQuery(''); }}>
    <Popover.Trigger asChild>
      <div role="button" tabIndex={0} className="record-select" aria-label={field.name}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(true); } }}>
        {chosen.length ? chosen.map(item => <Tag key={item.id} option={item} person={field.type === 'person'}
          onRemove={() => onChange(manyOptions(field.type) ? chosen.filter(entry => entry.id !== item.id).map(entry => entry.id) : null)} />)
          : <span className="record-placeholder">{field.type === 'person' ? '选择成员' : '选择' + (field.type === 'multi' ? '一个或多个' : '一个') + '选项'}</span>}
      </div>
    </Popover.Trigger>
    <Popover.Portal><Popover.Content className="popover cell-popover" align="start" sideOffset={4} collisionPadding={12}>
      <input className="option-search" autoFocus placeholder={field.type === 'person' ? '搜索或添加成员' : '搜索或创建选项'} value={query}
        onChange={event => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={event => {
          if (composing(event)) return;
          const count = optionCount(field, query);
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
            event.preventDefault();
            setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            const item = pickAt(field, query, active);
            if (item) pick(item);
          }
        }} />
      <OptionPicker field={field} query={query} active={active} setActive={setActive} selected={chosen.map(item => item.id)} onPick={pick} onCreate={pick} />
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

/**
 * Commits on blur. `onCommit` returning false means the text was refused, and the field shows the stored value again.
 * Saving commits too, but `quiet`: the field is still being typed in, so refused text stays put and is not reported.
 */
function TextField({ value, multiline, onCommit, ...props }: {
  value: string; multiline?: boolean; onCommit(text: string, quiet?: boolean): boolean | void; placeholder?: string; 'aria-label': string; className?: string;
}) {
  const [text, setText] = useState(value);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setText(value), [value]);
  useCommitOnSave(() => { if (text !== value) onCommit(text, true); });
  useEffect(() => {
    if (!area.current) return;
    area.current.style.height = '';
    area.current.style.height = area.current.scrollHeight + 'px';
  }, [text]);
  const shared = { ...props, value: text, onChange: (event: { target: { value: string } }) => setText(event.target.value),
    onBlur: () => { if (text !== value && onCommit(text) === false) setText(value); },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (composing(event)) return;
      if (event.key === 'Enter' && !multiline) event.currentTarget.blur();
      // Escape first takes back what was typed; with nothing pending it goes on to close the drawer.
      else if (event.key === 'Escape' && text !== value) { event.stopPropagation(); setText(value); }
    } };
  return multiline ? <textarea ref={area} rows={1} {...shared} /> : <input {...shared} />;
}

/** A date is written when the field is left or Enter is pressed: every digit typed on the way is not a value of its own. */
function DateField({ value, onCommit, ...props }: { value: string; onCommit(date: string): void; 'aria-label': string; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  // A half-typed date reads as empty; `badInput` tells it apart from a date that was cleared on purpose.
  const commit = (input: HTMLInputElement | null) => { if (text !== value && !input?.validity.badInput) onCommit(text); };
  const field = useRef<HTMLInputElement>(null);
  useCommitOnSave(() => commit(field.current));
  return <input ref={field} type="date" {...props} value={text} onChange={event => setText(event.target.value)}
    onBlur={event => {
      commit(event.currentTarget);
      if (!event.currentTarget.validity.badInput) return;
      // React sees no change from "" to "", so the unfinished digits have to be cleared by hand.
      event.currentTarget.value = value;
      setText(value);
    }}
    onKeyDown={event => {
      if (composing(event)) return;
      if (event.key === 'Enter') { event.preventDefault(); commit(event.currentTarget); }
      else if (event.key === 'Escape' && text !== value) { event.stopPropagation(); event.currentTarget.value = value; setText(value); }
    }} />;
}

/** The expanded record: every field laid out vertically, like Feishu's record card. */
export function RecordDrawer({ block, record, update, images, state = 'open', stepDir = null, position, onStep, onClose, notify }: {
  block: DataBlock; record: DataRecord; update: Update; images: BlockImages;
  state?: 'open' | 'closed'; stepDir?: 'up' | 'down' | null;
  position: { index: number; total: number }; onStep(delta: number): void; onClose(): void; notify?: Notify;
}) {
  const primary = block.fields[0];
  const set = (field: DataField, value: CellValue, options?: SelectOption[], group?: string) =>
    update(current => setValues(current, [{ row: record.id, field: field.id, value }], options ? new Map([[field.id, options]]) : undefined), group);
  const commitText = (field: DataField, text: string, quiet?: boolean) => {
    const parsed = parseCell(field, text);
    if (parsed.invalid) {
      if (!quiet) notify?.('「' + text.trim() + '」不是' + (field.type === 'date' ? '有效日期' : '数字') + '，已保留原值');
      return false;
    }
    set(field, parsed.value, parsed.options);
    return true;
  };

  function editor(field: DataField) {
    const value = record.values[field.id];
    switch (field.type) {
      case 'formula':
        return <div className="record-formula"><CellView field={field} value={value} /><span title={field.formula}>公式：{field.formula || '未设置'}</span></div>;
      case 'select': case 'multi': case 'person':
        return <OptionField field={field} value={value} onChange={next => set(field, next)} onOptions={options => update(current => ({
          ...current, fields: current.fields.map(item => item.id === field.id ? { ...item, options } : item),
        }))} />;
      case 'checkbox':
        return <CellView field={field} value={value} onToggle={() => set(field, value !== true)} />;
      case 'rating':
        return <Rating value={ratingOf(field, value)} max={ratingMax(field)} onChange={next => set(field, next)} />;
      case 'progress':
        return <div className="record-progress">
          <input type="range" min={0} max={100} step={5} aria-label={field.name} value={typeof value === 'number' ? Math.round(value * 100) : 0}
            onChange={event => set(field, Number(event.target.value) / 100, undefined, 'progress:' + record.id + ':' + field.id)} />
          <span>{typeof value === 'number' ? Math.round(value * 100) : 0}%</span>
        </div>;
      case 'date':
        return <DateField className="record-input" aria-label={field.name} value={typeof value === 'string' ? value : ''}
          onCommit={date => set(field, date || null)} />;
      case 'image':
        return <ImageList paths={Array.isArray(value) ? value : []} images={images}
          onAdd={path => editImages(update, record.id, field.id, paths => [...paths, path])}
          onRemove={index => editImages(update, record.id, field.id, paths => paths.filter((_, i) => i !== index))} />;
      case 'url':
        return <div className="record-url">
          <TextField className="record-input" aria-label={field.name} placeholder="https://" value={typeof value === 'string' ? value : ''}
            onCommit={(text, quiet) => commitText(field, text, quiet)} />
          {typeof value === 'string' && /^https?:\/\//.test(value) &&
            <IconButton label="打开链接" onClick={() => void desktop.openExternal(value)}><ExternalLink size={14} /></IconButton>}
        </div>;
      case 'number':
        return <TextField className="record-input" aria-label={field.name} placeholder="输入数字"
          value={typeof value === 'number' ? String(value) : ''} onCommit={(text, quiet) => commitText(field, text, quiet)} />;
      default:
        return <TextField multiline className="record-input" aria-label={field.name} placeholder="输入内容"
          value={cellText(field, value)} onCommit={(text, quiet) => commitText(field, text, quiet)} />;
    }
  }

  return <aside className="record-drawer" data-state={state} inert={state === 'closed'} aria-label="记录详情" onKeyDown={event => {
    // React also delivers keys from popovers opened inside the drawer; Escape there closes the popover, not the drawer.
    if (event.key !== 'Escape' || composing(event) || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
    event.stopPropagation();
    onClose();
  }}>
    <header>
      <IconButton label="上一条记录" disabled={position.index <= 0} onClick={() => onStep(-1)}><ChevronUp size={16} /></IconButton>
      <IconButton label="下一条记录" disabled={position.index >= position.total - 1} onClick={() => onStep(1)}><ChevronDown size={16} /></IconButton>
      <span className="record-position">{position.index + 1} / {position.total}</span>
      <IconButton label="删除记录" onClick={() => {
        update(current => ({ ...current, records: current.records.filter(item => item.id !== record.id) }));
        onClose();
        notify?.('已删除 1 条记录', true);
      }}>
        <Trash2 size={15} />
      </IconButton>
      <IconButton label="关闭" onClick={onClose}><X size={16} /></IconButton>
    </header>
    <div key={record.id} className="record-body" data-step={stepDir ?? undefined}>
      <TextField multiline className="record-title" aria-label={primary.name} placeholder="未命名记录"
        value={cellText(primary, record.values[primary.id])} onCommit={(text, quiet) => commitText(primary, text, quiet)} />
      <dl>{block.fields.slice(1).map(field => <div key={field.id} className="record-field">
        <dt><FieldIcon type={field.type} />{field.name}</dt>
        <dd>{editor(field)}</dd>
      </div>)}</dl>
    </div>
  </aside>;
}

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const isoOf = (date: Date) => date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');

/** Month calendar keyed on a date field: drag records between days, add on a day, and park undated ones on the side. */
export function DataCalendar({ block, view, rows, day, update, updateView, onExpand }: {
  block: DataBlock; view: DataViewConfig; rows: DataRecord[]; update: Update; updateView: ViewUpdate; onExpand(id: string): void;
  /** The local date, from a parent that re-renders when it changes, so the marker moves on at midnight. */
  day?: string;
}) {
  const dateField = block.fields.find(field => field.id === view.date && field.type === 'date');
  const tint = block.fields.find(field => field.type === 'select');
  const [monthState, setMonthState] = useState<{ date: Date; dir: 'prev' | 'next' | null }>(() => {
    const now = new Date();
    return { date: new Date(now.getFullYear(), now.getMonth(), 1), dir: null };
  });
  const month = monthState.date;
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [parked, setParked] = useState(true);
  const undatedPresence = usePresence(parked, 150);
  function goMonth(next: Date) {
    setMonthState(current => {
      if (next.getFullYear() === current.date.getFullYear() && next.getMonth() === current.date.getMonth()) return current;
      const dir = next.getTime() > current.date.getTime() ? 'next' : 'prev';
      return { date: next, dir };
    });
  }
  if (!dateField) {
    const dates = block.fields.filter(field => field.type === 'date');
    return <div className="data-empty">
      <CalendarDays size={28} />
      <p>日历按「日期」字段把记录排到每一天。</p>
      {dates.length ? <div className="data-empty-actions">{dates.map(field => <button key={field.id} type="button" className="button"
        onClick={() => updateView(current => ({ ...current, date: field.id }))}>使用「{field.name}」</button>)}</div>
        : <button type="button" className="button primary" onClick={() => {
          const field: DataField = { id: uid(), name: '日期', type: 'date' };
          update(current => ({ ...current, fields: [...current.fields, field] }));
          updateView(current => ({ ...current, date: field.id }));
        }}>创建「日期」字段</button>}
    </div>;
  }
  const byDay = new Map<string, DataRecord[]>();
  const undated: DataRecord[] = [];
  for (const record of rows) {
    const value = record.values[dateField.id];
    // A date that is not on the calendar (a hand-edited 02-30) would otherwise show up nowhere.
    if (validDate(value)) {
      const list = byDay.get(value);
      if (list) list.push(record); else byDay.set(value, [record]);
    } else undated.push(record);
  }
  const start = new Date(month);
  start.setDate(1 - ((month.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => { const date = new Date(start); date.setDate(start.getDate() + i); return date; });
  const now = day ?? today();
  const title = (record: DataRecord) => cellText(block.fields[0], record.values[block.fields[0].id]) || '未命名记录';
  const color = (record: DataRecord) => tint ? optionsOf(tint, record.values[tint.id])[0]?.color : undefined;

  function move(id: string, date: string | null) {
    update(current => setValues(current, [{ row: id, field: dateField!.id, value: date }]));
    setDragging(null);
    setOver(null);
  }
  function add(date: string) {
    const record: DataRecord = { id: uid(), values: { [dateField!.id]: date } };
    update(current => ({ ...current, records: [...current.records, record] }));
    onExpand(record.id);
  }
  const chip = (record: DataRecord) => <button key={record.id} type="button" draggable className={'calendar-chip' + (dragging === record.id ? ' dragging' : '')}
    data-color={color(record)} onClick={() => onExpand(record.id)}
    onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-nolora-record', record.id); setDragging(record.id); }}
    onDragEnd={() => { setDragging(null); setOver(null); }}>{title(record)}</button>;

  return <div className="data-calendar">
    <div className="calendar-main">
      <header className="calendar-head">
        <strong>{month.getFullYear()} 年 {month.getMonth() + 1} 月</strong>
        <div>
          <button type="button" className="button" onClick={() => { const now = new Date(); goMonth(new Date(now.getFullYear(), now.getMonth(), 1)); }}>今天</button>
          <IconButton label="上个月" onClick={() => goMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={16} /></IconButton>
          <IconButton label="下个月" onClick={() => goMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={16} /></IconButton>
          <button type="button" className={'data-tool' + (parked ? ' active' : '')} aria-pressed={parked} onClick={() => setParked(!parked)}>
            <Inbox size={15} />未安排{undated.length ? <span className="data-tool-count">{undated.length}</span> : null}
          </button>
        </div>
      </header>
      <div className="calendar-weekdays">{weekdays.map(day => <span key={day}>周{day}</span>)}</div>
      <div key={month.getFullYear() + '-' + month.getMonth()} className="calendar-grid" data-dir={monthState.dir ?? undefined}
        role="grid" aria-label={month.getFullYear() + ' 年 ' + (month.getMonth() + 1) + ' 月'}>
        {days.map(date => {
          const iso = isoOf(date);
          const list = byDay.get(iso) ?? [];
          const outside = date.getMonth() !== month.getMonth();
          return <div key={iso} role="gridcell" aria-label={iso + (list.length ? '，' + list.length + ' 条记录' : '')}
            className={'calendar-day' + (outside ? ' outside' : '') + (iso === now ? ' today' : '') + (over === iso ? ' drag-over' : '')}
            onDragOver={event => { if (dragging) { event.preventDefault(); setOver(iso); } }}
            onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null); }}
            onDrop={event => { event.preventDefault(); if (dragging) move(dragging, iso); }}
            onDoubleClick={event => { if (event.target === event.currentTarget) add(iso); }}>
            <div className="calendar-day-head">
              <span className="calendar-date">{date.getDate() === 1 ? date.getMonth() + 1 + '月1日' : date.getDate()}</span>
              <button type="button" className="calendar-add" aria-label={'在 ' + iso + ' 添加记录'} onClick={() => add(iso)}><Plus size={13} /></button>
            </div>
            {list.slice(0, 3).map(chip)}
            {list.length > 3 && <Popover.Root>
              <Popover.Trigger asChild><button type="button" className="calendar-more">还有 {list.length - 3} 条</button></Popover.Trigger>
              <Popover.Portal><Popover.Content className="popover calendar-popover" sideOffset={4} collisionPadding={12}>
                <strong>{date.getMonth() + 1} 月 {date.getDate()} 日</strong>
                {list.map(chip)}
              </Popover.Content></Popover.Portal>
            </Popover.Root>}
          </div>;
        })}
      </div>
    </div>
    {undatedPresence.mounted && <aside className={'calendar-undated' + (over === 'undated' ? ' drag-over' : '')}
      data-state={undatedPresence.state} inert={undatedPresence.state === 'closed'} aria-label="未安排日期的记录"
      onDragOver={event => { if (dragging) { event.preventDefault(); setOver('undated'); } }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null); }}
      onDrop={event => { event.preventDefault(); if (dragging) move(dragging, null); }}>
      <strong>未安排日期 <span>{undated.length}</span></strong>
      <p>把记录拖到日历上安排日期</p>
      <Paged items={undated} step={80}>{chip}</Paged>
    </aside>}
  </div>;
}
