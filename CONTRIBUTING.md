# 贡献指南

[English](CONTRIBUTING.en.md)

欢迎提交问题、改进文档或贡献代码。涉及安全或隐私的问题请先查看 [安全报告](SECURITY.md)。

## 报告问题

到 [Issues](https://github.com/peng2132/Nolora/issues) 搜索类似问题，再选择问题或功能建议表单。报告问题时请写明 Nolora 版本、系统及架构、复现步骤、预期和实际表现。涉及笔记内容时，请在临时文件夹里制作能复现问题的最小例子。

## 本地开发

准备 Node.js 22.12 或更新的 22.x 版本、Rust 1.95 和 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/)。外部贡献者先在 GitHub [Fork 本仓库](https://github.com/peng2132/Nolora/fork)，再克隆自己的 fork。从 `main` 创建分支后，在仓库根目录运行下列命令。

```sh
rustup toolchain install 1.95.0 --profile minimal
rustup override set 1.95.0
npm ci
npm run desktop -- dev
```

浏览器预览用 `npm run dev`。验证文档读写、系统菜单和原生输入时请启动桌面版。

## 提交 PR

1. 把改动限制在一个可以独立验证的目标。修复缺陷时，记录最小复现及回归验证。
2. 按 [开发规则](AGENTS.md#verification) 运行检查。浏览器、Rust 和 macOS 原生测试的准备及重放见 [回归测试说明](tests/README.md)。
3. 将分支推到你的 fork，再向原仓库的 `main` 提交 PR。用模板说明用户可见变化、复现或操作路径、实测结果和未覆盖的环境。涉及界面时附图，涉及笔记数据时附脱敏或虚构的样例。
4. 首次从 fork 提交 PR 时，GitHub 可能会等待维护者批准运行 CI。等待检查完成和维护者反馈，再以新提交补充修复与验证结果。

提交的贡献按 [Apache-2.0](LICENSE) 授权。请确保你有权提交相应内容，并保留第三方素材或代码要求附带的授权信息。
