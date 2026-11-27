import { evaluate, FormulaError, parseFormula, references, type FormulaValue } from './data-formula';

/**
 * Multi-dimensional table ("多维表格") model: typed fields, records and saved views, stored as JSON inside a note.
 * Version 1 blocks (title + status + cover + free-text columns) are upgraded on read and written back as version 2.
 */

export const fieldTypes = {
  text: '文本', number: '数字', select: '单选', multi: '多选', date: '日期', checkbox: '复选框',
  url: '链接', rating: '评分', progress: '进度', image: '图片', person: '人员', formula: '公式',
} as const;
export const viewTypes = { grid: '表格', kanban: '看板', gallery: '画册', calendar: '日历' } as const;
export const rowHeights = { short: '低', medium: '中', tall: '高', extra: '超高' } as const;
export const optionColors = ['gray', 'blue', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'teal'] as const;
export const filterOperators = {
  contains: '包含', missing: '不包含', is: '等于', isNot: '不等于', empty: '为空', filled: '不为空',
  gt: '大于', lt: '小于', checked: '已勾选', unchecked: '未勾选',
} as const;
export const summaries = { none: '不统计', count: '计数', filled: '已填写', empty: '未填写', sum: '求和', average: '平均值', max: '最大值', min: '最小值', checked: '已勾选' } as const;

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

export const uid = () => crypto.randomUUID().slice(0, 8);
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

function validView(view: unknown, fields: Set<string>): view is DataViewConfig {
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

/** Upgrades the first-generation table (fixed title/status/cover plus text columns) without losing any value. */
function upgrade(value: Record<string, unknown>): DataBlock | null {
  const { view, fields, records } = value;
  if (!has(viewTypes, view) || !Array.isArray(fields) || !Array.isArray(records)) return null;
  if (!fields.every(field => object(field) && typeof field.id === 'string' && typeof field.name === 'string')) return null;
  if (!records.every(record => object(record) && typeof record.id === 'string' && typeof record.title === 'string'
    && typeof record.cover === 'string' && typeof record.status === 'string' && object(record.values))) return null;
  const [todo, doing, done] = statusOptions();
  const statuses = { todo, doing, done };
  const title: DataField = { id: uid(), name: '名称', type: 'text' };
  const status: DataField = { id: uid(), name: '状态', type: 'select', options: Object.values(statuses) };
  const covered = view === 'gallery' || records.some(record => record.cover);
  const cover: DataField = { id: uid(), name: '封面', type: 'image' };
  const columns = (fields as { id: string; name: string }[]).map(field => ({ id: field.id, name: field.name, type: 'text' as const }));
  const all = [title, status, ...(covered ? [cover] : []), ...columns];
  const rows = (records as { id: string; title: string; status: string; cover: string; values: Record<string, unknown> }[]).map(record => ({
    id: record.id,
    values: {
      [title.id]: record.title, [status.id]: has(statuses, record.status) ? statuses[record.status].id : null,
      ...(covered ? { [cover.id]: record.cover ? [record.cover] : [] } : {}),
      ...Object.fromEntries(Object.entries(record.values).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
    },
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
  const ids = new Set(fields.map(field => field.id));
  if (!Array.isArray(records) || !records.every(record => object(record) && typeof record.id === 'string' && object(record.values)
    && Object.values(record.values).every(validCell)) || !unique(records as DataRecord[])) return null;
  if (!Array.isArray(views) || !views.length || !views.every(view => validView(view, ids)) || !unique(views as DataViewConfig[])) return null;
  if (typeof active !== 'string' || !(views as DataViewConfig[]).some(view => view.id === active)) return null;
  return value as unknown as DataBlock;
}

/* ---------- values ---------- */

export const isEmpty = (value: CellValue | undefined) =>
  value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length);

export function optionsOf(field: DataField, value: CellValue | undefined): SelectOption[] {
  const ids = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return ids.map(id => field.options?.find(item => item.id === id)).filter((item): item is SelectOption => !!item);
}

export function formatNumber(field: DataField, value: number) {
  const digits = field.precision ?? (Number.isInteger(value) ? 0 : 2);
  return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Plain-text form of a cell: used for search, copy, sorting text and the note preview. */
export function cellText(field: DataField, value: CellValue | undefined): string {
  if (value === undefined || value === null) return '';
  switch (field.type) {
    case 'select': case 'multi': case 'person': return optionsOf(field, value).map(item => item.name).join(', ');
    case 'formula':
      if (typeof value === 'number') return formatNumber(field, value);
      if (typeof value === 'boolean') return value ? '是' : '否';
      return String(value);
    case 'checkbox': return value === true ? '✓' : '';
    case 'number': return typeof value === 'number' ? formatNumber(field, value) : '';
    case 'progress': return typeof value === 'number' ? Math.round(value * 100) + '%' : '';
    case 'rating': return typeof value === 'number' ? '★'.repeat(value) : '';
    case 'image': return Array.isArray(value) ? value.map(path => path.split('/').pop()).join(', ') : '';
    default: return Array.isArray(value) ? value.join(', ') : String(value);
  }
}

/** Interprets pasted or typed text for a field; select options are created on the fly, like Feishu. */
export function parseCell(field: DataField, text: string): { value: CellValue; options?: SelectOption[] } {
  const trimmed = text.trim();
  if (field.type === 'formula') return { value: null };
  if (!trimmed) return { value: field.type === 'checkbox' ? false : manyOptions(field.type) || field.type === 'image' ? [] : null };
  switch (field.type) {
    case 'number': case 'rating': {
      const number = Number(trimmed.replace(/[,，\s]/g, ''));
      if (!Number.isFinite(number)) return { value: null };
      return { value: field.type === 'rating' ? Math.max(0, Math.min(field.max ?? 5, Math.round(number))) : number };
    }
    case 'progress': {
      const number = Number(trimmed.replace('%', ''));
      return { value: Number.isFinite(number) ? Math.max(0, Math.min(1, trimmed.endsWith('%') || number > 1 ? number / 100 : number)) : null };
    }
    case 'checkbox': return { value: /^(true|yes|1|✓|✔|是|已完成|x)$/i.test(trimmed) };
    case 'date': {
      const match = trimmed.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
      return { value: match ? match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0') : null };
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
    case 'image': return { value: trimmed.split(/\s*,\s*/) };
    default: return { value: trimmed };
  }
}

/* ---------- views: filter, sort, group ---------- */

function matches(field: DataField, value: CellValue | undefined, rule: FilterRule) {
  const text = cellText(field, value).toLowerCase();
  const target = (rule.value ?? '').toLowerCase();
  const number = typeof value === 'number' ? value : Number.NaN;
  switch (rule.operator) {
    case 'empty': return isEmpty(value);
    case 'filled': return !isEmpty(value);
    case 'checked': return value === true;
    case 'unchecked': return value !== true;
    case 'contains': return text.includes(target);
    case 'missing': return !text.includes(target);
    case 'is': return hasOptions(field.type) ? optionsOf(field, value).some(item => item.id === rule.value) : text === target;
    case 'isNot': return hasOptions(field.type) ? !optionsOf(field, value).some(item => item.id === rule.value) : text !== target;
    case 'gt': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value > (rule.value ?? '') : number > Number(rule.value);
    case 'lt': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value < (rule.value ?? '') : number < Number(rule.value);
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

function compare(field: DataField, a: CellValue | undefined, b: CellValue | undefined) {
  if (isEmpty(a) !== isEmpty(b)) return isEmpty(a) ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (hasOptions(field.type)) {
    const order = (value: CellValue | undefined) => field.options?.findIndex(item => item.id === optionsOf(field, value)[0]?.id) ?? -1;
    return order(a) - order(b);
  }
  if (typeof a === 'boolean' || typeof b === 'boolean') return Number(b === true) - Number(a === true);
  return cellText(field, a).localeCompare(cellText(field, b), 'zh-CN', { numeric: true });
}

export type RecordGroup = { key: string; label: string; option?: SelectOption; records: DataRecord[] };

/** Applies the view's filters, sorts and quick search; returns rows in display order. */
export function viewRecords(block: DataBlock, view: DataViewConfig, search = ''): DataRecord[] {
  const fields = new Map(block.fields.map(field => [field.id, field]));
  const term = search.trim().toLowerCase();
  const rows = block.records.filter(record => {
    const rules = view.filters.filter(rule => fields.has(rule.field) && (!needsValue(rule.operator) || rule.value));
    const pass = (rule: FilterRule) => matches(fields.get(rule.field)!, record.values[rule.field], rule);
    if (rules.length && !(view.match === 'all' ? rules.every(pass) : rules.some(pass))) return false;
    return !term || block.fields.some(field => cellText(field, record.values[field.id]).toLowerCase().includes(term));
  });
  const sorts = view.sorts.filter(rule => fields.has(rule.field));
  if (sorts.length) rows.sort((a, b) => {
    for (const rule of sorts) {
      const field = fields.get(rule.field)!;
      const order = compare(field, a.values[field.id], b.values[field.id]);
      if (order) return rule.descending ? -order : order;
    }
    return 0;
  });
  return rows;
}

/** Splits rows by a field: one group per select option (in option order), then everything without a value. */
export function groupRecords(field: DataField, rows: DataRecord[]): RecordGroup[] {
  if (hasOptions(field.type)) {
    const groups: RecordGroup[] = (field.options ?? []).map(item => ({ key: item.id, label: item.name, option: item, records: [] }));
    const none: RecordGroup = { key: '', label: '未分组', records: [] };
    for (const record of rows) {
      const first = optionsOf(field, record.values[field.id])[0];
      (first ? groups.find(group => group.key === first.id)! : none).records.push(record);
    }
    return [...groups, none];
  }
  const groups = new Map<string, RecordGroup>();
  for (const record of rows) {
    const label = cellText(field, record.values[field.id]);
    const group = groups.get(label) ?? { key: label, label: label || '未填写', records: [] };
    group.records.push(record);
    groups.set(label, group);
  }
  return [...groups.values()];
}

export function summarize(field: DataField, kind: Summary, rows: DataRecord[]): string {
  const values = rows.map(record => record.values[field.id]);
  const numbers = values.filter((value): value is number => typeof value === 'number');
  const shown = (value: number) => field.type === 'progress' ? Math.round(value * 100) + '%' : formatNumber(field, value);
  switch (kind) {
    case 'none': return '';
    case 'count': return String(rows.length);
    case 'filled': return String(values.filter(value => !isEmpty(value)).length);
    case 'empty': return String(values.filter(value => isEmpty(value)).length);
    case 'checked': return values.filter(value => value === true).length + ' / ' + rows.length;
    case 'sum': return numbers.length ? shown(numbers.reduce((a, b) => a + b, 0)) : '–';
    case 'average': return numbers.length ? shown(numbers.reduce((a, b) => a + b, 0) / numbers.length) : '–';
    case 'max': return numbers.length ? shown(Math.max(...numbers)) : '–';
    case 'min': return numbers.length ? shown(Math.min(...numbers)) : '–';
  }
}

export function summariesFor(type: FieldType): Summary[] {
  if (type === 'checkbox') return ['none', 'count', 'checked'];
  if (type === 'number' || type === 'progress' || type === 'rating' || type === 'formula') return ['none', 'count', 'filled', 'empty', 'sum', 'average', 'max', 'min'];
  return ['none', 'count', 'filled', 'empty'];
}

/** Converting a column keeps whatever still makes sense, the same way a spreadsheet re-reads typed text. */
export function convertField(block: DataBlock, id: string, type: FieldType): DataBlock {
  const field = block.fields.find(item => item.id === id);
  if (!field || field.type === type) return block;
  let next: DataField = { id: field.id, name: field.name, type, ...(hasOptions(type) ? { options: field.options ?? [] } : {}),
    ...(type === 'rating' ? { max: 5 } : {}), ...(type === 'formula' ? { formula: '' } : {}) };
  const shown = field.type === 'formula' ? materialize(block) : block;
  const records = block.records.map((record, index) => {
    const parsed = parseCell(next, cellText(field, shown.records[index].values[id]));
    if (parsed.options) next = { ...next, options: parsed.options };
    return { ...record, values: { ...record.values, [id]: parsed.value } };
  });
  const views = block.views.map(view => ({
    ...view, filters: view.filters.filter(rule => rule.field !== id || operatorsFor(type).includes(rule.operator)),
    stack: view.stack === id && type !== 'select' ? undefined : view.stack,
    date: view.date === id && type !== 'date' ? undefined : view.date,
    cover: view.cover === id && type !== 'image' ? undefined : view.cover,
    summary: Object.fromEntries(Object.entries(view.summary).filter(([key, kind]) => key !== id || summariesFor(type).includes(kind))),
  }));
  return { ...block, fields: block.fields.map(item => item.id === id ? next : item), records, views };
}

export function removeField(block: DataBlock, id: string): DataBlock {
  if (block.fields[0]?.id === id) return block;
  return {
    ...block, fields: block.fields.filter(field => field.id !== id),
    records: block.records.map(record => {
      const { [id]: _, ...values } = record.values;
      return { ...record, values };
    }),
    views: block.views.map(view => ({
      ...view, filters: view.filters.filter(rule => rule.field !== id), sorts: view.sorts.filter(rule => rule.field !== id),
      group: view.group === id ? undefined : view.group, stack: view.stack === id ? undefined : view.stack,
      cover: view.cover === id ? undefined : view.cover, date: view.date === id ? undefined : view.date,
      hidden: view.hidden.filter(field => field !== id),
    })),
  };
}

/** Tab-separated text, the clipboard format Feishu, Excel and Numbers all accept. */
export function toTSV(rows: string[][]) {
  return rows.map(row => row.map(cell => /[\t\n"]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell).join('\t')).join('\n');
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
  rows[rows.length - 1].push(cell);
  if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') rows.pop();
  return rows;
}

/* ---------- formulas ---------- */

function formulaInput(field: DataField, value: CellValue | undefined): FormulaValue {
  if (value === undefined || value === null) return null;
  switch (field.type) {
    case 'number': case 'rating': case 'progress': return typeof value === 'number' ? value : null;
    case 'checkbox': return value === true;
    case 'date': case 'text': case 'url': return typeof value === 'string' ? value : null;
    case 'formula': return typeof value === 'number' || typeof value === 'boolean' ? value : typeof value === 'string' && !value.startsWith('#') ? value : null;
    default: return cellText(field, value);
  }
}

/**
 * Returns the block with every formula cell computed, so views, filters, sorting and summaries can treat
 * formulas like stored values. Problems surface as text starting with "#", the same convention as spreadsheets.
 */
export function materialize(block: DataBlock): DataBlock {
  const formulas = block.fields.filter(field => field.type === 'formula');
  if (!formulas.length) return block;
  const byName = new Map(block.fields.map(field => [field.name, field]));
  const compiled = new Map<string, { tree: ReturnType<typeof parseFormula> | null; problem?: string; deps: string[] }>();
  for (const field of formulas) {
    try {
      const tree = parseFormula(field.formula ?? '');
      const deps = [...references(tree)];
      const missing = deps.find(name => !byName.has(name));
      compiled.set(field.id, missing ? { tree: null, problem: '#找不到字段「' + missing + '」', deps } : { tree, deps });
    } catch (error) {
      compiled.set(field.id, { tree: null, problem: (field.formula ?? '').trim() ? '#公式错误' : '', deps: [] });
    }
  }
  // Order formulas so each one runs after the formulas it reads; anything left over is a cycle.
  const order: DataField[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const cyclic = new Set<string>();
  const visit = (field: DataField): boolean => {
    if (state.get(field.id) === 'done') return true;
    if (state.get(field.id) === 'visiting') return false;
    state.set(field.id, 'visiting');
    let fine = true;
    for (const name of compiled.get(field.id)?.deps ?? []) {
      const dep = byName.get(name);
      if (dep?.type === 'formula' && !visit(dep)) fine = false;
    }
    if (!fine) cyclic.add(field.id);
    state.set(field.id, 'done');
    order.push(field);
    return fine;
  };
  formulas.forEach(visit);
  const records = block.records.map(record => {
    const values: Record<string, CellValue> = { ...record.values };
    for (const field of order) {
      const entry = compiled.get(field.id)!;
      if (cyclic.has(field.id)) { values[field.id] = '#循环引用'; continue; }
      if (!entry.tree) { values[field.id] = entry.problem || null; continue; }
      try {
        const result = evaluate(entry.tree, name => {
          const source = byName.get(name)!;
          return formulaInput(source, values[source.id]);
        });
        values[field.id] = typeof result === 'number' && !Number.isFinite(result) ? '#数值无效' : result === '' ? null : result;
      } catch (error) {
        values[field.id] = '#' + (error instanceof FormulaError ? error.message : '计算出错');
      }
    }
    return { ...record, values };
  });
  return { ...block, records };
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
