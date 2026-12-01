# 维护者手册

[English](maintainers.en.md)

## CI 与主分支

[回归测试工作流](../.github/workflows/regression.yml) 在 PR 和 `main` 更新时运行，也能手动运行。Ubuntu 检查前端构建、单测和 Chromium 交互。Windows、macOS 和 Linux 运行各自适用的全部 Rust 测试，覆盖文件锁、笔记恢复、移动、附件和备份还原。macOS 还跑原生输入桥和图标测试。`Nolora CI` 汇总这些结果。

1. 回归工作流和它使用的测试文件进入 `main` 后，先验证一次 PR 的 `Nolora CI` 通过。
2. 在 GitHub 的 `Settings → Rules → Rulesets` 导入 [主分支规则](../.github/rulesets/main.json)。确认目标是 `main`，必过检查来自 GitHub Actions，然后启用。规则要求通过 PR 合并、解决审阅讨论，禁止强推或删除 `main`。当前不设独立审批人数，`CODEOWNERS` 用于指派审阅。
3. 在仓库安全设置启用 [私下漏洞报告](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) 和 Dependabot alerts，并以普通贡献者身份确认报告入口。每周的 Actions、npm 和 Cargo 版本更新由 [Dependabot 配置](../.github/dependabot.yml) 管理。

## 从源码打包

按 [本地开发说明](../CONTRIBUTING.md#本地开发) 安装工具链和依赖。在 Apple Silicon Mac 上，从仓库根目录运行下列命令即可生成未签名的试用 DMG。

```sh
npm run desktop -- build --ci --no-sign --target aarch64-apple-darwin --bundles dmg -- --locked
```

默认输出目录是 `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`。贡献者提交打包相关改动时，在 PR 里记录试装的平台、架构和实际结果。

## 更新签名

桌面客户端从 GitHub Releases 的 `latest.json` 检查更新。正式构建将公钥嵌入客户端，并用对应私钥为更新包及其版本签名。Apple 签名与公证继续使用 `release` 环境中已有的 Apple 凭据。 [更新清单](https://github.com/peng2132/Nolora/releases/latest/download/latest.json)

首次启用更新时，由维护者在本机生成 Tauri 更新密钥。把示例路径替换为仓库外的私密路径。 [Tauri 更新签名文档](https://v2.tauri.app/plugin/updater/#signing-updates)

```sh
npm run desktop -- signer generate --write-keys /path/to/private/nolora-updater.key
```

在 GitHub 的 **Settings → Secrets and variables → Actions** 和 **Settings → Environments → release** 中配置以下值。

| 配置 | 位置 | 值 |
| --- | --- | --- |
| `NOLORA_UPDATER_PUBLIC_KEY` | 仓库 Actions 变量 | `.key.pub` 文件的完整内容 |
| `TAURI_SIGNING_PRIVATE_KEY` | `release` 环境 Secret | `.key` 文件的完整内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `release` 环境 Secret | 生成密钥时设置的密码，只有设置了密码才需要填写 |

后续正式版继续使用同一对密钥。私钥和密码由维护者保管并安全备份。若丢失私钥，已安装的客户端无法用现有公钥验证新密钥签名的包，用户需要手动安装采用新公钥的版本。普通的源码开发和试用打包可以直接运行，只有注入更新公钥的发行构建才显示更新入口。

## 发版规则

每次发版都按下面的规则走，谁来准备都一样。遇到这里没写到的情况，先停下来问维护者。

1. **有人要求才发版。** 维护者在当前任务里明确提出后才开始。合并发布准备 PR、启动正式发布、推送标签、部署官网，每一步都要先得到同意。上一次发版的同意不能沿用到下一次。
2. **一个发布准备 PR。** 功能和修复的 PR 先合并。发布准备 PR 更新版本号、发行说明、官网版本标记和安装包直链。合并前运行 `node scripts/check-release-version.mjs vMAJOR.MINOR.PATCH`。
3. **版本号先商量。** 版本号高于当前 Latest。开 PR 前先和维护者确认。
4. **发行说明写给用户看。** [`docs/releases/`](releases/) 里每个版本一个文件，先写 `## 更新内容`，再写 `## What's new`。两段讲的是同一批改动，每一条都说清楚用户会看到什么变化。升级需要手动操作时要写明。不写 PR 列表、贡献者名单、变更对比链接，也不写用户看不到的改动。下载说明由工作流补在后面，发行页上没有自动生成的内容。 [v0.1.1 的发行说明](releases/v0.1.1.md)
5. **只通过工作流发布。** 先在 `main` 运行 `Desktop release` 并审阅产物。发布时须提供产物 ID，工作流会核实该产物来自同一个提交的成功验收。工作流之外保持 Release、附件和更新清单原样。
6. **发布后保持原样。** 保留每一个已发布的标签和附件。有问题就发一个更高的补丁版本。
7. **保证能升级。** 每个版本都用同一对更新密钥和同一个 WiX `upgradeCode`。安装包格式、附件文件名或签名方式要变动时，先由维护者决定，并把每条升级路径都测一遍。
8. **验收后如实汇报。** 发布后核对发行页、附件和 `latest.json`，再做下面的试装。把应用图标和其他应用放在一起对比，分别看 macOS 程序坞、Windows 任务栏和 Linux 启动器。汇报版本号、标签、提交和工作流运行，列出实际试装过的平台，并写明还没验证的平台。
9. **最后部署官网。** 新版本成为 Latest 后，征得维护者同意，在 `web/` 里运行 `npm run deploy`，让官网显示同一个版本号。

## 生成和验收发行版

1. 在发布准备 PR 中选一个高于当前 Latest 的版本，同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 和 `src-tauri/tauri.conf.json`。新增 `docs/releases/v0.1.2.md` 写发行说明。更新 `web/index.html` 的安装包直链，以及该文件和 `web/src/locales/` 中的下载版本标记。在仓库根目录用 Rust 1.95 运行 `node scripts/check-release-version.mjs v0.1.2`，将示例标签替换成待发布版本。等 `Nolora CI` 通过后合并。
2. 在 `main` 上勾选 `verify_only` 运行 `Desktop release`。工作流会跑回归、构建下表的产物、验证更新签名，并生成 `latest.json` 和 `SHA256SUMS.txt`。审阅 `verified-release-assets` 后，从运行摘要记下产物 ID。产物保留 14 天。
3. 发布时，在同一个提交上取消勾选 `verify_only`，将已审阅的产物 ID 填入 `verified_artifact_id`。工作流会在需要时创建标签。也可为该提交推送带附注的 `vMAJOR.MINOR.PATCH` 标签，附注写为 `verified-artifact: ID`。两种方式都会核实产物来源和校验和，再发布这套文件。附件齐全后，GitHub Release 才公开并成为 Latest，发行页显示 `docs/releases/` 的发行说明及下载说明。已有 Release 或不高于当前稳定版的版本会被拒绝。 [发布工作流](../.github/workflows/release.yml)
4. 核对 GitHub 的发行说明和附件，并确认 Latest 的 `latest.json` 指向对应标签。将要校验的文件与 `SHA256SUMS.txt` 下载到同一目录，用 `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` 核对。首次安装及跨版本升级都使用临时笔记库，检查打开、新建、编辑、保存和重启后读取。

| 平台 | 下载安装 | 应用内更新 |
| --- | --- | --- |
| macOS（Apple 芯片） | 含已公证应用的签名 DMG | `Nolora.app.tar.gz` |
| Windows（x64） | 根据 Windows 显示语言默认简体中文或英文的 EXE、英文 MSI、简体中文 MSI | 对应已安装的 EXE 或同语言 MSI；若无法确认 MSI 语言，客户端会提供发行页链接 |
| Linux（x64） | DEB、AppImage | 对应已安装的包格式；DEB 可能会请求系统授权 |

支持应用内更新的客户端启动后及运行期间每隔 6 小时检查一次。发现新版时，左下角出现提醒，用户可以点开查看更新内容。点击安装会下载签名安装包、保存当前笔记、安装更新并重启。**设置 → 软件更新**也可以手动检查。更新功能加入前的版本需要手动安装一次新版。通过 Windows MSI 安装 v0.1.3 或 v0.1.4 的用户，需要手动安装一次相同语言的 v0.1.5 MSI。从 v0.1.5 起，应用会自动识别已安装的 MSI 语言。

试装时确认左下角出现更新提醒后编辑器仍保有焦点。打开更新内容，选择「稍后」并继续编辑，再应用更新并确认重启后能打开原笔记。Windows 分别试装 EXE 和两个语言的 MSI，Linux 分别试装 DEB 和 AppImage。[Windows 应用内升级工作流](../.github/workflows/windows-upgrade-smoke.yml) 会安装此前公开的 Windows 安装包，再测试通过应用升级到公开的 Latest。各版本保持 WiX 的 `upgradeCode` 一致，让原有 MSI 可以原地升级。

若上传中断留下草稿，维护者检查附件后再处理草稿。正式发布后保留原标签和产物，修正通过下一个更高的补丁版本发布。单独的 `Package macOS` 仅在 Actions 中保留签名打包产物，稳定版本通过 `Desktop release` 发布。
