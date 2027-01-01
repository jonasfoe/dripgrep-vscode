# Changelog

All notable changes to **DripGrep — Data Search** (`dripgrep.dripgrep`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.7.1] - 2027-01-01

### Changed
- **Bundled `dripgrep v0.9.1`:** Ships `dripgrep v0.9.1` (HDF5/archive/MCP/numeric `--where` security & robustness fixes and updated format parsers).

### Fixed
- **SQL generation hardening:** Sanitized newlines and NUL bytes in generated SQL comment headers, validated row indices as non-negative safe integers, and rejected unsafe archive member paths (empty, trailing slashes, `..` traversal, NUL bytes, and `!/` delimiter collisions) when building `zip://` URIs.
- **CLI search runner & workspace-root hardening:** Bound user-supplied filter values (`--where`, `--column`, `--glob`, `--type`, `--type-not`) with attached `=` syntax so hyphen-prefixed values cannot be parsed as flags, rejected non-finite or `< 1` match/thread limits, ignored malformed NDJSON lines, and treated blank-only workspace folder entries as missing workspace roots.
- **MCP server spec hardening:** Validated binary paths and extra root entries (rejecting non-strings, NUL bytes, and flag-like roots starting with `-`) and hashed a structured config object so sentinel names never collide with literal directory names.
- **Viewer protocol & format lookup safety:** Guarded viewer preference and format capability lookups against `Object.prototype` keys and non-string preference values, and trimmed whitespace around discovered viewer format IDs.

## [0.7.0] - 2026-12-29

### Added
- **Machine-scoped `dripgrep.mcpExtraRoots` and `dripgrep.mcpAllowAnyPath` settings:** Allows configuring additional `--mcp-root` directories or opting into `--mcp-allow-any-path` (for containerized/externally sandboxed environments) at the machine level; both are ignored in workspace `.vscode/settings.json`.
- **`.geoparquet` fallback format entry:** Added `.geoparquet` to the built-in Parquet format list so older CLI fallback specs recognize GeoParquet files.

### Changed
- **Bundled `dripgrep v0.9.0`:** Ships `dripgrep v0.9.0` (`.geoparquet` discovery, `-d`/`--maxdepth` aliases, opt-in `--mcp-allow-any-path`, enforced archive inflation caps, and search/format/MCP hardening).

### Security
- **Scoped executable & command settings:** Scoped `dripgrep.binaryPath` to `machine` and `dripgrep.enableMcpServer`, `dripgrep.viewer`, and `dripgrep.viewerByFormat` to `application` (reading global/machine values only so untrusted workspace `.vscode/settings.json` files cannot override binary paths or viewer commands).

### Fixed
- **DuckDB multi-schema SQL generation:** Qualified non-`main` DuckDB `schema.table` names as `"schema"."table"` instead of quoting them as a single identifier.
- **Multi-root folder search:** Resolved folder context-menu searches to absolute paths in multi-root workspaces and filtered relative folder candidates to existing paths on disk.
- **Archive deep-link routing:** Recognized `.7z`, `.tar.bz2`/`.tbz2`/`.tbz`, and `.tar.xz`/`.txz` archives when routing matches to viewers (and fell back to generic archive handling for unrecognized archive extensions).
- **Remote database SQL quoting & truncation:** Treated concrete `*`/`?` values as exact literals, preserved leading-zero strings, quoted mixed-type `IN (...)` lists uniformly, and surfaced a warning/comment when `IN` lists are capped at 50 distinct values.
- **Third-party notices:** Synced bundled `THIRD_PARTY_NOTICES.md` with the crates included in `dripgrep v0.8.0`.
- **Whole-word (`-w`) propagation and value-only SQL `WHERE`:** Forwarded `matchWholeWord` into full-file DuckDB SQL generation (using RE2 word boundaries), Schema command resets, and live database `dataSearchSource` v1 queries, and excluded schema-only matched columns from full-file `WHERE` predicates.
- **Process runner, binary resolution, and Command Palette reliability:** Guarded `SearchRunner` with a monotonic run token (safe across reused `searchId` values), capped `stderr` buffering at 64 KiB, reported invalid explicit `dripgrep.binaryPath` values instead of silently falling back, refreshed binary status live on settings changes, surfaced unhandled webview message errors, and made Command Palette `Search Data in Folder`, `Search Column : Value`, and `Search Schema` honor their intended folder picker/mode/scope.
- **Webview streaming performance, state persistence, and accessibility:** Coalesced streaming updates via `requestAnimationFrame` with incremental flat-file row appends, replaced per-character `TextEncoder` calls with code-point math, cleared stale no-workspace banners on `setFolder`, clarified DB-only `Values`/`Meta` scope states, added ARIA roles/states, focus-visible rings, Escape focus restore on popouts, and persisted search controls via `vscode.setState`/`getState`.

## [0.6.0] - 2026-12-28

### Added
- **Match Whole Word (`Ab`), file globs (`-g`), and hidden files (`--hidden`):** Added the inline **`Ab`** whole-word toggle between `Aa` and `.*` (pattern mode), a comma-separated **files / globs** input (supporting `!` negation) and **Search hidden files** toggle in the `⋯` filters panel, and the `dripgrep.searchHidden` setting (default `false`).
- **Warning badges for new `dripgrep` warning codes:** Added `permission_denied`, `unsupported_format`, and `excluded_by_filter` warning codes and concise inline badges in the warnings panel (alongside the existing **Re-run with -z** prompt, which now also handles top-level compressed archives).

### Changed
- **Bundled `dripgrep v0.8.0`:** Ships `dripgrep v0.8.0` (`ripgrep`-aligned `-w`/`-g`/`--hidden`/`-e`/`-L`/`--max-depth`/`-q`/`--sort` flags, `--stats` scan/skip coverage reporting, no-silent-drop warning codes, self-advertising MCP tool schemas and coverage footers, auto-enabled explicit `.json` paths, and JSON/JSONL UTF-8 BOM stripping).
- **MCP documentation sync:** Updated the README to list all four built-in MCP tools (`catalog`, `head`, `search`, `where`), format advertising, and scan/skip coverage reporting.

### Fixed
- **Formats popout tooltips:** Format and database rows in the **Formats** popout now display full hover tooltips when their names or extension lists are truncated.

## [0.5.2] - 2026-12-21

### Changed
- **Bundled `dripgrep v0.7.1`:** Ships `dripgrep v0.7.1` (MCP lower-bound labeling for capped `count` and `matches` results, plus clarified `count` and CSV/TSV `catalog` schemas).

## [0.5.1] - 2026-12-20

### Changed
- **Bundled `dripgrep v0.7.0`:** Ships `dripgrep v0.7.0` (direct `archive!/member` path targeting in CLI & MCP, `-l` / `--count` pipeline output flags, and MCP `output_mode: "files" | "count"` on `search` and `where`).

## [0.5.0] - 2026-12-20

### Added
- **Built-in read-only MCP server:** Automatically registers the bundled `dripgrep` binary as a workspace-confined stdio MCP server (`catalog`, `head`, `search`, `where`) for VS Code Copilot, Agents window, and MCP agents, controlled by `dripgrep.enableMcpServer` (default `true`).

### Changed
- **Bundled `dripgrep v0.6.0`:** Ships the `dripgrep v0.6.0` search engine (first-N-rows `--head` preview and universal `--table` glob filtering, metadata-fast `--catalog`, read-only stdio `--mcp` server with dynamic `roots/list`, and pure-Rust `.7z`/`.tar.bz2`/`.tar.xz` archive support).

## [0.4.0] - 2026-12-16

### Added
- **HDF5 search-only format registration (`.h5`, `.hdf5`, `.h5ad`, `.h5mu`, `.loom`, `.nc`):** Added `hdf5` fallback format specs and non-DuckDB capability routing in the DripGrep sidebar and SQL generators.
- **Runnable `zip://` SQL for ZIP/container archive members:** `SQL ▾` and match-row `SQL` buttons now generate runnable DuckDB `zip://` queries (for `zipfs`) on Parquet, CSV, TSV, JSONL, and JSON entries inside `.zip`, `.mzpeak`, and `.tacozip` containers.
- **Inline `-z` prompt & `.tacozip` archive routing:** Surfaces a one-click **Re-run with -z** button in the warnings bar when compressed archives are skipped, flags encrypted-member warnings, and recognizes `.tacozip` containers in `dataViewerDeepLink`.

### Changed
- **Bundled `dripgrep v0.5.0`:** Ships the `dripgrep v0.5.0` search engine (pure-Rust HDF5 `.h5`/`.h5ad`/`.h5mu`/`.loom`/`.nc` search, TACO `.tacozip` container traversal, `--binary-as-utf8`, and Parquet row-group min/max, Bloom filter, and dictionary pruning).

## [0.3.0] - 2026-12-09

### Added
- **Table/sheet-first schema results & inline truncation footer:** Renders first-class table/sheet schema matches (`kind: "table"`, highlighted and clickable directly in DripView even when remaining match budget stops before their columns), keeping `maxMatchesPerFile` consistent at `200` with a transparent inline footer and **adjust limit** shortcut whenever a file or database source is truncated.

### Changed
- **Bundled `dripgrep v0.4.0`:** Ships the `dripgrep v0.4.0` search engine (first-class table/sheet schema matches emitted ahead of columns and composable `--scope <SCOPE>` flag).

## [0.2.0] - 2026-12-07

### Added
- **Compressed archive search toggle (`-z` / `--search-zip`):** Added a **Search compressed archives (`-z`)** checkbox in the `⋯` filters panel and a `dripgrep.searchZip` default setting to opt into searching inside compressed `.zip`, `.tar.gz`/`.tgz`, and `.tar.zst`/`.tzst` archives.

### Changed
- **Bundled `dripgrep v0.3.3`:** Ships the `dripgrep v0.3.3` search engine (including the `serde_json` `RUSTSEC-2026-0649` / `RUSTSEC-2026-0650` security fix and `v0.3.2` terminal ANSI color support).
- **Marketplace listing refresh:** Updated the DripGrep hero screenshot at 1600×900 and tightened the README features list for readability.

## [0.1.4] - 2026-12-04

### Changed
- **Bundled `dripgrep v0.3.1`:** Ships the `dripgrep v0.3.1` search engine with the bundled SQLite security update (`CVE-2026-119375` / `RUSTSEC-2026-0459` via `rusqlite 0.43.0`).
- **Actionable binary execution & permission errors:** When launching or running `dripgrep` fails due to `EPERM`/`EACCES`, OS signal termination (such as macOS Gatekeeper/AMFI `SIGKILL`), or an unexpected exit code, the Data Search error banner now surfaces platform-specific guidance (Windows AppLocker/WDAC/antivirus, macOS Gatekeeper quarantine / Privacy & Security, or POSIX execute permissions) and points to `dripgrep.binaryPath`, VS Code Remote/WSL, or live-DB-only search.

## [0.1.3] - 2026-12-02

### Added
- **Archive result grouping & `.zst` fallback formats:** Keyed sidebar result groups and warnings by `archive_path` (`file.zip!/member`) so multi-member `.tar`/`.zip`/`.mzpeak` search results display cleanly without colliding, suppressed invalid DuckDB SQL popouts for archive members, avoided opening raw binary archives on fallback clicks (`Reveal Archive`), and added `.csv.zst`/`.tsv.zst`/`.jsonl.zst`/`.ndjson.zst`/`.json.zst` to fallback format specs.

### Changed
- **Bundled `dripgrep v0.3.0`:** Ships the `dripgrep v0.3.0` search engine (default `.tar`/`.zip`/`.mzpeak` archive search, `.zst` single-file streams, `-z` compressed containers, password-protected `.xlsx`/`.duckdb`/`.zip`, binary-only `--no-text`, structured `archive_path` and warning codes).
- **Workspace / folder guard for local searches:** When no workspace folder is open, DripGrep no longer silently crawls `process.cwd()` with `.` — instead it prompts you to open a folder, enter an explicit path in the **Folder** filter, or enable a DripDB connection.
- **`--no-text` binary-only wording & archive deep-link routing prep:** Updated `--no-text` labels and settings descriptions to reflect binary-only search (skipping CSV/TSV/JSONL/JSON everywhere, including `.gz` streams), and added `archivePath` / `archives` capability filtering to `dataViewerDeepLink` v1.

### Fixed
- **Relative search paths opening as `/./...` on first click:** Search roots and streamed result paths are now always normalized to clean absolute paths (and non-URI target paths are resolved before creating `file://` URIs), preventing broken `/./...` paths when opening matched files in DripView or VS Code.

## [0.1.2] - 2026-12-02

### Fixed
- **Restored sidebar styling and Activity Bar icon in published VSIX packages:** Narrowed `.vscodeignore` to exclude only walkthrough videos (`media/**/*.mp4`) so `media/webview.css` and `media/icon.svg` are included in Marketplace and Open VSX releases.

## [0.1.1] - 2026-12-01

### Changed
- **Bundled `dripgrep v0.2.0` & Marketplace refresh:** Ships the `dripgrep v0.2.0` search engine (nested path/glob `-c` column filters, DuckDB nested `STRUCT`/`LIST`/`ARRAY`/`MAP` parity, unified `Map` `[].key`/`[].value` paths, and `--max-field-depth` safety guard), plus refreshed Marketplace README copy and hero screenshot.

### Fixed
- **Nested column label formatting:** Attach only `[]` array wildcards without a separating `.` so literal bracket keys (e.g. `meta.[weird]`) match `dripgrep`'s unified path spec.

## [0.1.0] - 2026-12-01

### Added
- **Data Search sidebar (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`):** Streams `dripgrep --json` NDJSON results live with automatic process cancellation on new queries.
- **Modes, scopes & filters:** `Text / Regex` vs. split `Col : Value` (`--where`) mode tabs, `All` / `Schema` / `Values` / `Meta` scope pills, dynamic `Formats ▾` popout (`--type-list --json`), `--no-text`, `--all-types`, `-c` column filters, folder filters, `-m` max matches per file, `.gitignore` opt-in, and one-level `File -> Table -> Matches` folding.
- **`SQL ▾` popout & viewer handover:** Exact row-ID (`file_row_number` / `QUALIFY`) and uncapped full-file SQL generation, open `dataViewerDeepLink` v1 discovery (preferring **DripView**), plus `dripgrep.searchWhere` and `dripgrep.searchSchema` commands for cell and column trace-back from DripView.
- **Live database provider support (`dataSearchSource` v1):** Auto-discovers **DripDB** (`dripgrep.dripdb`) MySQL and PostgreSQL connections in `Formats ▾` for schema browsing and parameterized `Col : Value` queries, including schema-qualified PostgreSQL SQL quoting.
- **Packaging & notices:** Per-platform `.vsix` CI/release workflows bundling `dripgrep` (plus universal pure-JS `.vsix` option), and `THIRD_PARTY_NOTICES.md`.
