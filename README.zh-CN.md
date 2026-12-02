<h1><img src="docs/assets/nolora-readme.zh-CN.webp" alt="Nolora · 一个人的思想，可以在这里慢慢长成一片宇宙。"></h1>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center"><strong>适用于 macOS、Windows 和 Linux 的开源 Markdown 桌面笔记。</strong></p>

<p align="center">
  选一个本地文件夹就能开始写。画板、思维导图和多维表格可以直接放进笔记，整个笔记库离线也能用。
</p>

<p align="center">
  <strong><a href="https://github.com/peng2132/Nolora/releases/latest">下载 Nolora</a></strong> ·
  <a href="#功能实拍">功能实拍</a> ·
  <a href="#从源码运行">从源码运行</a> ·
  <a href="#参与贡献">参与贡献</a>
</p>

## 功能实拍

下面是 Nolora 简体中文界面在 macOS 上的实拍，笔记内容来自虚构的「城市静处图鉴」。

### Markdown 笔记

边写边看 Markdown 排版，也可以切到源码或阅读模式。用 `[[笔记标题]]` 关联另一篇笔记，按标题、标签或正文搜索，在右侧面板查看大纲或反向链接。

![Nolora 中的散步手记，左侧是文件夹和收藏，中间是 Markdown 编辑器，右侧是文档大纲。](docs/assets/showcase/notes.zh-CN.webp)

### 画板

用画笔、图形、便签和连线画出散步路线。也可以插入库里的图片，随时从原笔记打开画板继续改。

![在 Nolora 画板里用连线、手绘笔画和便签标记沿河路线。](docs/assets/showcase/whiteboard.zh-CN.webp)

### 思维导图与流程图

从中心主题展开分支，把相关想法归在一起，内容变多时也可以切换导图布局。要梳理有先后顺序的步骤，可以插入流程图。

![用思维导图整理城市静处图鉴的地点、实地观察、资料整理和发布计划。](docs/assets/showcase/mind-map.zh-CN.webp)

### 多维表格

用日期、状态、评分和复选框记录每次到访，再按需要筛选、排序或分组。同一份记录可以切换为表格、看板、画册或日历。

![Nolora 多维表格中的到访记录，有彩色状态、日期和星级评分。](docs/assets/showcase/table.zh-CN.webp)

笔记库就是一个存放 `.md` 文件的文件夹。画板、导图和多维表格以块的形式写进对应笔记。应用还支持日记、模板、本地附件、历史版本和定期 ZIP 备份。

## 下载与上手

| 平台 | 安装方式 |
| --- | --- |
| macOS（Apple 芯片） | 打开 `.dmg`，将 Nolora 拖到「应用程序」。 |
| Windows（x64） | 运行 `.msi` 或 `.exe` 安装包。 |
| Linux（x64） | 安装 `.deb`，或给 `.AppImage` 添加执行权限后运行。 |

安装包和 SHA-256 校验文件见 [最新发行版](https://github.com/peng2132/Nolora/releases/latest)。

发现新版时，设置图标会显示一个小圆点。进入**设置 → 软件更新**可以检查版本、阅读发行说明，准备好再安装。

第一次打开时，点击「打开文件夹」，选择已有 Markdown 笔记的目录，或新建一个空文件夹。在可编辑的笔记中，点击工具栏的 **+** 按钮，或在新的一行输入 `/`，即可添加内容块。按 ⌘K 或 Ctrl+K 搜索整个笔记库。

## 从源码运行

安装 Node.js 22.x（至少 22.12）、Rust 1.95 和对应平台的 Tauri 2 构建依赖，详见 [开发环境](CONTRIBUTING.md#本地开发)。

```sh
git clone https://github.com/peng2132/Nolora.git
cd Nolora
npm ci
npm run desktop -- dev
```

运行 `npm run desktop -- build` 打包当前平台的桌面应用。编辑器使用 React、TypeScript 和 CodeMirror 6，Tauri 和 Rust 负责桌面集成、文件操作、索引和搜索。

## 参与贡献

提交问题或拉取请求前，请阅读 [贡献指南](CONTRIBUTING.md)。前端、浏览器、Rust 和 macOS 原生测试见 [回归测试说明](tests/README.md)。有打包或安全相关问题，可查看 [维护者手册](docs/maintainers.md) 和 [安全报告说明](SECURITY.md)。

Nolora 采用 [Apache-2.0 许可证](LICENSE)。
