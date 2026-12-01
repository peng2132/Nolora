# Review changes

For a local diff or PR, read the [root rules](AGENTS.md), then follow its links to the affected modules. Check the actual entry points and callers and look up existing coverage in the [regression index](tests/README.en.md#regression-index). Report issues supported by the diff and its context.

## Regressions to look for

- Check file boundaries, revision checks, and failure behavior on the actual paths for saves, recovery, moves, deletion, or cleanup. Loss of existing notes, drafts, attachments, or backups blocks merging.
- After a note or workspace switch, check whether a stale save confirmation, search result, or file notification can change the new state. For input changes, check composition, confirmation, and undo order.
- Check compatibility with existing notes and backups, IPC between the frontend and Rust, platform behavior, and index or sort results. Describe what users would see after upgrading.
- For CI and release changes, use the [maintainer guide](docs/maintainers.en.md) to check triggers, versions, and assets. Review where signing credentials are used and how each update signature is verified. For updater changes, check the upgrade path for each installer format and confirm that a failed save keeps the installer from starting.

## Record the outcome

Order findings by impact. Give the file and line, the conditions that trigger each issue, and its user-visible effect. Include reproduction or test evidence when available.

Record existing CI failures with the verification results and group failures with the same cause. Distinguish checks that ran from checks still needed. Windows, macOS, and Linux CI run all applicable Rust regressions. Browser tests use a stand-in for IPC. See the [test guide](tests/README.en.md) for native test coverage. If there are no concrete findings, state the review scope and any behavior still to verify.
