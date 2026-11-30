# Contributing

[简体中文](CONTRIBUTING.md)

You can contribute by reporting issues, improving the documentation, or changing the code. For security or privacy concerns, see [security reporting](SECURITY.en.md).

## Report an issue

Search [Issues](https://github.com/peng2132/Nolora/issues) for similar reports, then choose the bug or feature request form. For bugs, include the Nolora version, operating system and architecture, steps to reproduce, and what you expected and observed. If a note is needed to reproduce the bug, create a minimal example in a temporary folder.

## Local development

Install Node.js 22.12 or later in the 22.x series, Rust 1.95, and the [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/). If you're contributing from outside the repository, [fork it on GitHub](https://github.com/peng2132/Nolora/fork) and clone your fork. Create a branch from `main`, then run these commands from the repository root.

```sh
rustup toolchain install 1.95.0 --profile minimal
rustup override set 1.95.0
npm ci
npm run desktop -- dev
```

Use `npm run dev` for the browser preview. Use the desktop app to check document reads and writes, system menus, and native input.

## Open a pull request

1. Keep the change focused on one goal that can be verified on its own. For a bug fix, record the smallest reproduction and how you checked the fix.
2. Run the checks listed in the [development rules](AGENTS.md#verification). Follow the [regression test guide](tests/README.en.md) to set up and replay browser, Rust, and macOS native tests.
3. Push the branch to your fork and open a PR against `main` in the original repository. Use the template to describe the user-visible change, how to reproduce or exercise it, the checks you ran and their results, and any environments you did not cover. Include screenshots for UI changes and sanitized or synthetic examples for changes that involve note data.
4. On your first PR from a fork, GitHub may wait for a maintainer to approve the CI run. Wait for the checks and maintainer feedback, then add follow-up fixes and verification results in new commits.

Contributions are licensed under [Apache-2.0](LICENSE). Make sure you have the right to submit the material and retain the licensing information required by any third-party code or assets.
