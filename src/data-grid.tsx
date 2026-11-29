import { formatNumber, t } from './i18n';
import { useLocale } from './i18n/use-locale';
import {
  memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ClipboardEvent, type Dispatch, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, type SetStateAction,
} from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDownNarrowWide, ArrowLeftToLine, ArrowRightToLine, ArrowUpNarrowWide, ChevronDown, ChevronRight, ChevronsLeftRight, ChevronsRightLeft,
  Copy, EyeOff, Filter, ImagePlus, ListTree, Maximize2, Pencil, Pin, PinOff, Plus, Trash2, X,
} from 'lucide-react';
import { BlockImage } from './block-image';
import { useCommitOnSave, type BlockImages } from './block-workspace';
import { CellView, FieldIcon } from './data-cells';
import { FieldEditor, OptionPicker, optionCount, pickAt } from './data-editors';
import {
  conversionLoss, convertField, fieldTypes, freeFieldName, fromTSV, groupRecords, hasOptions, isEmpty, manyOptions, materialize, operatorsFor,
  option, optionsOf, parseCell, prefillValues, rawText, ratingMax, ratingOf, removeField, renameFormulaReferences, suggestedOptions,
  summaries, summariesFor, summarize, toTSV, uid, validDate, viewRecords,
  type CellValue, type DataBlock, type DataField, type DataRecord, type DataViewConfig, type RecordGroup, type SelectOption, type Summary,
} from './data-model';
import { desktop } from './desktop';
import { ContextMenu, ContextMenuContent, Menu, MenuItem } from './ui';

type Cell = { row: string; col: string };
type Editing = { cell: Cell; text: string; active: number };
type Range = { r1: number; r2: number; c1: number; c2: number };
type FieldPanel = { field: string | null; at: number; draft?: DataField };
type DropSide = { id: string; side: 'left' | 'right' };
/**
 * Every call is its own undo step. A `group` name merges a run of calls (dragging a slider, typing a filter value)
 * into one step; `false` keeps the change out of the undo history (which tab is showing).
 */
export type Update = (change: (block: DataBlock) => DataBlock, group?: string | false) => void;
export type ViewUpdate = (change: (view: DataViewConfig) => DataViewConfig, group?: string | false) => void;
/** A short message under the table; `undo` adds a button that reverts the step just made. */
export type Notify = (text: string, undo?: boolean) => void;
type Item =
  | { kind: 'group'; group: RecordGroup; top: number; height: number }
  | { kind: 'row'; record: DataRecord; index: number; number: number; top: number; height: number }
  | { kind: 'add'; group?: RecordGroup; top: number; height: number };

/**
 * What the memoised rows, cells and headers call back into. They are handed one ref that never changes instead of
 * fresh closures, so moving the selection re-renders the cells whose state changed and nothing else.
 */
type GridApi = {
  block: DataBlock; view: DataViewConfig; columns: DataField[];
  range: Range | null; fill: number | null; dragField: string | null;
  selecting: { current: boolean };
  update: Update; updateView: ViewUpdate; onExpand(id: string): void;
  select(cell: Cell, extend?: boolean): void; selectRow(id: string): void;
  setFocus(cell: Cell | null): void; setAnchor(cell: Cell | null): void; setFill(row: number | null): void;
  setEditing: Dispatch<SetStateAction<Editing | null>>;
  startEdit(): void; startFill(event: PointerEvent): void; toggle(row: string, field: DataField, value: CellValue | undefined): void;
  commit(): void; commitValue(cell: Cell, text: string): void; pickOption(item: SelectOption | string): void;
  onKey(event: KeyboardEvent<HTMLTextAreaElement>): void; copy(event: ClipboardEvent, cut: boolean): void; paste(event: ClipboardEvent): void;
  setFieldPanel(panel: FieldPanel | null): void; newFieldPanel(at: number): void;
  saveField(field: DataField, at: number): void; deleteField(field: DataField): void; duplicateField(field: DataField): void;
  resize(event: PointerEvent, field: DataField, index: number): void; resizeBy(field: DataField, index: number, delta: number): void;
  reorder(from: string, to: string): void;
  setDragField(id: string | null): void; setDragOverField: Dispatch<SetStateAction<DropSide | null>>;
};

const defaultWidth: Record<DataField['type'], number> = {
  text: 180, number: 120, select: 150, multi: 200, date: 130, checkbox: 108, url: 200, rating: 130, progress: 150, image: 160,
  person: 160, formula: 160,
};
export const rowPixels = { short: 32, medium: 36, tall: 60, extra: 96 } as const;
const indexWidth = 56, headHeight = 37, groupHeight = 41, addHeight = 37, overscan = 360;
const minWidth = 72, maxWidth = 640;
/** More rows than this in one paste is almost always a whole sheet copied by accident, and would freeze the table. */
const pasteLimit = 5000;
const directEdit = new Set(['text', 'number', 'url', 'date', 'select', 'multi', 'person']);
const choosingType = (field?: DataField) => !!field && hasOptions(field.type);
const noGroups: ReadonlySet<string> = new Set();
const pinned = (left: number | undefined, edge: boolean) => left === undefined ? '' : ' sticky' + (edge ? ' frozen-edge' : '');

const sameCell = (a: CellValue | undefined, b: CellValue) => a === b || (isEmpty(a) && isEmpty(b))
  || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]));

/** Returns the same block when nothing would change, so a repeated commit adds no undo step and no write. */
export function setValues(block: DataBlock, changes: { row: string; field: string; value: CellValue }[], options?: Map<string, SelectOption[]>): DataBlock {
  const writable = new Set(block.fields.filter(field => field.type !== 'formula').map(field => field.id));
  const byRow = new Map<string, Record<string, CellValue>>();
  for (const change of changes) if (writable.has(change.field)) byRow.set(change.row, { ...byRow.get(change.row), [change.field]: change.value });
  let touched = !!options?.size;
  const records = byRow.size ? block.records.map(record => {
    const next = byRow.get(record.id);
    if (!next || Object.entries(next).every(([field, value]) => sameCell(record.values[field], value))) return record;
    touched = true;
    return { ...record, values: { ...record.values, ...next } };
  }) : block.records;
  if (!touched) return block;
  return {
    ...block,
    fields: options?.size ? block.fields.map(field => options.has(field.id) ? { ...field, options: options.get(field.id) } : field) : block.fields,
    records,
  };
}

/** Edits an image cell from its value at that moment: an upload can finish long after the picker was opened. */
export function editImages(update: Update, row: string, field: string, change: (paths: string[]) => string[]) {
  update(current => {
    const record = current.records.find(item => item.id === row);
    if (!record || !current.fields.some(item => item.id === field && item.type === 'image')) return current;
    const value = record.values[field];
    return setValues(current, [{ row, field, value: change(Array.isArray(value) ? value : []) }]);
  });
}

/** Values for dragging the fill handle: continue a numeric series when the source is one, otherwise repeat it. */
function fillValues(field: DataField, source: (CellValue | undefined)[], count: number): CellValue[] {
  const numbers = source.every(value => typeof value === 'number') && source.length >= 2 ? source as number[] : null;
  const step = numbers ? numbers[1] - numbers[0] : 0;
  const series = numbers && numbers.every((value, i) => i === 0 || Math.abs(value - numbers[i - 1] - step) < 1e-9)
    && (field.type === 'number' || field.type === 'rating');
  return Array.from({ length: count }, (_, i) => {
    if (!series) return source[i % source.length] ?? null;
    const next = numbers!.at(-1)! + step * (i + 1);
    // A rating series stops at the ends of the scale instead of running below zero or past the last star.
    return field.type === 'rating' ? ratingOf(field, next) : next;
  });
}

/**
 * A dropdown that costs nothing until it is first opened. The table has two per column, and a Radix root for each
 * would mount hundreds of providers that are almost never used. The button stays a plain element and opens the menu
 * the way a Radix trigger does; the menu itself hangs off an invisible trigger laid over the same box.
 */
function useLazyMenu() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const show = () => { setMounted(true); setOpen(true); };
  // Reaching for the button mounts the menu, closed: Radix then sees the key that opens it and highlights the first item.
  const ready = () => setMounted(true);
  return {
    open, setOpen, mounted, button, id,
    props: {
      ref: button, id, 'aria-haspopup': 'menu' as const, 'aria-expanded': open, 'data-state': open ? 'open' : 'closed',
      onFocus: ready, onPointerEnter: ready,
      onPointerDown: (event: PointerEvent) => {
        if (event.button !== 0 || event.ctrlKey) return;
        show();
        // The menu takes the focus; the button must not take it back.
        event.preventDefault();
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        show();
      },
    },
  };
}

function LazyMenu({ menu, className, side, children }: {
  menu: ReturnType<typeof useLazyMenu>; className?: string; side?: 'top' | 'bottom'; children: ReactNode;
}) {
  const outside = useRef(false);
  return <Menu.Root open={menu.open} onOpenChange={menu.setOpen}>
    <Menu.Trigger asChild><span className="grid-menu-anchor" aria-hidden="true" /></Menu.Trigger>
    <Menu.Portal><Menu.Content className={className ? 'menu ' + className : 'menu'} align="start" side={side} sideOffset={7} aria-labelledby={menu.id}
      onInteractOutside={() => { outside.current = true; }}
      onCloseAutoFocus={event => {
        // Radix would focus its trigger, which here is the invisible anchor. The real button gets the focus back
        // unless the menu was left by clicking elsewhere or something else (the field editor) has taken it since.
        event.preventDefault();
        const focused = document.activeElement;
        if (!outside.current && (!focused || focused === document.body)) menu.button.current?.focus({ preventScroll: true });
        outside.current = false;
      }}>{children}</Menu.Content></Menu.Portal>
  </Menu.Root>;
}

const GridHeader = memo(function GridHeader({ api, field, fields, index, width, left, edge, sorted, filtered, grouped, pinnedHere, anyPinned, dragging, drop, editing }: {
  api: RefObject<GridApi>; field: DataField; fields: DataField[]; index: number; width: number; left?: number; edge: boolean;
  sorted?: 'asc' | 'desc'; filtered: boolean; grouped: boolean;
  /** The frozen columns end here; `anyPinned` says that more than the primary column is frozen. */
  pinnedHere: boolean; anyPinned: boolean; dragging: boolean; drop?: 'left' | 'right';
  /** The field editor is open for this column. */
  editing: boolean;
}) {
  useLocale();
  const head = useRef<HTMLDivElement>(null);
  const menu = useLazyMenu();
  // The editor's popover is mounted when first opened and then kept, so it can play its closing animation.
  const [edited, setEdited] = useState(editing);
  if (editing && !edited) setEdited(true);
  const grid = () => api.current;
  // Where the field sits among all fields: hidden columns make that differ from its place on screen.
  const place = () => grid().block.fields.findIndex(item => item.id === field.id);
  return <div ref={head} role="columnheader" className={'grid-head' + pinned(left, edge) + (index === 0 ? ' primary' : '') + (dragging ? ' dragging' : '') + (drop ? ' drop-' + drop : '')}
    style={{ width, left }}
    draggable={index > 0} onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-nolora-field', field.id); grid().setDragField(field.id); }}
    onDragEnd={() => { grid().setDragField(null); grid().setDragOverField(null); }}
    onDragOver={event => {
      const { dragField, columns } = grid();
      if (!dragField || dragField === field.id || index <= 0) return;
      event.preventDefault();
      const from = columns.findIndex(col => col.id === dragField);
      const side = from >= 0 && from < index ? 'right' : 'left';
      grid().setDragOverField(prev => prev?.id === field.id && prev.side === side ? prev : { id: field.id, side });
    }}
    onDragLeave={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node)) grid().setDragOverField(prev => prev?.id === field.id ? null : prev);
    }}
    onDrop={event => {
      event.preventDefault();
      const { dragField } = grid();
      if (dragField) grid().reorder(dragField, field.id);
      grid().setDragField(null);
      grid().setDragOverField(null);
    }}>
    <button type="button" className="grid-head-button" {...menu.props} onDoubleClick={() => grid().setFieldPanel({ field: field.id, at: index })}
      title={field.type === 'formula' ? t('data.formulaValue', { formula: field.formula || t('common.notSet') }) : undefined}>
      <FieldIcon type={field.type} /><span>{field.name}</span>
      {sorted && (sorted === 'desc' ? <ArrowDownNarrowWide size={13} className="grid-head-mark" /> : <ArrowUpNarrowWide size={13} className="grid-head-mark" />)}
      {filtered && <Filter size={12} className="grid-head-mark" />}
      <ChevronDown size={13} className="grid-head-chevron" />
    </button>
    {menu.mounted && <LazyMenu menu={menu} className="grid-field-menu">
      <MenuItem icon={<Pencil size={15} />} onSelect={() => grid().setFieldPanel({ field: field.id, at: index })}>{field.type === 'formula' ? t('data.editFormula') : t('data.editField')}</MenuItem>
      <MenuItem icon={<Copy size={15} />} onSelect={() => grid().duplicateField(field)}>{t('data.duplicateField')}</MenuItem>
      <Menu.Separator className="menu-separator" />
      <MenuItem icon={<ArrowUpNarrowWide size={15} />} onSelect={() => grid().updateView(v => ({ ...v, sorts: [{ field: field.id }, ...v.sorts.filter(rule => rule.field !== field.id)] }))}>{t('data.sortAscending')}</MenuItem>
      <MenuItem icon={<ArrowDownNarrowWide size={15} />} onSelect={() => grid().updateView(v => ({ ...v, sorts: [{ field: field.id, descending: true }, ...v.sorts.filter(rule => rule.field !== field.id)] }))}>{t('data.sortDescending')}</MenuItem>
      <MenuItem icon={<Filter size={15} />} onSelect={() => grid().updateView(v => ({ ...v, filters: [...v.filters, { field: field.id, operator: operatorsFor(field.type)[0] }] }))}>{t('data.filterByField')}</MenuItem>
      <MenuItem icon={<ListTree size={15} />} selected={grouped} onSelect={() => grid().updateView(v => ({ ...v, group: v.group === field.id ? undefined : field.id }))}>{t('data.groupByFieldLabel')}</MenuItem>
      {!pinnedHere
        ? <MenuItem icon={<Pin size={15} />} onSelect={() => grid().updateView(v => ({ ...v, frozen: index + 1 }))}>{t('data.pinColumnsThroughField')}</MenuItem>
        : anyPinned && <MenuItem icon={<PinOff size={15} />} onSelect={() => grid().updateView(v => ({ ...v, frozen: 1 }))}>{t('data.unpinColumns')}</MenuItem>}
      {/* The keyboard's way to resize a column: the drag handle is for the pointer only. These keep the menu open, to step more than once. */}
      <MenuItem icon={<ChevronsLeftRight size={15} />} disabled={width >= maxWidth}
        onSelect={event => { event.preventDefault(); grid().resizeBy(field, index, 24); }}>{t('data.widenColumn')}</MenuItem>
      <MenuItem icon={<ChevronsRightLeft size={15} />} disabled={width <= minWidth}
        onSelect={event => { event.preventDefault(); grid().resizeBy(field, index, -24); }}>{t('data.narrowColumn')}</MenuItem>
      <Menu.Separator className="menu-separator" />
      <MenuItem icon={<ArrowLeftToLine size={15} />} onSelect={() => grid().newFieldPanel(Math.max(1, place()))}>{t('data.insertFieldLeft')}</MenuItem>
      <MenuItem icon={<ArrowRightToLine size={15} />} onSelect={() => grid().newFieldPanel(place() + 1)}>{t('data.insertFieldRight')}</MenuItem>
      {index > 0 && <MenuItem icon={<EyeOff size={15} />} onSelect={() => grid().updateView(v => ({ ...v, hidden: [...v.hidden, field.id] }))}>{t('data.hideField')}</MenuItem>}
      {index > 0 && <MenuItem danger icon={<Trash2 size={15} />} onSelect={() => grid().deleteField(field)}>{t('data.deleteField')}</MenuItem>}
    </LazyMenu>}
    {edited && <Popover.Root open={editing} onOpenChange={open => { if (!open) grid().setFieldPanel(null); }}>
      <Popover.Anchor virtualRef={head} />
      <Popover.Portal><Popover.Content className="popover field-popover" align="start" sideOffset={6} collisionPadding={12}
        onFocusOutside={event => event.preventDefault()}>
        {editing && <FieldEditor key={field.id} field={field} fields={fields} primary={index === 0}
          suggest={type => suggestedOptions(grid().block, field.id, type)}
          loss={draft => conversionLoss(grid().block, field.id, draft.type, draft.options, draft.max)}
          onSave={next => grid().saveField(next, index)} onCancel={() => grid().setFieldPanel(null)}
          onDelete={() => grid().deleteField(field)} />}
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
    <span className="grid-resize" onPointerDown={event => grid().resize(event, field, index)} aria-hidden="true" />
  </div>;
});

const SummaryCell = memo(function SummaryCell({ api, field, width, left, edge, kind, total }: {
  api: RefObject<GridApi>; field: DataField; width: number; left?: number; edge: boolean; kind: Summary; total: string;
}) {
  useLocale();
  const menu = useLazyMenu();
  return <div className={'grid-foot-cell' + pinned(left, edge)} style={{ width, left }}>
    <button type="button" className={kind === 'none' ? 'empty' : ''} {...menu.props}>
      {kind === 'none' ? t('data.summarize') : <><span>{summaries[kind]}</span><strong>{total}</strong></>}
    </button>
    {menu.mounted && <LazyMenu menu={menu} side="top">
      {summariesFor(field.type).map(entry => <MenuItem key={entry} selected={entry === kind}
        onSelect={() => api.current.updateView(v => ({ ...v, summary: { ...v.summary, [field.id]: entry } }))}>{summaries[entry]}</MenuItem>)}
    </LazyMenu>}
  </div>;
});

const GridCell = memo(function GridCell({ api, keys, images, row, field, value, r, c, width, left, edge, selected, active, filling, corner, editing }: {
  api: RefObject<GridApi>; keys: RefObject<HTMLTextAreaElement | null>; images: BlockImages;
  row: string; field: DataField; value: CellValue | undefined; r: number; c: number; width: number; left?: number; edge: boolean;
  selected: boolean; active: boolean; filling: boolean; corner: boolean;
  /** Set on the one cell that is being edited. */
  editing: Editing | null;
}) {
  useLocale();
  const grid = () => api.current;
  const cell = { row, col: field.id };
  const choosing = !!editing && choosingType(field);
  return <div role="gridcell" aria-selected={selected} aria-readonly={field.type === 'formula' || undefined} data-active={active || undefined}
    className={'grid-cell type-' + field.type + pinned(left, edge) + (c === 0 ? ' primary' : '') + (selected && !active ? ' in-range' : '')
      + (filling ? ' in-fill' : '')}
    style={{ width, left }}
    onPointerDown={event => {
      if (event.button !== 0) return;
      if ((event.target as HTMLElement).closest('textarea,.cell-popover,.grid-fill')) return;
      event.preventDefault();
      grid().select(cell, event.shiftKey);
      grid().selecting.current = true;
    }}
    onPointerEnter={() => {
      const { fill, range, selecting } = grid();
      if (fill !== null && range) grid().setFill(Math.max(range.r2, r));
      else if (selecting.current) grid().setFocus(cell);
    }}
    onDoubleClick={() => { if (!editing) grid().startEdit(); }}>
    {!editing || choosing || field.type === 'image'
      ? <CellView field={field} value={value} images={images.loadImage}
        onToggle={field.type === 'checkbox' ? () => grid().toggle(row, field, value) : undefined}
        onRate={field.type === 'rating' ? rating => grid().update(current => setValues(current, [{ row, field: field.id, value: rating }])) : undefined} />
      : null}
    {corner && <span className="grid-fill" role="presentation" title={t('data.dragDownFill')} onPointerDown={event => grid().startFill(event)} />}
    {active && <Popover.Root open={!!editing && (choosing || field.type === 'image' || field.type === 'date')}>
      <Popover.Anchor asChild>
        <textarea ref={keys} className={'grid-keys' + (editing && !choosing && field.type !== 'image' ? ' editing' : '') + (choosing && editing?.text ? ' choosing' : '')}
          aria-label={field.name} value={editing ? editing.text : ''} spellCheck={false} readOnly={field.type === 'formula'}
          onChange={event => {
            const text = event.target.value;
            if (editing) grid().setEditing({ ...editing, text, active: 0 });
            else if (directEdit.has(field.type) || field.type === 'progress' || field.type === 'rating') {
              grid().setAnchor(cell);
              grid().setEditing({ cell, text, active: 0 });
            }
          }}
          onCompositionStart={() => { if (!editing && directEdit.has(field.type)) { grid().setAnchor(cell); grid().setEditing({ cell, text: '', active: 0 }); } }}
          onKeyDown={event => grid().onKey(event)} onCopy={event => grid().copy(event, false)} onCut={event => grid().copy(event, true)}
          onPaste={event => grid().paste(event)}
          onBlur={event => {
            if (event.relatedTarget && (event.relatedTarget as HTMLElement).closest('.cell-popover')) return;
            if (editing && !choosing && field.type !== 'image') grid().commit();
          }} />
      </Popover.Anchor>
      <Popover.Portal><Popover.Content className="popover cell-popover" align="start" sideOffset={4} collisionPadding={12}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => {
          // The cell's own editor sits outside the popover: clicking into it to move the caret is still the same edit.
          if (keys.current?.contains(event.target as Node)) return;
          if (field.type === 'date') grid().commit(); else grid().setEditing(null);
        }} onEscapeKeyDown={() => { grid().setEditing(null); keys.current?.focus(); }}>
        {choosing && editing && <OptionPicker field={field} query={editing.text} active={editing.active}
          setActive={index => grid().setEditing(current => current && { ...current, active: index })}
          selected={optionsOf(field, value).map(item => item.id)} onPick={item => grid().pickOption(item)} onCreate={name => grid().pickOption(name)} />}
        {editing && field.type === 'date' && <DateShortcuts value={editing.text}
          onType={text => grid().setEditing(current => current && { ...current, text })}
          onPick={date => { grid().commitValue(cell, date); grid().setEditing(null); keys.current?.focus(); }} />}
        {editing && field.type === 'image' && <ImageList paths={Array.isArray(value) ? value : []} images={images}
          onAdd={path => editImages(grid().update, row, field.id, paths => [...paths, path])}
          onRemove={index => editImages(grid().update, row, field.id, paths => paths.filter((_, i) => i !== index))} />}
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
  </div>;
});

/** Everything a row draws arrives as plain values, so a row outside the selection keeps its props and is skipped. */
const GridRow = memo(function GridRow({
  api, keys, images, record, r, number, top, height, gridWidth, columns, widths, lefts, frozen, pick, c1, c2, corner, activeCol, editing, menu, fresh,
}: {
  api: RefObject<GridApi>; keys: RefObject<HTMLTextAreaElement | null>; images: BlockImages;
  record: DataRecord; r: number; number: number; top: number; height: number; gridWidth: number;
  columns: DataField[]; widths: number[]; lefts: number[]; frozen: number;
  /** Whether the row lies in the selection or under a fill drag; `c1`–`c2` are then the columns covered. */
  pick: 'none' | 'range' | 'fill'; c1: number; c2: number;
  /** Column carrying the fill handle, or -1. */
  corner: number; activeCol: string | null; editing: Editing | null; menu: boolean; fresh: boolean;
}) {
  useLocale();
  return <div className={'grid-row' + (pick === 'range' ? ' row-selected' : '') + (menu ? ' row-menu' : '') + (fresh ? ' row-fresh' : '')}
    role="row" aria-rowindex={r + 2} data-row={record.id} style={{ top, height, width: gridWidth }}>
    <div className="grid-index sticky" role="rowheader" onPointerDown={event => {
      if ((event.target as HTMLElement).closest('button')) return;
      event.preventDefault();
      api.current.selectRow(record.id);
    }}>
      <span>{number}</span>
      <button type="button" aria-label={t('data.openRecord')} onClick={() => api.current.onExpand(record.id)}><Maximize2 size={13} /></button>
    </div>
    {columns.map((field, c) => {
      const covered = c >= c1 && c <= c2, active = activeCol === field.id;
      return <GridCell key={field.id} api={api} keys={keys} images={images} row={record.id} field={field} value={record.values[field.id]} r={r} c={c}
        width={widths[c]} left={c < frozen ? lefts[c] : undefined} edge={c === frozen - 1}
        selected={pick === 'range' && covered} filling={pick === 'fill' && covered} corner={corner === c}
        active={active} editing={active && editing?.cell.col === field.id ? editing : null} />;
    })}
  </div>;
});

export function DataGrid({ block, view, rows, search, update, updateView, images, onExpand, focusRow, onFocused, notify }: {
  block: DataBlock; view: DataViewConfig; rows: DataRecord[];
  /** The quick-search text `rows` was narrowed by: a new record it hides is reported like one hidden by a filter. */
  search?: string;
  update: Update; updateView: ViewUpdate; images: BlockImages; onExpand(id: string): void;
  /** A row added from the toolbar: select its first cell so typing fills it in. */
  focusRow?: string | null; onFocused?: () => void; notify?: Notify;
}) {
  const locale = useLocale();
  const columns = useMemo(() => block.fields.filter((field, i) => i === 0 || !view.hidden.includes(field.id)), [block.fields, view.hidden]);
  const groupField = block.fields.find(field => field.id === view.group);
  const groups: RecordGroup[] = useMemo(() => groupField ? groupRecords(groupField, rows) : [{ key: '', label: '', records: rows }],
    [groupField, rows, locale]);
  // Collapsed groups belong to one grouping. Without a group field, or under another one, nothing is collapsed:
  // "未分组" has the same empty key as the single list shown when grouping is off.
  const [folded, setFolded] = useState<{ field?: string; keys: ReadonlySet<string> }>({ keys: noGroups });
  const collapsed = groupField && folded.field === groupField.id ? folded.keys : noGroups;
  const rowHeight = rowPixels[view.rowHeight ?? 'medium'] + 1;
  const { items, order, total } = useMemo(() => {
    const items: Item[] = [];
    const order: DataRecord[] = [];
    let top = 0, number = 0;
    for (const group of groups) {
      if (groupField) { items.push({ kind: 'group', group, top, height: groupHeight }); top += groupHeight; }
      if (collapsed.has(group.key)) continue;
      for (const record of group.records) {
        items.push({ kind: 'row', record, index: order.length, number: ++number, top, height: rowHeight });
        order.push(record);
        top += rowHeight;
      }
      items.push({ kind: 'add', group: groupField ? group : undefined, top, height: addHeight });
      top += addHeight;
    }
    return { items, order, total: top };
  }, [groups, groupField, collapsed, rowHeight]);
  const positions = useMemo(() => new Map(order.map((record, i) => [record.id, i])), [order]);
  const [anchor, setAnchor] = useState<Cell | null>(null);
  const [focus, setFocus] = useState<Cell | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  // `draft` is the field being created: made once when the panel opens, so re-renders do not replace what is typed.
  const [fieldPanel, setFieldPanel] = useState<FieldPanel | null>(null);
  const [dragField, setDragField] = useState<string | null>(null);
  const [dragOverField, setDragOverField] = useState<DropSide | null>(null);
  const [flashRow, setFlashRow] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const [fill, setFill] = useState<number | null>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 900 });
  const keys = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const selecting = useRef(false);
  const frame = useRef(0);
  const api = useRef<GridApi>(null!);
  const width = useCallback((field: DataField, index: number) =>
    view.widths[field.id] ?? (index === 0 ? 240 : defaultWidth[field.type]), [view.widths]);
  const frozen = Math.max(1, Math.min(columns.length, view.frozen ?? 1));
  const widths = useMemo(() => columns.map(width), [columns, width]);
  const lefts = useMemo(() => {
    const result: number[] = [];
    let left = indexWidth;
    for (const size of widths) { result.push(left); left += size; }
    return result;
  }, [widths]);

  const rowIndex = (id: string) => positions.get(id) ?? -1;
  const colIndex = (id: string) => columns.findIndex(field => field.id === id);
  const active = focus && rowIndex(focus.row) >= 0 && colIndex(focus.col) >= 0 ? focus : null;
  const range = useMemo((): Range | null => {
    if (!active || !anchor || rowIndex(anchor.row) < 0 || colIndex(anchor.col) < 0) return null;
    const [r1, r2] = [rowIndex(anchor.row), rowIndex(active.row)].sort((a, b) => a - b);
    const [c1, c2] = [colIndex(anchor.col), colIndex(active.col)].sort((a, b) => a - b);
    return { r1, r2, c1, c2 };
  }, [anchor, active, positions, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const editField = editing ? columns.find(field => field.id === editing.cell.col) : undefined;

  const measure = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const area = scroller.current;
      if (area) setViewport(current => Math.abs(current.top - area.scrollTop) < 120 && current.height === area.clientHeight
        ? current : { top: area.scrollTop, height: area.clientHeight });
    });
  }, []);
  useLayoutEffect(() => {
    const area = scroller.current!;
    setViewport({ top: area.scrollTop, height: area.clientHeight });
    const size = new ResizeObserver(measure);
    size.observe(area);
    return () => { size.disconnect(); cancelAnimationFrame(frame.current); };
  }, [measure]);

  // Bring the active cell into view, accounting for the sticky header, footer and frozen columns.
  useEffect(() => {
    if (!active || fieldPanel) return;
    const area = scroller.current;
    const item = items.find(entry => entry.kind === 'row' && entry.record.id === active.row);
    const c = colIndex(active.col);
    if (area && item) {
      const top = item.top + headHeight, bottom = top + item.height;
      if (top - headHeight < area.scrollTop) area.scrollTop = top - headHeight;
      else if (bottom + 36 > area.scrollTop + area.clientHeight) area.scrollTop = bottom + 36 - area.clientHeight;
      if (c >= frozen) {
        const fixed = lefts[frozen - 1] + widths[frozen - 1];
        const left = lefts[c], right = left + widths[c];
        if (left - fixed < area.scrollLeft) area.scrollLeft = left - fixed;
        else if (right > area.scrollLeft + area.clientWidth) area.scrollLeft = right - area.clientWidth + 2;
      }
    }
    // A row coming back into view (search cleared, filter edited) must not pull focus out of the box being typed in.
    requestAnimationFrame(() => { if (!typingElsewhere()) keys.current?.focus({ preventScroll: true }); });
  }, [active?.row, active?.col, fieldPanel]); // eslint-disable-line react-hooks/exhaustive-deps

  function typingElsewhere() {
    const focused = document.activeElement;
    return focused instanceof HTMLElement && !scroller.current?.contains(focused)
      && focused.matches('input, textarea, select, [contenteditable="true"]');
  }
  const focusKeys = () => requestAnimationFrame(() => keys.current?.focus({ preventScroll: true }));

  // A selection or fill drag released outside the grid never reaches the grid's own pointerup.
  useEffect(() => {
    const end = () => { selecting.current = false; setFill(null); };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    return () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
    };
  }, []);

  function flash(id: string) {
    window.clearTimeout(flashTimer.current);
    setFlashRow(id);
    flashTimer.current = window.setTimeout(() => setFlashRow(current => (current === id ? null : current)), 520);
  }
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  useEffect(() => {
    if (!focusRow) return;
    if (!positions.has(focusRow)) {
      // In a collapsed group: open the groups. Filtered out: nothing to select, so let go of the request.
      if (rows.some(record => record.id === focusRow)) setFolded({ keys: noGroups });
      else onFocused?.();
      return;
    }
    const cell = { row: focusRow, col: columns[0].id };
    setAnchor(cell);
    setFocus(cell);
    flash(focusRow);
    onFocused?.();
    focusKeys();
  }, [focusRow, positions]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const area = keys.current;
    if (!area || !editing) return;
    area.style.height = '';
    area.style.height = Math.max(area.scrollHeight, (area.parentElement?.clientHeight ?? 0)) + 'px';
  }, [editing?.text]); // eslint-disable-line react-hooks/exhaustive-deps

  function toggleGroup(key: string) {
    if (!groupField) return;
    setFolded(current => {
      const next = new Set(current.field === groupField.id ? current.keys : noGroups);
      if (!next.delete(key)) next.add(key);
      return { field: groupField.id, keys: next };
    });
  }

  function select(cell: Cell, extend = false) {
    if (editing) commit();
    setFocus(cell);
    if (!extend) setAnchor(cell);
    focusKeys();
  }

  function selectRow(id: string) {
    if (editing) commit();
    setAnchor({ row: id, col: columns[0].id });
    setFocus({ row: id, col: columns.at(-1)!.id });
    focusKeys();
  }

  function move(dr: number, dc: number, extend = false) {
    if (!active) return;
    const r = Math.max(0, Math.min(order.length - 1, rowIndex(active.row) + dr));
    const c = Math.max(0, Math.min(columns.length - 1, colIndex(active.col) + dc));
    if (!order[r] || !columns[c]) return;
    const cell = { row: order[r].id, col: columns[c].id };
    setFocus(cell);
    if (!extend) setAnchor(cell);
  }

  /** `quiet` is for a save in the middle of typing: text that does not parse yet is left alone without a notice. */
  function commitValue(cell: Cell, text: string, quiet = false) {
    const field = block.fields.find(item => item.id === cell.col);
    if (!field) return;
    const parsed = parseCell(field, text);
    if (parsed.invalid) {
      // Keep what was there: a typo should not erase a value.
      if (!quiet) notify?.(field.type === 'date' ? t('data.notValidDateOriginalValueWasKept', { value: text.trim() }) : t('data.notNumberOriginalValueWasKept', { value: text.trim() }));
      return;
    }
    update(current => setValues(current, [{ row: cell.row, field: field.id, value: parsed.value }],
      parsed.options ? new Map([[field.id, parsed.options]]) : undefined));
  }

  const typedText = (field?: DataField) => !!field && !hasOptions(field.type) && field.type !== 'image';

  function commit() {
    if (!editing) return;
    if (typedText(block.fields.find(item => item.id === editing.cell.col))) commitValue(editing.cell, editing.text);
    setEditing(null);
  }

  // Saving writes the text in the open cell and leaves the editor, its caret and its selection as they are.
  useCommitOnSave(() => {
    if (editing && typedText(block.fields.find(item => item.id === editing.cell.col))) commitValue(editing.cell, editing.text, true);
  });

  function startEdit(text?: string) {
    if (!active) return;
    const field = columns[colIndex(active.col)];
    const record = order[rowIndex(active.row)];
    if (field.type === 'formula') return;
    if (field.type === 'checkbox') return toggle(record.id, field, record.values[field.id]);
    // The editor starts from text that parses back to the same value (a rating as 3, progress as 33%).
    const initial = text ?? (hasOptions(field.type) ? '' : rawText(field, record.values[field.id]));
    setAnchor(active);
    setEditing({ cell: active, text: initial, active: 0 });
  }

  function toggle(row: string, field: DataField, value: CellValue | undefined) {
    update(current => setValues(current, [{ row, field: field.id, value: value !== true }]));
  }

  function pickOption(item: SelectOption | string) {
    if (!editing || !editField) return;
    const record = block.records.find(entry => entry.id === editing.cell.row);
    if (!record) return;
    let options = editField.options ?? [];
    let chosen = typeof item === 'string' ? options.find(entry => entry.name === item) : item;
    if (!chosen) {
      chosen = option(item as string, options.length);
      options = [...options, chosen];
    }
    const id = chosen.id;
    const current = optionsOf(editField, record.values[editField.id]).map(entry => entry.id);
    const value: CellValue = manyOptions(editField.type) ? (current.includes(id) ? current.filter(entry => entry !== id) : [...current, id])
      : current[0] === id ? null : id;
    update(block => setValues(block, [{ row: record.id, field: editField.id, value }],
      options !== editField.options ? new Map([[editField.id, options]]) : undefined));
    if (manyOptions(editField.type)) setEditing({ ...editing, text: '', active: 0 });
    else setEditing(null);
  }

  function rangeCells() {
    if (!range) return [];
    return order.slice(range.r1, range.r2 + 1).map(record => columns.slice(range.c1, range.c2 + 1).map(field => ({ record, field })));
  }

  function clearRange() {
    const changes = rangeCells().flat().map(({ record, field }) => ({ row: record.id, field: field.id, value: parseCell(field, '').value }));
    if (changes.length) update(current => setValues(current, changes));
  }

  function copy(event: ClipboardEvent, cut: boolean) {
    if (editing || !range) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', toTSV(rangeCells().map(row => row.map(({ record, field }) => rawText(field, record.values[field.id])))));
    if (cut) clearRange();
  }

  /** The cell value that puts a new record into this group. */
  function groupValues(group?: RecordGroup): Record<string, CellValue> {
    if (!group || !groupField || !group.key || groupField.type === 'formula') return {};
    if (hasOptions(groupField.type)) return { [groupField.id]: manyOptions(groupField.type) ? [group.key] : group.key };
    const parsed = parseCell(groupField, group.label);
    return parsed.invalid ? {} : { [groupField.id]: parsed.value };
  }
  const groupOf = (id: string) => groupField ? groups.find(group => group.records.some(record => record.id === id)) : undefined;

  /** How many of these new records the view's filters and the search box keep out of sight. */
  const hiddenCount = (records: DataRecord[]) => records.length - viewRecords(materialize({ ...block, records }), view, search).length;
  function hiddenNotice(count: number) {
    return t(search?.trim() ? 'data.hiddenBySearch' : 'data.hiddenByFilters', { count });
  }

  function paste(event: ClipboardEvent) {
    if (editing || !range) return;
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    // A clipboard without text (a copied image) must not be pasted as "empty" over the selection.
    if (!text) return;
    const source = fromTSV(text);
    if (!source.length) return;
    const grid = source.slice(0, pasteLimit);
    const single = grid.length === 1 && grid[0].length === 1;
    const height = single ? range.r2 - range.r1 + 1 : grid.length;
    const widthCount = single ? range.c2 - range.c1 + 1 : grid[0].length;
    // Rows past the end of the table become new records. They start out like a record added under the last row,
    // in its group and matching the view's "等于" filters, so they stay where they were pasted.
    const seed = prefillValues(block, view, groupValues(groupOf(order[order.length - 1].id)));
    const extra: DataRecord[] = Array.from({ length: Math.max(0, range.r1 + height - order.length) }, () => ({ id: uid(), values: { ...seed } }));
    const all = [...order, ...extra];
    const fresh = new Map(extra.map(record => [record.id, record]));
    const options = new Map<string, SelectOption[]>();
    const changes: { row: string; field: string; value: CellValue }[] = [];
    let unread = 0;
    for (let r = 0; r < height; r++) for (let c = 0; c < widthCount; c++) {
      const field = columns[range.c1 + c];
      const record = all[range.r1 + r];
      if (!field || !record || field.type === 'formula') continue;
      const text = single ? grid[0][0] : grid[r]?.[c] ?? '';
      const parsed = parseCell({ ...field, options: options.get(field.id) ?? field.options }, text);
      if (parsed.invalid) { unread++; continue; }
      if (parsed.options) options.set(field.id, parsed.options);
      changes.push({ row: record.id, field: field.id, value: parsed.value });
      const created = fresh.get(record.id);
      if (created) created.values[field.id] = parsed.value;
    }
    update(current => setValues(extra.length ? { ...current, records: [...current.records, ...extra] } : current, changes, options));
    const hidden = extra.length ? hiddenCount(extra) : 0;
    const notes = [
      source.length > pasteLimit ? t('data.youCanPasteUpRowsAtTime', { value: pasteLimit, count: (source.length - pasteLimit) }) : '',
      unread ? t('data.contentsCellsWereNotValidNumbersOr', { value: unread }) : '',
      hidden ? hiddenNotice(hidden) : '',
    ].filter(Boolean);
    if (notes.length) notify?.(notes.join('；'));
  }

  function startFill(event: PointerEvent) {
    if (!range) return;
    event.preventDefault();
    event.stopPropagation();
    setFill(range.r2);
  }

  function finishFill() {
    if (fill === null || !range) { setFill(null); return; }
    const to = fill;
    setFill(null);
    if (to <= range.r2) return;
    const targets = order.slice(range.r2 + 1, to + 1);
    const changes: { row: string; field: string; value: CellValue }[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      const field = columns[c];
      if (field.type === 'formula') continue;
      const source = order.slice(range.r1, range.r2 + 1).map(record => record.values[field.id]);
      fillValues(field, source, targets.length).forEach((value, i) => changes.push({ row: targets[i].id, field: field.id, value }));
    }
    update(current => setValues(current, changes));
    setFocus({ row: order[to].id, col: columns[range.c2].id });
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const mod = event.metaKey || event.ctrlKey;
    if (editing) {
      const field = editField;
      const choosing = choosingType(field);
      if (event.key === 'Escape') { event.preventDefault(); setEditing(null); return; }
      if (choosing && field && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        const count = optionCount(field, editing.text);
        if (count) setEditing({ ...editing, active: (editing.active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count });
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (choosing && field) {
          const item = pickAt(field, editing.text, editing.active);
          if (item) pickOption(item); else setEditing(null);
          return;
        }
        commit();
        move(1, 0);
        return;
      }
      if (event.key === 'Tab') { event.preventDefault(); commit(); move(0, event.shiftKey ? -1 : 1); }
      return;
    }
    if (!active) return;
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (arrows[event.key]) {
      event.preventDefault();
      const [dr, dc] = arrows[event.key];
      move(mod ? dr * 1e6 : dr, mod ? dc * 1e6 : dc, event.shiftKey);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      move(0, event.shiftKey ? -1 : 1);
    } else if (event.key === 'Home' || event.key === 'End') {
      // Row start/end; with the modifier, the first or last cell of the table.
      event.preventDefault();
      const first = event.key === 'Home';
      const row = mod ? order[first ? 0 : order.length - 1] : order[rowIndex(active.row)];
      const cell = { row: row.id, col: columns[first ? 0 : columns.length - 1].id };
      setFocus(cell);
      if (!event.shiftKey) setAnchor(cell);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const page = Math.max(1, Math.floor(viewport.height / rowHeight) - 2);
      move(event.key === 'PageDown' ? page : -page, 0, event.shiftKey);
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      // The row menu (insert, copy, delete) is otherwise reachable by right-click only.
      event.preventDefault();
      const box = event.currentTarget.parentElement;
      const at = box?.getBoundingClientRect();
      if (box && at) box.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: at.left + 12, clientY: at.bottom - 4 }));
    } else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      const link = columns[colIndex(active.col)].type === 'url' ? order[rowIndex(active.row)].values[active.col] : null;
      if (mod && typeof link === 'string' && /^https?:\/\//i.test(link)) void desktop.openExternal(link).catch(() => notify?.(t('error.openLink')));
      else if (event.shiftKey) onExpand(active.row);
      else startEdit();
    } else if (event.key === ' ' && !mod) {
      const field = columns[colIndex(active.col)];
      event.preventDefault();
      if (field.type === 'checkbox') toggle(active.row, field, order[rowIndex(active.row)].values[field.id]);
      else onExpand(active.row);
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      clearRange();
    } else if (event.key === 'Escape') {
      setFill(null);
      setAnchor(active);
    } else if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      if (order.length) { setAnchor({ row: order[0].id, col: columns[0].id }); setFocus({ row: order.at(-1)!.id, col: columns.at(-1)!.id }); }
    } else if (mod && event.key.toLowerCase() === 'd' && range) {
      // Fill down, as in spreadsheets: copy the first row of the selection into the rows below it.
      event.preventDefault();
      if (range.r2 > range.r1) {
        const changes = order.slice(range.r1 + 1, range.r2 + 1).flatMap(record => columns.slice(range.c1, range.c2 + 1)
          .map(field => ({ row: record.id, field: field.id, value: order[range.r1].values[field.id] ?? null })));
        update(current => setValues(current, changes));
      }
    } else if (!mod && /^[0-9]$/.test(event.key)) {
      const field = columns[colIndex(active.col)];
      if (field.type === 'rating') {
        event.preventDefault();
        update(current => setValues(current, [{ row: active.row, field: field.id, value: Math.min(ratingMax(field), Number(event.key)) }]));
      }
    }
  }

  function addRecord(group?: RecordGroup, at?: { index: number }, values: Record<string, CellValue> = {}) {
    const record: DataRecord = { id: uid(), values: prefillValues(block, view, { ...values, ...groupValues(group) }) };
    if (hiddenCount([record])) notify?.(hiddenNotice(1));
    update(current => {
      const records = [...current.records];
      records.splice(at ? at.index : records.length, 0, record);
      return { ...current, records };
    });
    setAnchor({ row: record.id, col: columns[0].id });
    setFocus({ row: record.id, col: columns[0].id });
    flash(record.id);
  }

  function insertNear(id: string, after: boolean, copyValues = false) {
    const index = block.records.findIndex(record => record.id === id);
    const source = block.records[index];
    // A blank record joins the group of the row it was inserted beside; a copy already carries that row's values.
    if (copyValues && source) addRecord(undefined, { index: index + 1 }, structuredClone(source.values));
    else addRecord(groupOf(id), { index: index + (after ? 1 : 0) });
  }

  function deleteRows(ids: string[]) {
    const gone = new Set(ids);
    update(current => ({ ...current, records: current.records.filter(record => !gone.has(record.id)) }));
    setFocus(null);
    setAnchor(null);
    notify?.(t('data.deletedRecords', { count: ids.length }), true);
  }

  function deleteField(field: DataField) {
    update(current => removeField(current, field.id));
    setFieldPanel(null);
    notify?.(t('data.deletedFieldAndItsData', { name: field.name }), true);
  }

  /** `at` is a position among all fields, hidden ones included. */
  function newFieldPanel(at: number) {
    setFieldPanel({ field: null, at, draft: { id: uid(), name: freeFieldName(block.fields, '字段 ' + (block.fields.length + 1)), type: 'text' } });
  }

  function resize(event: PointerEvent, field: DataField, index: number) {
    event.preventDefault();
    event.stopPropagation();
    const start = event.clientX, base = width(field, index);
    const target = event.currentTarget as HTMLElement;
    const line = guide.current;
    const edge = line?.parentElement ? target.parentElement!.getBoundingClientRect().right - line.parentElement.getBoundingClientRect().left : 0;
    target.setPointerCapture(event.pointerId);
    let latest = base;
    // The column takes its width on release. Until then only this line moves, so a drag does not re-render the grid.
    const moveTo = (next: globalThis.PointerEvent) => {
      latest = Math.max(minWidth, Math.min(maxWidth, base + next.clientX - start));
      if (!line) return;
      line.hidden = false;
      line.style.transform = 'translateX(' + (edge + latest - base) + 'px)';
    };
    const done = (end: globalThis.PointerEvent) => {
      target.removeEventListener('pointermove', moveTo);
      target.removeEventListener('pointerup', done);
      target.removeEventListener('pointercancel', done);
      if (line) line.hidden = true;
      // A plain click on the handle is not a resize and must not write a width into the note.
      if (end.type === 'pointerup' && Math.round(latest) !== Math.round(base)) {
        updateView(current => ({ ...current, widths: { ...current.widths, [field.id]: Math.round(latest) } }));
      }
    };
    target.addEventListener('pointermove', moveTo);
    target.addEventListener('pointerup', done);
    target.addEventListener('pointercancel', done);
  }

  function resizeBy(field: DataField, index: number, delta: number) {
    const base = width(field, index), next = Math.max(minWidth, Math.min(maxWidth, base + delta));
    // A run of steps on one column is one resize to undo.
    if (next !== base) updateView(current => ({ ...current, widths: { ...current.widths, [field.id]: next } }), 'resize:' + field.id);
  }

  function saveField(field: DataField, at: number) {
    const before = block.fields.find(item => item.id === field.id);
    const lost = before && before.type !== field.type ? conversionLoss(block, field.id, field.type, field.options, field.max) : 0;
    update(current => {
      const previous = current.fields.find(item => item.id === field.id);
      if (!previous) {
        const fields = [...current.fields];
        fields.splice(Math.max(1, at), 0, field);
        return { ...current, fields };
      }
      const retyped = previous.type !== field.type;
      // Cells are matched against the editor's option list, so they and the field end up with the same option ids.
      const next = retyped ? convertField(current, field.id, field.type, field.options, field.max) : current;
      const saved = retyped && hasOptions(field.type) ? { ...field, options: next.fields.find(item => item.id === field.id)!.options } : field;
      const fields = renameFormulaReferences(next.fields, field.id, previous.name, field.name).map(item => item.id === field.id ? saved : item);
      return { ...next, fields };
    });
    setFieldPanel(null);
    // The editor asked before this was confirmed; the notice keeps the way back one click away.
    if (lost) notify?.(t('data.convertedContentsCellsCouldNotBeKept', { name: field.name, type: fieldTypes[field.type], count: lost }), true);
  }

  function duplicateField(field: DataField) {
    const copy: DataField = { ...structuredClone(field), id: uid(), name: freeFieldName(block.fields, field.name + ' 副本') };
    update(current => {
      const fields = [...current.fields];
      fields.splice(fields.findIndex(item => item.id === field.id) + 1, 0, copy);
      const records = field.type === 'formula' ? current.records
        : current.records.map(record => field.id in record.values ? { ...record, values: { ...record.values, [copy.id]: structuredClone(record.values[field.id]) } } : record);
      return { ...current, fields, records };
    });
  }

  function reorder(from: string, to: string) {
    if (from === to) return;
    update(current => {
      const fields = [...current.fields];
      const source = fields.findIndex(item => item.id === from), target = fields.findIndex(item => item.id === to);
      if (source <= 0 || target <= 0) return current;
      fields.splice(target, 0, ...fields.splice(source, 1));
      return { ...current, fields };
    });
  }

  // Set when a render is committed, so a handler never runs against a render that React threw away.
  useLayoutEffect(() => {
    api.current = {
      block, view, columns, range, fill, dragField, selecting, update, updateView, onExpand,
      select, selectRow, setFocus, setAnchor, setFill, setEditing, startEdit: () => startEdit(), startFill, toggle,
      commit, commitValue, pickOption, onKey, copy, paste,
      setFieldPanel, newFieldPanel, saveField, deleteField, duplicateField, resize, resizeBy, reorder, setDragField, setDragOverField,
    };
  });

  const gridWidth = indexWidth + widths.reduce((sum, size) => sum + size, 0) + 44;
  const newField = fieldPanel && !fieldPanel.field ? fieldPanel.draft : undefined;
  const totals = useMemo(() => new Map(columns.map((field, index) => {
    const kind = view.summary[field.id] ?? (index === 0 ? 'count' : 'none');
    return [field.id, kind === 'none' ? '' : summarize(field, kind, rows)];
  })), [columns, view.summary, rows, locale]);

  // Only rows near the viewport are rendered, plus the active row so keyboard focus survives scrolling.
  const visible = useMemo(() => {
    const from = viewport.top - headHeight - overscan, to = viewport.top + viewport.height + overscan;
    let low = 0, high = items.length;
    while (low < high) { const mid = (low + high) >> 1; if (items[mid].top + items[mid].height < from) low = mid + 1; else high = mid; }
    const shown: Item[] = [];
    for (let i = low; i < items.length && items[i].top <= to; i++) shown.push(items[i]);
    // Kept in document order: appending it would move its DOM node when it scrolls out, and the focused editor with it.
    const keep = active && items.find(item => item.kind === 'row' && item.record.id === active.row);
    if (keep && !shown.includes(keep)) {
      if (shown.length && keep.top < shown[0].top) shown.unshift(keep); else shown.push(keep);
    }
    return shown;
  }, [items, viewport, active?.row]); // eslint-disable-line react-hooks/exhaustive-deps

  function renderItem(item: Item) {
    const position = { top: item.top, height: item.height, width: gridWidth };
    if (item.kind === 'group') {
      const { group } = item;
      return <div key={'g:' + group.key} className="grid-group-head" role="row" style={position}>
        <button type="button" className="grid-group-toggle" aria-expanded={!collapsed.has(group.key)} onClick={() => toggleGroup(group.key)}>
          <ChevronRight size={15} className="chevron-indicator" />
          <span className="grid-group-name">{groupField!.name}</span>
          {group.option ? <span className="data-tag" data-color={group.option.color}>{group.label}</span> : <span className="grid-group-label">{group.label}</span>}
          <span className="grid-group-count">{formatNumber(group.records.length)}</span>
        </button>
      </div>;
    }
    if (item.kind === 'add') {
      return <div key={'a:' + (item.group?.key ?? '')} className="grid-add-line" style={position}>
        <button type="button" className="grid-add-row" onClick={() => addRecord(item.group)}><Plus size={15} />{t('data.addRecord')}</button>
      </div>;
    }
    const { record, index: r } = item;
    const inside = !!range && r >= range.r1 && r <= range.r2;
    const filling = fill !== null && !!range && r > range.r2 && r <= fill;
    const current = active?.row === record.id;
    return <GridRow key={record.id} api={api} keys={keys} images={images} record={record} r={r} number={item.number}
      top={item.top} height={item.height} gridWidth={gridWidth} columns={columns} widths={widths} lefts={lefts} frozen={frozen}
      pick={inside ? 'range' : filling ? 'fill' : 'none'} c1={inside || filling ? range!.c1 : -1} c2={inside || filling ? range!.c2 : -1}
      corner={inside && !editing && r === range!.r2 ? range!.c2 : -1}
      activeCol={current ? active!.col : null} editing={current && editing?.cell.row === record.id ? editing : null}
      menu={menuRow === record.id} fresh={flashRow === record.id} />;
  }

  return <div className="data-grid-frame">
    <div className="data-grid" ref={scroller} role="grid" aria-rowcount={order.length + 1} aria-colcount={columns.length}
      data-height={view.rowHeight ?? 'medium'} onScroll={measure}
      onPointerUp={() => { selecting.current = false; if (fill !== null) finishFill(); }}
      onPointerLeave={() => { selecting.current = false; }}>
      <div className="grid-inner" style={{ width: gridWidth }}>
        <div className="grid-row grid-header" role="row">
          <div className="grid-index sticky" />
          {columns.map((field, index) => {
            const sort = view.sorts.find(rule => rule.field === field.id);
            return <GridHeader key={field.id} api={api} field={field} fields={block.fields} index={index} width={widths[index]}
              left={index < frozen ? lefts[index] : undefined} edge={index === frozen - 1}
              sorted={sort ? sort.descending ? 'desc' : 'asc' : undefined} filtered={view.filters.some(rule => rule.field === field.id)}
              grouped={view.group === field.id} pinnedHere={index + 1 === frozen} anyPinned={frozen > 1}
              dragging={dragField === field.id} drop={dragOverField?.id === field.id ? dragOverField.side : undefined}
              editing={fieldPanel?.field === field.id} />;
          })}
          <Popover.Root open={!!fieldPanel && !fieldPanel.field} onOpenChange={open => { if (!open) setFieldPanel(null); }}>
            <Popover.Trigger asChild>
              <button type="button" className="grid-add-field" aria-label={t('data.addField')} onClick={() => newFieldPanel(block.fields.length)}><Plus size={16} /></button>
            </Popover.Trigger>
            <Popover.Portal><Popover.Content className="popover field-popover" align="end" sideOffset={6} collisionPadding={12}
              onFocusOutside={event => event.preventDefault()}>
              {newField && <FieldEditor key={newField.id} field={newField} fields={block.fields} onSave={field => saveField(field, fieldPanel!.at)} onCancel={() => setFieldPanel(null)} />}
            </Popover.Content></Popover.Portal>
          </Popover.Root>
        </div>
        <ContextMenu.Root onOpenChange={open => { if (!open) setMenuRow(null); }}>
          <ContextMenu.Trigger asChild>
            <div className="grid-body" style={{ height: total }} onContextMenu={event => {
              const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
              if (!row) { event.preventDefault(); return; }
              setMenuRow(row.dataset.row!);
            }}>
              {visible.map(renderItem)}
            </div>
          </ContextMenu.Trigger>
          <ContextMenuContent label={t('data.recordMenu')}>
            {menuRow && <>
              <MenuItem context icon={<Maximize2 size={15} />} onSelect={() => onExpand(menuRow)}>{t('data.openRecord')}</MenuItem>
              <MenuItem context icon={<ArrowUpNarrowWide size={15} />} onSelect={() => insertNear(menuRow, false)}>{t('data.insertRecordAbove')}</MenuItem>
              <MenuItem context icon={<ArrowDownNarrowWide size={15} />} onSelect={() => insertNear(menuRow, true)}>{t('data.insertRecordBelow')}</MenuItem>
              <MenuItem context icon={<Copy size={15} />} onSelect={() => insertNear(menuRow, true, true)}>{t('data.duplicateRecord')}</MenuItem>
              <ContextMenu.Separator className="menu-separator" />
              <MenuItem context danger icon={<Trash2 size={15} />} onSelect={() => {
                const selected = range && rowIndex(menuRow) >= range.r1 && rowIndex(menuRow) <= range.r2
                  ? order.slice(range.r1, range.r2 + 1).map(record => record.id) : [menuRow];
                deleteRows(selected);
              }}>{range && range.r2 > range.r1 && rowIndex(menuRow) >= range.r1 && rowIndex(menuRow) <= range.r2 ? t('data.deleteRecords', { value: (range.r2 - range.r1 + 1) }) : t('data.deleteRecord')}</MenuItem>
            </>}
          </ContextMenuContent>
        </ContextMenu.Root>
        <div className="grid-row grid-foot">
          <div className="grid-index sticky" />
          {columns.map((field, index) => <SummaryCell key={field.id} api={api} field={field} width={widths[index]}
            left={index < frozen ? lefts[index] : undefined} edge={index === frozen - 1}
            kind={view.summary[field.id] ?? (index === 0 ? 'count' : 'none')} total={totals.get(field.id) ?? ''} />)}
        </div>
        <div ref={guide} className="grid-resize-guide" hidden aria-hidden="true" />
      </div>
    </div>
  </div>;
}

/** `value` is the text in the cell editor. The picker writes into it, so a date typed part by part is not committed half-way. */
function DateShortcuts({ value, onType, onPick }: { value: string; onType(text: string): void; onPick(date: string): void }) {
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  };
  return <div className="date-shortcuts">
    <input type="date" aria-label={t('data.chooseDate')} value={validDate(value) ? value : ''} onChange={event => onType(event.target.value)}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        // An unfinished date reads as empty; Enter on it must not clear the cell.
        if (event.currentTarget.value) onPick(event.currentTarget.value);
      }} />
    <div>
      <button type="button" onClick={() => onPick(day(0))}>{t('data.today')}</button>
      <button type="button" onClick={() => onPick(day(1))}>{t('data.tomorrow')}</button>
      <button type="button" onClick={() => onPick(day(7))}>{t('data.inOneWeek')}</button>
      <button type="button" onClick={() => onPick('')}>{t('data.clear')}</button>
    </div>
    <p>{t('data.youCanAlsoTypeDateSuchAs')}</p>
  </div>;
}

/** Add and remove are reported one image at a time: the caller applies them to the cell as it is then, not as it was drawn. */
export function ImageList({ paths, images, onAdd, onRemove }: {
  paths: string[]; images: BlockImages; onAdd(path: string): void; onRemove(index: number): void;
}) {
  return <div className="image-list">
    {paths.map((path, index) => <figure key={index + ':' + path}>
      <BlockImage target={path} alt="" load={images.loadImage} />
      <button type="button" aria-label={t('data.removeImage')} onClick={() => onRemove(index)}><X size={12} /></button>
    </figure>)}
    <button type="button" className="image-list-add" onClick={() => void images.pickImage().then(path => { if (path) onAdd(path); }, () => {})}>
      <ImagePlus size={18} /><span>{t('data.addImage')}</span>
    </button>
  </div>;
}
