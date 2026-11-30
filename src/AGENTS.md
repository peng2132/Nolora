# Frontend and desktop bridge

This file applies to `src/` alongside the [root rules](../AGENTS.md).

## Find the entry point by behavior

| Change | Read first |
| --- | --- |
| Input, drafts, autosave, or switching notes | [Editor](editor.tsx), [note buffer](buffer.ts), and [workspace](App.tsx) |
| Catalog, search, or file notifications | [Catalog state](catalog.ts), [search dialog](search-dialog.tsx), and [workspace](App.tsx) |
| Desktop commands, events, or return values | [Desktop bridge](desktop.ts), [types](types.ts), and [Tauri rules](../src-tauri/AGENTS.md) |
| UI text, errors, or formatting | [Translation entry point](i18n/index.ts) and [language list](i18n/languages.json) |

## Editing and asynchronous results

- When the editor is mounted, capture the current CodeMirror document for saves and draft checkpoints. Preserve how the buffer uses `draftId`, `editSeq`, and `baseRevision`. Check saving while switching or closing notes and while an input method is composing text.
- Keep the relevant session, note, or request-version checks when applying asynchronous read, search, or save results. Use catalog generations for file notifications and follow the existing refresh path when a generation is missed.
- When changing desktop IPC, check command names, arguments, events, and return types together. Use the desktop app to test real note reads and writes, system menus, and permissions. Browser regressions use synthetic notes and a stand-in for IPC.
- Add user-visible text through the existing translation layer. Match keys and ICU arguments in every locale and run `npm run check:i18n`.

For changes to native Chinese input, read the [frontend input bridge](native-text-input.ts) and its [macOS implementation](../src-tauri/src/native_input.m). Run the native regressions for strings and selection ranges, then use the system input method to check candidates, confirmation, or undo where relevant. See the [test guide](../tests/README.en.md) for cases and replay commands.
