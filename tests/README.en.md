# Regression test guide

[简体中文](README.md)

The test suites cover pure logic, browser interactions, Rust file and search operations, and the macOS native input bridge and app icon. Browser tests use real React, CodeMirror, Web Workers, and trusted mouse and keyboard events. They use a synthetic library and a stand-in for desktop IPC.

## Run and replay tests

- `npm test` runs frontend property tests and checks the translation catalogs. A fast-check failure reports the seed, shrink path, and smallest counterexample.
- `npm run test:browser` runs Chromium property tests. Run `npx playwright install chromium` before the first run. If Chrome is already installed, set `NOLORA_BROWSER_CHANNEL=chrome` to use it.
- `cargo test --manifest-path src-tauri/Cargo.toml --locked` runs Rust tests. The default property-test seed is `20261130`. Use `PROPTEST_RNG_SEED` and `PROPTEST_CASES` to change the seed and case count. The existing system Trash test is ignored by default.
- On macOS, set `NOLORA_TEST_RUN_DIR` and run `npm run test:native`. The native tests generate UTF-16 text and key-acknowledgment cases and check the dimensions of each ICNS representation.

Before testing, create the writable directories specified by your development environment and set `TMPDIR`, `CARGO_TARGET_DIR`, and `NOLORA_TEST_RUN_DIR`. Set `PLAYWRIGHT_BROWSERS_PATH` when installing browsers. On a machine managed by `ssd-dev`, run `ssd-dev doctor` first and follow the host's storage instructions for the current task directory.

```sh
FC_SEED=20261130 FC_PATH='0:0' node --expose-gc --import tsx --test --test-name-pattern='A01' tests/attachments.test.mjs
FC_SEED=20261130 node --test --test-name-pattern='U04' tests/browser/regressions.test.mjs
PROPTEST_RNG_SEED=20261130 PROPTEST_CASES=120 cargo test --manifest-path src-tauri/Cargo.toml --locked s01_
```

Set `FC_PATH` to the path printed by the failure. Filter by test ID, then pass the replay parameters to that property. `FC_RUNS` controls the sample count. When recording a defect, keep the smallest failing input and check whether an existing test already covers the behavior before adding a case. For performance tests, prefer line counts, data sizes, resource requests, cache references, or upper bounds on work.

## Regression index

| Historical failure | Regression coverage |
| --- | --- |
| Images referenced by recoverable or damaged drafts were treated as orphaned, and an outdated candidate list could still be used for cleanup | R08 |
| Full-text search missed GBK or GB18030, Chinese text or combining characters across chunk boundaries, or files with decode errors after reaching the result limit | S01-S04 |
| Full-text search returned stale matches after an external edit that preserved file size and modification time | S04 |
| Title and tag queries reused stale metadata after a same-size, same-mtime edit while the directory watcher event was pending | S05, U13 |
| Replacing an image at the same path left the old image visible. A bare percent sign broke the watcher, and an earlier request could resolve late | A01 |
| Large lists accumulated DOM nodes. End, Home, and the arrow keys could not reach the full list, and folders with the same display name reused an old scroll position | U01 |
| Saving one note triggered a full refresh. Batch changes in a large library or a case-only rename left the catalog inconsistent, and older indexes failed to upgrade | C01, C02, C04-C06 |
| Holding the latest catalog kept earlier snapshots from being reclaimed | C03 |
| Word counts were wrong for empty or unclosed blocks, legacy line endings, or mixed Chinese and English. Switching modes could restore a stale count | W01-W03, U05 |
| Editing shared text left stale formula delimiter positions. Formula parsing needed to respect code and escapes | M04, U11 |
| Startup loaded formula and highlighting modules early, and opening reading mode repeatedly rendered the same text | U06, U08 |
| Enter on a search scope button opened a result. Old results mixed in after a scope change, and large result sets mounted too many rows | U02, U03 |
| Find in long notes blocked the page, stale counts replaced newer ones after tokenization, and Replace All used stale offsets | U07 |
| Editing the PicGo address left behind an outdated result or reset confirmation | U04 |
| Sorting table options repeatedly scanned the definitions. Legacy values, empty values, duplicate options, and rows with equal values needed coverage | D01, D02 |
| Text cell values containing `$&` or `$$` were treated as replacement patterns and corrupted the serialized data | D04 |
| Moving a folder lost its hierarchy or ordering within the same level. Renames broke image links, references, or wiki links | R07, U09, M01-M03 |
| Saving or restarting lost newer drafts, overwrote external changes, or made drafts unrecoverable after an interrupted temporary write | R02-R05, R11 |
| Saving lost the BOM, CRLF line endings, the final newline state, or the original bytes of a legacy-encoded file | R01, R06 |
| File collisions, a stale revision, or a system refusal to trash a file damaged the source or a same-name destination | R12 |
| Restoring a backup overwrote an existing folder, or a damaged archive left a partial restore | R09 |
| Corrupt records prevented recovery or overwrote earlier quarantined copies, and repeated close requests reset an already confirmed state | R13, R14 |
| Opening a draft read-only moved files that belonged to an interrupted save | R15 |
| An unreadable note could let an incomplete automatic backup replace the last complete archive | R16 |
| Windows treated an occupied write lock as an error when opening a library | `another_instance_cannot_acquire_the_same_write_lock` |
| An unsupported system language fell back to Simplified Chinese or caused a later supported language to be ignored | L01, U10 |
| A fresh desktop launch opened the example library instead of waiting for a folder, including after the file picker was canceled | U14 |
| Rich-text context queries exceeded document bounds, composition replaced the wrong range, old actions were submitted twice, or candidate confirmation and Enter were combined incorrectly in undo history | N01, N02, N04 |
| Changing the clock or pressing keys very close together caused input confirmation to be matched to the wrong action | N03 |
| On first typing a Markdown heading at any level, its hash signs, space, following text, or indentation reached the editor out of order | N05 |
| Typing inside the active fenced code block repeatedly read large sections of the note | U12 |
| The update card keeps the narrow editor visible, preserves focus, and opens localized notes on request. Failed downloads and saves remain retryable. Successful saves precede installation for all supported Windows packages | U16–U23 |
| The macOS app icon showed a light border inside the system mask | I01 |
| The Windows app icon kept a transparent margin and looked smaller than other apps | I02 |
| Resizing the Windows workspace hid folders or squeezed the editor. Arrow keys selected another note while leaving focus on the old tab | U24, U25 |

Additional cases cover clipboard table quotes and line endings (D03), reconstruction of both sides of a version diff (M05), locating duplicate headings (M06), ignoring literal code when extracting tags (R10), and the first-launch intro, which plays once, yields to a key press without passing it to the welcome screen, and lands on that screen's icon (U15). Existing example tests still run and keep the important fixed inputs from earlier versions.

Native input tests exercise bridge strings, ranges, and event state. The system Pinyin candidate window, glyphs, sleep and wake behavior, cold-start input latency, and windowing behavior across platforms require dedicated end-to-end environments.
