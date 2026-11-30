# Tauri commands and local data

This file applies to `src-tauri/` alongside the [root rules](../AGENTS.md).

## Find the entry point by change

| Change | Read first |
| --- | --- |
| Commands, events, or permissions | [Command registration and handlers](src/commands.rs), [window capabilities](capabilities/main.json), and [frontend bridge](../src/desktop.ts) |
| Saves, drafts, moves, or version history | [Documents](src/documents.rs), [file operations](src/files.rs), and [version history](src/history.rs) |
| Catalog refreshes, search, or note links | [Library](src/library.rs), [search](src/search.rs), and [link relations](src/relations.rs) |
| Backup, restore, or attachment cleanup | [Backups](src/backup.rs) and [commands](src/commands.rs) |
| macOS native input | [Native input](src/native_input.m), [build entry point](build.rs), and [frontend input bridge](../src/native-text-input.ts) |
| App windows, menus, or display refresh rate | [Window configuration](tauri.conf.json), [commands and menus](src/commands.rs), and [macOS refresh-rate handling](src/frame_rate.rs) |

## Local data rules

- Preserve command-layer session validation and file-layer path checks when working in the active library. Reuse the existing relative-path, directory-handle, symlink, and Windows reparse-point checks. Use the existing entry points for paths outside the library selected through system dialogs.
- Keep the on-disk revision check before saves and confirmation after writes. Preserve any recoverable draft when a request is stale or a write fails. Follow the existing rules for BOMs, line endings, and trailing newlines. Keep a copy of the original bytes when converting a legacy encoding.
- Check moves, restores, and attachment cleanup with an existing destination, external changes, and partial failures. Recheck drafts and the eligibility of cleanup candidates before removing anything. Use a temporary library to verify that source files and existing destination data are protected.
- Preserve results, ordering, and cancellation when optimizing catalog operations or search. An external edit can leave file size and modification time unchanged. Retain the existing checks against disk.

Check the relevant `cfg` branches when changing cross-platform behavior. The [test guide](../tests/README.en.md) describes Rust tests, the system Trash case, and macOS native tests. Record the actual platforms and entry points you exercised.
