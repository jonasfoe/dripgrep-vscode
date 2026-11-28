<div align="center">
  <h1>DripGrep — Data Search (<code>dripgrep.dripgrep</code>)</h1>
  <p>
    <code>Ctrl+Shift+F</code> for your datasets, with a little extra drip — powered by the <a href="https://github.com/jonasfoe/dripgrep"><code>dripgrep</code></a> CLI (<code>dripgrep --json</code>).
  </p>
  <p>
    <a href="#ai-native-development">
      <img src="https://img.shields.io/badge/development-AI--native-06B6D4?style=flat-square" alt="AI-Native Development" />
    </a>
  </p>
</div>

## Features

- Dedicated **Data Search** Activity Bar view (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`)
- Streams `dripgrep --json` NDJSON results live with automatic cancellation on new input
- Searches Parquet, Arrow/Feather, DuckDB (`.duckdb`, `.ddb`, `.db`), SQLite (`.sqlite`, `.sqlite3`, `.db`), Excel (`.xlsx`), CSV, TSV, JSONL/NDJSON, and opt-in JSON (including `.csv.gz`, `.tsv.gz`, `.jsonl.gz`, `.ndjson.gz`, `.json.gz`), inspecting schema (column & nested `field_path` names), file metadata (`[meta]`), and UTF-8 text cell values (flat and nested `Struct`/`List`/`Map`) simultaneously, with multi-table `File -> Table -> Matches` grouping (collapsible sources and tables with one-level `−` / `+` fold buttons), `Text / Regex` vs. split `Col : Value` (`--where`) mode tabs, `All` / `Schema` (supports empty / `.` browse-all) / `Values` / `Meta` scope pills, a dynamic **`Formats ▾`** checkbox popout (`dripgrep --type-list --json`, configurable via `dripgrep.excludeFormats` defaulting to `["json"]`, plus `--no-text`), regex (`.*`), case-sensitivity (`Aa`), and a collapsible **`⋯`** filters panel (`-c` column filters, folder/path filters, `-m` max matches per file, `--all-types` non-text scalar toggle, and `.gitignore` opt-in with an active-filter indicator dot)
- **Optional live database search (`dataSearchSource` v1)** — Automatically discovers companion database providers such as **DripDB** (`dripgrep.dripdb`) in the **`Formats ▾`** popout (with per-connection toggles, `+ Add` / `Manage`, `↗` open-in-DripView, cached schema search in `Text / Regex` mode, and Enter-triggered parameterized `Col : Value` row queries)
- **`SQL ▾` popout & row-level SQL actions** offering both exact matched-row queries (`file_row_number` / `QUALIFY`, or typed `WHERE` filters for MySQL/Postgres) and uncapped full-file filter queries (pinning hit columns via `* EXCLUDE (...)`), with inline disclaimers for truncation and DuckDB RE2 regex differences and one-click **Copy SQL** or **Open in Viewer** (`file + sql`)
- Open **`dataViewerDeepLink` v1** viewer handover ([docs/DATA_VIEWER_PROTOCOL.md](docs/DATA_VIEWER_PROTOCOL.md)): automatically discovers compatible viewers (preferring **DripView** by default, configurable via `dripgrep.viewer` and `dripgrep.viewerByFormat`), with `vscode.open` fallback for search-only formats; exposes `dripgrep.searchWhere` so compatible viewers like **DripView** can launch `Col : Value` traces directly from a table cell

## Binary Discovery

The extension resolves `dripgrep` in order:
1. `dripgrep.binaryPath` user setting
2. Bundled `<extensionPath>/bin/dripgrep(.exe)`
3. Sibling Cargo dev build `../dripgrep/target/{release,debug}/dripgrep(.exe)`
4. `dripgrep` on `PATH`

## Development & Testing

```bash
npm install
npm run typecheck
npm run build
npm test
```

## AI-Native Development

This project is built using an **AI-native workflow**: AI coding agents write a large share of the implementation, while architecture, design decisions, review, and automated verification are human-directed. Every change is still expected to meet normal engineering standards — clean architecture, strict typing, tests, and real verification against actual data files.

**Contributions:** AI-assisted PRs and issues are explicitly welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)). The bar is the same regardless of how the code was written: keep changes focused, make sure tests and checks pass, and be able to explain and stand behind what you submit.

If you prefer software developed strictly without AI assistance, this probably isn't the project for you — no hard feelings.
