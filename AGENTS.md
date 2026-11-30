# Nolora Agent Instructions

Nolora is an offline Markdown notebook for desktop. Notes live in a folder the user selects, and the Markdown files are the source of truth. See [Contributing](CONTRIBUTING.en.md) for development, reporting, and pull request instructions.

## Before editing

- Run `git status --short --branch` to identify the current branch and existing changes. Use the current task's checkout. Read the entry point, its callers, and the relevant tests before editing. Preserve unrelated changes and keep each PR focused on one problem or feature.
- Saves, draft recovery, file moves, attachment cleanup, and backup restores affect original user data. Check compatibility with existing data, external disk changes, conflicts, and partial failures in a temporary test library.
- Use synthetic notes in issues, PRs, tests, and screenshots. Remove secrets, real file paths, and personal details from public materials. Keep credentials and workstation-specific paths local.
- Follow the user's authorization for commits, pushes, merges, releases, and GitHub settings changes.
- Start a release only when the user asks for one in the current task, and follow every [release rule](docs/maintainers.en.md#release-rules). Each step that publishes something needs its own go-ahead.

## Find the rules by path

| Change | Read first |
| --- | --- |
| UI, editor, translations, or desktop bridge in `src/` | [Frontend rules](src/AGENTS.md) |
| Commands, file I/O, indexing, backups, or native code in `src-tauri/` | [Tauri rules](src-tauri/AGENTS.md) |
| `tests/` or Rust regression tests | [Test commands and regression index](tests/README.en.md) |
| `.github/`, packaging, versions, or releases | [Maintainer guide](docs/maintainers.en.md) |
| Reviewing a diff or PR | [Review rules](REVIEW.md) |

For changes to IPC commands, events, data formats, or saving, read both module guides. Trace the frontend call to its Rust handler and identify the regression tests affected.

## Verification

| Change | Checks |
| --- | --- |
| TypeScript, translations, or frontend build changes | `npm run build` and `npm test` |
| Editor, search, or list interaction | Also run `npm run test:browser` and exercise the affected behavior in an empty test library |
| File operations, indexing, backup, or commands in `src-tauri/` | `cargo +1.95.0 test --manifest-path src-tauri/Cargo.toml --locked` |
| macOS native input or app icons | Run `npm run test:native` using the [native test instructions](tests/README.en.md#run-and-replay-tests). Check candidate windows with the system input method |
| `.github/`, packaging, or versions | Check the workflows, ruleset, and release steps. Record which systems and architectures you verified |
| Documentation or rules only | Check links, paths, and commands against the checkout and review the diff |

Test the affected user behavior. Before handing off the change, review the diff and report which checks ran, their results, and the environments they covered.

## Documentation languages

Write agent-facing Markdown in English. Keep the Simplified Chinese and English editions of public guides in sync and link them to each other. Provide both languages in GitHub issue and pull request templates.
