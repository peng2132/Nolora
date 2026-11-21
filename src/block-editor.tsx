import { useMemo, useRef, useState, type ComponentProps } from 'react';
import { GripVertical, ImagePlus, Plus, Search, Table2, Trash2, X } from 'lucide-react';
import { BlockImage } from './block-image';
import type { BlockImages } from './block-workspace';
import { dataViews, recordStatuses, type DataBlock, type DataRecord, type DataView, type RecordStatus } from './note-blocks';
import { IconButton } from './ui';

const statusEntries = Object.entries(recordStatuses) as [RecordStatus, string][];

function StatusSelect({ value, onChange, ...props }: {
  value: RecordStatus; onChange: (status: RecordStatus) => void;
} & Pick<ComponentProps<'select'>, 'aria-label'>) {
  return <select className={'block-control status-select is-' + value} value={value} {...props}
    onChange={event => onChange(event.target.value as RecordStatus)}>
    {statusEntries.map(([status, name]) => <option value={status} key={status}>{name}</option>)}
  </select>;
}

export function DataEditor({ draft, setDraft, loadImage, pickImage }: BlockImages & {
  draft: DataBlock;
  setDraft(update: (block: DataBlock) => DataBlock): void;
}) {
  const newRecord = useRef<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | RecordStatus>('all');
  const [sort, setSort] = useState('original');
  const [newField, setNewField] = useState<string | null>(null);
  const [dragging, setDragging] = useState<RecordStatus | null>(null);
  const records = useMemo(() => {
    const term = query.trim().toLowerCase();
    const filtered = draft.records.filter(record => (filter === 'all' || record.status === filter)
      && [record.title, ...Object.values(record.values)].some(value => value.toLowerCase().includes(term)));
    if (sort === 'original') return filtered;
    return filtered.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN', { numeric: true }) * (sort === 'name' ? 1 : -1));
  }, [draft.records, filter, query, sort]);

  function addRecord(status: RecordStatus = 'todo') {
    const id = crypto.randomUUID();
    newRecord.current = id;
    setDraft(current => ({ ...current, records: [...current.records, {
      id, title: '', status, cover: '', values: {},
    }] }));
    setFilter('all');
    setQuery('');
  }

  function editRecord(id: string, update: Partial<DataRecord>) {
    setDraft(current => ({ ...current, records: current.records.map(row => row.id === id ? { ...row, ...update } : row) }));
  }

  function titleField(record: DataRecord) {
    return <input className="block-control" aria-label="记录名称" placeholder="未命名" maxLength={180}
      ref={input => {
        if (input && newRecord.current === record.id) {
          newRecord.current = null;
          input.focus();
        }
      }} value={record.title} onChange={event => editRecord(record.id, { title: event.target.value })} />;
  }

  function removeButton(record: DataRecord) {
    return <IconButton label={'删除记录' + (record.title ? '「' + record.title + '」' : '')}
      onClick={() => setDraft(current => ({ ...current, records: current.records.filter(row => row.id !== record.id) }))}><Trash2 size={14} /></IconButton>;
  }

  function statusField(record: DataRecord) {
    return <StatusSelect aria-label="记录状态" value={record.status} onChange={status => editRecord(record.id, { status })} />;
  }

  return <div className="block-data-workspace">
    <div className="block-editor-tools data-tools">
      <div className="block-view-tabs" aria-label="数据视图">
        {Object.entries(dataViews).map(([view, name]) => <button type="button" key={view} aria-pressed={draft.view === view}
          onClick={() => setDraft(current => ({ ...current, view: view as DataView }))}>{name}</button>)}
      </div>
      <label className="block-filter"><Search size={14} /><input aria-label="筛选记录" placeholder="筛选记录"
        value={query} onChange={event => setQuery(event.target.value)} /></label>
      <select className="block-control" aria-label="筛选状态" value={filter}
        onChange={event => setFilter(event.target.value as typeof filter)}>
        <option value="all">全部状态</option>
        {statusEntries.map(([status, name]) => <option key={status} value={status}>{name}</option>)}
      </select>
      <select className="block-control" aria-label="记录排序" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="original">原顺序</option><option value="name">名称升序</option><option value="reverse">名称降序</option>
      </select>
      <button className="button" type="button" onClick={() => addRecord()}><Plus size={15} />添加记录</button>
    </div>
    <div className="block-data-content">
      {draft.view === 'grid' && <>
        <div className="table-field-tools">
          {newField === null ? <button className="text-button" type="button" onClick={() => setNewField('')}><Table2 size={14} />添加列</button>
            : <form onSubmit={event => {
              event.preventDefault();
              const name = newField.trim();
              if (!name) return;
              setDraft(current => ({ ...current, fields: [...current.fields, { id: crypto.randomUUID(), name }] }));
              setNewField(null);
            }}>
              <input className="block-control" autoFocus maxLength={60} aria-label="列名" placeholder="列名"
                value={newField} onChange={event => setNewField(event.target.value)} />
              <button className="button" type="submit" disabled={!newField.trim()}>添加</button>
              <IconButton label="取消添加列" onClick={() => setNewField(null)}><X size={15} /></IconButton>
            </form>}
        </div>
        <div className="block-edit-table">
          <table><thead><tr><th>名称</th><th>状态</th>{draft.fields.map(field => <th key={field.id}>{field.name}</th>)}<th aria-label="操作" /></tr></thead>
            <tbody>{records.map(record => <tr key={record.id}>
              <td>{titleField(record)}</td><td>{statusField(record)}</td>
              {draft.fields.map(field => <td key={field.id}><input className="block-control" aria-label={field.name} maxLength={300}
                value={Object.hasOwn(record.values, field.id) ? record.values[field.id] : ''}
                onChange={event => editRecord(record.id, { values: { ...record.values, [field.id]: event.target.value } })} /></td>)}
              <td>{removeButton(record)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
      {draft.view === 'gallery' && <div className="block-album">
        {records.map(record => <article key={record.id} className="block-album-card">
          <button className="block-album-image" type="button" aria-label={record.cover ? '更换封面' : '选择封面'}
            onClick={() => void pickImage().then(cover => { if (cover) editRecord(record.id, { cover }); })}>
            {record.cover ? <BlockImage load={loadImage} target={record.cover} alt={record.title} />
              : <><ImagePlus size={21} /><span>选择封面</span></>}
          </button>
          <div className="block-record-fields">{titleField(record)}{removeButton(record)}</div>
        </article>)}
      </div>}
      {draft.view === 'kanban' && <div className="block-board">
        {statusEntries.map(([status, name]) => {
          const column = records.filter(record => record.status === status);
          return <section key={status} className={'block-board-column' + (dragging === status ? ' drag-over' : '')}
            onDragOver={event => {
              if (!event.dataTransfer.types.includes('application/x-nolora-record')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDragging(status);
            }} onDragLeave={event => {
              if (!event.currentTarget.contains(event.relatedTarget as HTMLElement)) setDragging(null);
            }} onDrop={event => {
              const id = event.dataTransfer.getData('application/x-nolora-record');
              if (!id) return;
              event.preventDefault();
              editRecord(id, { status });
              setDragging(null);
            }}>
            <header><span className={'lane-dot is-' + status} /><strong>{name}</strong><span>{column.length}</span>
              <IconButton label={'添加' + name + '记录'} onClick={() => addRecord(status)}><Plus size={16} /></IconButton></header>
            {column.map(record => <article key={record.id} className="block-board-card">
              <div className="block-record-fields">
                <span className="record-grip" draggable onDragStart={event => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-nolora-record', record.id);
                }} onDragEnd={() => setDragging(null)} aria-hidden="true"><GripVertical size={15} /></span>
                {titleField(record)}{removeButton(record)}
              </div>
              {statusField(record)}
            </article>)}
          </section>;
        })}
      </div>}
      {!records.length && draft.view !== 'kanban' && <p className="note-block-empty">{draft.records.length ? '没有匹配的记录' : '暂无记录'}</p>}
    </div>
  </div>;
}

