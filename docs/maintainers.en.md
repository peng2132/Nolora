# Maintainer guide

[简体中文](maintainers.md)

## CI and the main branch

The [regression workflow](../.github/workflows/regression.yml) runs on pull requests and updates to `main`. It can also run on demand. Ubuntu checks the frontend build, unit tests, and Chromium interactions. Windows, macOS, and Linux run every applicable Rust test, including file locks, note recovery, moves, attachments, and backup restores. macOS also tests the native input bridge and app icon. `Nolora CI` combines these results.

1. Once the regression workflow and its tests reach `main`, verify that `Nolora CI` passes on a PR.
2. In GitHub, open **Settings → Rules → Rulesets** and import the [main branch rules](../.github/rulesets/main.json). Confirm that they apply to `main` and that the required check comes from GitHub Actions, then enable them. Changes go through PRs with review threads resolved. The rules block force pushes and deletion of `main`. There is no minimum approval count at present. `CODEOWNERS` assigns reviewers.
3. Enable [private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) and Dependabot alerts in the repository's security settings. Check that contributors can see the private reporting option. The [Dependabot configuration](../.github/dependabot.yml) schedules weekly updates for Actions, npm, and Cargo.

## Build from source

Follow the [local development instructions](../CONTRIBUTING.en.md#local-development) to install the toolchain and dependencies. On an Apple Silicon Mac, run the following command from the repository root to build an unsigned DMG for local testing.

```sh
npm run desktop -- build --ci --no-sign --target aarch64-apple-darwin --bundles dmg -- --locked
```

The default output directory is `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`. For packaging changes, record the platform, architecture, and test installation results in the PR.

## Update signing

The desktop app checks `latest.json` on GitHub Releases. Official builds embed a public key. The matching private key signs each update package and binds it to its version. Apple code signing and notarization continue to use the Apple credentials in the `release` environment. [Update manifest](https://github.com/peng2132/Nolora/releases/latest/download/latest.json)

To enable updates for the first time, the maintainer generates a Tauri update key pair locally. Use a private path outside the checkout. [Tauri update signing](https://v2.tauri.app/plugin/updater/#signing-updates)

```sh
npm run desktop -- signer generate --write-keys /path/to/private/nolora-updater.key
```

In GitHub, configure these values under **Settings → Secrets and variables → Actions** and **Settings → Environments → release**.

| Name | Where | Value |
| --- | --- | --- |
| `NOLORA_UPDATER_PUBLIC_KEY` | Repository Actions variable | The full contents of the `.key.pub` file |
| `TAURI_SIGNING_PRIVATE_KEY` | `release` environment secret | The full contents of the `.key` file |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `release` environment secret | The password, if one was set when generating the key |

Use the same key pair for subsequent releases. Keep a secure backup of the private key and password. If the key is lost, existing installs require a manual upgrade to a build with the new public key. Development and test packages from the default source configuration build without credentials. The update controls appear in release builds with an embedded public key.

## Release rules

Every release follows these rules, whoever prepares it. When a situation is not covered here, stop and ask the maintainer.

1. **Release on request.** Start a release only when the maintainer asks for one in the current task. Merging the preparation PR, starting a publishing run, pushing a tag, and deploying the website each need their go-ahead. Approval for one release does not carry over to the next.
2. **One preparation PR.** Merge the feature and fix PRs first. The preparation PR updates the version, the release notes, and the website’s version labels and direct installer links. Run `node scripts/check-release-version.mjs vMAJOR.MINOR.PATCH` before merging.
3. **Agree on the version.** It is higher than the current Latest release. Confirm the number with the maintainer before opening the PR.
4. **Write the notes for people who use the app.** [`docs/releases/`](releases/) holds one file per version, with `## 更新内容` followed by `## What's new`. Both sections make the same points, and each item says what a user will notice. If upgrading takes a manual step, say so. Leave out pull request lists, contributor lists, changelog links, and work users cannot see. The workflow adds the download section, and nothing on the release page is generated. [v0.1.1 notes](releases/v0.1.1.md)
5. **Only the workflow publishes.** Review the artifact from a `Desktop release` verification run on `main`. The publishing run requires its artifact ID and checks that the verification succeeded for the release commit. Leave releases, assets, and the update manifest untouched outside the workflow.
6. **Published versions stay as they are.** Keep every published tag and asset. A fix ships as a higher patch release.
7. **Keep upgrades working.** Use the same update key pair and the same WiX `upgradeCode` in every release. Changes to the installer formats, asset names, or signing need the maintainer's decision before the release, with each upgrade path tested.
8. **Verify, then report what was covered.** After publishing, check the release page, the assets, and `latest.json`, then run the smoke tests below. Compare the app icon with other apps in the Dock, the Windows taskbar, and a Linux launcher. Report the version, tag, commit, and workflow run, list the platforms you installed on, and name the ones still to be checked.
9. **Deploy the website last.** Once the release is Latest, run `npm run deploy` in `web/` with the maintainer's go-ahead so the site shows the same version.

## Prepare and verify a release

1. Choose a version higher than the current Latest release. In the release preparation PR, sync `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`. Add `docs/releases/v0.1.2.md` with the release notes. Update the installer URLs in `web/index.html` and the download version labels there and in `web/src/locales/`. With Rust 1.95, run `node scripts/check-release-version.mjs v0.1.2` from the repository root, replacing the example with the intended tag. Merge once `Nolora CI` passes.
2. Run `Desktop release` from `main` with `verify_only` selected. The workflow runs regressions, builds the packages below, verifies the update signatures, and generates `latest.json` and `SHA256SUMS.txt`. Review `verified-release-assets` and record its artifact ID from the run summary. The artifact is available for 14 days.
3. To publish, clear `verify_only` and supply the artifact ID as `verified_artifact_id` in a run for the same commit. The workflow creates the tag if needed. You can also push an annotated `vMAJOR.MINOR.PATCH` tag on that commit with the message `verified-artifact: ID`. Both routes check the artifact's origin and checksums, then publish those files. The complete Release goes public as Latest with the notes from `docs/releases/` and the download section. Existing releases and versions at or below Latest are rejected. [Release workflow](../.github/workflows/release.yml)
4. Review the notes and assets on GitHub and confirm that Latest serves a `latest.json` pointing to its tag. To verify downloads, put them in a directory with `SHA256SUMS.txt` and run `shasum -a 256 -c --ignore-missing SHA256SUMS.txt`. Use a temporary library to open, create, edit, and save notes during first-install and upgrade smoke tests. Restart and reopen the notes afterwards.

| Platform | Installer | In-app update |
| --- | --- | --- |
| macOS (Apple Silicon) | Signed DMG with a notarized app | `Nolora.app.tar.gz` |
| Windows (x64) | EXE with a Simplified Chinese or English default based on the Windows display language, English MSI, Simplified Chinese MSI | The installed EXE or the MSI in the installed language, with a release-page link if the language cannot be identified |
| Linux (x64) | DEB and AppImage | The installed package type. DEB may prompt for system authorization. |

On builds with in-app updates, the app checks after startup and every six hours while running. A new-version card appears at the lower left with release notes on request. The install action downloads the signed installer, saves the active note, and applies the update and restart. **Settings → Software update** also offers a manual check. Versions released before in-app updates require one manual upgrade. Users of the v0.1.3 and v0.1.4 Windows MSIs need to install the matching v0.1.5 MSI once. From v0.1.5 onward the app identifies the installed MSI language automatically.

When smoke-testing an upgrade, verify that the lower-left card leaves editor focus intact. Open the release notes, choose **Later**, continue editing, then apply the update and confirm that the temporary library opens after restart. Test the EXE and both MSI languages on Windows, and the DEB and AppImage on Linux. The [Windows in-app update smoke workflow](../.github/workflows/windows-upgrade-smoke.yml) installs the previous public Windows packages and exercises updating to the public Latest release. Keep the Windows WiX `upgradeCode` stable across releases so existing MSI installs can upgrade in place.

If an upload is interrupted, inspect the assets in the draft before recovering it. Keep published tags and assets intact and ship fixes in a higher patch release. The standalone `Package macOS` workflow produces signed Actions artifacts. Use `Desktop release` for the stable release.
