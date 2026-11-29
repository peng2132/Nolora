import { useLayoutEffect, useState } from 'react';
import { BlockWorkspace } from './block-workspace';
import type { DataBlock, DataField, DataRecord } from './data-model';
import type { GraphBlock, NoteBlock } from './note-blocks';
import { TooltipProvider } from './ui';
import './styles.css';
import './settings.css';
import './blocks.css';

type PreviewKind = 'board' | 'mind' | 'data';

function monthDay(day: number) {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}-${String(day).padStart(2, '0')}`;
}

function createBoardFixture(): GraphBlock {
  return {
    version: 1,
    kind: 'board',
    nodes: [
      { id: 'b1', label: '需求收集', shape: 'terminal', x: 60, y: 120 },
      { id: 'b2', label: '方案原型', shape: 'process', x: 280, y: 120 },
      { id: 'b3', label: '评审通过？', shape: 'decision', x: 510, y: 120 },
      {
        id: 'b4',
        label: '注意动效克制\n保持 60fps',
        shape: 'note',
        x: 268,
        y: 230,
        style: { fill: '#fef3c7' },
      },
      { id: 'b5', label: '交互流程草图', shape: 'text', x: 60, y: 48 },
    ],
    edges: [
      { id: 'be1', source: 'b1', target: 'b2', sourcePort: 'right', targetPort: 'left', route: 'elbow', arrows: 'end' },
      { id: 'be2', source: 'b2', target: 'b3', sourcePort: 'right', targetPort: 'left', route: 'curve', arrows: 'end', label: '送审' },
      { id: 'be3', source: 'b2', target: 'b4', sourcePort: 'bottom', targetPort: 'top', route: 'straight', arrows: 'none', style: { dashed: true } },
    ],
  };
}

function createMindFixture(): GraphBlock {
  return {
    version: 1,
    kind: 'mind',
    nodes: [
      { id: 'start', label: 'Nolora 2.0 架构', shape: 'process', x: 0, y: 0, topic: { layout: 'both' } },
      {
        id: 'm1',
        label: '动效系统',
        shape: 'process',
        x: 220,
        y: -120,
        topic: { color: '#3b82f6', boundary: { label: '核心体验' } },
      },
      {
        id: 'm1_1',
        label: '弹簧曲线与节奏',
        shape: 'process',
        x: 420,
        y: -160,
        topic: { marker: 'p1', todo: 'done', tags: ['核心', '规范'] },
      },
      {
        id: 'm1_2',
        label: '滑动指示器',
        shape: 'process',
        x: 420,
        y: -90,
        topic: { marker: 'star', todo: 'open', note: '统一复用 CSS 变量 --ease-out 与 140ms 时长。' },
      },
      { id: 'm1_3', label: '减弱动态支持', shape: 'process', x: 420, y: -20, topic: { todo: 'done' } },
      { id: 'm2', label: '画板与导图', shape: 'process', x: 220, y: 60, topic: { color: '#10b981' } },
      { id: 'm2_1', label: '图形选择与连线', shape: 'process', x: 420, y: 20, topic: { marker: 'idea' } },
      { id: 'm2_2', label: '大纲联动定位', shape: 'process', x: 420, y: 90, topic: { tags: ['导图'] } },
      {
        id: 'm3',
        label: '多维表格',
        shape: 'process',
        x: -220,
        y: 0,
        topic: { color: '#f59e0b', summary: '四大视图联动' },
      },
      { id: 'm3_1', label: '表格与看板视图', shape: 'process', x: -420, y: -40, topic: { marker: 'p2', todo: 'open' } },
      { id: 'm3_2', label: '日历与画册视图', shape: 'process', x: -420, y: 30, topic: { link: 'https://nolora.app' } },
    ],
    edges: [
      { source: 'start', target: 'm1', branch: true },
      { source: 'm1', target: 'm1_1', branch: true },
      { source: 'm1', target: 'm1_2', branch: true },
      { source: 'm1', target: 'm1_3', branch: true },
      { source: 'start', target: 'm2', branch: true },
      { source: 'm2', target: 'm2_1', branch: true },
      { source: 'm2', target: 'm2_2', branch: true },
      { source: 'start', target: 'm3', branch: true },
      { source: 'm3', target: 'm3_1', branch: true },
      { source: 'm3', target: 'm3_2', branch: true },
      {
        id: 'rel1',
        source: 'm1_2',
        target: 'm3_1',
        branch: false,
        route: 'curve',
        arrows: 'end',
        label: '复用指示器',
        style: { dashed: true },
      },
    ],
  };
}

function createDataFixture(): DataBlock {
  const fields: DataField[] = [
    { id: 'f_name', name: '名称', type: 'text' },
    {
      id: 'f_status',
      name: '状态',
      type: 'select',
      options: [
        { id: 's_todo', name: '待处理', color: 'gray' },
        { id: 's_doing', name: '进行中', color: 'blue' },
        { id: 's_done', name: '已完成', color: 'green' },
      ],
    },
    {
      id: 'f_priority',
      name: '优先级',
      type: 'select',
      options: [
        { id: 'p_high', name: '高', color: 'red' },
        { id: 'p_mid', name: '中', color: 'orange' },
        { id: 'p_low', name: '低', color: 'blue' },
      ],
    },
    {
      id: 'f_tags',
      name: '标签',
      type: 'multi',
      options: [
        { id: 't_ux', name: '交互', color: 'purple' },
        { id: 't_motion', name: '动效', color: 'pink' },
        { id: 't_visual', name: '视觉', color: 'teal' },
        { id: 't_perf', name: '性能', color: 'yellow' },
      ],
    },
    {
      id: 'f_owner',
      name: '负责人',
      type: 'person',
      options: [
        { id: 'u_lin', name: '林澈', color: 'blue' },
        { id: 'u_zhou', name: '周原', color: 'green' },
        { id: 'u_su', name: '苏禾', color: 'purple' },
      ],
    },
    { id: 'f_progress', name: '进度', type: 'progress' },
    { id: 'f_rating', name: '评分', type: 'rating', max: 5 },
    { id: 'f_budget', name: '预算', type: 'number', precision: 0 },
    { id: 'f_taxed', name: '含税估算', type: 'formula', formula: '[预算] * 1.1', precision: 1 },
    { id: 'f_date', name: '截止日期', type: 'date' },
    { id: 'f_done', name: '已确认', type: 'checkbox' },
  ];

  const records: DataRecord[] = [
    {
      id: 'r1',
      values: {
        f_name: '侧边栏折叠与切换动效',
        f_status: 's_done',
        f_priority: 'p_high',
        f_tags: ['t_ux', 't_motion'],
        f_owner: ['u_lin'],
        f_progress: 1,
        f_rating: 5,
        f_budget: 2400,
        f_date: monthDay(4),
        f_done: true,
      },
    },
    {
      id: 'r2',
      values: {
        f_name: '画板图形挑选器交互打磨',
        f_status: 's_doing',
        f_priority: 'p_high',
        f_tags: ['t_ux', 't_visual'],
        f_owner: ['u_zhou'],
        f_progress: 0.72,
        f_rating: 4,
        f_budget: 3600,
        f_date: monthDay(9),
        f_done: false,
      },
    },
    {
      id: 'r3',
      values: {
        f_name: '多维表格滑动指示条与抽屉',
        f_status: 's_doing',
        f_priority: 'p_mid',
        f_tags: ['t_motion', 't_perf'],
        f_owner: ['u_su'],
        f_progress: 0.65,
        f_rating: 4,
        f_budget: 1800,
        f_date: monthDay(12),
        f_done: false,
      },
    },
    {
      id: 'r4',
      values: {
        f_name: '思维导图分支折叠与大纲同步',
        f_status: 's_todo',
        f_priority: 'p_high',
        f_tags: ['t_ux', 't_motion'],
        f_owner: ['u_lin', 'u_zhou'],
        f_progress: 0.25,
        f_rating: 5,
        f_budget: 4200,
        f_date: monthDay(15),
        f_done: false,
      },
    },
    {
      id: 'r5',
      values: {
        f_name: '深色模式对比度校准',
        f_status: 's_done',
        f_priority: 'p_mid',
        f_tags: ['t_visual'],
        f_owner: ['u_su'],
        f_progress: 1,
        f_rating: 4,
        f_budget: 1500,
        f_date: monthDay(19),
        f_done: true,
      },
    },
    {
      id: 'r6',
      values: {
        f_name: '看板拖拽排序帧率验证',
        f_status: 's_doing',
        f_priority: 'p_mid',
        f_tags: ['t_perf', 't_motion'],
        f_owner: ['u_zhou'],
        f_progress: 0.5,
        f_rating: 3,
        f_budget: 2100,
        f_date: monthDay(22),
        f_done: false,
      },
    },
    {
      id: 'r7',
      values: {
        f_name: '日历视图月度切换体验走查',
        f_status: 's_todo',
        f_priority: 'p_low',
        f_tags: ['t_ux'],
        f_owner: ['u_lin'],
        f_progress: 0.15,
        f_rating: 3,
        f_budget: 950,
        f_date: monthDay(25),
        f_done: false,
      },
    },
    {
      id: 'r8',
      values: {
        f_name: '减少动态效果开关全量回归',
        f_status: 's_todo',
        f_priority: 'p_high',
        f_tags: ['t_perf', 't_motion'],
        f_owner: ['u_su'],
        f_progress: 0.1,
        f_rating: 5,
        f_budget: 1250,
        f_date: monthDay(27),
        f_done: false,
      },
    },
  ];

  return {
    version: 2,
    kind: 'data',
    fields,
    records,
    views: [
      {
        id: 'v_grid',
        name: '表格',
        type: 'grid',
        filters: [],
        match: 'all',
        sorts: [],
        hidden: [],
        widths: { f_name: 210 },
        summary: { f_budget: 'sum', f_done: 'checked' },
      },
      {
        id: 'v_kanban',
        name: '看板',
        type: 'kanban',
        stack: 'f_status',
        filters: [],
        match: 'all',
        sorts: [],
        hidden: [],
        widths: {},
        summary: {},
      },
      {
        id: 'v_gallery',
        name: '画册',
        type: 'gallery',
        filters: [],
        match: 'all',
        sorts: [],
        hidden: [],
        widths: {},
        summary: {},
      },
      {
        id: 'v_calendar',
        name: '日历',
        type: 'calendar',
        date: 'f_date',
        filters: [],
        match: 'all',
        sorts: [],
        hidden: [],
        widths: {},
        summary: {},
      },
    ],
    active: 'v_grid',
  };
}

function initialPreview(): PreviewKind | null {
  const value = new URLSearchParams(location.search).get('preview');
  return value === 'board' || value === 'mind' || value === 'data' ? value : null;
}

function initialTheme(): 'light' | 'dark' {
  const param = new URLSearchParams(location.search).get('theme');
  if (param === 'dark' || param === 'light') return param;
  return localStorage.getItem('nolora.theme') === 'dark' ? 'dark' : 'light';
}

export default function DevPreview() {
  const [active, setActive] = useState<PreviewKind | null>(initialPreview);
  const [theme, setTheme] = useState<'light' | 'dark'>(initialTheme);
  const [blocks, setBlocks] = useState<Record<PreviewKind, NoteBlock>>(() => ({
    board: createBoardFixture(),
    mind: createMindFixture(),
    data: createDataFixture(),
  }));

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function openPreview(kind: PreviewKind | null) {
    setActive(kind);
    const params = new URLSearchParams(location.search);
    params.set('preview', kind ?? 'hub');
    history.replaceState(null, '', `${location.pathname}?${params.toString()}`);
  }

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    const params = new URLSearchParams(location.search);
    params.set('theme', next);
    history.replaceState(null, '', `${location.pathname}?${params.toString()}`);
  }

  if (active) {
    return (
      <TooltipProvider>
        <BlockWorkspace
          key={active}
          block={blocks[active]}
          write={next => {
            setBlocks(current => ({ ...current, [active]: next }));
            return true;
          }}
          save={async () => {}}
          status="editor.saved"
          onSession={() => {}}
          onReturn={() => openPreview(null)}
          loadImage={async () => ''}
          pickImage={async () => null}
        />
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider>
      <main
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          padding: 24,
          background: 'var(--bg)',
          color: 'var(--ink)',
        }}
      >
        <section
          style={{
            width: 'min(480px, 100%)',
            padding: 28,
            borderRadius: 16,
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            boxShadow: 'var(--shadow)',
            display: 'grid',
            gap: 18,
          }}
        >
          <div style={{ display: 'grid', gap: 6 }}>
            <h1 style={{ margin: 0, fontSize: 20, fontWeight: 620 }}>Nolora 块工作区预览（仅开发模式）</h1>
            <p style={{ margin: 0, color: 'var(--ink-muted)', fontSize: 13.5, lineHeight: 1.5 }}>
              浏览器默认「示例笔记库」为只读状态，这里直接挂载画板、思维导图与多维表格工作区供交互验收。
            </p>
          </div>
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
            <button type="button" className="button primary" onClick={() => openPreview('board')}>画板</button>
            <button type="button" className="button primary" onClick={() => openPreview('mind')}>思维导图</button>
            <button type="button" className="button primary" onClick={() => openPreview('data')}>多维表格</button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingTop: 4 }}>
            <button type="button" className="button" onClick={toggleTheme}>
              切换主题：{theme === 'light' ? '浅色' : '深色'}
            </button>
            <a className="button" href="/" style={{ textDecoration: 'none' }}>返回主应用</a>
          </div>
        </section>
      </main>
    </TooltipProvider>
  );
}
