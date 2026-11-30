# 维护者手册

[English](maintainers.en.md)

## CI 与主分支

[回归测试工作流](../.github/workflows/regression.yml) 在 PR 和 `main` 更新时运行，也能手动运行。Ubuntu 检查前端构建、单测和 Chromium 交互。macOS 和 Linux 跑 Rust 回归，macOS 还跑原生输入桥和图标测试。Windows 检查应用与测试代码能否编译。`Nolora CI` 汇总这些结果。

1. 回归工作流和它使用的测试文件进入 `main` 后，先验证一次 PR 的 `Nolora CI` 通过。
2. 在 GitHub 的 `Settings → Rules → Rulesets` 导入 [主分支规则](../.github/rulesets/main.json)。确认目标是 `main`，必过检查来自 GitHub Actions，然后启用。规则要求通过 PR 合并、解决审阅讨论，禁止强推或删除 `main`。当前不设独立审批人数，`CODEOWNERS` 用于指派审阅。
3. 在仓库安全设置启用 [私下漏洞报告](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) 和 Dependabot alerts，并以普通贡献者身份确认报告入口。每周的 Actions、npm 和 Cargo 版本更新由 [Dependabot 配置](../.github/dependabot.yml) 管理。

## 从源码打包

按 [本地开发说明](../CONTRIBUTING.md#本地开发) 安装工具链和依赖。在 Apple Silicon Mac 上，从仓库根目录运行下列命令即可生成未签名的试用 DMG。

```sh
npm run desktop -- build --ci --no-sign --target aarch64-apple-darwin --bundles dmg -- --locked
```

默认输出目录是 `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`。贡献者提交打包相关改动时，在 PR 里记录试装的平台、架构和实际结果。

## 生成和验收发行版

正式安装包的签名、公证和发布由维护者负责。

1. 在发布准备 PR 中同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 和 `src-tauri/tauri.conf.json` 的应用版本。在仓库根目录用 Rust 1.95 运行 `node scripts/check-release-version.mjs v0.1.0`，把示例标签替换成实际版本。
2. PR 合并后，在 GitHub Actions 的 `Desktop release` 中从 `main` 运行工作流。也可以为 `main` 上的待发布提交推送 `vMAJOR.MINOR.PATCH` 标签。[发布工作流](../.github/workflows/release.yml) 会核对版本并重跑回归测试。
3. 工作流生成 macOS Apple Silicon 签名 DMG，内含已公证的应用。Windows x64 提供可选择语言的 EXE，以及中英文两个 MSI。Linux x64 提供 DEB 和 AppImage。回归和安装包检查通过后，工作流计算 `SHA256SUMS.txt` 并公开发布 GitHub Release。从 `main` 手动运行时，版本标签在发布时创建。需要先验收时，勾选 `verify_only`，在 Actions 的产物中查看安装包。
4. 核对发行说明与各平台下载文件。将要校验的安装包与 `SHA256SUMS.txt` 下载到同一目录，用 `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` 核对。试装时用临时笔记库验证打开、新建、编辑、保存和重启后读取。

已有同标签发行版时，工作流会停止。若上传中断留下不完整草稿，维护者先检查已有附件，再决定补传或重建草稿。
