import { evaluate, FormulaError, parseFormula, references, renameReferences, today, validDate, type FormulaValue } from './data-formula';
import { formatNumber as displayNumber, getLocale, t, type Locale } from './i18n';

export { validDate };

/**
 * Multi-dimensional table ("多维表格") model: typed fields, records and saved views, stored as JSON inside a note.
 * Version 1 blocks (title + status + cover + free-text columns) are upgraded on read and written back as version 2.
 */

export const fieldTypes = {
  get text() { return t('data.text'); }, get number() { return t('data.number'); }, get select() { return t('data.singleSelect'); }, get multi() { return t('data.multiSelect'); }, get date() { return t('data.date'); }, get checkbox() { return t('data.checkbox'); },
  get url() { return t('common.link'); }, get rating() { return t('data.ratingLabel'); }, get progress() { return t('data.progress'); }, get image() { return t('common.image'); }, get person() { return t('data.people'); }, get formula() { return t('data.formula'); },
} as const;
export const viewTypes = { grid: '表格', kanban: '看板', gallery: '画册', calendar: '日历' } as const;
export const rowHeights = { get short() { return t('data.low'); }, get medium() { return t('data.medium'); }, get tall() { return t('data.high'); }, get extra() { return t('data.extraHigh'); } } as const;
export const optionColors = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'teal'] as const;
export const filterOperators = {
  get contains() { return t('data.contains'); }, get missing() { return t('data.doesNotContain'); }, get is() { return t('data.equals'); }, get isNot() { return t('data.doesNotEqual'); }, get empty() { return t('data.empty'); }, get filled() { return t('data.notEmpty'); },
  get gt() { return t('data.greaterThan'); }, get lt() { return t('data.lessThan'); }, get checked() { return t('data.checked'); }, get unchecked() { return t('data.unchecked'); },
} as const;
export const summaries = { get none() { return t('data.none'); }, get count() { return t('data.count'); }, get filled() { return t('data.filled'); }, get empty() { return t('data.emptyLabel'); }, get sum() { return t('data.sum'); }, get average() { return t('data.average'); }, get max() { return t('data.maximum'); }, get min() { return t('data.minimum'); }, get checked() { return t('data.checked'); } } as const;

export type FieldType = keyof typeof fieldTypes;
export type ViewType = keyof typeof viewTypes;
export type OptionColor = typeof optionColors[number];
export type FilterOperator = keyof typeof filterOperators;
export type Summary = keyof typeof summaries;
export type RowHeight = keyof typeof rowHeights;
export type SelectOption = { id: string; name: string; color: OptionColor };
export type DataField = {
  id: string; name: string; type: FieldType;
  options?: SelectOption[];
  /** Number formatting: digits after the decimal point. */
  precision?: number;
  /** Rating: maximum stars. */
  max?: number;
  /** Formula: expression over other fields, e.g. [预算] * 1.1. */
  formula?: string;
};
export type CellValue = string | number | boolean | string[] | null;
export type DataRecord = { id: string; values: Record<string, CellValue> };
export type FilterRule = { field: string; operator: FilterOperator; value?: string };
export type SortRule = { field: string; descending?: boolean };
export type DataViewConfig = {
  id: string; name: string; type: ViewType;
  filters: FilterRule[]; match: 'all' | 'any'; sorts: SortRule[];
  group?: string; hidden: string[]; widths: Record<string, number>; summary: Record<string, Summary>;
  /** Kanban columns, gallery covers and calendar days read from these fields. */
  stack?: string; cover?: string; date?: string;
  rowHeight?: RowHeight;
  /** How many leading columns stay pinned while scrolling sideways (at least the primary field). */
  frozen?: number;
};
export type DataBlock = { version: 2; kind: 'data'; fields: DataField[]; records: DataRecord[]; views: DataViewConfig[]; active: string };

/** 48 random bits: a table with tens of thousands of rows should not meet a duplicate id. */
export const uid = () => crypto.randomUUID().replace(/-/g, '').slice(0, 12);
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const has = <T extends object>(keys: T, value: unknown): value is keyof T => typeof value === 'string' && Object.hasOwn(keys, value);
/** Fields whose cells hold option ids (people are options with an avatar). */
export const hasOptions = (type: FieldType) => type === 'select' || type === 'multi' || type === 'person';
export const manyOptions = (type: FieldType) => type === 'multi' || type === 'person';

export function option(name: string, index: number): SelectOption {
  return { id: uid(), name, color: optionColors[(index + 1) % optionColors.length] };
}

/** The usual task states, coloured the way people read them: grey to do, blue in progress, green done. */
export function statusOptions(): SelectOption[] {
  return [['待处理', 'gray'], ['进行中', 'blue'], ['已完成', 'green']].map(([name, color]) => ({ id: uid(), name, color: color as OptionColor }));
}

export function newView(type: ViewType, fields: DataField[], name: string = viewTypes[type]): DataViewConfig {
  const select = fields.find(field => field.type === 'select');
  const image = fields.find(field => field.type === 'image');
  const day = fields.find(field => field.type === 'date');
  return {
    id: uid(), name, type, filters: [], match: 'all', sorts: [], hidden: [], widths: {}, summary: {},
    ...(type === 'kanban' && select ? { stack: select.id } : {}),
    ...(type === 'gallery' && image ? { cover: image.id } : {}),
    ...(type === 'calendar' && day ? { date: day.id } : {}),
  };
}

/** A fresh table: the same starter fields Feishu gives you, with three empty rows so it reads as a table at once. */
export function createDataBlock(type: ViewType): DataBlock {
  const status: DataField = { id: uid(), name: '状态', type: 'select', options: statusOptions() };
  const fields: DataField[] = [
    { id: uid(), name: '名称', type: 'text' }, status, { id: uid(), name: '日期', type: 'date' },
    ...(type === 'gallery' ? [{ id: uid(), name: '封面', type: 'image' as const }] : []),
  ];
  const records = Array.from({ length: type === 'grid' ? 3 : 0 }, () => ({ id: uid(), values: {} }));
  const view = newView(type, fields);
  return { version: 2, kind: 'data', fields, records, views: [view], active: view.id };
}

function validField(field: unknown): field is DataField {
  if (!object(field) || typeof field.id !== 'string' || !field.id || typeof field.name !== 'string' || !has(fieldTypes, field.type)) return false;
  if (field.options !== undefined && !(Array.isArray(field.options) && field.options.every(item => object(item)
    && typeof item.id === 'string' && typeof item.name === 'string' && optionColors.includes(item.color as OptionColor)))) return false;
  return (field.precision === undefined || Number.isInteger(field.precision)) && (field.max === undefined || Number.isInteger(field.max))
    && (field.formula === undefined || typeof field.formula === 'string');
}

function validCell(value: unknown) {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    || (Array.isArray(value) && value.every(item => typeof item === 'string'));
}

function validView(view: unknown, fields: ReadonlyMap<string, FieldType>): view is DataViewConfig {
  if (!object(view) || typeof view.id !== 'string' || typeof view.name !== 'string' || !has(viewTypes, view.type)) return false;
  const known = (id: unknown) => typeof id === 'string' && fields.has(id);
  return Array.isArray(view.filters) && view.filters.every(rule => object(rule) && known(rule.field) && has(filterOperators, rule.operator)
      && (rule.value === undefined || typeof rule.value === 'string'))
    && (view.match === 'all' || view.match === 'any')
    && Array.isArray(view.sorts) && view.sorts.every(rule => object(rule) && known(rule.field))
    && (view.group === undefined || known(view.group)) && (view.stack === undefined || known(view.stack))
    && (view.cover === undefined || known(view.cover)) && (view.date === undefined || known(view.date))
    && (view.rowHeight === undefined || has(rowHeights, view.rowHeight))
    && (view.frozen === undefined || (Number.isInteger(view.frozen) && (view.frozen as number) >= 1))
    && Array.isArray(view.hidden) && view.hidden.every(id => typeof id === 'string')
    && object(view.widths) && Object.values(view.widths).every(width => typeof width === 'number' && Number.isFinite(width))
    && object(view.summary) && Object.values(view.summary).every(kind => has(summaries, kind));
}

const unique = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;

/** Two rows sharing an id would be edited together; give the later one a derived id instead of refusing the table. */
function distinctRecords(records: DataRecord[]): DataRecord[] {
  const seen = new Set<string>();
  const nextSuffix = new Map<string, number>();
  let repaired = false;
  const result = records.map(record => {
    let id = record.id;
    let suffix = nextSuffix.get(record.id) ?? 2;
    while (seen.has(id)) id = record.id + '-' + suffix++;
    seen.add(id);
    if (id === record.id) return record;
    nextSuffix.set(record.id, suffix);
    repaired = true;
    return { ...record, id };
  });
  return repaired ? result : records;
}

/** Upgrades the first-generation table (fixed title/status/cover plus text columns) without losing any value. */
function upgrade(value: Record<string, unknown>): DataBlock | null {
  const { view, fields, records } = value;
  if (!has(viewTypes, view) || !Array.isArray(fields) || !Array.isArray(records)) return null;
  if (!fields.every(field => object(field) && typeof field.id === 'string' && typeof field.name === 'string')) return null;
  if (!records.every(record => object(record) && typeof record.id === 'string' && typeof record.title === 'string'
    && typeof record.cover === 'string' && typeof record.status === 'string' && object(record.values))) return null;
  const legacyFields = fields as { id: string; name: string }[];
  const legacyRows = records as { id: string; title: string; status: string; cover: string; values: Record<string, unknown> }[];
  const used = new Set(legacyFields.map(field => field.id));
  for (const record of legacyRows) for (const id of Object.keys(record.values)) used.add(id);
  const allocate = () => { let id = uid(); while (used.has(id)) id = uid(); used.add(id); return id; };
  const [todo, doing, done] = statusOptions();
  const statuses = { todo, doing, done };
  const title: DataField = { id: allocate(), name: '名称', type: 'text' };
  const status: DataField = { id: allocate(), name: '状态', type: 'select', options: Object.values(statuses) };
  const covered = view === 'gallery' || records.some(record => record.cover);
  const cover: DataField = { id: allocate(), name: '封面', type: 'image' };
  const seen = new Set<string>();
  const columns = legacyFields.map(field => {
    const id = field.id && !seen.has(field.id) ? field.id : allocate();
    seen.add(id);
    return { id, name: field.name, type: 'text' as const };
  });
  const all = [title, status, ...(covered ? [cover] : []), ...columns];
  const aliases = columns.flatMap((field, i) => field.id === legacyFields[i].id ? [] : [[legacyFields[i].id, field.id]]);
  const rows = distinctRecords(legacyRows.map(record => {
    const values = {
      [title.id]: record.title, [status.id]: has(statuses, record.status) ? statuses[record.status].id : null,
      ...(covered ? { [cover.id]: record.cover ? [record.cover] : [] } : {}),
      ...Object.fromEntries(Object.entries(record.values).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    };
    // A repeated legacy column ID meant both columns read this one value. Give each its own copy.
    for (const [from, to] of aliases) {
      const item = record.values[from];
      if (typeof item === 'string') values[to] = item;
    }
    return { id: record.id, values };
  }));
  const first = newView(view, all);
  const views = view === 'grid' ? [first] : [first, newView('grid', all)];
  return { version: 2, kind: 'data', fields: all, records: rows, views, active: first.id };
}

export function readDataBlock(value: Record<string, unknown>): DataBlock | null {
  if (value.version === 1) return upgrade(value);
  if (value.version !== 2) return null;
  const { fields, records, views, active } = value;
  if (!Array.isArray(fields) || !fields.length || !fields.every(validField) || !unique(fields)) return null;
  const types = new Map(fields.map(field => [field.id, field.type]));
  if (!Array.isArray(records) || !records.every(record => object(record) && typeof record.id === 'string' && object(record.values)
    && Object.values(record.values).every(validCell))) return null;
  if (!Array.isArray(views) || !views.length || !views.every(view => validView(view, types)) || !unique(views)) return null;
  if (typeof active !== 'string' || !views.some(view => view.id === active)) return null;
  const distinct = distinctRecords(records as DataRecord[]);
  const cleanFields = fields.map(field => {
    if (!field.options?.length) return field;
    const used = new Set(field.options.map(item => item.id));
    const seen = new Set<string>();
    const nextSuffix = new Map<string, number>();
    let repaired = false;
    const options = field.options.map(item => {
      if (item.id && !seen.has(item.id)) { seen.add(item.id); return item; }
      // Existing cells keep the first matching option. Later choices retain their names under new IDs.
      const base = item.id || 'option';
      let id = base;
      let suffix = nextSuffix.get(base) ?? 2;
      while (used.has(id)) id = base + '-' + suffix++;
      used.add(id);
      nextSuffix.set(base, suffix);
      repaired = true;
      return { ...item, id };
    });
    return repaired ? { ...field, options } : field;
  });
  const cleanViews = (views as DataViewConfig[]).map(view => {
    const stack = view.stack && types.get(view.stack) === 'select' ? view.stack : undefined;
    const cover = view.cover && types.get(view.cover) === 'image' ? view.cover : undefined;
    const date = view.date && types.get(view.date) === 'date' ? view.date : undefined;
    return stack === view.stack && cover === view.cover && date === view.date ? view : { ...view, stack, cover, date };
  });
  return { ...value, version: 2, kind: 'data', fields: cleanFields, records: distinct, views: cleanViews, active };
}

/* ---------- values ---------- */

export const isEmpty = (value: CellValue | undefined) =>
  value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length);

export function optionsOf(field: DataField, value: CellValue | undefined): SelectOption[] {
  const ids = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return ids.map(id => field.options?.find(item => item.id === id)).filter((item): item is SelectOption => !!item);
}

const collator = new Intl.Collator('zh-CN', { numeric: true });
const numberFormats = new Map<string, Intl.NumberFormat>();
function numberFormat(least: number, most: number, locale: Locale) {
  const key = locale + ':' + least + ':' + most;
  let format = numberFormats.get(key);
  if (!format) numberFormats.set(key, format = new Intl.NumberFormat(locale, { minimumFractionDigits: least, maximumFractionDigits: most }));
  return format;
}

/** Decimals needed to show a number as it was typed. */
function typedDigits(value: number) {
  const text = String(value);
  if (text.includes('e')) return 10;
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : Math.min(10, text.length - dot - 1);
}

/**
 * `exact` is for stored numbers: automatic precision then keeps every typed decimal (0.001 stays 0.001)
 * instead of rounding to two. Formula results and summaries round to two.
 */
export function formatNumber(field: DataField, value: number, exact = false, locale: Locale = 'zh-CN') {
  if (field.precision !== undefined) {
    const digits = Math.max(0, Math.min(20, field.precision));
    return numberFormat(digits, digits, locale).format(value);
  }
  if (Number.isInteger(value)) return numberFormat(0, 0, locale).format(value);
  return numberFormat(2, exact ? Math.max(2, typedDigits(value)) : 2, locale).format(value);
}

/** Star count the rating widgets can draw: files edited by hand may hold any integer. */
export const ratingMax = (field: DataField) => Math.max(1, Math.min(20, Math.round(field.max ?? 5) || 5));
export const ratingOf = (field: DataField, value: CellValue | undefined) =>
  typeof value === 'number' ? Math.max(0, Math.min(ratingMax(field), Math.round(value))) : 0;

/** Formula problems are text starting with "#"; the invisible joiner keeps a real result such as "#42" apart from them. */
const errorMark = '#\u2060';
export const formulaError = (message: string) => errorMark + message;
export const isFormulaError = (value: CellValue | undefined): value is string => typeof value === 'string' && value.startsWith(errorMark);

/** Plain-text form of a cell: used for search, copy, sorting text and the note preview. */
export function cellText(field: DataField, value: CellValue | undefined): string {
  if (value === undefined || value === null) return '';
  switch (field.type) {
    case 'select': case 'multi': case 'person': return optionsOf(field, value).map(item => item.name).join(', ');
    case 'formula':
      if (typeof value === 'number') return formatNumber(field, value);
      if (typeof value === 'boolean') return value ? '是' : '否';
      return isFormulaError(value) ? '#' + value.slice(errorMark.length) : String(value);
    case 'checkbox': return value === true ? '✓' : '';
    case 'number': return typeof value === 'number' ? formatNumber(field, value, true) : '';
    case 'progress': return typeof value === 'number' ? Math.round(value * 100) + '%' : '';
    case 'rating': return '★'.repeat(ratingOf(field, value));
    case 'image': return Array.isArray(value) ? value.map(path => path.split('/').pop()).join(', ') : '';
    default: return Array.isArray(value) ? value.join(', ') : String(value);
  }
}

/** Lossless text for the clipboard, in-cell editing and type conversion; cellText is the rounded display form. */
export function rawText(field: DataField, value: CellValue | undefined): string {
  if (value === undefined || value === null) return '';
  switch (field.type) {
    case 'number': return typeof value === 'number' ? String(value) : '';
    case 'rating': return typeof value === 'number' ? String(ratingOf(field, value)) : '';
    case 'progress': return typeof value === 'number' ? Math.round(value * 1e10) / 1e8 + '%' : '';
    case 'image': return Array.isArray(value) ? value.join(', ') : '';
    default: return cellText(field, value);
  }
}

/** Reads typed or pasted digits: full-width forms, thousands separators and currency signs are common in copied data. */
function typedNumber(text: string): { number: number; percent: boolean; hundredth: number } | null {
  const clean = text.normalize('NFKC').replace(/[,\s¥$€£]/g, '');
  const percent = clean.endsWith('%');
  const digits = percent ? clean.slice(0, -1) : clean;
  const number = Number(digits);
  if (!digits || !Number.isFinite(number)) return null;
  // Shifting the decimal point in the text is exact; dividing 33.3 by 100 gives 0.33299999999999996.
  const hundredth = /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(digits) ? Number(digits + 'e-2') : number / 100;
  return { number, percent, hundredth };
}

type TypedNumber = NonNullable<ReturnType<typeof typedNumber>>;

/** What a number, rating or progress cell stores for a typed number. */
function numberValue(field: DataField, typed: TypedNumber): number {
  if (field.type === 'rating') return ratingOf(field, typed.number);
  if (field.type === 'progress') return Math.max(0, Math.min(1, typed.percent || typed.number > 1 ? typed.hundredth : typed.number));
  return typed.percent ? typed.hundredth : typed.number;
}

const quantity = /^(?:大?约为?|大概|共计?|合计|总计|[≈~])?\s*([-+]?)(?:[¥$€£]|RMB|CNY|USD|人民币)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*([^\d]{0,12})$/i;

/**
 * Reads the number out of a cell when its column becomes numeric, where typing the same text would be refused:
 * "约 3,000 元" is 3000 and "1.5万" is 15000. Text holding two numbers ("3-5 人", "1,2,3"), a label ("A4") or a
 * unit that may also be a multiplier ("5k") is not guessed at.
 */
function looseNumber(text: string): TypedNumber | null {
  const clean = text.normalize('NFKC').trim();
  // A comma inside a number has to group thousands; anything else is a list.
  if (/\d[,\s]+\d/.test(clean.replace(/\d{1,3}(?:,\d{3})+(?![\d,])/, '0'))) return null;
  const typed = typedNumber(clean);
  if (typed) return typed;
  const match = quantity.exec(clean);
  if (!match) return null;
  const [, sign, digits, unit] = match;
  // 千克 and 百分点 are units; 千, 千元 and 千万 multiply.
  const scale = /^([十百千](?![克米瓦卡帕焦赫伏安升吨分]))?([万亿]?)/.exec(unit)!;
  if (!scale[0] && /^[kwmb]$/i.test(unit.trim())) return null;
  const power = (scale[1] ? '十百千'.indexOf(scale[1]) + 1 : 0) + (scale[2] === '万' ? 4 : scale[2] === '亿' ? 8 : 0);
  // The exponent shifts the decimal point exactly, where multiplying 1.15 by 10000 would not.
  return typedNumber(sign + digits.replace(/,/g, '') + (power ? 'e' + power : '') + (unit.startsWith('%') ? '%' : ''));
}

function typedDate(text: string): string | null {
  // Accept a spreadsheet timestamp, while rejecting trailing text or parts of an invalid date.
  const clean = text.normalize('NFKC').trim().replace(/[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i, '');
  const iso = (year: string | number, month: string, day: string) => {
    const value = String(year).padStart(4, '0') + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
    return validDate(value) ? value : null;
  };
  let match = clean.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/) ?? clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (match) return iso(match[1], match[2], match[3]);
  match = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  // Spreadsheets export month/day/year; a first part above 12 can only be a day.
  if (match) return +match[1] > 12 ? iso(match[3], match[2], match[1]) : iso(match[3], match[1], match[2]);
  match = clean.match(/^(\d{1,2})月(\d{1,2})日?$/);
  return match ? iso(new Date().getFullYear(), match[1], match[2]) : null;
}

/**
 * Interprets pasted or typed text for a field; select options are created on the fly, like Feishu.
 * `invalid` means the text is not a number or a real date: callers keep the cell's old value rather than clearing it.
 */
export function parseCell(field: DataField, text: string): { value: CellValue; options?: SelectOption[]; invalid?: boolean } {
  const trimmed = text.trim();
  if (field.type === 'formula') return { value: null };
  if (!trimmed) return { value: field.type === 'checkbox' ? false : manyOptions(field.type) || field.type === 'image' ? [] : null };
  switch (field.type) {
    case 'number': case 'rating': case 'progress': {
      const typed = typedNumber(trimmed);
      return typed ? { value: numberValue(field, typed) } : { value: null, invalid: true };
    }
    case 'checkbox': return { value: /^(true|yes|1|✓|✔|是|已完成|x)$/i.test(trimmed) };
    case 'date': {
      const value = typedDate(trimmed);
      return value ? { value } : { value: null, invalid: true };
    }
    case 'select': case 'multi': case 'person': {
      const options = [...(field.options ?? [])];
      const names = manyOptions(field.type) ? trimmed.split(/[,，、;；]/).map(name => name.trim()).filter(Boolean) : [trimmed];
      const ids = names.map(name => {
        const found = options.find(item => item.name === name);
        if (found) return found.id;
        const created = option(name, options.length);
        options.push(created);
        return created.id;
      });
      return { value: manyOptions(field.type) ? ids : ids[0], options: options.length !== field.options?.length ? options : undefined };
    }
    case 'image': return { value: trimmed.split(/\s*,\s*/).filter(Boolean) };
    default: return { value: trimmed };
  }
}

/* ---------- views: filter, sort, group ---------- */

/** The filter's typed value read the way the field stores it, so 1000 matches "1,000" and 50 matches 50%. */
function typedTarget(field: DataField, text: string, equality = false): number {
  const typed = typedNumber(text);
  if (!typed) return Number.NaN;
  if (equality) return numberValue(field, typed);
  if (field.type === 'progress') return typed.percent || typed.number > 1 ? typed.hundredth : typed.number;
  return typed.percent ? typed.hundredth : typed.number;
}

function sameValue(field: DataField, value: CellValue | undefined, target: string) {
  if (hasOptions(field.type)) return optionsOf(field, value).some(item => item.id === target);
  if (typeof value === 'number') {
    const number = typedTarget(field, target, true);
    // Progress is shown in whole percent, so that is the precision "等于" works at.
    if (!Number.isNaN(number)) return field.type === 'progress' ? Math.round(value * 100) === Math.round(number * 100) : Math.abs(value - number) < 1e-9;
    if (field.type !== 'formula') return false;
  }
  if (field.type === 'date') return value === (typedDate(target) ?? target);
  return cellText(field, value).toLowerCase() === target.toLowerCase();
}

/** Positive when the cell is past the target, negative when before it, NaN when the two cannot be ordered. */
function orderTo(field: DataField, value: CellValue | undefined, target: string) {
  if (validDate(value)) {
    const day = typedDate(target);
    if (!day) return Number.NaN;
    return value > day ? 1 : value < day ? -1 : 0;
  }
  return typeof value === 'number' ? value - typedTarget(field, target) : Number.NaN;
}

function matches(field: DataField, value: CellValue | undefined, rule: FilterRule) {
  const target = rule.value ?? '';
  switch (rule.operator) {
    case 'empty': return isEmpty(value);
    case 'filled': return !isEmpty(value);
    case 'checked': return value === true;
    case 'unchecked': return value !== true;
    case 'contains': return cellText(field, value).toLowerCase().includes(target.toLowerCase());
    case 'missing': return !cellText(field, value).toLowerCase().includes(target.toLowerCase());
    case 'is': return sameValue(field, value, target);
    case 'isNot': return !sameValue(field, value, target);
    case 'gt': return orderTo(field, value, target) > 0;
    case 'lt': return orderTo(field, value, target) < 0;
  }
}

export function operatorsFor(type: FieldType): FilterOperator[] {
  switch (type) {
    case 'checkbox': return ['checked', 'unchecked'];
    case 'number': case 'rating': case 'progress': case 'date': return ['is', 'gt', 'lt', 'empty', 'filled'];
    case 'select': case 'multi': case 'person': return ['is', 'isNot', 'empty', 'filled'];
    case 'formula': return ['contains', 'is', 'gt', 'lt', 'empty', 'filled'];
    case 'image': return ['empty', 'filled'];
    default: return ['contains', 'missing', 'is', 'isNot', 'empty', 'filled'];
  }
}

export const needsValue = (operator: FilterOperator) => !['empty', 'filled', 'checked', 'unchecked'].includes(operator);

type OptionRanks = Map<CellValue | undefined, number>;

function compare(field: DataField, a: CellValue | undefined, b: CellValue | undefined, ranks?: OptionRanks) {
  const emptyA = isEmpty(a), emptyB = isEmpty(b);
  if (emptyA || emptyB) return Number(emptyA) - Number(emptyB);
  // Use a common type order even for mixed results from formulas and imported records.
  if (a === true || b === true) return Number(b === true) - Number(a === true);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number' || typeof b === 'number') return typeof a === 'number' ? -1 : 1;
  if (ranks) return ranks.get(a)! - ranks.get(b)!;
  return collator.compare(cellText(field, a), cellText(field, b));
}

export type RecordGroup = { key: string; label: string; option?: SelectOption; records: DataRecord[] };

// Search text per record. Records and field lists are replaced, never mutated, so identity is a safe key.
const searchTexts = new WeakMap<DataField[], WeakMap<DataRecord, string>>();
function searchText(fields: DataField[], record: DataRecord) {
  let texts = searchTexts.get(fields);
  if (!texts) searchTexts.set(fields, texts = new WeakMap());
  let text = texts.get(record);
  if (text === undefined) texts.set(record, text = fields.map(field => cellText(field, record.values[field.id])).join('\n').toLowerCase());
  return text;
}

function filterTest(block: DataBlock, view: DataViewConfig) {
  const fields = new Map(block.fields.map(field => [field.id, field]));
  const rules = view.filters.filter(rule => fields.has(rule.field) && (!needsValue(rule.operator) || rule.value));
  return (record: DataRecord) => {
    const pass = (rule: FilterRule) => matches(fields.get(rule.field)!, record.values[rule.field], rule);
    return !rules.length || (view.match === 'all' ? rules.every(pass) : rules.some(pass));
  };
}

/** Whether the view's filters let this record through (search and grouping aside). */
export function passesFilters(block: DataBlock, view: DataViewConfig, record: DataRecord) {
  return filterTest(block, view)(materialize({ ...block, records: [record] }).records[0]);
}

/** Values a new record needs for the view's "等于" filters to keep showing it. */
export function prefillValues(block: DataBlock, view: DataViewConfig, values: Record<string, CellValue> = {}) {
  values = { ...values };
  for (const rule of view.filters) {
    if (rule.operator !== 'is' || !rule.value || rule.field in values) continue;
    const field = block.fields.find(item => item.id === rule.field);
    if (!field || field.type === 'formula') continue;
    if (hasOptions(field.type)) {
      if (field.options?.some(item => item.id === rule.value)) values[field.id] = manyOptions(field.type) ? [rule.value] : rule.value;
    } else {
      const parsed = parseCell(field, rule.value);
      if (!parsed.invalid) values[field.id] = parsed.value;
    }
  }
  return values;
}

/** Applies the view's filters, sorts and quick search; returns rows in display order. */
export function viewRecords(block: DataBlock, view: DataViewConfig, search = ''): DataRecord[] {
  const fields = new Map(block.fields.map(field => [field.id, field]));
  const term = search.trim().toLowerCase();
  const passes = filterTest(block, view);
  const rows = block.records.filter(record => passes(record) && (!term || searchText(block.fields, record).includes(term)));
  if (rows.length < 2) return rows;
  const sorts = view.sorts.flatMap(rule => {
    const field = fields.get(rule.field);
    if (!field) return [];
    let ranks: OptionRanks | undefined;
    if (hasOptions(field.type)) {
      const positions = new Map<string, number>();
      field.options?.forEach(({ id }, index) => {
        if (!positions.has(id)) positions.set(id, index);
      });
      // Keep the first valid choice in the cell and the first position of a repeated option ID.
      ranks = new Map();
      for (const { values } of rows) {
        const value = values[field.id];
        if (ranks.has(value)) continue;
        const ids = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
        const first = ids.find(id => positions.has(id));
        ranks.set(value, first === undefined ? -1 : positions.get(first)!);
      }
    }
    return [{ field, descending: rule.descending, ranks }];
  });
  if (sorts.length) rows.sort((a, b) => {
    for (const { field, descending, ranks } of sorts) {
      const order = compare(field, a.values[field.id], b.values[field.id], ranks);
      if (order) return descending ? -order : order;
    }
    return 0;
  });
  return rows;
}

/** Splits rows by a field: one group per select option (in option order), then everything without a value. */
export function groupRecords(field: DataField, rows: DataRecord[]): RecordGroup[] {
  if (hasOptions(field.type)) {
    const groups = new Map<string, RecordGroup>();
    for (const item of field.options ?? []) {
      if (item.id && !groups.has(item.id)) groups.set(item.id, { key: item.id, label: item.name, option: item, records: [] });
    }
    const none: RecordGroup = { key: '', label: t('data.ungrouped'), records: [] };
    for (const record of rows) {
      const first = optionsOf(field, record.values[field.id])[0];
      (groups.get(first?.id ?? '') ?? none).records.push(record);
    }
    return [...groups.values(), none];
  }
  const groups = new Map<string, RecordGroup>();
  for (const record of rows) {
    const label = cellText(field, record.values[field.id]);
    const group = groups.get(label) ?? { key: label, label: label || t('data.emptyLabel'), records: [] };
    group.records.push(record);
    groups.set(label, group);
  }
  return [...groups.values()];
}

export function summarize(field: DataField, kind: Summary, rows: DataRecord[]): string {
  const values = rows.map(record => record.values[field.id]);
  const numbers = values.filter((value): value is number => typeof value === 'number');
  const shown = (value: number) => field.type === 'progress'
    ? displayNumber(value, { style: 'percent' }) : formatNumber(field, value, false, getLocale());
  switch (kind) {
    case 'none': return '';
    case 'count': return displayNumber(rows.length);
    case 'filled': return displayNumber(values.filter(value => !isEmpty(value)).length);
    case 'empty': return displayNumber(values.filter(value => isEmpty(value)).length);
    case 'checked': return displayNumber(values.filter(value => value === true).length) + ' / ' + displayNumber(rows.length);
    case 'sum': return numbers.length ? shown(numbers.reduce((a, b) => a + b, 0)) : '–';
    case 'average': return numbers.length ? shown(numbers.reduce((a, b) => a + b, 0) / numbers.length) : '–';
    case 'max': return numbers.length ? shown(numbers.reduce((a, b) => Math.max(a, b))) : '–';
    case 'min': return numbers.length ? shown(numbers.reduce((a, b) => Math.min(a, b))) : '–';
  }
}

export function summariesFor(type: FieldType): Summary[] {
  if (type === 'checkbox') return ['none', 'count', 'checked'];
  if (type === 'number' || type === 'progress' || type === 'rating' || type === 'formula') return ['none', 'count', 'filled', 'empty', 'sum', 'average', 'max', 'min'];
  return ['none', 'count', 'filled', 'empty'];
}

/** A filter on a retyped column is kept where its value still means something; a stale one would hide every row. */
function convertRule(rule: FilterRule, from: DataField, to: DataField): FilterRule[] {
  if (!operatorsFor(to.type).includes(rule.operator)) return [];
  if (!needsValue(rule.operator) || !rule.value) return [rule];
  // A filter on options holds an option id; any other holds the text that was typed.
  if (hasOptions(from.type) && hasOptions(to.type)) return to.options?.some(item => item.id === rule.value) ? [rule] : [];
  const text = hasOptions(from.type) ? from.options?.find(item => item.id === rule.value)?.name : rule.value;
  if (text === undefined) return [];
  if (hasOptions(to.type)) {
    const found = to.options?.find(item => item.name === text.trim());
    return found ? [{ ...rule, value: found.id }] : [];
  }
  if (to.type === 'date') {
    const day = typedDate(text);
    return day ? [{ ...rule, value: day }] : [];
  }
  if (to.type === 'number' || to.type === 'rating' || to.type === 'progress') return typedNumber(text) ? [{ ...rule, value: text }] : [];
  return [{ ...rule, value: text }];
}

const uncheckedWords = /^(false|no|0|✗|✘|×|否|未完成)$/i;

/**
 * Converts a column and counts the cells whose content does not survive: text that is not a number or a date,
 * a second option when a multi-select becomes a single one, a number beyond the end of a rating.
 */
function retype(block: DataBlock, id: string, type: FieldType, options?: SelectOption[], max?: number): { block: DataBlock; lost: number } {
  const field = block.fields.find(item => item.id === id);
  if (!field || field.type === type) return { block, lost: 0 };
  let next: DataField = { id: field.id, name: field.name, type, ...(hasOptions(type) ? { options: options ?? field.options ?? [] } : {}),
    ...(type === 'rating' ? { max: max ?? 5 } : {}), ...(type === 'formula' ? { formula: '' } : {}) };
  const shown = field.type === 'formula' ? materialize(block) : block;
  // Between option types the chosen options carry over by id; a name such as "A, B" must not be split or merged.
  const kept = hasOptions(field.type) && hasOptions(type) ? new Set(next.options!.map(item => item.id)) : null;
  const numeric = type === 'number' || type === 'rating' || type === 'progress';
  let lost = 0;
  const numbered = (typed: TypedNumber) => {
    const value = numberValue(next, typed);
    // Rounding to a whole star is the conversion asked for; being cut off at the end of the scale is a loss.
    const meant = type === 'rating' ? typed.number : type === 'progress' && (typed.percent || typed.number > 1) ? typed.hundredth
      : type === 'progress' ? typed.number : value;
    if (Math.abs(value - meant) > (type === 'rating' ? .5 : 0) + 1e-9) lost++;
    return value;
  };
  const convert = (current: CellValue | undefined): CellValue => {
    if (kept) {
      const ids = (Array.isArray(current) ? current : typeof current === 'string' ? [current] : []).filter(item => kept.has(item));
      const value = manyOptions(type) ? ids : ids[0] ?? null;
      if (optionsOf(field, current).length > (Array.isArray(value) ? value.length : value ? 1 : 0)) lost++;
      return value;
    }
    // A formula result is converted from its value: its text is rounded for display, so 1/3 would be kept as 0.33.
    if (numeric && field.type === 'formula' && typeof current === 'number') return numbered({ number: current, percent: false, hundredth: current / 100 });
    const text = isFormulaError(current) ? '' : rawText(field, current).trim();
    if (!text || type === 'formula') {
      if (text) lost++;
      return parseCell(next, '').value;
    }
    if (numeric) {
      const typed = looseNumber(text);
      if (typed) return numbered(typed);
      lost++;
      return null;
    }
    const parsed = parseCell(next, text);
    if (parsed.options) next = { ...next, options: parsed.options };
    if (parsed.invalid || (type === 'checkbox' && parsed.value !== true && !uncheckedWords.test(text))) lost++;
    return parsed.value;
  };
  const records = block.records.map((record, index) => ({ ...record, values: { ...record.values, [id]: convert(shown.records[index].values[id]) } }));
  const views = block.views.map(view => ({
    ...view, filters: view.filters.flatMap(rule => rule.field === id ? convertRule(rule, field, next) : [rule]),
    stack: view.stack === id && type !== 'select' ? undefined : view.stack,
    date: view.date === id && type !== 'date' ? undefined : view.date,
    cover: view.cover === id && type !== 'image' ? undefined : view.cover,
    summary: Object.fromEntries(Object.entries(view.summary).filter(([key, kind]) => key !== id || summariesFor(type).includes(kind))),
  }));
  return { block: { ...block, fields: block.fields.map(item => item.id === id ? next : item), records, views }, lost };
}

/**
 * Converting a column keeps whatever still makes sense, the same way a spreadsheet re-reads typed text.
 * `options` is the option list the user arranged in the field editor: cells are matched against it by name, so the
 * ids written into the cells and the ids kept on the field are the same ones. `max` is the rating scale chosen there.
 */
export function convertField(block: DataBlock, id: string, type: FieldType, options?: SelectOption[], max?: number): DataBlock {
  return retype(block, id, type, options, max).block;
}

/** How many cells would lose content if the column became this type; the field editor asks before that happens. */
export function conversionLoss(block: DataBlock, id: string, type: FieldType, options?: SelectOption[], max?: number): number {
  const field = block.fields.find(item => item.id === id);
  // Every text can become an option of its own, so turning a column into a select loses nothing.
  if (!field || field.type === type || (hasOptions(type) && !hasOptions(field.type))) return 0;
  return retype(block, id, type, options, max).lost;
}

/** Options a column would get if it became this type: the distinct values already in its cells. */
export function suggestedOptions(block: DataBlock, id: string, type: FieldType): SelectOption[] {
  return convertField(block, id, type).fields.find(field => field.id === id)?.options ?? [];
}

/** A name no other field uses, so formulas can tell the fields apart. */
export function freeFieldName(fields: DataField[], wanted: string) {
  let name = wanted;
  for (let n = 2; fields.some(field => field.name === name); n++) name = wanted + ' ' + n;
  return name;
}

/** Formulas refer to fields by name; follow a rename so they keep pointing at the same field. */
export function renameFormulaReferences(fields: DataField[], id: string, from: string, to: string): DataField[] {
  if (from === to || fields.find(field => field.name === from)?.id !== id) return fields;
  return fields.map(field => {
    if (field.type !== 'formula' || field.id === id || !field.formula) return field;
    const formula = renameReferences(field.formula, from, to);
    return formula === field.formula ? field : { ...field, formula };
  });
}

export function removeField(block: DataBlock, id: string): DataBlock {
  if (block.fields[0]?.id === id) return block;
  return {
    ...block, fields: block.fields.filter(field => field.id !== id),
    records: block.records.map(record => {
      const { [id]: _, ...values } = record.values;
      return { ...record, values };
    }),
    views: block.views.map(view => {
      const { [id]: _width, ...widths } = view.widths;
      const { [id]: _summary, ...summary } = view.summary;
      return {
        ...view, widths, summary, filters: view.filters.filter(rule => rule.field !== id), sorts: view.sorts.filter(rule => rule.field !== id),
        group: view.group === id ? undefined : view.group, stack: view.stack === id ? undefined : view.stack,
        cover: view.cover === id ? undefined : view.cover, date: view.date === id ? undefined : view.date,
        hidden: view.hidden.filter(field => field !== id),
      };
    }),
  };
}

/** Tab-separated text, the clipboard format Feishu, Excel and Numbers all accept. */
export function toTSV(rows: string[][]) {
  return rows.map(row => row.map(cell => /[\t\r\n"]/.test(cell) || (row.length === 1 && !cell)
    ? '"' + cell.replace(/"/g, '""') + '"' : cell).join('\t')).join('\n');
}

export function fromTSV(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === '\t') { rows[rows.length - 1].push(cell); cell = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      rows[rows.length - 1].push(cell); cell = '';
      rows.push([]);
    } else cell += char;
  }
  if (!quoted && rows.length > 1 && /[\r\n]$/.test(text)) rows.pop();
  else rows[rows.length - 1].push(cell);
  return rows;
}

/* ---------- formulas ---------- */

function formulaInput(field: DataField, value: CellValue | undefined): FormulaValue {
  if (value === undefined || value === null) return null;
  switch (field.type) {
    case 'number': case 'rating': case 'progress': return typeof value === 'number' ? value : null;
    case 'checkbox': return value === true;
    case 'date': case 'text': case 'url': return typeof value === 'string' ? value : null;
    case 'formula': return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string' ? value : null;
    default: return cellText(field, value);
  }
}

type FormulaPlan = {
  formulas: number;
  compute(record: DataRecord): DataRecord;
  /** Results per source record; dropped when the day changes because TODAY() does. */
  day: string;
  locale: Locale;
  done: WeakMap<DataRecord, DataRecord>;
  last?: { source: DataRecord[]; result: DataRecord[] };
};
// One plan per field list. Field lists and records are replaced, never mutated, so identity is a safe key.
const plans = new WeakMap<DataField[], FormulaPlan>();

function planFormulas(fields: DataField[]): FormulaPlan {
  const formulas = fields.filter(field => field.type === 'formula');
  // With duplicate names a reference binds to the first field, the same one a rename follows.
  const byName = new Map<string, DataField>();
  for (const field of fields) if (!byName.has(field.name)) byName.set(field.name, field);
  const compiled = new Map<string, { tree: ReturnType<typeof parseFormula> | null; problem?: string; deps: string[] }>();
  for (const field of formulas) {
    try {
      const tree = parseFormula(field.formula ?? '');
      const deps = [...references(tree)];
      const missing = deps.find(name => !byName.has(name));
      compiled.set(field.id, missing ? { tree: null, problem: formulaError(t('data.fieldCouldNotBeFoundLabel', { value: missing })), deps } : { tree, deps });
    } catch (error) {
      compiled.set(field.id, { tree: null, problem: (field.formula ?? '').trim() ? formulaError(t('data.formulaError')) : '', deps: [] });
    }
  }
  // Evaluate only after all formula inputs are ready. Anything still waiting depends on a cycle.
  const order: DataField[] = [];
  const waiting = new Map<string, number>();
  const dependents = new Map<string, DataField[]>();
  for (const field of formulas) {
    let unfinished = 0;
    for (const name of compiled.get(field.id)?.deps ?? []) {
      const dep = byName.get(name);
      if (dep?.type !== 'formula') continue;
      unfinished++;
      const list = dependents.get(dep.id);
      if (list) list.push(field); else dependents.set(dep.id, [field]);
    }
    if (unfinished) waiting.set(field.id, unfinished); else order.push(field);
  }
  for (let i = 0; i < order.length; i++) {
    for (const field of dependents.get(order[i].id) ?? []) {
      const unfinished = waiting.get(field.id)! - 1;
      if (unfinished) waiting.set(field.id, unfinished);
      else { waiting.delete(field.id); order.push(field); }
    }
  }
  const compute = (record: DataRecord): DataRecord => {
    const values: Record<string, CellValue> = { ...record.values };
    for (const id of waiting.keys()) values[id] = formulaError(t('data.circularReference'));
    for (const field of order) {
      const entry = compiled.get(field.id)!;
      if (!entry.tree) { values[field.id] = entry.problem || null; continue; }
      try {
        const result = evaluate(entry.tree, name => {
          const source = byName.get(name)!;
          // A formula built on a failed one fails too, instead of quietly reading it as blank.
          if (source.type === 'formula' && isFormulaError(values[source.id])) throw new FormulaError(t('data.containsError', { name }));
          return formulaInput(source, values[source.id]);
        });
        values[field.id] = typeof result === 'number' && !Number.isFinite(result) ? formulaError(t('data.invalidNumber')) : result === '' ? null : result;
      } catch (error) {
        values[field.id] = formulaError(error instanceof FormulaError ? error.message : t('data.calculationError'));
      }
    }
    return { ...record, values };
  };
  return { formulas: formulas.length, compute, day: '', locale: getLocale(), done: new WeakMap() };
}

/**
 * Returns the block with every formula cell computed, so views, filters, sorting and summaries can treat
 * formulas like stored values. Problems surface as text starting with "#", the same convention as spreadsheets.
 * A formula only reads its own record, so results are kept per record and an edit recomputes one row.
 */
export function materialize(block: DataBlock): DataBlock {
  let plan = plans.get(block.fields);
  if (!plan || plan.locale !== getLocale()) plans.set(block.fields, plan = planFormulas(block.fields));
  if (!plan.formulas) return block;
  const day = today();
  if (plan.day !== day) {
    plan.day = day;
    plan.done = new WeakMap();
    plan.last = undefined;
  }
  if (plan.last?.source !== block.records) {
    const { done, compute } = plan;
    plan.last = { source: block.records, result: block.records.map(record => {
      let computed = done.get(record);
      if (!computed) done.set(record, computed = compute(record));
      return computed;
    }) };
  }
  return { ...block, records: plan.last.result };
}

/** Formula values are derived on display; strip them before the block is written to the note. */
export function stripFormulas(block: DataBlock): DataBlock {
  const ids = block.fields.filter(field => field.type === 'formula').map(field => field.id);
  if (!ids.length || !block.records.some(record => ids.some(id => id in record.values))) return block;
  return { ...block, records: block.records.map(record => {
    if (!ids.some(id => id in record.values)) return record;
    const values = { ...record.values };
    for (const id of ids) delete values[id];
    return { ...record, values };
  }) };
}
