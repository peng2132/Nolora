# ![Nolora · Where a single thought slowly grows into a universe.](docs/assets/nolora-readme.en.webp)

[简体中文](README.zh-CN.md)

Nolora is an offline Markdown notebook for desktop. Open a folder to browse, edit, and search the Markdown notes inside it. On the first launch, Nolora shows a sample library you can explore.

Check [GitHub Releases](https://github.com/peng2132/Nolora/releases) for published builds and their supported platforms, or build from source using the steps below.

- Find notes by folder, tag, recent activity, or favorites. Use ⌘K / Ctrl+K to search titles, tags, and note content. You can also search just one of those fields.
- Right-click a note row or click its ellipsis to favorite the note, copy a Markdown link, or manage the file. Paste the copied link into the note you have open.
- The editor renders Markdown as you type and shows editable markup on the line containing the cursor. Use ⌘E / Ctrl+E to switch to full source. Open reading mode and the outline from the note menu.
- In an editable note, type `/` at the start of a line, after a space, or after Chinese text. After Chinese text, also type the first letter of the command. You can search commands with **Insert** in the toolbar. Click a block to open its workspace, or double-click a shape to edit its text. Canvases support freehand drawing, shapes, connectors, and images from the library. **Save** writes changes to the note. **Back to note** saves them too.
- The editor saves changes after a pause. Use ⌘S / Ctrl+S to save immediately. If there is a write conflict, save a copy, load the version on disk, or keep your edits. If you keep your edits, the replaced version goes into history.
- **Version History…** in the note menu lists autosaves and replaced disk versions. Compare a version with the current text line by line, copy it, or restore it. Restoring a version can be undone. When viewing a copy of the original bytes, you can select the text encoding.
- Type `[[` to link to another note, or `[[note#` to choose a heading within it. Type `#` to autocomplete existing tags. The tag row below the title adds or removes tags in front matter. Tags such as `project/client-a` appear in a hierarchy in the sidebar.
- After you rename or move a note or folder, Nolora offers to update links that point to it.
- The outline and backlinks are in the right panel. Use ⌘⇧O / Ctrl+Shift+O to open the outline. Backlinks show the line containing each link. You can also find notes that mention the title and turn those mentions into links.
- Open notes appear as tabs. Use ⌘W to close a tab, ⌘⇧T to reopen it, and ⌘1 through ⌘9 to switch tabs. You can pin and reorder tabs. Command-click or middle-click a note in the sidebar to open it in a new tab.
- Command-click or Shift-click to select several notes, then move, favorite, or trash them together. You can also drag notes onto a sidebar folder to move them.
- Use ⌘⇧D / Ctrl+Shift+D to open today's daily note at `日记/YYYY-MM-DD.md`. Notes in the `模板` folder can serve as templates with `{{title}} {{date}} {{time}} {{weekday}}` placeholders. Change these folders and the daily note template in Settings.
- Paste or drop files to store them in the library and insert links. Command-click a link in the editor, or click it in reading mode, to open the file in a system app. With remote image hosting configured, Nolora asks whether to upload a pasted image or keep it local. You can cancel an upload in progress.
- Content pasted from the web, Word, or WeChat Official Account articles is converted to Markdown. Use ⌘⇧V to paste plain text.
- In **Storage & backup**, schedule daily or weekly backups, set how many to keep, or restore a ZIP backup to a new folder. Find the full keyboard shortcut list in Settings.

## Run locally

Install Node.js 22.12+, Rust 1.95, and the Tauri 2 build dependencies for your platform. Follow the [development setup](CONTRIBUTING.en.md#local-development), then start the desktop development build.

```sh
npm ci
npm run desktop -- dev
```

`npm run desktop -- build` packages Nolora for the current platform. `npm run dev` opens static examples in the browser so you can inspect the layout. Use the desktop app to work with a folder on disk.

### Regression tests

```sh
npm test
npx playwright install chromium
npm run test:browser
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

For the macOS native tests, set `NOLORA_TEST_RUN_DIR` and run `npm run test:native`. The [regression test guide](tests/README.en.md) describes test coverage, how to replay failures, and the regression index.

## Implementation

TypeScript and CodeMirror 6 manage the active editor buffer. Tauri 2 provides the folder picker and asynchronous commands. Rust handles files, draft and write verification, file watching, metadata caching, full-text search, and Markdown previews. Notes remain ordinary `.md` files in the library.

## Contributing

See the [contribution guide](CONTRIBUTING.en.md), [maintainer guide](docs/maintainers.en.md), and [security reporting policy](SECURITY.en.md). Nolora uses the [Apache-2.0 license](LICENSE).
