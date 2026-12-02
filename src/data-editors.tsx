import { t } from './i18n';
import { useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import * as Toolbar from '@radix-ui/react-toolbar';
import { Check, GripVertical, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { composing, FieldIcon, Tag } from './data-cells';
import { checkFormula, fieldReference, functionHelp } from './data-formula';
import { fieldTypes, hasOptions, manyOptions, option, optionColors, type DataField, type FieldType, type OptionColor, type SelectOption } from './data-model';
import { modifier } from './desktop';
import { IconButton } from './ui';

/** Option list for single/multi select: filter by the typed text, Enter picks the highlighted row or creates a new option. */
export function OptionPicker({ field, selected, query, onPick, onCreate, active, setActive }: {
  field: DataField; selected: string[]; query: string;
  onPick(option: SelectOption): void; onCreate(name: string): void;
  active: number; setActive(index: number): void;
}) {
  const term = query.trim();
  const options = useMemo(() => (field.options ?? []).filter(item => item.name.toLowerCase().includes(term.toLowerCase())), [field.options, term]);
  const creatable = !!term && !(field.options ?? []).some(item => item.name === term);
  return <div className="option-picker" role="listbox" aria-label={field.name} aria-multiselectable={manyOptions(field.type)}>
    {options.map((item, index) => <div key={item.id} role="option" aria-selected={selected.includes(item.id)}
      className={index === active ? 'active' : ''} onMouseMove={() => setActive(index)}
      onMouseDown={event => event.preventDefault()} onClick={() => onPick(item)}>
      <Tag option={item} person={field.type === 'person'} />{selected.includes(item.id) && <Check size={14} className="save-check" />}
    </div>)}
    {creatable && <div role="option" aria-selected={false} className={'option-create' + (active === options.length ? ' active' : '')}
      onMouseMove={() => setActive(options.length)} onMouseDown={event => event.preventDefault()} onClick={() => onCreate(term)}>
      <Plus size={14} />{field.type === 'person' ? t('data.addMember') : t('data.createOption')}
      <Tag person={field.type === 'person'} option={{ id: '', name: term, color: optionColors[((field.options?.length ?? 0) + 1) % optionColors.length] }} />
    </div>}
    {!options.length && !creatable && <p>{field.type === 'person' ? t('data.typeNameAddMember') : t('data.typeCreateOption')}</p>}
  </div>;
}

/** Shared keyboard model for option pickers, returning the option count so callers can wrap the highlight. */
export function optionCount(field: DataField, query: string) {
  const term = query.trim();
  const count = (field.options ?? []).filter(item => item.name.toLowerCase().includes(term.toLowerCase())).length;
  return count + (term && !(field.options ?? []).some(item => item.name === term) ? 1 : 0);
}

export function pickAt(field: DataField, query: string, index: number): SelectOption | string | null {
  const term = query.trim();
  const options = (field.options ?? []).filter(item => item.name.toLowerCase().includes(term.toLowerCase()));
  if (index < options.length) return options[index] ?? null;
  return term && !(field.options ?? []).some(item => item.name === term) ? term : null;
}

function OptionColorPicker({ item, onPick }: { item: SelectOption; onPick(color: OptionColor): void }) {
  const [open, setOpen] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <button type="button" className="field-color-trigger" aria-label={[item.name, t('data.changeColor'), t(`color.${item.color}`)].join(' · ')}>
        <span className="field-option-color" data-color={item.color} />
      </button>
    </Popover.Trigger>
    <Popover.Portal><Popover.Content className="field-color-palette" aria-label={t('data.changeColor')} sideOffset={5} collisionPadding={8}
      onOpenAutoFocus={event => { event.preventDefault(); selected.current?.focus(); }}
      onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
      <Toolbar.Root aria-label={t('data.changeColor')} loop>
        {optionColors.map(color => <Toolbar.Button key={color} type="button" className="field-color-choice" title={t(`color.${color}`)}
          aria-label={t(`color.${color}`)} aria-pressed={item.color === color} ref={item.color === color ? selected : undefined}
          onClick={() => { onPick(color); setOpen(false); }}>
          <span className="field-option-color" data-color={color}>{item.color === color && <Check size={12} strokeWidth={3} />}</span>
        </Toolbar.Button>)}
      </Toolbar.Root>
    </Popover.Content></Popover.Portal>
  </Popover.Root>;
}

const typeOrder: FieldType[] = ['text', 'number', 'select', 'multi', 'person', 'date', 'checkbox', 'url', 'rating', 'progress', 'image', 'formula'];

/** Formula input with clickable field and function lists, checked as you type. */
function FormulaInput({ value, fields, onChange, problem }: { value: string; fields: DataField[]; onChange(value: string): void; problem: string | null }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [hint, setHint] = useState<string | null>(null);
  function insert(text: string, back = 0) {
    const input = area.current;
    const start = input?.selectionStart ?? value.length, end = input?.selectionEnd ?? value.length;
    const next = value.slice(0, start) + text + value.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      input?.focus();
      const caret = start + text.length - back;
      input?.setSelectionRange(caret, caret);
    });
  }
  return <div className="formula-input">
    <span>{t('data.formula')}</span>
    <textarea ref={area} rows={3} spellCheck={false} value={value} placeholder={t('formula.placeholder', {
      example: '[预算] * 1.1', condition: 'IF([进度]>=1, "完成", "进行中")',
    })}
      aria-label={t('data.formula')} aria-invalid={!!problem} onChange={event => onChange(event.target.value)} />
    <p className={'formula-status' + (problem ? ' bad' : '')} role="status">{value.trim() ? problem ?? t('data.formulaValid') : t('data.enterFormulaUseFieldNameReferenceAnother')}</p>
    <div className="formula-lists">
      <div>
        <strong>{t('data.fields')}</strong>
        <div className="formula-chips">{fields.map(field => <button type="button" key={field.id} onClick={() => insert(fieldReference(field.name))}>
          <FieldIcon type={field.type} size={12} />{field.name}
        </button>)}</div>
      </div>
      <div>
        <strong>{t('data.functions')}</strong>
        <div className="formula-functions">{Object.entries(functionHelp).filter(([name]) => name !== 'CONCAT').map(([name, [help]]) =>
          <button type="button" key={name} onMouseEnter={() => setHint(name)} onFocus={() => setHint(name)} onClick={() => insert(name + '()', 1)}>
            <code>{name}</code><span>{t(help)}</span>
          </button>)}</div>
        {hint && <p className="formula-example"><code>{functionHelp[hint][1]}</code></p>}
      </div>
    </div>
  </div>;
}

/**
 * Name, type and type-specific settings of a column, as in Feishu's field panel.
 * The draft is seeded once: give the editor a `key` per field so the table re-rendering cannot reset what was typed.
 * `suggest` lists the options a column's existing values would become, shown when it turns into a select.
 * `loss` counts the cells a change of type would empty or cut short; the change then has to be confirmed first.
 */
export function FieldEditor({ field, primary, fields = [], suggest, loss, onSave, onCancel, onDelete }: {
  field: DataField; primary?: boolean; fields?: DataField[]; suggest?: (type: FieldType) => SelectOption[];
  loss?: (draft: DataField) => number;
  onSave(field: DataField): void; onCancel(): void; onDelete?: () => void;
}) {
  const [draft, setDraft] = useState(field);
  const [dragging, setDragging] = useState<number | null>(null);
  const choices = hasOptions(draft.type);
  const options = draft.options ?? [];
  // Counted when the type, the options or the rating scale change, not on every key typed into the name.
  const lost = useMemo(() => draft.type !== field.type && loss ? loss(draft) : 0,
    [draft.type, draft.options, draft.max, field.type, loss]); // eslint-disable-line react-hooks/exhaustive-deps
  // The agreement is to losing this many cells to this type: any other outcome asks again.
  const [agreed, setAgreed] = useState<string | null>(null);
  const confirmed = !lost || agreed === draft.type + ':' + lost;
  const others = fields.filter(item => item.id !== field.id);
  const problem = draft.type === 'formula' ? checkFormula(draft.formula ?? '', new Set(others.map(item => item.name))) : null;
  // Formulas refer to fields by name, so two fields may not share one.
  const taken = others.some(item => item.name === draft.name.trim());
  const setOptions = (next: SelectOption[]) => setDraft(current => ({ ...current, options: next }));
  return <form className={'field-editor' + (draft.type === 'formula' ? ' wide' : '')} onSubmit={event => {
    event.preventDefault();
    const name = draft.name.trim();
    if (!name || taken || (draft.type === 'formula' && problem) || !confirmed) return;
    // Only the settings that belong to the chosen type are kept.
    onSave({
      id: draft.id, name, type: draft.type,
      ...(choices ? { options: options.filter(item => item.name.trim()) } : {}),
      ...((draft.type === 'number' || draft.type === 'formula') && draft.precision !== undefined ? { precision: draft.precision } : {}),
      ...(draft.type === 'rating' ? { max: draft.max ?? 5 } : {}),
      ...(draft.type === 'formula' ? { formula: draft.formula ?? '' } : {}),
    });
  }} onKeyDown={event => {
    if (composing(event)) {
      // The Enter that confirms an input-method candidate must not submit the form.
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    if (event.key === 'Escape') { event.stopPropagation(); onCancel(); }
  }}>
    <label className="field-editor-name">
      <span>{t('data.fieldName')}</span>
      <input autoFocus maxLength={60} value={draft.name} aria-invalid={taken || undefined} onChange={event => setDraft({ ...draft, name: event.target.value })}
        onFocus={event => event.target.select()} />
      {taken && <p className="field-editor-problem" role="alert">{t('data.fieldNameAlreadyExistsChooseDifferentName')}</p>}
    </label>
    <fieldset className="field-editor-types">
      <legend>{t('data.fieldType')}</legend>
      <div>{typeOrder.filter(type => !primary || (type !== 'checkbox' && type !== 'image' && type !== 'person')).map(type =>
        <button type="button" key={type} aria-pressed={draft.type === type}
          onClick={() => {
            // Start from the values already in the column, so turning text into a select keeps every cell.
            const found = hasOptions(type) && !draft.options?.length && type !== draft.type ? suggest?.(type) ?? [] : [];
            setDraft(current => ({
              ...current, type,
              ...((type === 'select' || type === 'multi') && !current.options?.length
                ? { options: found.length ? found : [option('选项 1', 0), option('选项 2', 1)] } : {}),
              ...(type === 'person' && !current.options?.length ? { options: found } : {}),
              ...(type === 'rating' ? { max: current.max ?? 5 } : {}),
              ...(type === 'formula' ? { formula: current.formula ?? '' } : {}),
            }));
          }}>
          <FieldIcon type={type} />{fieldTypes[type]}
        </button>)}</div>
    </fieldset>
    <div key={draft.type} className="field-editor-section">
      {draft.type === 'formula' && <FormulaInput value={draft.formula ?? ''} fields={others} problem={problem}
        onChange={formula => setDraft(current => ({ ...current, formula }))} />}
      {draft.type === 'formula' && <label className="field-editor-row">
        <span>{t('data.decimalPlacesForNumbers')}</span>
        <select className="block-control" value={draft.precision ?? -1}
          onChange={event => setDraft({ ...draft, precision: Number(event.target.value) < 0 ? undefined : Number(event.target.value) })}>
          <option value={-1}>{t('data.automatic')}</option>{[0, 1, 2, 3, 4].map(digits => <option key={digits} value={digits}>{digits === 0 ? t('data.integer') : t('data.decimalPlaces', { value: digits })}</option>)}
        </select>
      </label>}
      {choices && <div className="field-editor-options">
        <span>{draft.type === 'person' ? t('data.members') : t('data.options')}</span>
        {options.map((item, index) => <div key={item.id} className={'field-option' + (dragging === index ? ' dragging' : '')}
          onDragOver={event => {
            if (dragging === null || dragging === index) return;
            event.preventDefault();
            const next = [...options];
            next.splice(index, 0, ...next.splice(dragging, 1));
            setOptions(next);
            setDragging(index);
          }}>
          <span className="field-option-grip" draggable onDragStart={event => { event.dataTransfer.effectAllowed = 'move'; setDragging(index); }}
            onDragEnd={() => setDragging(null)} aria-hidden="true"><GripVertical size={14} /></span>
          <OptionColorPicker item={item} onPick={color => setOptions(options.map(entry => entry.id === item.id ? { ...entry, color } : entry))} />
          <input value={item.name} maxLength={40} aria-label={t('data.option', { value: (index + 1) })}
            onChange={event => setOptions(options.map(entry => entry.id === item.id ? { ...entry, name: event.target.value } : entry))} />
          <IconButton label={t('data.removeOption')} onClick={() => setOptions(options.filter(entry => entry.id !== item.id))}><Trash2 size={13} /></IconButton>
        </div>)}
        <button type="button" className="text-button field-option-add"
          onClick={() => setOptions([...options, option(draft.type === 'person' ? t('data.member', { count: (options.length + 1) }) : t('data.optionLabel', { count: (options.length + 1) }), options.length)])}>
          <Plus size={14} />{draft.type === 'person' ? t('data.addMember') : t('data.addOption')}
        </button>
      </div>}
      {draft.type === 'number' && <label className="field-editor-row">
        <span>{t('data.decimalPlacesLabel')}</span>
        <select className="block-control" value={draft.precision ?? -1}
          onChange={event => setDraft({ ...draft, precision: Number(event.target.value) < 0 ? undefined : Number(event.target.value) })}>
          <option value={-1}>{t('data.automatic')}</option>{[0, 1, 2, 3, 4].map(digits => <option key={digits} value={digits}>{digits === 0 ? t('data.integer') : t('data.decimalPlaces', { value: digits })}</option>)}
        </select>
      </label>}
      {draft.type === 'rating' && <label className="field-editor-row">
        <span>{t('data.maximumRating')}</span>
        <select className="block-control" value={draft.max ?? 5} onChange={event => setDraft({ ...draft, max: Number(event.target.value) })}>
          {[3, 5, 10].map(max => <option key={max} value={max}>{t('data.stars', { count: max })}</option>)}
        </select>
      </label>}
    </div>
    {lost > 0 && <div className="field-editor-loss" role="alert">
      <TriangleAlert size={15} aria-hidden="true" />
      <p>{t('data.confirmConversion', { type: fieldTypes[draft.type], count: lost, shortcut: modifier + ' Z' })}</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => setAgreed(event.target.checked ? draft.type + ':' + lost : null)} />{t('data.iUnderstandConvertAnyway')}</label>
    </div>}
    <footer>
      {onDelete && !primary && <button type="button" className="field-editor-delete" onClick={onDelete}><Trash2 size={14} />{t('data.deleteField')}</button>}
      <button type="button" className="button" onClick={onCancel}>{t('common.cancel')}</button>
      <button type="submit" className="button primary" disabled={!draft.name.trim() || taken || !!problem || !confirmed}>{t('common.ok')}</button>
    </footer>
  </form>;
}
