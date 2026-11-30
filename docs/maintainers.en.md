# Maintainer guide

[简体中文](maintainers.md)

## CI and the main branch

The [regression workflow](../.github/workflows/regression.yml) runs on pull requests and updates to `main`. It can also run on demand. Ubuntu checks the frontend build, unit tests, and Chromium interactions. macOS and Linux run the Rust regressions. macOS also tests the native input bridge and app icon. Windows checks that the app and its Rust tests compile. `Nolora CI` combines these results.

1. Once the regression workflow and its tests reach `main`, verify that `Nolora CI` passes on a PR.
2. In GitHub, open **Settings → Rules → Rulesets** and import the [main branch rules](../.github/rulesets/main.json). Confirm that they apply to `main` and that the required check comes from GitHub Actions, then enable them. Changes go through PRs with review threads resolved. The rules block force pushes and deletion of `main`. There is no minimum approval count at present. `CODEOWNERS` assigns reviewers.
3. Enable [private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/configure-for-a-repository) and Dependabot alerts in the repository's security settings. Check that contributors can see the private reporting option. The [Dependabot configuration](../.github/dependabot.yml) schedules weekly updates for Actions, npm, and Cargo.

## Build from source

Follow the [local development instructions](../CONTRIBUTING.en.md#local-development) to install the toolchain and dependencies. On an Apple Silicon Mac, run the following command from the repository root to build an unsigned DMG for local testing.

```sh
npm run desktop -- build --ci --no-sign --target aarch64-apple-darwin --bundles dmg -- --locked
```

The default output directory is `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/`. For packaging changes, record the platform, architecture, and test installation results in the PR.

## Prepare and verify a release

Maintainers sign, notarize, and publish official installers.

1. In the release preparation PR, sync the app version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`. With Rust 1.95, run `node scripts/check-release-version.mjs v0.1.0` from the repository root. Use the intended tag in place of the example.
2. After merging the PR, run `Desktop release` from `main` in GitHub Actions. You can also push a `vMAJOR.MINOR.PATCH` tag for a release commit on `main`. The [release workflow](../.github/workflows/release.yml) checks the version and reruns the regressions.
3. The workflow builds a signed DMG with a notarized macOS Apple Silicon app, an EXE with a language selector and two localized MSIs for Windows x64, and a DEB and AppImage for Linux x64. After the regressions and installer checks pass, it generates `SHA256SUMS.txt` and publishes the GitHub Release. When run from `main`, it creates the version tag at publication. Use the `verify_only` input to build installers and review the Actions artifacts before publishing.
4. Check the release notes and platform downloads. Download the installer and `SHA256SUMS.txt` to the same directory and run `shasum -a 256 -c --ignore-missing SHA256SUMS.txt` to verify it. For an installation smoke test, open, create, edit, and save notes in a temporary library, then restart the app and check that the notes still open.

The workflow stops if a release already exists for the tag. If an interrupted upload leaves an incomplete draft, a maintainer reviews its assets before deciding whether to upload missing files or recreate the draft.
