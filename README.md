<h1><img src="docs/assets/nolora-readme.en.webp" alt="Nolora · Where a single thought slowly grows into a universe."></h1>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center"><strong>An open-source Markdown notebook for macOS, Windows, and Linux.</strong></p>

<p align="center">
  Write in a folder on your computer. Add a whiteboard, a mind map, or a multiview table right inside a note. Your library works offline.
</p>

<p align="center">
  <strong><a href="https://github.com/peng2132/Nolora/releases/latest">Download Nolora</a></strong> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#run-from-source">Run from source</a> ·
  <a href="#contributing">Contributing</a>
</p>

## Screenshots

These screenshots show *The Quiet Atlas*, a fictional field journal opened in Nolora’s English interface on macOS.

### Markdown notes

Write in the live Markdown editor or switch to source or reading mode. Link notes with `[[note title]]`, search titles, tags, or full text, and use the right pane to see the outline or backlinks.

![A field note in Nolora with folders and favorites on the left, Markdown in the center, and the outline on the right.](docs/assets/showcase/notes.en.webp)

### Whiteboards

Sketch a walking route with a pen, shapes, sticky notes, and connectors. You can add images from the library and open the board again from the note that contains it.

![A riverside route drawn on Nolora’s whiteboard, with connected stops, freehand ink, and three sticky notes.](docs/assets/showcase/whiteboard.en.webp)

### Mind maps and flowcharts

Grow a question into branches, keep related ideas together, and switch layouts as the map grows. Use a flowchart block when you want to diagram a process.

![A mind map that organizes the field guide into places, fieldwork, archival material, and publishing.](docs/assets/showcase/mind-map.en.webp)

### Multiview tables

Track visits with typed fields for dates, status, ratings, and checkboxes. Filter, sort, or group records and use the same data in grid, kanban, gallery, and calendar views.

![A visit log in Nolora’s grid view with colored status fields, dates, and star ratings.](docs/assets/showcase/table.en.webp)

The library is a folder of `.md` files. Whiteboards, diagrams, and tables are stored as blocks inside those notes. Nolora includes daily notes and templates, local attachments, version history, and scheduled ZIP backups.

## Get started

| Platform | Installation |
| --- | --- |
| macOS (Apple Silicon) | Open the `.dmg` and drag Nolora into Applications. |
| Windows (x64) | Run the `.msi` or `.exe` installer. |
| Linux (x64) | Install the `.deb` package, or make the `.AppImage` executable and run it. |

Find the installers and SHA-256 checksums on the [latest release page](https://github.com/peng2132/Nolora/releases/latest).

When a new version is available, a small dot appears on the Settings icon. Open **Settings → Software update** to check your version, read the release notes, or install when you are ready.

On first launch, select **Open folder** to choose an existing Markdown folder or create an empty one for your notes. In an editable note, click the **+** button on the toolbar or type `/` on a new line to add a block. Use ⌘K or Ctrl+K to search the library.

## Run from source

Install Node.js 22.12 or later in the 22.x series, Rust 1.95, and the platform dependencies for Tauri 2. See the [development setup](CONTRIBUTING.en.md#local-development).

```sh
git clone https://github.com/peng2132/Nolora.git
cd Nolora
npm ci
npm run desktop -- dev
```

Use `npm run desktop -- build` to package the desktop app for the current platform. The editor uses React, TypeScript, and CodeMirror 6. Tauri and Rust handle desktop integration, file operations, indexing, and search.

## Contributing

Read the [contribution guide](CONTRIBUTING.en.md) to report an issue or open a pull request. The [test guide](tests/README.en.md) covers frontend, browser, Rust, and macOS native checks. For packaging or security reports, see the [maintainer guide](docs/maintainers.en.md) and [security policy](SECURITY.en.md).

Nolora is available under the [Apache-2.0 license](LICENSE).
