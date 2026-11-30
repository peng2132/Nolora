/*
 * 简体中文。页面文案写在 index.html 里（没有 JavaScript 也能读，搜索引擎也能看到），
 * 所以 `page` 留空；这里只放脚本生成的文字、星座笔记和示例笔记库。
 */
const fence = '```';

export default {
  page: {},

  ui: {
    languageMenu: '语言',
    cardLinked: n => `链接了 <b>${n}</b> 篇笔记`,
    searchEmpty: '没有找到相关笔记。换个词，或者切换搜索范围。',
    searchDemo: '观星',
  },

  notes: [
    { title: '首页', path: '首页.md', tags: ['索引'], text: '笔记库的入口：最近在想的事、正在做的项目、常用模板。' },
    { title: '2026-11-29', path: '日记/2026-11-29.md', tags: ['日记'], text: '整理了观星计划，顺手把三篇旧笔记连了起来。' },
    { title: '星际旅行计划', path: '旅行/星际旅行计划.md', tags: ['旅行', '观星'], text: '出发前读完引力透镜那一章，再和小林对一下行程。' },
    { title: '读书笔记', path: '读书/读书笔记.md', tags: ['读书'], text: '这个月读完的三本书，以及每本最想记住的一句话。' },
    { title: '引力透镜', path: '读书/引力透镜.md', tags: ['天文', '读书'], text: '大质量天体会弯曲经过它的光，远处的星系因此被放大、拉成一道弧。' },
    { title: '客户A', path: '项目/客户A.md', tags: ['项目/客户A'], text: '第二期需求：导出 PDF、批量打标签、离线优先。' },
    { title: '周回顾', path: '回顾/周回顾.md', tags: ['回顾'], text: '这周写了 9 篇笔记，新建了 14 条链接，删掉了 2 个过时的标签。' },
    { title: '灵感收集', path: '灵感收集.md', tags: ['灵感'], text: '把搜索做成一个引力井：输入越多，结果离你越近。' },
    { title: '会议纪要 11-27', path: '项目/会议纪要 11-27.md', tags: ['项目/客户A', '会议'], text: '确认交付节点为 12 月 18 日，下周同步设计稿。' },
    { title: '产品路线图', path: '项目/产品路线图.md', tags: ['计划'], text: '第一季度先做局部图谱的新视角，再考虑移动端。' },
    { title: '摘录', path: '读书/摘录.md', tags: ['读书'], text: '读到的好句子先存在这里，回头再连到对应的笔记。' },
    { title: '写作计划', path: '写作计划.md', tags: ['写作'], text: '每周至少一篇长文，题目从摘录里挑。' },
    { title: 'Rust 学习', path: '学习/Rust 学习.md', tags: ['学习'], text: '所有权、借用和生命周期，用一周把官方教程走完。' },
    { title: '京都行程', path: '旅行/京都行程.md', tags: ['旅行'], text: '第三天去哲学之道，晚上找个暗一点的地方看星星。' },
    { title: '相机与器材', path: '摄影/相机与器材.md', tags: ['摄影'], text: '14mm f/1.8 广角、赤道仪、两块备用电池和一个红光头灯。' },
    { title: '日记模板', path: '模板/日记.md', tags: ['模板'], text: '{{date}} {{weekday}}：今天最重要的三件事。' },
    { title: '年度目标', path: '年度目标.md', tags: ['计划', '摄影'], text: '读 24 本书，拍下一张完整的银河拱桥。' },
    { title: '观星地点', path: '旅行/观星地点.md', tags: ['旅行', '观星'], text: '光污染一到二级的暗夜保护地，适合拍银河。' },
  ],

  notebook: {
    ui: {
      library: '示例笔记库', words: n => `${n} 字`, source: '源码', preview: '预览',
      readOnly: '只读示例', closeTab: name => `关闭「${name}」`, close: '关闭当前标签页', minimize: '最小化',
      zoom: '放大窗口', unzoom: '还原窗口', sidebar: '显示或隐藏侧栏', empty: '没有打开的笔记',
      emptyHint: '从左侧选一篇看看。', clearFilter: '清除标签筛选', hint: '点左侧的笔记，看看不同的渲染效果',
      hintNarrow: '点左上角的侧栏按钮，看看全部笔记', restore: '点击恢复窗口', root: '笔记库',
      kinds: { text: '文本', math: '公式', board: '画板', mind: '思维导图', flow: '流程图', data: '数据视图', code: '代码', daily: '日记' },
    },
    folders: { writing: '写作', math: '公式', board: '画板', mind: '思维导图', flow: '流程图', data: '数据视图', code: '代码', daily: '日记' },
    names: {
      welcome: '欢迎', trip: '星际旅行计划', quotes: '读书摘录', lensing: '引力透镜', orbits: '轨道速查',
      route: '观星夜路线', method: '笔记方法', review: '周回顾流程', books: '阅读清单', release: '发布看板',
      snippets: '代码片段', today: '2026-11-29',
    },
    tags: {
      index: '索引', travel: '旅行', stars: '观星', reading: '读书', astronomy: '天文',
      method: '方法', review: '回顾', project: '项目', dev: '开发', daily: '日记',
    },
    board: {
      window: '最佳窗口 21:30 – 22:40', camp: '营地 19:00', drive: '开车上山 40 分钟', sky: '云量 < 30%？',
      peak: '山顶 21:30 · 银河升起', kit: '红光头灯\n备用电池 ×2\n保温杯', moon: '月亮 22:40 才升起\n有一小时的窗口',
      yes: '是', no: '否，改天再来',
    },
    mind: {
      root: '第二大脑',
      collect: '收集', collectItems: ['随手记', '网页剪藏', '日记模板'],
      organize: '整理', organizeItems: ['文件夹', '层级标签', '收藏'],
      link: '链接', linkItems: ['双链 [[ ]]', '反向链接', '星图'],
      review: '回顾', reviewItems: ['每周回顾', '历史版本'],
    },
    flow: {
      start: '周日晚上', open: '打开本周的日记', check: '有没链上的提及？', link: '在反向链接里一键补上',
      write: '写三行回顾', end: '结束', yes: '有', no: '没有',
    },
    books: {
      fields: { title: '书名', author: '作者', status: '状态', rating: '评分', finished: '读完' },
      status: { want: '想读', reading: '在读', done: '读完' },
      views: { grid: '表格', kanban: '看板', gallery: '画册', calendar: '日历' },
      items: [
        ['暗淡蓝点', '卡尔·萨根'],
        ['时间简史', '史蒂芬·霍金'],
        ['给忙碌者的天体物理学', '尼尔·德格拉斯·泰森'],
        ['万物简史', '比尔·布莱森'],
        ['宇宙', '卡尔·萨根'],
        ['三体', '刘慈欣'],
      ],
    },
    release: {
      fields: { title: '事项', stage: '阶段', area: '模块' },
      stages: { todo: '待办', doing: '进行中', shipped: '已发布' },
      views: { kanban: '看板', grid: '表格' },
      items: [
        ['星图的局部视角', '图谱'],
        ['导出 PDF 的页眉', '导出'],
        ['画板对齐线', '画板'],
        ['七种界面语言', 'i18n'],
        ['自动备份', '存储'],
        ['移动端阅读', '平台'],
      ],
    },
    bodies: {
      welcome: N => `# 欢迎来到示例笔记库

左边每个文件夹放一类笔记，点开就能看到 Nolora 怎么排版它们。右下角的「源码」可以随时看到它在硬盘上的样子：一个普通的 \`.md\` 文件。

- [[${N.route}]] 画板：便签、图形、连线和手绘
- [[${N.method}]] 思维导图：左右展开
- [[${N.lensing}]] 公式：行内与块级 LaTeX
- [[${N.review}]] 流程图
- [[${N.books}]] 同一份数据，四种视图
- [[${N.snippets}]] 代码高亮
`,
      trip: N => `# 星际旅行计划

出发前读完 [[${N.lensing}]]，再和 **小林** 对一下 [[${N.route}|路线]]。

- [x] 订好观星营地
- [ ] 带上三脚架和备用电池
- [ ] 下载离线星图

> 银河在晚上十点以后升到最高，月亮要到 22:40 才出来。

| 时间 | 安排 |
| --- | --- |
| 19:00 | 到营地，搭好帐篷 |
| 21:30 | 山顶，开始拍 |
| 23:30 | 下山 |
`,
      quotes: N => `# 读书摘录

> 从这个遥远的视角看，地球似乎没有什么特别引人注目的。
>
> 那是我们的家，那是我们。

读 *暗淡蓝点* 时抄下的。想法放进 [[${N.method}]] 的「回顾」那一支。

---

1. 写下来，才算想清楚
2. 链接比分类更接近记忆
3. 每次重读，读到的都是另一本书
`,
      lensing: () => `# 引力透镜

大质量天体会弯曲经过它的光。光源、透镜和观测者排成一线时，像会被拉成一个环，它的角半径叫爱因斯坦角：

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

偏离一线时，透镜方程给出像的位置：

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

公式也能写在行内：太阳边缘的偏折角约为 $\\alpha \\approx 1.75''$，质能方程 $E = mc^2$。
`,
      orbits: () => `# 轨道速查

| 量 | 公式 |
| --- | --- |
| 史瓦西半径 | $r_s = \\dfrac{2GM}{c^2}$ |
| 逃逸速度 | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| 开普勒第三定律 | $T^2 \\propto a^3$ |

绕质量 $M$ 运行、半长轴为 $a$ 的轨道周期：

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# 观星夜路线

把那晚的安排画在一张画板上，便签、图形、连线和手绘都在同一个笔记里。

${blk}
`,
      method: (N, blk) => `# 笔记方法

${blk}

每一支都可以折叠、换颜色，或者切换成单侧、向下、鱼骨图。
`,
      review: (N, blk) => `# 周回顾流程

每周日晚上十分钟，把这一周的笔记连起来。

${blk}
`,
      books: (N, blk) => `# 阅读清单

同一份数据，在表格、看板、画册和日历之间切换。

${blk}
`,
      release: (N, blk) => `# 发布看板

${blk}
`,
      snippets: () => `# 代码片段

数一数一篇笔记里有多少条双链：

${fence}rust
/// 统计笔记中的 [[双链]] 数量
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

找出所有指向某篇笔记的反向链接：

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# 2026-11-29 星期六

## 今天最重要的三件事

- [x] 整理 [[${N.trip}]]
- [x] 把 [[${N.lensing}]] 补上公式
- [ ] 跑一遍 [[${N.review}]]

## 随手记

傍晚的云散得比预报早，明晚大概能看到银河。
`,
    },
  },
};
