/*
 * 日本語。構造は en.js と同じです。CJK の見出しと HTML の形は index.html の中国語版に合わせています。
 * ノート同士は名前で参照するので、`bodies` の [[リンク]] は `notebook.names` の名前を使います。
 */
const fence = '```';

export default {
  page: {
    'meta.title': 'Nolora · どのノートも、ひとつの星',
    'meta.description': 'Nolora はオフラインで使える Markdown のデスクトップノートアプリ。双方向リンクでアイデアを星座のようにつなぎ、ノートはいつも手元のディスクにある .md ファイルのまま。',
    'a11y.skip': '本文へスキップ',
    'nav.stars': '星図',
    'nav.write': '執筆',
    'nav.search': '検索',
    'nav.local': 'ローカル',
    'nav.download': 'ダウンロード',

    'hero.kicker': 'オフライン Markdown ノート · macOS · Windows · Linux',
    'hero.title': '<span class="line">どのノートも</span><span class="line">ひとつの星</span>',
    'hero.lede': '双方向リンクで、アイデアを星座のようにつなぐ。ノートはディスク上の <code>.md</code> ファイル。オフラインで使えて、登録も不要です。',
    'hero.cta': '無料ダウンロード',
    'hero.try': 'まずはノートを見てみる ↓',
    'hero.scroll': '下へスクロール',

    'stars.kicker': '星図',
    'stars.title': '<span class="line">リンクを書けば</span><span class="line">星座が灯る</span>',
    'stars.body': '<kbd>[[</kbd> と入力すればノートにリンク。バックリンクは自動で残ります。いちばんリンクの多い星は、金色に輝きます。',

    'write.kicker': '執筆',
    'write.title': '<span class="line">書くのは Markdown</span><span class="line">見えるのは仕上がり</span>',
    'write.body': '左のノートを開いて、キャンバス、マインドマップ、数式の組版を見てください。<span class="nw"><kbd>⌘E</kbd> でソースを表示。</span>',
    'write.window': 'Nolora サンプルライブラリ',

    'search.kicker': '検索',
    'search.title': '<span class="line"><kbd class="kbd-display">⌘K</kbd> を押すと</span><span class="line">すべてが落ちてくる</span>',
    'search.body': 'タイトル、タグ、本文をまとめて検索。すべて手元のマシンで完結します。',
    'search.label': '検索デモ',
    'search.placeholder': 'ノートを検索…',
    'search.scope': '検索範囲',
    'search.all': 'すべて',
    'search.titleScope': 'タイトル',
    'search.tagScope': 'タグ',
    'search.bodyScope': '本文',

    'local.kicker': 'ローカル',
    'local.title': '<span class="line">ノートがあるのは</span><span class="line">あなたのディスクだけ</span>',
    'local.body': 'ただの <code>.md</code> ファイルなので、どのエディタでも開けます。アカウント不要、データ送信もなし。',
    'local.finderLabel': 'ディスク上のライブラリ',
    'local.vault': 'ノート',
    'local.colName': '名前',
    'local.colDate': '変更日',
    'local.colSize': 'サイズ',
    'local.files': '<li class="fi-row is-folder" style="--depth:0"><span class="fi-name">日記</span><span class="fi-date">今日 21:40</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">2026-11-29.md</span><span class="fi-date">今日 21:40</span><span class="fi-size">1.2 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">旅行</span><span class="fi-date">昨日 18:12</span><span class="fi-size">—</span></li><li class="fi-row is-md is-selected" style="--depth:1"><span class="fi-name">星見旅行.md</span><span class="fi-date">昨日 18:12</span><span class="fi-size">2.4 KB</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">星見スポット.md</span><span class="fi-date">2026/11/27</span><span class="fi-size">0.9 KB</span></li><li class="fi-row is-folder" style="--depth:0"><span class="fi-name">読書</span><span class="fi-date">2026/11/25</span><span class="fi-size">—</span></li><li class="fi-row is-md" style="--depth:1"><span class="fi-name">重力レンズ.md</span><span class="fi-date">2026/11/25</span><span class="fi-size">3.1 KB</span></li>',
    'local.summary': 'ノート4件、合計 7.6 KB · すべてプレーンテキスト',
    'local.l1t': 'バージョン履歴',
    'local.l1': '行ごとに比較して、ワンクリックで復元。',
    'local.l2t': '自動バックアップ',
    'local.l2': '毎日または毎週、ZIP にまとめて保存。',
    'local.l3t': '競合ガード',
    'local.l3': 'ファイルがほかで変更されたら、どちらを残すかはあなたが決めます。',

    'catalog.kicker': '星表',
    'catalog.title': 'ほかにもいろいろ',
    'cat.1t': 'タブ',
    'cat.1': 'ピン留め、並べ替え、復元',
    'cat.2t': '日記とテンプレート',
    'cat.2': '今日の日記をワンキーで',
    'cat.3t': 'データビュー',
    'cat.3': 'テーブル、かんばん、カレンダー、ギャラリー',
    'cat.4t': 'キャンバスとマインドマップ',
    'cat.4': 'ペン、図形、コネクタ',
    'cat.5t': '貼り付けて変換',
    'cat.5': 'Web ページや Word を Markdown に',
    'cat.6t': '添付ファイルと画像ホスト',
    'cat.6': 'ドロップで保存、送信前に確認',
    'cat.7t': 'アウトラインとバックリンク',
    'cat.7': '右のパネルでひと目で',
    'cat.8t': '7つの言語',
    'cat.8': '中&nbsp;· 繁&nbsp;· EN&nbsp;· 日&nbsp;· FR&nbsp;· ES&nbsp;· DE',

    'dl.title': '<span class="line">最初の星から始めよう</span>',
    'dl.body': '<span class="nw">無料でダウンロード、</span><span class="nw">フォルダを開いて、</span><span class="nw">最初のノートを書こう。</span>',
    'dl.fine': 'v0.1.2 · <a href="https://github.com/peng2132/Nolora/releases" target="_blank" rel="noopener">GitHub Releases</a>',
    'foot.privacy': '個人データは一切収集しません。ノートは、あなたが選んだフォルダの中だけにあります。',
  },

  ui: {
    languageMenu: '言語',
    cardLinked: n => `<b>${n}</b>件のノートとリンク`,
    searchEmpty: '一致するノートはありません。別の言葉で探すか、検索範囲を切り替えてください。',
    searchDemo: '星',
  },

  notes: [
    { title: 'ホーム', path: 'ホーム.md', tags: ['インデックス'], text: 'ライブラリの入り口。いま考えていること、進行中のプロジェクト、よく使うテンプレート。' },
    { title: '2026-11-29', path: '日記/2026-11-29.md', tags: ['日記'], text: '星見旅行の計画を整理。ついでに古いノート3つをリンクでつないだ。' },
    { title: '星見旅行', path: '旅行/星見旅行.md', tags: ['旅行', '星空'], text: '出発前に重力レンズの章を読み終えて、メイとルートを確認する。' },
    { title: '読書記録', path: '読書/読書記録.md', tags: ['読書'], text: '今月読み終えた3冊と、それぞれから残しておきたい一文。' },
    { title: '重力レンズ', path: '読書/重力レンズ.md', tags: ['天文', '読書'], text: '質量の大きな天体は近くを通る光を曲げる。遠くの銀河は拡大され、弧のように引き伸ばされる。' },
    { title: 'クライアントA', path: 'プロジェクト/クライアントA.md', tags: ['プロジェクト/クライアントA'], text: '第2期：PDF 書き出し、一括タグ付け、オフライン優先。' },
    { title: '週の振り返り', path: '振り返り/週の振り返り.md', tags: ['振り返り'], text: '今週はノートを9件書き、リンクを14本追加、古いタグを2つ削除。' },
    { title: 'アイデア置き場', path: 'アイデア置き場.md', tags: ['アイデア'], text: '検索を重力井戸に。入力するほど、結果が近くへ落ちてくる。' },
    { title: '議事録 11-27', path: 'プロジェクト/議事録 11-27.md', tags: ['プロジェクト/クライアントA', '会議'], text: '納品日は12月18日に決定。デザインの確認は来週。' },
    { title: 'ロードマップ', path: 'プロジェクト/ロードマップ.md', tags: ['計画'], text: '第1四半期はまずローカルグラフの新しい表示、モバイルはその後。' },
    { title: '抜き書き', path: '読書/抜き書き.md', tags: ['読書'], text: '気になった一文はまずここへ。対応するノートには、あとでリンクする。' },
    { title: '執筆計画', path: '執筆計画.md', tags: ['執筆'], text: '長文を週に1本以上。テーマは抜き書きから選ぶ。' },
    { title: 'Rust 学習', path: '学習/Rust 学習.md', tags: ['学習'], text: '所有権、借用、ライフタイム。1週間で公式ガイドを読み通す。' },
    { title: '京都の旅程', path: '旅行/京都の旅程.md', tags: ['旅行'], text: '3日目は哲学の道。夜は暗い場所を探して星を見る。' },
    { title: 'カメラと機材', path: '写真/カメラと機材.md', tags: ['写真'], text: '14mm f/1.8、ポータブル赤道儀、予備バッテリー2個、赤色ヘッドランプ。' },
    { title: '日記テンプレート', path: 'テンプレート/日記.md', tags: ['テンプレート'], text: '{{date}} {{weekday}}：今日いちばん大事な3つのこと。' },
    { title: '年間目標', path: '年間目標.md', tags: ['計画', '写真'], text: '本を24冊読み、天の川のアーチを1枚まるごと撮る。' },
    { title: '星見スポット', path: '旅行/星見スポット.md', tags: ['旅行', '星空'], text: '光害がボートル1〜2の星空保護区。天の川の撮影に向いている。' },
  ],

  notebook: {
    ui: {
      library: 'サンプルライブラリ', words: n => `${n}文字`, source: 'ソース', preview: 'プレビュー',
      readOnly: '閲覧専用のサンプル', closeTab: name => `「${name}」を閉じる`, close: '現在のタブを閉じる', minimize: '最小化',
      zoom: 'ウインドウを拡大', unzoom: 'ウインドウを元に戻す', sidebar: 'サイドバーの表示・非表示', empty: '開いているノートはありません',
      emptyHint: '左から選んでみてください。', clearFilter: 'タグの絞り込みを解除', hint: '左のノートを選んで、表示の違いを見る',
      hintNarrow: '左上のサイドバーボタンで、すべてのノートを見る', restore: 'クリックでウインドウを元に戻す', root: 'ライブラリ',
      kinds: { text: 'テキスト', math: '数式', board: 'キャンバス', mind: 'マインドマップ', flow: 'フローチャート', data: 'データビュー', code: 'コード', daily: '日記' },
    },
    folders: { writing: '執筆', math: '数式', board: 'キャンバス', mind: 'マインドマップ', flow: 'フローチャート', data: 'データビュー', code: 'コード', daily: '日記' },
    names: {
      welcome: 'ようこそ', trip: '星見旅行', quotes: '読書メモ', lensing: '重力レンズ', orbits: '軌道早見表',
      route: '星見の夜', method: 'ノートの取り方', review: '週の振り返り', books: '読書リスト', release: 'リリースボード',
      snippets: 'コードスニペット', today: '2026-11-29',
    },
    tags: {
      index: 'インデックス', travel: '旅行', stars: '星空', reading: '読書', astronomy: '天文',
      method: 'ノート術', review: '振り返り', project: 'プロジェクト', dev: '開発', daily: '日記',
    },
    board: {
      window: '狙い目 21:30 – 22:40', camp: 'キャンプ場 19:00', drive: '車で山頂へ 40分', sky: '雲量 < 30%？',
      peak: '山頂 21:30 · 天の川', kit: '赤色ライト\n予備電池 ×2\n保温ボトル', moon: '月の出は 22:40\nチャンスは1時間',
      yes: 'はい', no: 'いいえ、別の日に',
    },
    mind: {
      root: '第二の脳',
      collect: '収集', collectItems: ['クイックメモ', 'Web クリップ', '日記テンプレート'],
      organize: '整理', organizeItems: ['フォルダ', '階層タグ', 'お気に入り'],
      link: 'リンク', linkItems: ['双方向リンク [[ ]]', 'バックリンク', '星図'],
      review: '振り返り', reviewItems: ['週の振り返り', 'バージョン履歴'],
    },
    flow: {
      start: '日曜の夜', open: '今週の日記を開く', check: '未リンクの言及は？', link: 'バックリンクから追加',
      write: '振り返りを3行書く', end: '完了', yes: 'ある', no: 'ない',
    },
    books: {
      fields: { title: '書名', author: '著者', status: '状態', rating: '評価', finished: '読了日' },
      status: { want: '読みたい', reading: '読書中', done: '読了' },
      views: { grid: 'テーブル', kanban: 'かんばん', gallery: 'ギャラリー', calendar: 'カレンダー' },
      items: [
        ['惑星へ', 'カール・セーガン'],
        ['ホーキング、宇宙を語る', 'スティーヴン・ホーキング'],
        ['忙しすぎる人のための宇宙講座', 'ニール・ドグラース・タイソン'],
        ['人類が知っていることすべての短い歴史', 'ビル・ブライソン'],
        ['COSMOS', 'カール・セーガン'],
        ['三体', '劉慈欣'],
      ],
    },
    release: {
      fields: { title: '項目', stage: '段階', area: '領域' },
      stages: { todo: '未着手', doing: '進行中', shipped: 'リリース済み' },
      views: { kanban: 'かんばん', grid: 'テーブル' },
      items: [
        ['星図のローカルビュー', 'グラフ'],
        ['PDF 書き出しのヘッダー', '書き出し'],
        ['キャンバスの整列ガイド', 'キャンバス'],
        ['7つの表示言語', 'i18n'],
        ['自動バックアップ', 'ストレージ'],
        ['モバイルでの閲覧', 'プラットフォーム'],
      ],
    },
    bodies: {
      welcome: N => `# サンプルライブラリへようこそ

左のフォルダには、種類ごとにノートが入っています。開くと Nolora での見え方がわかります。右下の「ソース」を押せば、ディスク上の中身をいつでも確認できます。ただの \`.md\` ファイルです。

- [[${N.route}]] キャンバス：付箋、図形、コネクタ、手書き
- [[${N.method}]] マインドマップ：左右に展開
- [[${N.lensing}]] 数式：インラインとブロックの LaTeX
- [[${N.review}]] フローチャート
- [[${N.books}]] ひとつのデータを4つのビューで
- [[${N.snippets}]] コードハイライト
`,
      trip: N => `# 星見旅行

出発前に [[${N.lensing}]] を読み終えて、**メイ** と [[${N.route}|ルート]] を確認する。

- [x] 星見のキャンプ場を予約
- [ ] 三脚と予備バッテリーを持っていく
- [ ] オフライン星図をダウンロード

> 天の川は夜10時を過ぎるといちばん高くなり、月は22:40まで昇らない。

| 時間 | 予定 |
| --- | --- |
| 19:00 | キャンプ場に着いてテントを張る |
| 21:30 | 山頂で撮影開始 |
| 23:30 | 下山 |
`,
      quotes: N => `# 読書メモ

> この遠く離れた視点から見ると、地球は特に興味を引くものには見えないかもしれない。
>
> それがここ。それが故郷。それが私たちだ。

『惑星へ』を読みながら書き写した一節。考えたことは [[${N.method}]] の「振り返り」の枝へ。

---

1. 書き出して、はじめて考えがまとまる
2. フォルダより、リンクのほうが記憶に近い
3. 読み返すたびに、別の本になる
`,
      lensing: () => `# 重力レンズ

質量の大きな天体は、近くを通る光を曲げる。光源、レンズ、観測者が一直線に並ぶと、像は引き伸ばされてリングになる。その角半径がアインシュタイン角だ。

$$
\\theta_E = \\sqrt{\\frac{4GM}{c^2}\\,\\frac{D_{LS}}{D_L\\,D_S}}
$$

一直線からずれると、像の位置はレンズ方程式で決まる。

$$
\\beta = \\theta - \\frac{\\theta_E^{2}}{\\theta}
$$

数式は行内にも書ける。太陽の縁をかすめる光の曲がりはおよそ $\\alpha \\approx 1.75''$、そして $E = mc^2$。
`,
      orbits: () => `# 軌道早見表

| 量 | 式 |
| --- | --- |
| シュワルツシルト半径 | $r_s = \\dfrac{2GM}{c^2}$ |
| 脱出速度 | $v_e = \\sqrt{\\dfrac{2GM}{r}}$ |
| ケプラーの第3法則 | $T^2 \\propto a^3$ |

質量 $M$ のまわりを長半径 $a$ で回る軌道の周期：

$$
T = 2\\pi\\sqrt{\\frac{a^{3}}{GM}}
$$
`,
      route: (N, blk) => `# 星見の夜

その夜の予定を1枚のキャンバスに。付箋、図形、コネクタ、手書きが、ひとつのノートに収まる。

${blk}
`,
      method: (N, blk) => `# ノートの取り方

${blk}

どの枝も折りたたみや色の変更ができ、片側・下向き・フィッシュボーンのレイアウトにも切り替えられる。
`,
      review: (N, blk) => `# 週の振り返り

毎週日曜の夜に10分、その週のノートをつなげる。

${blk}
`,
      books: (N, blk) => `# 読書リスト

同じデータを、テーブル、かんばん、ギャラリー、カレンダーで切り替えて見る。

${blk}
`,
      release: (N, blk) => `# リリースボード

${blk}
`,
      snippets: () => `# コードスニペット

ノート内の双方向リンクを数える：

${fence}rust
/// ノート内の [[双方向リンク]] を数える
fn count_links(note: &str) -> usize {
    note.match_indices("[[").count()
}
${fence}

あるノートへのバックリンクをすべて探す：

${fence}typescript
export function backlinks(notes: Note[], title: string) {
  const mark = \`[[\${title}]]\`;
  return notes.filter(note => note.body.includes(mark));
}
${fence}
`,
      today: N => `# 2026年11月29日（土）

## 今日いちばん大事な3つのこと

- [x] [[${N.trip}]] を整理する
- [x] [[${N.lensing}]] に数式を足す
- [ ] [[${N.review}]] をやる

## メモ

雲が予報より早く晴れた。明日の夜は天の川が見えそう。
`,
    },
  },
};
