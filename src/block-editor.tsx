import { t } from './i18n';
import { useLocale } from './i18n/use-locale';
import { Fragment, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowUpDown, CalendarDays, ChevronDown, Columns3, Eye, EyeOff, Filter, Image as ImageIcon, LayoutGrid, Plus, Rows3, Table2,
} from 'lucide-react';
import { CloseIcon, CopyIcon, OutlineIcon, RenameIcon, SearchIcon, TrashIcon } from './icons';
import { useCommitOnSave, type BlockImages } from './block-workspace';
import { composing, FieldIcon } from './data-cells';
import { useToday } from './use-today';
import { usePresence, useSlidingIndicator } from './motion';
import { DataGrid, type Notify, type Update, type ViewUpdate } from './data-grid';
import {
  filterOperators, hasOptions, materialize, needsValue, newView, operatorsFor, passesFilters, prefillValues, rowHeights, uid, viewRecords, viewTypes,
  type DataBlock, type DataField, type DataRecord, type DataViewConfig, type FilterRule, type RowHeight, type ViewType,
} from './data-model';
import { DataCalendar, DataGallery, DataKanban, MonthlyReport, RecordDrawer } from './data-views';
import { ContextMenu, ContextMenuContent, Menu, MenuContent, MenuItem } from './ui';
import './data.css';

const viewIcons: Record<ViewType, typeof Table2> = { grid: Table2, kanban: Columns3, gallery: LayoutGrid, calendar: CalendarDays };

function ToolButton({ icon, label, count, children, width = 360 }: { icon: ReactNode; label: string; count?: number; children: ReactNode; width?: number }) {
  return <Popover.Root>
    <Popover.Trigger asChild>
      <button type="button" className={'data-tool' + (count ? ' active' : '')}>{icon}{label}{count ? <span className="data-tool-count">{count}</span> : null}</button>
    </Popover.Trigger>
    <Popover.Portal><Popover.Content className="popover data-tool-panel" align="start" sideOffset={6} collisionPadding={12} style={{ width }}>
      {children}
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

function FieldSelect({ fields, value, onChange, label }: { fields: DataField[]; value: string; onChange(id: string): void; label: string }) {
  return <select className="block-control" aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
    {fields.map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
  </select>;
}

function FilterPanel({ block, view, updateView }: { block: DataBlock; view: DataViewConfig; updateView: ViewUpdate }) {
  const set = (index: number, rule: Partial<FilterRule>, group?: string) => updateView(current => ({
    ...current, filters: current.filters.map((item, i) => i === index ? { ...item, ...rule } : item),
  }), group);
  return <div className="rule-panel">
    <p className="rule-title">{view.filters.length ? t('data.setFilters') : t('data.noFiltersYet')}</p>
    {view.filters.map((rule, index) => {
      const field = block.fields.find(item => item.id === rule.field)!;
      return <div key={index} className="rule-row">
        {index === 0 ? <span className="rule-join">{t('data.where')}</span> : index === 1
          ? <select className="block-control rule-join" aria-label={t('data.matchConditions')} value={view.match}
            onChange={event => updateView(current => ({ ...current, match: event.target.value as 'all' | 'any' }))}>
            <option value="all">{t('data.and')}</option><option value="any">{t('data.or')}</option>
          </select> : <span className="rule-join">{view.match === 'all' ? t('data.and') : t('data.or')}</span>}
        <FieldSelect label={t('data.filterField')} fields={block.fields} value={rule.field}
          onChange={id => set(index, { field: id, operator: operatorsFor(block.fields.find(item => item.id === id)!.type)[0], value: undefined })} />
        <select className="block-control" aria-label={t('data.condition')} value={rule.operator}
          onChange={event => set(index, { operator: event.target.value as FilterRule['operator'] })}>
          {operatorsFor(field.type).map(operator => <option key={operator} value={operator}>{filterOperators[operator]}</option>)}
        </select>
        {needsValue(rule.operator) && (hasOptions(field.type)
          ? <select className="block-control" aria-label={t('data.value')} value={rule.value ?? ''} onChange={event => set(index, { value: event.target.value })}>
            <option value="">{t('data.chooseOption')}</option>
            {field.options?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          : <input className="block-control" aria-label={t('data.value')} type={field.type === 'date' ? 'date' : 'text'} placeholder={t('data.enterValue')}
            value={rule.value ?? ''} onChange={event => set(index, { value: event.target.value }, 'filter-value:' + index)} />)}
        <button type="button" className="rule-remove" aria-label={t('data.removeCondition')}
          onClick={() => updateView(current => ({ ...current, filters: current.filters.filter((_, i) => i !== index) }))}><CloseIcon size={14} /></button>
      </div>;
    })}
    <button type="button" className="text-button rule-add" onClick={() => updateView(current => ({
      ...current, filters: [...current.filters, { field: block.fields[0].id, operator: operatorsFor(block.fields[0].type)[0] }],
    }))}><Plus size={14} />{t('data.addCondition')}</button>
  </div>;
}

function SortPanel({ block, view, updateView }: { block: DataBlock; view: DataViewConfig; updateView: ViewUpdate }) {
  return <div className="rule-panel">
    <p className="rule-title">{view.sorts.length ? t('data.sortRules') : t('data.noSortRulesYet')}</p>
    {view.sorts.map((rule, index) => <div key={index} className="rule-row">
      <FieldSelect label={t('data.sortField')} fields={block.fields} value={rule.field}
        onChange={id => updateView(current => ({ ...current, sorts: current.sorts.map((item, i) => i === index ? { ...item, field: id } : item) }))} />
      <select className="block-control" aria-label={t('data.order')} value={rule.descending ? 'desc' : 'asc'}
        onChange={event => updateView(current => ({ ...current, sorts: current.sorts.map((item, i) => i === index ? { ...item, descending: event.target.value === 'desc' } : item) }))}>
        <option value="asc">{t('data.ascendingZ')}</option><option value="desc">{t('data.descendingZ')}</option>
      </select>
      <button type="button" className="rule-remove" aria-label={t('data.removeSort')}
        onClick={() => updateView(current => ({ ...current, sorts: current.sorts.filter((_, i) => i !== index) }))}><CloseIcon size={14} /></button>
    </div>)}
    <button type="button" className="text-button rule-add" onClick={() => updateView(current => ({
      ...current, sorts: [...current.sorts, { field: block.fields.find(field => !current.sorts.some(rule => rule.field === field.id))?.id ?? block.fields[0].id }],
    }))}><Plus size={14} />{t('data.addSort')}</button>
  </div>;
}

function FieldsPanel({ block, view, updateView }: { block: DataBlock; view: DataViewConfig; updateView: ViewUpdate }) {
  return <div className="fields-panel">
    <p className="rule-title">{t('data.fieldsVisibleInView')}</p>
    {block.fields.map((field, index) => {
      const hidden = view.hidden.includes(field.id);
      return <button key={field.id} type="button" className="fields-panel-row" disabled={index === 0} aria-pressed={!hidden}
        onClick={() => updateView(current => ({ ...current, hidden: hidden ? current.hidden.filter(id => id !== field.id) : [...current.hidden, field.id] }))}>
        <FieldIcon type={field.type} /><span>{field.name}</span>{hidden ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>;
    })}
    <div className="fields-panel-actions">
      <button type="button" className="text-button" onClick={() => updateView(current => ({ ...current, hidden: [] }))}>{t('data.showAll')}</button>
      <button type="button" className="text-button" onClick={() => updateView(current => ({ ...current, hidden: block.fields.slice(1).map(field => field.id) }))}>{t('data.hideAll')}</button>
    </div>
  </div>;
}

function ViewTab({ view, active, onSelect, onRename, onCopy, onDelete, removable }: {
  view: DataViewConfig; active: boolean; onSelect(): void; onRename(name: string): void; onCopy(): void; onDelete(): void; removable: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const rename = useRef<HTMLInputElement>(null);
  useCommitOnSave(() => { const name = rename.current?.value.trim(); if (name) onRename(name); });
  const Icon = viewIcons[view.type];
  if (renaming) return <input ref={rename} className="view-tab-rename" autoFocus defaultValue={view.name} maxLength={30} aria-label={t('data.viewName')}
    onFocus={event => event.target.select()}
    onBlur={event => { if (event.target.value.trim()) onRename(event.target.value.trim()); setRenaming(false); }}
    onKeyDown={event => {
      // The Enter or Escape that ends an input-method composition belongs to the candidate list, not to the rename.
      if (composing(event)) return;
      if (event.key === 'Enter') (event.target as HTMLInputElement).blur();
      if (event.key === 'Escape') setRenaming(false);
    }} />;
  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild>
      <button type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} className="view-tab" onClick={onSelect}
        onDoubleClick={() => setRenaming(true)}
        onKeyDown={event => {
          if (event.key === 'F2') { event.preventDefault(); setRenaming(true); return; }
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          const tabs = [...(event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('.view-tab') ?? [])];
          const next = tabs[(tabs.indexOf(event.currentTarget) + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
          if (!next || next === event.currentTarget) return;
          event.preventDefault();
          next.focus();
          next.click();
        }}>
        <Icon size={15} />{view.name}
      </button>
    </ContextMenu.Trigger>
    <ContextMenuContent label={t('data.viewMenu')}>
      <MenuItem context icon={<RenameIcon size={15} />} onSelect={() => setRenaming(true)}>{t('data.renameView')}</MenuItem>
      <MenuItem context icon={<CopyIcon size={15} />} onSelect={onCopy}>{t('data.duplicateView')}</MenuItem>
      {removable && <MenuItem context danger icon={<TrashIcon size={15} />} onSelect={onDelete}>{t('data.deleteView')}</MenuItem>}
    </ContextMenuContent>
  </ContextMenu.Root>;
}

/**
 * Undo history for the table. Each edit is one step, so undo takes back one cell entry and not a burst of them.
 * Updates made in the same instant (a new option plus the cell using it) share a step, as do updates carrying the
 * same group name within a short pause (a slider drag, typing a filter value).
 */
function useHistory(setDraft: (update: (block: DataBlock) => DataBlock) => void) {
  const past = useRef<DataBlock[]>([]);
  const future = useRef<DataBlock[]>([]);
  const last = useRef<{ group?: string; at: number }>({ at: 0 });
  /** Counts history changes, so an "undo" offered for one step is withdrawn once another step exists. */
  const version = useRef(0);
  const update: Update = useCallback((change, group) => setDraft(current => {
    const next = change(current);
    if (next === current || group === false) return next;
    const now = performance.now();
    const joins = group === undefined ? last.current.group === undefined && now - last.current.at < 40
      : last.current.group === group && now - last.current.at < 1200;
    if (!joins) {
      past.current.push(current);
      if (past.current.length > 100) past.current.shift();
      version.current++;
    }
    last.current = { group, at: now };
    future.current = [];
    return next;
  }), [setDraft]);
  const step = useCallback((back: boolean) => setDraft(current => {
    const from = back ? past.current : future.current, to = back ? future.current : past.current;
    const target = from.pop();
    if (!target) return current;
    to.push(current);
    last.current = { at: 0 };
    version.current++;
    return target;
  }), [setDraft]);
  const undo = useCallback(() => step(true), [step]);
  const redo = useCallback(() => step(false), [step]);
  return { update, undo, redo, version };
}

export function DataEditor({ draft, setDraft, loadImage, pickImage }: BlockImages & {
  draft: DataBlock;
  setDraft(update: (block: DataBlock) => DataBlock): void;
}) {
  const locale = useLocale();
  const { update, undo, redo, version } = useHistory(setDraft);
  // Views read formula results; edits always go through `update` on the stored block.
  // Formulas depend on fields, records and the date: switching tabs or resizing a column does not recompute them.
  const day = useToday();
  const computed = useMemo(() => materialize(draft).records, [draft.fields, draft.records, day, locale]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => computed === draft.records ? draft : { ...draft, records: computed }, [draft, computed]);
  const images = useMemo(() => ({ loadImage, pickImage }), [loadImage, pickImage]);
  const view = draft.views.find(item => item.id === draft.active) ?? draft.views[0];
  const [query, setQuery] = useState('');
  // The box follows every keystroke; filtering a large table follows when the browser has time.
  // Clearing applies at once: "添加记录" clears the search and the new row has to be in the rows it then selects.
  const deferred = useDeferredValue(query);
  const term = query.trim() ? deferred : '';
  const [notice, setNotice] = useState<{ text: string; step: number | null } | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const notify: Notify = useCallback((text, undoable) => {
    window.clearTimeout(noticeTimer.current);
    setNotice({ text, step: undoable ? version.current : null });
    noticeTimer.current = window.setTimeout(() => setNotice(null), undoable ? 8000 : 4500);
  }, [version]);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [stepDir, setStepDir] = useState<'up' | 'down' | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const viewsRef = useRef<HTMLDivElement>(null);
  const viewIndicator = useSlidingIndicator(viewsRef, '.view-tab[aria-selected="true"]', [view.id, draft.views.length]);
  // Only what decides the rows is listed: a new column width makes a new view object but the same rows.
  const rows = useMemo(() => viewRecords(shown, view, term),
    [shown.fields, shown.records, view.filters, view.match, view.sorts, term]); // eslint-disable-line react-hooks/exhaustive-deps
  const updateView: ViewUpdate = useCallback((change, group) => update(current => ({
    ...current, views: current.views.map(item => item.id === (current.views.find(entry => entry.id === current.active) ?? current.views[0]).id ? change(item) : item),
  }), group), [update]);
  const record = expanded ? shown.records.find(item => item.id === expanded) : undefined;
  const position = record ? rows.findIndex(item => item.id === record.id) : -1;
  const drawerPresence = usePresence(!!record, 150);
  const lastRecord = useRef<{ record: NonNullable<typeof record>; index: number; total: number } | null>(null);
  if (record) lastRecord.current = { record, index: Math.max(0, position), total: rows.length };

  useEffect(() => { if (expanded && !record) setExpanded(null); }, [expanded, record]);

  const openRecord = useCallback((id: string) => {
    setStepDir(null);
    setExpanded(id);
  }, []);

  function addView(type: ViewType) {
    const created = newView(type, draft.fields, viewTypes[type] + (draft.views.filter(item => item.type === type).length ? ' ' + (draft.views.filter(item => item.type === type).length + 1) : ''));
    update(current => ({ ...current, views: [...current.views, created], active: created.id }));
  }

  function addRecord() {
    // Filled in from the view's "等于" filters, the way a row added inside the grid is, so it shows up where it was added.
    const record: DataRecord = { id: uid(), values: prefillValues(shown, view) };
    update(current => ({ ...current, records: [...current.records, record] }));
    setQuery('');
    if (view.type !== 'grid') openRecord(record.id);
    else setFresh(record.id);
    if (!passesFilters(shown, view, record)) notify(t('data.newRecordHiddenByCurrentFiltersClear'));
  }

  const imageFields = draft.fields.filter(field => field.type === 'image');
  const selectFields = draft.fields.filter(field => field.type === 'select');
  const dateFields = draft.fields.filter(field => field.type === 'date');
  const groupField = draft.fields.find(field => field.id === view.group);
  const stackField = selectFields.find(field => field.id === view.stack);
  const dateField = dateFields.find(field => field.id === view.date);
  const coverField = imageFields.find(field => field.id === view.cover);

  return <div className="block-data-workspace data-workspace" onKeyDownCapture={event => {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' || composing(event)) return;
    const target = event.target as HTMLElement;
    const typing = target.matches('input, textarea') && !(target.classList.contains('grid-keys') && !target.classList.contains('editing'));
    if (typing) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.shiftKey) redo(); else undo();
  }}>
    <div className="data-views sliding-indicator-track" role="tablist" aria-label={t('common.view')} ref={viewsRef}
      data-indicator-ready={viewIndicator.ready || undefined}>
      <span className="sliding-indicator view-tab-underline" aria-hidden="true"
        data-ready={viewIndicator.ready || undefined} data-animated={viewIndicator.animated || undefined}
        style={viewIndicator.style} />
      {draft.views.map(item => <ViewTab key={item.id} view={item} active={item.id === view.id} removable={draft.views.length > 1}
        onSelect={() => update(current => current.active === item.id ? current : { ...current, active: item.id }, false)}
        onRename={name => update(current => name === item.name ? current
          : { ...current, views: current.views.map(entry => entry.id === item.id ? { ...entry, name } : entry) })}
        onCopy={() => {
          const copy = { ...structuredClone(item), id: uid(), name: item.name + ' 副本' };
          update(current => ({ ...current, views: [...current.views, copy], active: copy.id }));
        }}
        onDelete={() => {
          update(current => {
            const views = current.views.filter(entry => entry.id !== item.id);
            return views.length ? { ...current, views, active: current.active === item.id ? views[0].id : current.active } : current;
          });
          notify(t('data.viewDeleted', { name: item.name }), true);
        }} />)}
      <Menu.Root>
        <Menu.Trigger asChild><button type="button" className="view-add" aria-label={t('data.addView')}><Plus size={15} /></button></Menu.Trigger>
        <MenuContent align="start">
          <MenuItem icon={<Table2 size={15} />} onSelect={() => addView('grid')}>{t('data.tableView')}</MenuItem>
          <MenuItem icon={<Columns3 size={15} />} onSelect={() => addView('kanban')}>{t('data.kanbanView')}</MenuItem>
          <MenuItem icon={<LayoutGrid size={15} />} onSelect={() => addView('gallery')}>{t('data.galleryView')}</MenuItem>
          <MenuItem icon={<CalendarDays size={15} />} onSelect={() => addView('calendar')}>{t('data.calendarView')}</MenuItem>
        </MenuContent>
      </Menu.Root>
    </div>
    <div className="data-toolbar">
      <button type="button" className="button primary data-add" onClick={addRecord}><Plus size={15} />{t('data.addRecord')}</button>
      <span className="data-toolbar-divider" />
      <ToolButton icon={<EyeOff size={15} />} label={t('data.fields')} count={view.hidden.length} width={260}>
        <FieldsPanel block={draft} view={view} updateView={updateView} />
      </ToolButton>
      <ToolButton icon={<Filter size={15} />} label={t('data.filter')} count={view.filters.length} width={520}>
        <FilterPanel block={draft} view={view} updateView={updateView} />
      </ToolButton>
      {view.type === 'grid' && <ToolButton icon={<OutlineIcon size={15} />} label={groupField ? t('data.groupedBy', { name: groupField.name }) : t('data.group')} count={groupField ? 1 : 0} width={280}>
        <div className="rule-panel">
          <p className="rule-title">{t('data.groupByField')}</p>
          <select className="block-control" aria-label={t('data.groupingField')} value={view.group ?? ''}
            onChange={event => updateView(current => ({ ...current, group: event.target.value || undefined }))}>
            <option value="">{t('data.noGrouping')}</option>
            {draft.fields.filter(field => field.type !== 'image').map(field => <option key={field.id} value={field.id}>{field.name}</option>)}
          </select>
        </div>
      </ToolButton>}
      <ToolButton icon={<ArrowUpDown size={15} />} label={t('nav.sort')} count={view.sorts.length} width={420}>
        <SortPanel block={draft} view={view} updateView={updateView} />
      </ToolButton>
      {view.type === 'kanban' && selectFields.length > 0 && <Menu.Root>
        <Menu.Trigger asChild>
          <button type="button" className="data-tool data-tool-select" aria-label={t('data.kanbanGroupingField')}>
            <Columns3 size={15} />
            <span className="data-tool-label">{t('data.kanbanGroups')}</span>
            <strong className="data-tool-value">{stackField?.name ?? t('data.chooseField')}</strong>
            <ChevronDown size={13} className="data-tool-chevron" />
          </button>
        </Menu.Trigger>
        <MenuContent align="start">
          {selectFields.map(field => <MenuItem key={field.id} selected={view.stack === field.id}
            onSelect={() => updateView(current => ({ ...current, stack: field.id }))}>{field.name}</MenuItem>)}
        </MenuContent>
      </Menu.Root>}
      {view.type === 'calendar' && <Menu.Root>
        <Menu.Trigger asChild>
          <button type="button" className="data-tool data-tool-select" aria-label={t('data.calendarDateField')}>
            <CalendarDays size={15} />
            <span className="data-tool-label">{t('data.dateField')}</span>
            <strong className="data-tool-value">{dateField?.name ?? t('data.chooseField')}</strong>
            <ChevronDown size={13} className="data-tool-chevron" />
          </button>
        </Menu.Trigger>
        <MenuContent align="start">
          {dateFields.length ? dateFields.map(field => <MenuItem key={field.id} selected={view.date === field.id}
            onSelect={() => updateView(current => ({ ...current, date: field.id }))}>{field.name}</MenuItem>)
            : <MenuItem disabled>{t('data.noDateFields')}</MenuItem>}
        </MenuContent>
      </Menu.Root>}
      {view.type === 'grid' && <Menu.Root>
        <Menu.Trigger asChild><button type="button" className="data-tool"><Rows3 size={15} />{t('data.rowHeight')}</button></Menu.Trigger>
        <MenuContent align="start">
          {(Object.entries(rowHeights) as [RowHeight, string][]).map(([value, label]) => <MenuItem key={value}
            selected={(view.rowHeight ?? 'medium') === value} onSelect={() => updateView(current => ({ ...current, rowHeight: value }))}>{label}</MenuItem>)}
        </MenuContent>
      </Menu.Root>}
      {(view.type === 'kanban' || view.type === 'gallery') && <Menu.Root>
        <Menu.Trigger asChild>
          <button type="button" className="data-tool data-tool-select" aria-label={t('data.coverField')}>
            <ImageIcon size={15} />
            <span className="data-tool-label">{t('data.cover')}</span>
            <strong className="data-tool-value">{coverField?.name ?? t('data.noCoverLabel')}</strong>
            <ChevronDown size={13} className="data-tool-chevron" />
          </button>
        </Menu.Trigger>
        <MenuContent align="start">
          <MenuItem selected={!view.cover} onSelect={() => updateView(current => ({ ...current, cover: undefined }))}>{t('data.noCoverLabel')}</MenuItem>
          {imageFields.map(field => <MenuItem key={field.id} selected={view.cover === field.id}
            onSelect={() => updateView(current => ({ ...current, cover: field.id }))}>{field.name}</MenuItem>)}
          {!imageFields.length && <MenuItem onSelect={() => {
            const field: DataField = { id: uid(), name: '封面', type: 'image' };
            update(current => ({ ...current, fields: [...current.fields, field] }));
            updateView(current => ({ ...current, cover: field.id }));
          }}>{t('data.newImageField')}</MenuItem>}
        </MenuContent>
      </Menu.Root>}
      {dateFields.length > 0 && <MonthlyReport key={view.id} fields={dateFields} initialField={dateField?.id}
        primary={draft.fields[0]} rows={rows} onExpand={openRecord} />}
      <label className="data-search">
        <SearchIcon size={14} />
        <input aria-label={t('data.searchRecords')} placeholder={t('data.search')} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && !composing(event)) setQuery(''); }} />
        {query && <button type="button" aria-label={t('data.clearSearch')} onClick={() => setQuery('')}><CloseIcon size={13} /></button>}
      </label>
    </div>
    {(view.filters.length > 0 || term.trim()) && <div className="data-filter-summary">
      <div className="data-filter-chips">
        {view.filters.map((rule, index) => {
          const field = draft.fields.find(item => item.id === rule.field)!;
          const value = hasOptions(field.type) ? field.options?.find(item => item.id === rule.value)?.name : rule.value;
          const label = [field.name, filterOperators[rule.operator], needsValue(rule.operator) ? value || '…' : ''].filter(Boolean).join(' ');
          return <Fragment key={index}>
            {index > 0 && <span className="filter-join">{t(view.match === 'all' ? 'data.and' : 'data.or')}</span>}
            <button type="button" className="data-filter-chip" aria-label={t('data.removeNamedFilter', { filter: label })} title={label}
              onClick={() => updateView(current => ({ ...current, filters: current.filters.filter((_, at) => at !== index) }))}>
              <span>{label}</span><CloseIcon size={12} />
            </button>
          </Fragment>;
        })}
      </div>
      <span className="filter-record-count" role="status">{t('data.visibleRecordCount', { shown: rows.length, total: draft.records.length })}</span>
    </div>}
    <div className={'data-stage' + (record ? ' with-drawer' : '')}>
      <div className="data-stage-main">
        <div key={view.id + ':' + view.type} className="data-view-stage">
          {view.type === 'grid' && <DataGrid block={shown} view={view} rows={rows} search={term} update={update} updateView={updateView} images={images} onExpand={openRecord}
            focusRow={fresh} onFocused={() => setFresh(null)} notify={notify} />}
          {view.type === 'kanban' && <DataKanban block={shown} view={view} rows={rows} update={update} updateView={updateView} images={images} onExpand={openRecord} notify={notify} />}
          {view.type === 'gallery' && <DataGallery block={shown} view={view} rows={rows} update={update} images={images} onExpand={openRecord} />}
          {view.type === 'calendar' && <DataCalendar block={shown} view={view} rows={rows} day={day} update={update} updateView={updateView} onExpand={openRecord} notify={notify} />}
        </div>
        {!rows.length && view.type === 'grid' && (query || view.filters.length > 0) && draft.records.length > 0 &&
          <p className="data-no-match">{t('data.noMatchingRecords')}</p>}
        {notice && <div className="data-notice" role="status">
          <span>{notice.text}</span>
          {notice.step === version.current && <button type="button" className="data-notice-undo" onClick={() => { undo(); setNotice(null); }}>{t('common.undo')}</button>}
          <button type="button" className="data-notice-close" aria-label={t('app.dismissNotification')} onClick={() => setNotice(null)}><CloseIcon size={13} /></button>
        </div>}
      </div>
      {drawerPresence.mounted && lastRecord.current && <RecordDrawer
        block={shown}
        record={record ?? lastRecord.current.record}
        update={update}
        images={images}
        notify={notify}
        state={drawerPresence.state}
        stepDir={stepDir}
        position={{ index: record ? Math.max(0, position) : lastRecord.current.index, total: record ? rows.length : lastRecord.current.total }}
        onStep={delta => {
          const next = rows[position + delta];
          if (next) {
            setStepDir(delta < 0 ? 'up' : 'down');
            setExpanded(next.id);
          }
        }}
        onClose={() => setExpanded(null)} />}
    </div>
  </div>;
}
