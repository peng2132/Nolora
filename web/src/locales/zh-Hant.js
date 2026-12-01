/*
 * 繁體中文（臺灣用語）。結構與 en.js 相同；`page` 的 HTML 跟著 index.html 裡的簡體中文走：
 * 大標題每句一個 <span class="line">，不加標點。筆記之間用標題互相連結，
 * 所以 `bodies` 裡的 [[連結]] 都使用 `notebook.names` 的名稱。
 */
const fence = '```';

export default {
  page: {
    'meta.title': 'Nolora · 每一篇筆記，都是一顆星',
    'meta.description': 'Nolora 是一款離線 Markdown 桌面筆記。用雙向連結把想法連成星座，筆記始終是你硬碟上的 .md 檔案。',
    'a11y.skip': '跳到主要內容',
    'nav.stars': '星圖',
    'nav.write': '寫作',
    'nav.search': '搜尋',
    'nav.local': '本機',
    'nav.download': '下載',

    'hero.kicker': '離線 Markdown 筆記 · macOS · Windows · Linux',
    'hero.title': '<span class="line">每一篇筆記</span><span class="line">都是一顆星</span>',
    'hero.lede': '用雙向連結把想法連成星座。筆記就是硬碟上的&nbsp;<code>.md</code>&nbsp;檔案，離線可用，不必註冊。',
    'hero.cta': '免費下載',
    'hero.try': '先看看筆記的樣子 ↓',
    'hero.scroll': '向下捲動',

    'stars.kicker': '星圖',
    'stars.title': '<span class="line">寫下連結</span><span class="line">星座就亮了</span>',
    'stars.body': '輸入 <kbd>[[</kbd> 連結筆記，反向連結自動記下。連結最多的那顆星，會發出金光。',

    'write.kicker': '寫作',
    'write.title': '<span class="line">寫的是 Markdown</span><span class="line">看到的是完稿</span>',
    'write.body': '點開左邊的筆記，看畫板、心智圖和公式的排版。<span class="nw"><kbd>⌘E</kbd> 看原始碼。</span>',
    'write.window': 'Nolora 範例筆記庫',

    'search.kicker': '搜尋',
    'search.title': '<span class="line">按下 <kbd class="kbd-display">⌘K</kbd></span><span class="line">一切向你墜落</span>',
    'search.body': '標題、標籤、內文一起搜，全在本機完成。',
    'search.label': '搜尋示範',
    'search.placeholder': '搜尋筆記…',
    'search.scope': '搜尋範圍',
    'search.all': '全部',
    'search.titleScope': '標題',
    'search.tagScope': '標籤',
    'search.bodyScope': '內文',

    'local.kicker': '本機',
    'local.title': '<span class="line">你的筆記</span><span class="line">只在你的硬碟上</span>',
    'local.body': '純 <code>.md</code> 檔案，任何編輯器都能開啟。不用帳號，不回傳資料。',
    'local.finderLabel': '筆記庫在磁碟上的樣子',
    'local.vault': '筆記庫',
    'local.colName': '名稱',
    'local.colDate': '修改日期',
    'local.colSize': '大小',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">日記</span><span class="fi-date">今天 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">今天 21:40</span><span class="fi-size">1.2 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">旅行</span><span class="fi-date">昨天 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">星際旅行計畫.md</span><span class="fi-date">昨天 18:12</span><span class="fi-size">2.4 KB</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">觀星地點.md</span><span class="fi-date">2026/11/27</span><span class="fi-size">0.9 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">閱讀</span><span class="fi-date">2026/11/25</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">重力透鏡.md</span><span class="fi-date">2026/11/25</span><span class="fi-size">3.1 KB</span></li>',
    'local.summary': '4 篇筆記，共 7.6 KB · 都是純文字',
    'local.l1t': '版本紀錄',
    'local.l1': '逐行比對，一鍵還原。',
    'local.l2t': '自動備份',
    'local.l2': '每天或每週打包成 ZIP。',
    'local.l3t': '衝突保護',
    'local.l3': '檔案在別處被改過，由你決定留哪份。',

    'catalog.kicker': '星表',
    'catalog.title': '還有這些',
    'cat.1t': '分頁',
    'cat.1': '釘選、拖曳、找回',
    'cat.2t': '日記與範本',
    'cat.2': '一鍵開啟今天',
    'cat.3t': '資料檢視',
    'cat.3': '表格、看板、日曆、畫冊',
    'cat.4t': '畫板與心智圖',
    'cat.4': '畫筆、圖形、連線',
    'cat.5t': '貼上即轉換',
    'cat.5': '網頁、Word 轉成 Markdown',
    'cat.6t': '附件與圖片空間',
    'cat.6': '拖入即存，先問再傳',
    'cat.7t': '大綱與反向連結',
    'cat.7': '右側面板一覽',
    'cat.8t': '七種語言',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': '<span class="line">從第一顆星開始</span>',
    'dl.body': '<span class="nw">免費下載，</span><span class="nw">開啟一個資料夾，</span><span class="nw">寫下第一篇筆記。</span>',
    'dl.fine': 'v0.1.4 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': '不蒐集任何個人資料，筆記只在你選的資料夾裡。',
  },

  ui: {
    languageMenu: '語言',
    cardLinked: n => `連結了 <b>${n}</b> 篇筆記`,
    searchEmpty: '找不到相關筆記。換個詞，或切換搜尋範圍。',
    searchDemo: '觀星',
  },

  notes: [
    { title: '首頁', path: '首頁.md', tags: ['索引'], text: '筆記庫的入口：最近在想的事、進行中的專案、常用範本。' },
    { title: '2026-11-29', path: '日記/2026-11-29.md', tags: ['日記'], text: '整理了觀星計畫，順手把三篇舊筆記連了起來。' },
    { title: '星際旅行計畫', path: '旅行/星際旅行計畫.md', tags: ['旅行', '觀星'], text: '出發前讀完重力透鏡那一章，再和小林對一下行程。' },
    { title: '讀書筆記', path: '閱讀/讀書筆記.md', tags: ['閱讀'], text: '這個月讀完的三本書，以及每本最想記住的一句話。' },
    { title: '重力透鏡', path: '閱讀/重力透鏡.md', tags: ['天文', '閱讀'], text: '大質量天體會彎曲經過它的光，遠方的星系因此被放大、拉成一道弧。' },
    { title: '客戶A', path: '專案/客戶A.md', tags: ['專案/客戶A'], text: '第二期需求：匯出 PDF、批次加標籤、離線優先。' },
    { title: '每週回顧', path: '回顧/每週回顧.md', tags: ['回顧'], text: '這週寫了 9 篇筆記，新增 14 條連結，刪掉 2 個過時的標籤。' },
    { title: '靈感收集', path: '靈感收集.md', tags: ['靈感'], text: '把搜尋做成一口重力井：輸入越多，結果離你越近。' },
    { title: '會議紀錄 11-27', path: '專案/會議紀錄 11-27.md', tags: ['專案/客戶A', '會議'], text: '確認 12 月 18 日交付，下週同步設計稿。' },
    { title: '產品路線圖', path: '專案/產品路線圖.md', tags: ['計畫'], text: '第一季先做局部圖譜的新視角，再考慮行動版。' },
    { title: '摘錄', path: '閱讀/摘錄.md', tags: ['閱讀'], text: '讀到的好句子先存在這裡，之後再連到對應的筆記。' },
    { title: '寫作計畫', path: '寫作計畫.md', tags: ['寫作'], text: '每週至少一篇長文，題目從摘錄裡挑。' },
    { title: 'Rust 學習', path: '學習/Rust 學習.md', tags: ['學習'], text: '所有權、借用和生命週期，用一週把官方教學走完。' },
    { title: '京都行程', path: '旅行/京都行程.md', tags: ['旅行'], text: '第三天去哲學之道，晚上找個暗一點的地方看星星。' },
    { title: '相機與器材', path: '攝影/相機與器材.md', tags: ['攝影'], text: '14mm f/1.8 廣角、赤道儀、兩顆備用電池和一支紅光頭燈。' },
    { title: '日記範本', path: '範本/日記.md', tags: ['範本'], text: '{{date}} {{weekday}}：今天最重要的三件事。' },
    { title: '年度目標', path: '年度目標.md', tags: ['計畫', '攝影'], text: '讀 24 本書，拍下一張完整的銀河拱橋。' },
    { title: '觀星地點', path: '旅行/觀星地點.md', tags: ['旅行', '觀星'], text: '光害一到二級的暗空保護區，適合拍銀河。' },
  ],

  notebook: {
    ui: {
      library: '範例筆記庫', words: n => `${n} 字`, source: '原始碼', preview: '預覽',
      readOnly: '唯讀範例', closeTab: name => `關閉「${name}」`, close: '關閉目前分頁', minimize: '最小化',
      zoom: '放大視窗', unzoom: '還原視窗', sidebar: '顯示或隱藏側邊欄', empty: '沒有開啟的筆記',
      emptyHint: '從左側挑一篇看看。', clearFilter: '清除標籤篩選', hint: '點左側的筆記，看看不同的排版效果',
      hintNarrow: '點左上角的側邊欄按鈕，看看所有筆記', restore: '按一下還原視窗', root: '筆記庫',
      kinds: { text: '文字', math: '公式', board: '畫板', mind: '心智圖', flow: '流程圖', data: '資料檢視', code: '程式碼', daily: '日記' },
    },
    folders: { writing: '寫作', math: '公式', board: '畫板', mind: '心智圖', flow: '流程圖', data: '資料檢視', code: '程式碼', daily: '日記' },
    names: {
      welcome: '歡迎', trip: '星際旅行計畫', quotes: '讀書摘錄', lensing: '重力透鏡', orbits: '軌道速查表',
      route: '觀星夜路線', method: '筆記方法', review: '每週回顧流程', books: '閱讀清單', release: '發布看板',
      snippets: '程式碼片段', today: '2026-11-29',
    },
    tags: {
      index: '索引', travel: '旅行', stars: '觀星', reading: '閱讀', astronomy: '天文',
      method: '方法', review: '回顧', project: '專案', dev: '開發', daily: '日記',
    },
    board: {
      window: '最佳時段 21:30 – 22:40', camp: '營地 19:00', drive: '開車上山 40 分鐘', sky: '雲量 < 30%？',
      peak: '山頂 21:30 · 銀河升起', kit: '紅光頭燈\n備用電池 ×2\n保溫瓶', moon: '月亮 22:40 才升起\n有一小時的空檔',
      yes: '是', no: '否，改天再來',
    },
    mind: {
      root: '第二大腦',
      collect: '收集', collectItems: ['隨手記', '網頁剪輯', '日記範本'],
      organize: '整理', organizeItems: ['資料夾', '巢狀標籤', '收藏'],
      link: '連結', linkItems: ['雙向連結 [[ ]]', '反向連結', '星圖'],
      review: '回顧', reviewItems: ['每週回顧', '版本紀錄'],
    },
    flow: {
      start: '週日晚上', open: '開啟本週的日記', check: '有未連結的提及？', link: '在反向連結裡一鍵補上',
      write: '寫三行回顧', end: '結束', yes: '有', no: '沒有',
    },
    books: {
      fields: { title: '書名', author: '作者', status: '狀態', rating: '評分', finished: '讀完' },
      status: { want: '想讀', reading: '閱讀中', done: '已讀完' },
      views: { grid: '表格', kanban: '看板', gallery: '畫冊', calendar: '日曆' },
      items: [
        ['暗淡藍點', '卡爾·薩根'],
        ['時間簡史', '史蒂芬·霍金'],
        ['宇宙必修課', '奈爾·德葛拉司·泰森'],
        ['萬物簡史', '比爾·布萊森'],
        ['宇宙', '卡爾·薩根'],
        ['三體', '劉慈欣'],
      ],
    },
    release: {
      fields: { title: '事項', stage: '階段', area: '模組' },
      stages: { todo: '待辦', doing: '進行中', shipped: '已發布' },
      views: { kanban: '看板', grid: '表格' },
      items: [
        ['星圖的局部視角', '圖譜'],
        ['匯出 PDF 的頁首', '匯出'],
        ['畫板對齊線', '畫板'],
        ['七種介面語言', 'i18n'],
        ['自動備份', '儲存'],
        ['行動版閱讀', '平台'],
      ],
    },
    bodies: {
      welcome: N => `# 歡迎來到範例筆記庫

左邊每個資料夾放一類筆記，點開就能看到 Nolora 怎麼排版。右下角的「原始碼」隨時能看到它在硬碟上的樣子：一個普通的 \`.md\` 檔案。

- [[${N.route}]] 畫板：便利貼、圖形、連線和手繪
- [[${N.method}]] 心智圖：左右展開
- [[${N.lensing}]] 公式：行內與區塊 LaTeX
- [[${N.review}]] 流程圖
- [[${N.books}]] 同一份資料，四種檢視
- [[${N.snippets}]] 語法高亮
`,
      trip: N => `# 星際旅行計畫

出發前讀完 [[${N.lensing}]]，再和 **小林** 對一下 [[${N.route}|路線]]。

- [x] 訂好觀星營地
- [ ] 帶上三腳架和備用電池
- [ ] 下載離線星圖

> 銀河在晚上十點以後升到最高，月亮要到 22:40 才出來。

| 時間 | 安排 |
| --- | --- |
| 19:00 | 到營地，搭好帳篷 |
| 21:30 | 山頂，開始拍 |
| 23:30 | 下山 |
`,
      quotes: N => `# 讀書摘錄

> 從這個遙遠的視角看，地球似乎沒有什麼特別引人注目之處。
>
> 那是我們的家，那是我們。

讀 *暗淡藍點* 時抄下的。想法放進 [[${N.method}]] 的「回顧」分支。

---

1. 寫下來，才算想清楚
2. 連結比分類更接近記憶
3. 每次重讀，讀到的都是另一本書
`,
      lensing: () => `# 重力透鏡

大質量天體會彎曲經過它的光。光源、透鏡和觀測者排成一直線時，影像會被拉成一個環，它的角半徑稱為愛因斯坦角：

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

偏離直線時，透鏡方程式給出影像的位置：

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

公式也能寫在行內：掠過太陽邊緣的光偏折約 $\\alpha \\approx 1.75''$，質能方程式 $E = mc^2$。
`,
      orbits: () => `# 軌道速查表

| 物理量 | 公式 |
| --- | --- |
| 史瓦西半徑 | $r_s = \\dfrac{2GM}{c^2}$ |
| 脫離速度 | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| 克卜勒第三定律 | $T^2 \\propto a^3$ |

繞質量 $M$ 運行、半長軸為 $a$ 的軌道週期：

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# 觀星夜路線

把那晚的安排畫在一張畫板上，便利貼、圖形、連線和手繪都在同一篇筆記裡。

${blk}
`,
      method: (N, blk) => `# 筆記方法

${blk}

每個分支都能摺疊、換顏色，或切換成單側、向下、魚骨圖。
`,
      review: (N, blk) => `# 每週回顧流程

每週日晚上花十分鐘，把這一週的筆記連起來。

${blk}
`,
      books: (N, blk) => `# 閱讀清單

同一份資料，在表格、看板、畫冊和日曆之間切換。

${blk}
`,
      release: (N, blk) => `# 發布看板

${blk}
`,
      snippets: () => `# 程式碼片段

數一數一篇筆記裡有幾個雙向連結：

${fence}rust
/// 計算筆記中的 [[雙向連結]] 數量
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

找出所有指向某篇筆記的反向連結：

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
- [x] 幫 [[${N.lensing}]] 補上公式
- [ ] 跑一遍 [[${N.review}]]

## 隨手記

傍晚的雲散得比預報早，明晚應該看得到銀河。
`,
    },
  },
};
