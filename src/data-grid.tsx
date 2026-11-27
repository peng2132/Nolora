import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent,
} from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowDownNarrowWide, ArrowLeftToLine, ArrowRightToLine, ArrowUpNarrowWide, ChevronDown, ChevronRight, Copy, EyeOff, Filter,
  ImagePlus, ListTree, Maximize2, Pencil, Pin, PinOff, Plus, Trash2, X,
} from 'lucide-react';
import { BlockImage } from './block-image';
import type { BlockImages } from './block-workspace';
import { CellView, FieldIcon } from './data-cells';
import { FieldEditor, OptionPicker, optionCount, pickAt } from './data-editors';
import {
  cellText, convertField, fromTSV, groupRecords, hasOptions, manyOptions, operatorsFor, option, optionsOf, parseCell, removeField,
  summaries, summariesFor, summarize, toTSV, uid,
  type CellValue, type DataBlock, type DataField, type DataRecord, type DataViewConfig, type RecordGroup, type SelectOption,
} from './data-model';
import { ContextMenu, ContextMenuContent, Menu, MenuContent, MenuItem } from './ui';

type Cell = { row: string; col: string };
type Editing = { cell: Cell; text: string; active: number };
export type Update = (change: (block: DataBlock) => DataBlock) => void;
export type ViewUpdate = (change: (view: DataViewConfig) => DataViewConfig) => void;
type Item =
  | { kind: 'group'; group: RecordGroup; top: number; height: number }
  | { kind: 'row'; record: DataRecord; index: number; number: number; top: number; height: number }
  | { kind: 'add'; group?: RecordGroup; top: number; height: number };

const defaultWidth: Record<DataField['type'], number> = {
  text: 180, number: 120, select: 150, multi: 200, date: 130, checkbox: 108, url: 200, rating: 130, progress: 150, image: 160,
  person: 160, formula: 160,
};
export const rowPixels = { short: 32, medium: 36, tall: 60, extra: 96 } as const;
const indexWidth = 56, headHeight = 37, groupHeight = 41, addHeight = 37, overscan = 360;
const directEdit = new Set(['text', 'number', 'url', 'date', 'select', 'multi', 'person']);
const choosingType = (field?: DataField) => !!field && hasOptions(field.type);

export function setValues(block: DataBlock, changes: { row: string; field: string; value: CellValue }[], options?: Map<string, SelectOption[]>): DataBlock {
  const writable = new Set(block.fields.filter(field => field.type !== 'formula').map(field => field.id));
  const byRow = new Map<string, Record<string, CellValue>>();
  for (const change of changes) if (writable.has(change.field)) byRow.set(change.row, { ...byRow.get(change.row), [change.field]: change.value });
  if (!byRow.size && !options?.size) return block;
  return {
    ...block,
    fields: options?.size ? block.fields.map(field => options.has(field.id) ? { ...field, options: options.get(field.id) } : field) : block.fields,
    records: block.records.map(record => byRow.has(record.id) ? { ...record, values: { ...record.values, ...byRow.get(record.id) } } : record),
  };
}

/** Values for dragging the fill handle: continue a numeric series when the source is one, otherwise repeat it. */
function fillValues(field: DataField, source: (CellValue | undefined)[], count: number): CellValue[] {
  const numbers = source.every(value => typeof value === 'number') && source.length >= 2 ? source as number[] : null;
  const step = numbers ? numbers[1] - numbers[0] : 0;
  const series = numbers && numbers.every((value, i) => i === 0 || Math.abs(value - numbers[i - 1] - step) < 1e-9)
    && (field.type === 'number' || field.type === 'rating');
  return Array.from({ length: count }, (_, i) => series
    ? numbers!.at(-1)! + step * (i + 1)
    : source[i % source.length] ?? null);
}

export function DataGrid({ block, view, rows, update, updateView, images, onExpand, focusRow, onFocused }: {
  block: DataBlock; view: DataViewConfig; rows: DataRecord[];
  update: Update; updateView: ViewUpdate; images: BlockImages; onExpand(id: string): void;
  /** A row added from the toolbar: select its first cell so typing fills it in. */
  focusRow?: string | null; onFocused?: () => void;
}) {
  const columns = useMemo(() => block.fields.filter((field, i) => i === 0 || !view.hidden.includes(field.id)), [block.fields, view.hidden]);
  const groupField = block.fields.find(field => field.id === view.group);
  const groups: RecordGroup[] = useMemo(() => groupField ? groupRecords(groupField, rows) : [{ key: '', label: '', records: rows }],
    [groupField, rows]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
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
  const [fieldPanel, setFieldPanel] = useState<{ field: string | null; at: number } | null>(null);
  const [widths, setWidths] = useState<Record<string, number> | null>(null);
  const [dragField, setDragField] = useState<string | null>(null);
  const [dragOverField, setDragOverField] = useState<{ id: string; side: 'left' | 'right' } | null>(null);
  const [flashRow, setFlashRow] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const [fill, setFill] = useState<number | null>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 900 });
  const keys = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const selecting = useRef(false);
  const frame = useRef(0);
  const width = useCallback((field: DataField, index: number) =>
    widths?.[field.id] ?? view.widths[field.id] ?? (index === 0 ? 240 : defaultWidth[field.type]), [widths, view.widths]);
  const frozen = Math.max(1, Math.min(columns.length, view.frozen ?? 1));
  const lefts = useMemo(() => {
    const result: number[] = [];
    let left = indexWidth;
    columns.forEach((field, i) => { result.push(left); left += width(field, i); });
    return result;
  }, [columns, width]);

  const rowIndex = (id: string) => positions.get(id) ?? -1;
  const colIndex = (id: string) => columns.findIndex(field => field.id === id);
  const active = focus && rowIndex(focus.row) >= 0 && colIndex(focus.col) >= 0 ? focus : null;
  const range = useMemo(() => {
    if (!active || !anchor || rowIndex(anchor.row) < 0 || colIndex(anchor.col) < 0) return null;
    const [r1, r2] = [rowIndex(anchor.row), rowIndex(active.row)].sort((a, b) => a - b);
    const [c1, c2] = [colIndex(anchor.col), colIndex(active.col)].sort((a, b) => a - b);
    return { r1, r2, c1, c2 };
  }, [anchor, active, positions, columns]); // eslint-disable-line react-hooks/exhaustive-deps
  const inRange = (r: number, c: number) => !!range && r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
  const inFill = (r: number, c: number) => fill !== null && !!range && r > range.r2 && r <= fill && c >= range.c1 && c <= range.c2;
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
        const pinned = lefts[frozen - 1] + width(columns[frozen - 1], frozen - 1);
        const left = lefts[c], right = left + width(columns[c], c);
        if (left - pinned < area.scrollLeft) area.scrollLeft = left - pinned;
        else if (right > area.scrollLeft + area.clientWidth) area.scrollLeft = right - area.clientWidth + 2;
      }
    }
    requestAnimationFrame(() => keys.current?.focus({ preventScroll: true }));
  }, [active?.row, active?.col, fieldPanel]); // eslint-disable-line react-hooks/exhaustive-deps

  function flash(id: string) {
    window.clearTimeout(flashTimer.current);
    setFlashRow(id);
    flashTimer.current = window.setTimeout(() => setFlashRow(current => (current === id ? null : current)), 520);
  }
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);

  useEffect(() => {
    if (!focusRow || !positions.has(focusRow)) return;
    const cell = { row: focusRow, col: columns[0].id };
    setAnchor(cell);
    setFocus(cell);
    flash(focusRow);
    onFocused?.();
  }, [focusRow, positions]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const area = keys.current;
    if (!area || !editing) return;
    area.style.height = '';
    area.style.height = Math.max(area.scrollHeight, (area.parentElement?.clientHeight ?? 0)) + 'px';
  }, [editing?.text]); // eslint-disable-line react-hooks/exhaustive-deps

  function select(cell: Cell, extend = false) {
    if (editing) commit();
    setFocus(cell);
    if (!extend) setAnchor(cell);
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

  function commitValue(cell: Cell, text: string) {
    const field = block.fields.find(item => item.id === cell.col);
    if (!field) return;
    const parsed = parseCell(field, text);
    update(current => setValues(current, [{ row: cell.row, field: field.id, value: parsed.value }],
      parsed.options ? new Map([[field.id, parsed.options]]) : undefined));
  }

  function commit() {
    if (!editing) return;
    const field = block.fields.find(item => item.id === editing.cell.col);
    if (field && !hasOptions(field.type) && field.type !== 'image') commitValue(editing.cell, editing.text);
    setEditing(null);
  }

  function startEdit(text?: string) {
    if (!active) return;
    const field = columns[colIndex(active.col)];
    const record = order[rowIndex(active.row)];
    if (field.type === 'formula') return;
    if (field.type === 'checkbox') return toggle(record, field);
    const current = record.values[field.id];
    const initial = text ?? (hasOptions(field.type) ? ''
      : field.type === 'number' && typeof current === 'number' ? String(current) : field.type === 'progress' && typeof current === 'number'
        ? String(Math.round(current * 100)) : cellText(field, current));
    setAnchor(active);
    setEditing({ cell: active, text: initial, active: 0 });
  }

  function toggle(record: DataRecord, field: DataField) {
    update(current => setValues(current, [{ row: record.id, field: field.id, value: record.values[field.id] !== true }]));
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
    event.clipboardData.setData('text/plain', toTSV(rangeCells().map(row => row.map(({ record, field }) => cellText(field, record.values[field.id])))));
    if (cut) clearRange();
  }

  function paste(event: ClipboardEvent) {
    if (editing || !range) return;
    event.preventDefault();
    const grid = fromTSV(event.clipboardData.getData('text/plain'));
    if (!grid.length) return;
    const single = grid.length === 1 && grid[0].length === 1;
    const height = single ? range.r2 - range.r1 + 1 : grid.length;
    const widthCount = single ? range.c2 - range.c1 + 1 : grid[0].length;
    update(current => {
      let next = current;
      const extra: DataRecord[] = [];
      while (range.r1 + height > order.length + extra.length) extra.push({ id: uid(), values: {} });
      if (extra.length) next = { ...next, records: [...next.records, ...extra] };
      const all = [...order, ...extra];
      const options = new Map<string, SelectOption[]>();
      const changes: { row: string; field: string; value: CellValue }[] = [];
      for (let r = 0; r < height; r++) for (let c = 0; c < widthCount; c++) {
        const field = columns[range.c1 + c];
        const record = all[range.r1 + r];
        if (!field || !record || field.type === 'formula') continue;
        const text = single ? grid[0][0] : grid[r]?.[c] ?? '';
        const parsed = parseCell({ ...field, options: options.get(field.id) ?? field.options }, text);
        if (parsed.options) options.set(field.id, parsed.options);
        changes.push({ row: record.id, field: field.id, value: parsed.value });
      }
      return setValues(next, changes, options);
    });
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
    } else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      if (event.shiftKey) onExpand(active.row);
      else startEdit();
    } else if (event.key === ' ' && !mod) {
      const field = columns[colIndex(active.col)];
      event.preventDefault();
      if (field.type === 'checkbox') toggle(order[rowIndex(active.row)], field);
      else onExpand(active.row);
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      clearRange();
    } else if (event.key === 'Escape') {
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
        update(current => setValues(current, [{ row: active.row, field: field.id, value: Math.min(field.max ?? 5, Number(event.key)) }]));
      }
    }
  }

  function addRecord(group?: RecordGroup, at?: { index: number }, values: Record<string, CellValue> = {}) {
    values = { ...values };
    if (group && groupField && group.key && groupField.type !== 'formula') {
      values[groupField.id] = manyOptions(groupField.type) ? [group.key] : groupField.type === 'select' ? group.key : parseCell(groupField, group.label).value;
    }
    for (const rule of view.filters) {
      if (rule.operator === 'is' && rule.value && !(rule.field in values)) {
        const field = block.fields.find(item => item.id === rule.field);
        if (field && field.type !== 'formula') values[rule.field] = manyOptions(field.type) ? [rule.value] : field.type === 'select' ? rule.value : parseCell(field, rule.value).value;
      }
    }
    const record: DataRecord = { id: uid(), values };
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
    addRecord(undefined, { index: index + (after ? 1 : 0) }, copyValues && source ? structuredClone(source.values) : {});
  }

  function deleteRows(ids: string[]) {
    update(current => ({ ...current, records: current.records.filter(record => !ids.includes(record.id)) }));
    setFocus(null);
    setAnchor(null);
  }

  function resize(event: PointerEvent, field: DataField, index: number) {
    event.preventDefault();
    event.stopPropagation();
    const start = event.clientX, base = width(field, index);
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    let latest = base;
    const moveTo = (next: globalThis.PointerEvent) => {
      latest = Math.max(72, Math.min(640, base + next.clientX - start));
      setWidths(current => ({ ...current, [field.id]: latest }));
    };
    const done = () => {
      target.removeEventListener('pointermove', moveTo);
      updateView(current => ({ ...current, widths: { ...current.widths, [field.id]: Math.round(latest) } }));
      setWidths(null);
    };
    target.addEventListener('pointermove', moveTo);
    target.addEventListener('pointerup', done, { once: true });
    target.addEventListener('pointercancel', done, { once: true });
  }

  function saveField(field: DataField, at: number) {
    update(current => {
      const exists = current.fields.some(item => item.id === field.id);
      if (!exists) {
        const fields = [...current.fields];
        fields.splice(Math.max(1, at), 0, field);
        return { ...current, fields };
      }
      const previous = current.fields.find(item => item.id === field.id)!;
      let next = previous.type !== field.type ? convertField(current, field.id, field.type) : current;
      next = { ...next, fields: next.fields.map(item => item.id === field.id ? { ...item, ...field, type: field.type } : item) };
      return next;
    });
    setFieldPanel(null);
  }

  function duplicateField(field: DataField) {
    const copy: DataField = { ...structuredClone(field), id: uid(), name: field.name + ' 副本' };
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

  const gridWidth = indexWidth + columns.reduce((sum, field, i) => sum + width(field, i), 0) + 44;
  const panelField = fieldPanel?.field ? block.fields.find(item => item.id === fieldPanel.field) : undefined;
  const newField: DataField | undefined = fieldPanel && !fieldPanel.field ? { id: uid(), name: '字段 ' + (block.fields.length + 1), type: 'text' } : undefined;
  const pin = (c: number) => c < frozen ? { left: lefts[c] } : undefined;
  const pinClass = (c: number) => c < frozen ? ' sticky' + (c === frozen - 1 ? ' frozen-edge' : '') : '';

  function header(field: DataField, index: number) {
    const sorted = view.sorts.find(rule => rule.field === field.id);
    const filtered = view.filters.some(rule => rule.field === field.id);
    const dragIdx = dragField ? columns.findIndex(col => col.id === dragField) : -1;
    const dropClass = dragOverField?.id === field.id ? ' drop-' + dragOverField.side : '';
    return <div key={field.id} role="columnheader" className={'grid-head' + pinClass(index) + (index === 0 ? ' primary' : '') + (dragField === field.id ? ' dragging' : '') + dropClass}
      style={{ width: width(field, index), ...pin(index) }}
      draggable={index > 0} onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-nolora-field', field.id); setDragField(field.id); }}
      onDragEnd={() => { setDragField(null); setDragOverField(null); }}
      onDragOver={event => {
        if (!dragField || dragField === field.id || index <= 0) return;
        event.preventDefault();
        const side = dragIdx >= 0 && dragIdx < index ? 'right' : 'left';
        setDragOverField(prev => prev?.id === field.id && prev.side === side ? prev : { id: field.id, side });
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) {
          setDragOverField(prev => prev?.id === field.id ? null : prev);
        }
      }}
      onDrop={event => { event.preventDefault(); if (dragField) reorder(dragField, field.id); setDragField(null); setDragOverField(null); }}>
      <Popover.Root open={fieldPanel?.field === field.id} onOpenChange={open => { if (!open) setFieldPanel(null); }}>
        <Menu.Root>
          <Popover.Anchor asChild>
            <Menu.Trigger asChild>
              <button type="button" className="grid-head-button" onDoubleClick={() => setFieldPanel({ field: field.id, at: index })}
                title={field.type === 'formula' ? '公式：' + (field.formula || '未设置') : undefined}>
                <FieldIcon type={field.type} /><span>{field.name}</span>
                {sorted && (sorted.descending ? <ArrowDownNarrowWide size={13} className="grid-head-mark" /> : <ArrowUpNarrowWide size={13} className="grid-head-mark" />)}
                {filtered && <Filter size={12} className="grid-head-mark" />}
                <ChevronDown size={13} className="grid-head-chevron" />
              </button>
            </Menu.Trigger>
          </Popover.Anchor>
          <MenuContent align="start" className="grid-field-menu">
            <MenuItem icon={<Pencil size={15} />} onSelect={() => setFieldPanel({ field: field.id, at: index })}>{field.type === 'formula' ? '编辑公式' : '编辑字段'}</MenuItem>
            <MenuItem icon={<Copy size={15} />} onSelect={() => duplicateField(field)}>复制字段</MenuItem>
            <Menu.Separator className="menu-separator" />
            <MenuItem icon={<ArrowUpNarrowWide size={15} />} onSelect={() => updateView(v => ({ ...v, sorts: [{ field: field.id }, ...v.sorts.filter(rule => rule.field !== field.id)] }))}>升序排列</MenuItem>
            <MenuItem icon={<ArrowDownNarrowWide size={15} />} onSelect={() => updateView(v => ({ ...v, sorts: [{ field: field.id, descending: true }, ...v.sorts.filter(rule => rule.field !== field.id)] }))}>降序排列</MenuItem>
            <MenuItem icon={<Filter size={15} />} onSelect={() => updateView(v => ({ ...v, filters: [...v.filters, { field: field.id, operator: operatorsFor(field.type)[0] }] }))}>按此字段筛选</MenuItem>
            <MenuItem icon={<ListTree size={15} />} selected={view.group === field.id} onSelect={() => updateView(v => ({ ...v, group: v.group === field.id ? undefined : field.id }))}>按此字段分组</MenuItem>
            {index + 1 !== frozen
              ? <MenuItem icon={<Pin size={15} />} onSelect={() => updateView(v => ({ ...v, frozen: index + 1 }))}>冻结至此字段</MenuItem>
              : frozen > 1 && <MenuItem icon={<PinOff size={15} />} onSelect={() => updateView(v => ({ ...v, frozen: 1 }))}>取消冻结</MenuItem>}
            <Menu.Separator className="menu-separator" />
            <MenuItem icon={<ArrowLeftToLine size={15} />} onSelect={() => setFieldPanel({ field: null, at: Math.max(1, index) })}>向左插入字段</MenuItem>
            <MenuItem icon={<ArrowRightToLine size={15} />} onSelect={() => setFieldPanel({ field: null, at: index + 1 })}>向右插入字段</MenuItem>
            {index > 0 && <MenuItem icon={<EyeOff size={15} />} onSelect={() => updateView(v => ({ ...v, hidden: [...v.hidden, field.id] }))}>隐藏字段</MenuItem>}
            {index > 0 && <MenuItem danger icon={<Trash2 size={15} />} onSelect={() => update(current => removeField(current, field.id))}>删除字段</MenuItem>}
          </MenuContent>
        </Menu.Root>
        <Popover.Portal><Popover.Content className="popover field-popover" align="start" sideOffset={6} collisionPadding={12}
          onFocusOutside={event => event.preventDefault()}>
          {panelField && <FieldEditor field={panelField} fields={block.fields} primary={index === 0} onSave={next => saveField(next, index)} onCancel={() => setFieldPanel(null)}
            onDelete={() => { update(current => removeField(current, field.id)); setFieldPanel(null); }} />}
        </Popover.Content></Popover.Portal>
      </Popover.Root>
      <span className="grid-resize" onPointerDown={event => resize(event, field, index)} aria-hidden="true" />
    </div>;
  }

  function cell(record: DataRecord, field: DataField, r: number, c: number) {
    const value = record.values[field.id];
    const isActive = active?.row === record.id && active.col === field.id;
    const isEditing = isActive && editing?.cell.row === record.id && editing.cell.col === field.id;
    const choosing = isEditing && choosingType(field);
    const corner = !!range && !editing && r === range.r2 && c === range.c2;
    return <div key={field.id} role="gridcell" aria-selected={inRange(r, c)} aria-readonly={field.type === 'formula' || undefined} data-active={isActive || undefined}
      className={'grid-cell type-' + field.type + pinClass(c) + (c === 0 ? ' primary' : '') + (inRange(r, c) && !isActive ? ' in-range' : '')
        + (inFill(r, c) ? ' in-fill' : '')}
      style={{ width: width(field, c), ...pin(c) }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest('textarea,.cell-popover,.grid-fill')) return;
        event.preventDefault();
        select({ row: record.id, col: field.id }, event.shiftKey);
        selecting.current = true;
      }}
      onPointerEnter={() => {
        if (fill !== null && range) setFill(Math.max(range.r2, r));
        else if (selecting.current) setFocus({ row: record.id, col: field.id });
      }}
      onDoubleClick={() => { if (!isEditing) startEdit(); }}>
      {!isEditing || choosing || field.type === 'image'
        ? <CellView field={field} value={value} images={images.loadImage}
          onToggle={field.type === 'checkbox' ? () => toggle(record, field) : undefined}
          onRate={field.type === 'rating' ? rating => update(current => setValues(current, [{ row: record.id, field: field.id, value: rating }])) : undefined} />
        : null}
      {corner && <span className="grid-fill" role="presentation" title="向下拖动以填充" onPointerDown={startFill} />}
      {isActive && <Popover.Root open={!!isEditing && (choosing || field.type === 'image' || field.type === 'date')}>
        <Popover.Anchor asChild>
          <textarea ref={keys} className={'grid-keys' + (isEditing && !choosing && field.type !== 'image' ? ' editing' : '') + (choosing && editing!.text ? ' choosing' : '')}
            aria-label={field.name} value={isEditing ? editing!.text : ''} spellCheck={false} readOnly={field.type === 'formula'}
            onChange={event => {
              const text = event.target.value;
              if (isEditing) setEditing({ ...editing!, text, active: 0 });
              else if (directEdit.has(field.type) || field.type === 'progress' || field.type === 'rating') {
                setAnchor(active);
                setEditing({ cell: active!, text, active: 0 });
              }
            }}
            onCompositionStart={() => { if (!isEditing && directEdit.has(field.type)) { setAnchor(active); setEditing({ cell: active!, text: '', active: 0 }); } }}
            onKeyDown={onKey} onCopy={event => copy(event, false)} onCut={event => copy(event, true)} onPaste={paste}
            onBlur={event => {
              if (event.relatedTarget && (event.relatedTarget as HTMLElement).closest('.cell-popover')) return;
              if (isEditing && !choosing && field.type !== 'image') commit();
            }} />
        </Popover.Anchor>
        <Popover.Portal><Popover.Content className="popover cell-popover" align="start" sideOffset={4} collisionPadding={12}
          onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
          onInteractOutside={() => setEditing(null)} onEscapeKeyDown={() => { setEditing(null); keys.current?.focus(); }}>
          {choosing && <OptionPicker field={field} query={editing!.text} active={editing!.active}
            setActive={index => setEditing(current => current && { ...current, active: index })}
            selected={optionsOf(field, value).map(item => item.id)} onPick={pickOption} onCreate={pickOption} />}
          {isEditing && field.type === 'date' && <DateShortcuts onPick={date => { commitValue(active!, date); setEditing(null); keys.current?.focus(); }} />}
          {isEditing && field.type === 'image' && <ImageList paths={Array.isArray(value) ? value : []} images={images}
            onChange={paths => update(current => setValues(current, [{ row: record.id, field: field.id, value: paths }]))} />}
        </Popover.Content></Popover.Portal>
      </Popover.Root>}
    </div>;
  }

  function summaryCell(field: DataField, index: number) {
    const kind = view.summary[field.id] ?? (index === 0 ? 'count' : 'none');
    return <div key={field.id} className={'grid-foot-cell' + pinClass(index)} style={{ width: width(field, index), ...pin(index) }}>
      <Menu.Root>
        <Menu.Trigger asChild>
          <button type="button" className={kind === 'none' ? 'empty' : ''}>
            {kind === 'none' ? '统计' : <><span>{summaries[kind]}</span><strong>{summarize(field, kind, rows)}</strong></>}
          </button>
        </Menu.Trigger>
        <MenuContent align="start" side="top">
          {summariesFor(field.type).map(entry => <MenuItem key={entry} selected={entry === kind}
            onSelect={() => updateView(v => ({ ...v, summary: { ...v.summary, [field.id]: entry } }))}>{summaries[entry]}</MenuItem>)}
        </MenuContent>
      </Menu.Root>
    </div>;
  }

  // Only rows near the viewport are rendered, plus the active row so keyboard focus survives scrolling.
  const visible = useMemo(() => {
    const from = viewport.top - headHeight - overscan, to = viewport.top + viewport.height + overscan;
    let low = 0, high = items.length;
    while (low < high) { const mid = (low + high) >> 1; if (items[mid].top + items[mid].height < from) low = mid + 1; else high = mid; }
    const shown: Item[] = [];
    for (let i = low; i < items.length && items[i].top <= to; i++) shown.push(items[i]);
    const keep = active && items.find(item => item.kind === 'row' && item.record.id === active.row);
    if (keep && !shown.includes(keep)) shown.push(keep);
    return shown;
  }, [items, viewport, active?.row]); // eslint-disable-line react-hooks/exhaustive-deps

  function renderItem(item: Item) {
    const position = { top: item.top, height: item.height, width: gridWidth };
    if (item.kind === 'group') {
      const { group } = item;
      return <div key={'g:' + group.key} className="grid-group-head" role="row" style={position}>
        <button type="button" className="grid-group-toggle" aria-expanded={!collapsed.has(group.key)}
          onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next; })}>
          <ChevronRight size={15} className="chevron-indicator" />
          <span className="grid-group-name">{groupField!.name}</span>
          {group.option ? <span className="data-tag" data-color={group.option.color}>{group.label}</span> : <span className="grid-group-label">{group.label}</span>}
          <span className="grid-group-count">{group.records.length}</span>
        </button>
      </div>;
    }
    if (item.kind === 'add') {
      return <div key={'a:' + (item.group?.key ?? '')} className="grid-add-line" style={position}>
        <button type="button" className="grid-add-row" onClick={() => addRecord(item.group)}><Plus size={15} />添加记录</button>
      </div>;
    }
    const { record, index: r } = item;
    const rowSelected = !!range && r >= range.r1 && r <= range.r2;
    return <div key={record.id} className={'grid-row' + (rowSelected ? ' row-selected' : '') + (menuRow === record.id ? ' row-menu' : '') + (flashRow === record.id ? ' row-fresh' : '')}
      role="row" aria-rowindex={r + 2} data-row={record.id} style={position}>
      <div className="grid-index sticky" role="rowheader" onPointerDown={event => {
        if ((event.target as HTMLElement).closest('button')) return;
        event.preventDefault();
        if (editing) commit();
        setAnchor({ row: record.id, col: columns[0].id });
        setFocus({ row: record.id, col: columns.at(-1)!.id });
      }}>
        <span>{item.number}</span>
        <button type="button" aria-label="展开记录" onClick={() => onExpand(record.id)}><Maximize2 size={13} /></button>
      </div>
      {columns.map((field, c) => cell(record, field, r, c))}
    </div>;
  }

  return <div className="data-grid-frame">
    <div className="data-grid" ref={scroller} role="grid" aria-rowcount={order.length + 1} aria-colcount={columns.length}
      data-height={view.rowHeight ?? 'medium'} onScroll={measure}
      onPointerUp={() => { selecting.current = false; if (fill !== null) finishFill(); }}
      onPointerLeave={() => { selecting.current = false; }}>
      <div className="grid-inner" style={{ width: gridWidth }}>
        <div className="grid-row grid-header" role="row">
          <div className="grid-index sticky" />
          {columns.map(header)}
          <Popover.Root open={!!fieldPanel && !fieldPanel.field} onOpenChange={open => { if (!open) setFieldPanel(null); }}>
            <Popover.Trigger asChild>
              <button type="button" className="grid-add-field" aria-label="添加字段" onClick={() => setFieldPanel({ field: null, at: block.fields.length })}><Plus size={16} /></button>
            </Popover.Trigger>
            <Popover.Portal><Popover.Content className="popover field-popover" align="end" sideOffset={6} collisionPadding={12}
              onFocusOutside={event => event.preventDefault()}>
              {newField && <FieldEditor field={newField} fields={block.fields} onSave={field => saveField(field, fieldPanel!.at)} onCancel={() => setFieldPanel(null)} />}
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
          <ContextMenuContent label="记录菜单">
            {menuRow && <>
              <MenuItem context icon={<Maximize2 size={15} />} onSelect={() => onExpand(menuRow)}>展开记录</MenuItem>
              <MenuItem context icon={<ArrowUpNarrowWide size={15} />} onSelect={() => insertNear(menuRow, false)}>在上方插入记录</MenuItem>
              <MenuItem context icon={<ArrowDownNarrowWide size={15} />} onSelect={() => insertNear(menuRow, true)}>在下方插入记录</MenuItem>
              <MenuItem context icon={<Copy size={15} />} onSelect={() => insertNear(menuRow, true, true)}>复制记录</MenuItem>
              <ContextMenu.Separator className="menu-separator" />
              <MenuItem context danger icon={<Trash2 size={15} />} onSelect={() => {
                const selected = range && rowIndex(menuRow) >= range.r1 && rowIndex(menuRow) <= range.r2
                  ? order.slice(range.r1, range.r2 + 1).map(record => record.id) : [menuRow];
                deleteRows(selected);
              }}>{range && range.r2 > range.r1 && rowIndex(menuRow) >= range.r1 && rowIndex(menuRow) <= range.r2 ? '删除 ' + (range.r2 - range.r1 + 1) + ' 条记录' : '删除记录'}</MenuItem>
            </>}
          </ContextMenuContent>
        </ContextMenu.Root>
        <div className="grid-row grid-foot">
          <div className="grid-index sticky" />
          {columns.map(summaryCell)}
        </div>
      </div>
    </div>
  </div>;
}

function DateShortcuts({ onPick }: { onPick(date: string): void }) {
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  };
  return <div className="date-shortcuts">
    <input type="date" aria-label="选择日期" onChange={event => { if (event.target.value) onPick(event.target.value); }} />
    <div>
      <button type="button" onClick={() => onPick(day(0))}>今天</button>
      <button type="button" onClick={() => onPick(day(1))}>明天</button>
      <button type="button" onClick={() => onPick(day(7))}>一周后</button>
      <button type="button" onClick={() => onPick('')}>清除</button>
    </div>
    <p>也可以直接输入，如 2026-12-01</p>
  </div>;
}

export function ImageList({ paths, images, onChange }: { paths: string[]; images: BlockImages; onChange(paths: string[]): void }) {
  return <div className="image-list">
    {paths.map(path => <figure key={path}>
      <BlockImage target={path} alt="" load={images.loadImage} />
      <button type="button" aria-label="移除图片" onClick={() => onChange(paths.filter(entry => entry !== path))}><X size={12} /></button>
    </figure>)}
    <button type="button" className="image-list-add" onClick={() => void images.pickImage().then(path => { if (path) onChange([...paths, path]); })}>
      <ImagePlus size={18} /><span>添加图片</span>
    </button>
  </div>;
}
