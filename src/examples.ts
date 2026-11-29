import { t } from './i18n';
import type { Catalog, NoteDocument, Vault, Workspace } from './types';
import { baseFormat, emptyPreferences, noteFromText } from './types';

export const firstExample = '随笔/山间札记.md';
export const exampleSession = 'example';
const examples: Record<string, string> = {
  [firstExample]: [
    '---', 'tags: [生活, 徒步]', '---', '',
    '# 山间札记', '',
    '天目山的雨刚停。松针还在滴水，远处的山一层比一层淡。绕过最后一道弯时，雾忽然从谷底升起。我们靠在石栏边，看了很久。', '',
    '> 山有自己的时间。走得慢一点，才听得见。', '',
    '## 路上记下的几件事', '',
    '- 去程靠右坐，过隧道后有一段很清楚的山景。',
    '- 午后起雾，比想象中冷。下次记得带一件薄外套。',
    '- 碰到岔路就停下来喝口水，别急着决定往哪走。', '',
    '回程在镇上买了桂花糕。趁还记得它的味道，补进 [[一杯桂花乌龙]]。', '',
  ].join('\n'),
  '工作台/小物设计备忘.md': [
    '---', 'tags: [设计]', '---', '', '# 小物设计备忘', '',
    '抽屉拉手应该让手先知道怎么用。今天重新摸了一遍家里的杯子、拉链和钥匙。', '',
    '## 等下次试试', '', '- [x] 比对三种把手的截面', '- [ ] 用纸板做一个 30 mm 的样件', '- [ ] 看看戴手套时能不能拉开', '',
  ].join('\n'),
  '阅读/把日子读慢一些.md': [
    '---', 'tags: [阅读]', '---', '', '# 把日子读慢一些', '',
    '这周读诗时，把喜欢的句子抄在页边。读完一遍就出门，回来再读一遍。', '',
    '## 抄在扉页', '', '有些段落要放一阵再回来。有些书可以折页，不必读完。', '',
  ].join('\n'),
  '工作台/周五杂记.md': [
    '---', 'tags: [设计]', '---', '', '# 周五杂记', '',
    '把这周做的几件事收一下，给周一留一个顺手的开头。', '',
    '- [x] 把草稿归进工作台', '- [ ] 选两张照片贴进 [[山间札记]]', '',
  ].join('\n'),
  '随笔/一杯桂花乌龙.md': [
    '---', 'tags: [生活]', '---', '', '# 一杯桂花乌龙', '',
    '茶叶放少一点，水稍凉再冲。第二泡等了半分钟，桂花的味道才出来。', '',
    '下次带一罐上山。那条路记在 [[山间札记]]。', '',
  ].join('\n'),
  '阅读/随手抄下的三句话.md': [
    '---', 'tags: [阅读]', '---', '', '# 随手抄下的三句话', '',
    '几句想留下来的话。先记下听到的地方，改天找到原文再补。', '',
    '> 每次回来，读到的都是另外一本书。', '',
  ].join('\n'),
  '工作台/纸面试验/纸张色样.md': [
    '---', 'tags: [设计]', '---', '', '# 纸张色样', '',
    '阴天时冷灰几乎看不出色差，拿到窗边就清楚了。', '',
    '| 纸张 | 观察 |', '| --- | --- |', '| 丁香白 | 夜里偏冷 |', '| 暖灰 | 铅笔线更清楚 |', '',
  ].join('\n'),
  '收集箱/雨天的街道.md': [
    '---', 'tags: [生活]', '---', '', '# 雨天的街道', '',
    '雨在快关门的花店前停下。路边的梧桐叶贴在湿漉漉的地砖上。', '',
  ].join('\n'),
  '工作台/代码与公式示例.md': [
    '---', 'tags: [设计]', '---', '', '# 代码与公式示例', '',
    '行内公式如质能方程 $E = mc^2$ 或欧拉恒等式 $e^{i\\pi} + 1 = 0$ 会直接内嵌在段落中。', '',
    '## 块级 TeX 公式', '',
    '$$', 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}', '$$', '',
    '$$', '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}', '$$', '',
    '## 多语言代码块', '',
    '```typescript',
    'export function fib(n: number): number {',
    '  if (n <= 1) return n;',
    '  let a = 0, b = 1;',
    '  for (let i = 2; i <= n; i++) [a, b] = [b, a + b];',
    '  return b;',
    '}',
    '```', '',
    '```python',
    'def normalize(values: list[float]) -> list[float]:',
    '    total = sum(values) or 1.0',
    '    return [round(v / total, 4) for v in values]',
    '```', '',
  ].join('\n'),
};

const originalDirectories = ['工作台', '工作台/纸面试验', '随笔', '阅读', '收集箱'];

export function exampleWorkspace(): Workspace {
  const vault: Vault = {
    vaultId: exampleSession, sessionId: exampleSession, name: '示例笔记库', writable: false,
    preferences: { ...emptyPreferences, favorites: [firstExample, '阅读/把日子读慢一些.md'] },
  };
  return { vault, document: null, notice: null };
}

export function exampleDocument(path: string): NoteDocument {
  const text = examples[path];
  if (text === undefined) throw new Error(t('error.noteMissing'));
  return {
    path, text, draftId: 'example:' + path, editSeq: 0, baseRevision: null,
    format: baseFormat, writable: false, recovered: false, problem: null,
  };
}

export function exampleCatalog(): Catalog {
  const today = new Date();
  today.setHours(15, 40, 0, 0);
  const times = [0, 0, 0, 1, 1, 2, 3, 3, 5];
  return {
    folders: originalDirectories,
    notes: Object.entries(examples).map(([path, text], index) =>
      noteFromText(path, text, today.getTime() - times[index] * 86_400_000 - index * 3_600_000)),
    indexing: false, skipped: 0,
  };
}
