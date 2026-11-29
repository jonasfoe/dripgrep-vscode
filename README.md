<div align="center">
  <img src="https://raw.githubusercontent.com/jonasfoe/dripgrep-vscode/main/images/icon.png" alt="DripGrep logo" width="80" />
  <h1>DripGrep — Data Search (<code>dripgrep.dripgrep</code>)</h1>
  <p>
    <code>Ctrl+Shift+F</code> for your datasets, with a little extra drip — powered by the <a href="https://github.com/jonasfoe/dripgrep"><code>dripgrep</code></a> CLI (<code>dripgrep --json</code>).
  </p>
  <p>
    <img src="https://img.shields.io/badge/Parquet-50ABF1?style=flat-square" alt="Apache Parquet" />
    <img src="https://img.shields.io/badge/Arrow_%2F_Feather-1E293B?style=flat-square" alt="Apache Arrow / Feather" />
    <img src="https://img.shields.io/badge/DuckDB-FFF000?style=flat-square" alt="DuckDB" />
    <img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square" alt="SQLite" />
    <img src="https://img.shields.io/badge/Excel_(.xlsx)-217346?style=flat-square" alt="Excel (.xlsx)" />
    <img src="https://img.shields.io/badge/CSV_%2F_TSV-475569?style=flat-square" alt="CSV / TSV" />
    <img src="https://img.shields.io/badge/JSONL_%2F_JSON-334155?style=flat-square" alt="JSONL / JSON" />
    <img src="https://img.shields.io/badge/.gz_Streams-64748B?style=flat-square" alt="Gzip Streams" />
    <img src="https://img.shields.io/badge/MySQL_(DripDB)-4479A1?style=flat-square" alt="MySQL via DripDB" />
    <img src="https://img.shields.io/badge/PostgreSQL_(DripDB)-4169E1?style=flat-square" alt="PostgreSQL via DripDB" />
    <a href="#features">
      <img src="https://img.shields.io/badge/%2B_more…-06B6D4?style=flat-square" alt="and many more" />
    </a>
  </p>
  <p>
    <a href="#ai-native-development">
      <img src="https://img.shields.io/badge/development-AI--native-06B6D4?style=flat-square" alt="AI-Native Development" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-0F172A?style=flat-square" alt="MIT License" />
    </a>
  </p>
</div>

<p align="center">
  <img src="images/screenshot-search.png" alt="DripGrep Data Search in VSCodium (placeholder 1280x720)" width="860" />
  <br />
  <sub><em>Placeholder (1280×720, 16:9) — Full VSCodium window with Data Search highlighted and companion DripView pane dimmed.</em></sub>
</p>

<details>
<summary><strong>▶ Watch the 90-second ecosystem walkthrough (DripGrep + DripView + DripDB)</strong></summary>

<p align="center">
  <img src="images/video-placeholder.png" alt="90-second ecosystem walkthrough video placeholder (1280x720)" width="780" />
  <br />
  <sub><em>Video placeholder (1280×720, 16:9) — Expandable so it adds zero clutter above the fold. Before release, swap in a clickable play-poster thumbnail linking to the hosted walkthrough video (works on GitHub, VS Code Marketplace, and Open VSX).</em></sub>
</p>

</details>

## Features

- **Zero-setup native engine** — Marketplace and Open VSX packages bundle the native `dripgrep` binary for your OS/architecture automatically (no Rust toolchain required)
- Dedicated **Data Search** Activity Bar view (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`)
- Streams `dripgrep --json` NDJSON results live with automatic cancellation on new input
- Searches Parquet, Arrow/Feather, DuckDB (`.duckdb`, `.ddb`, `.db`), SQLite (`.sqlite`, `.sqlite3`, `.db`), Excel (`.xlsx`), CSV, TSV, JSONL/NDJSON, and opt-in JSON (including `.csv.gz`, `.tsv.gz`, `.jsonl.gz`, `.ndjson.gz`, `.json.gz`), inspecting schema (column & nested `field_path` names), file metadata (`[meta]`), and UTF-8 text cell values (flat and nested `Struct`/`List`/`Map`) simultaneously, with multi-table `File -> Table -> Matches` grouping (collapsible sources and tables with one-level `−` / `+` fold buttons), `Text / Regex` vs. split `Col : Value` (`--where`) mode tabs, `All` / `Schema` (supports empty / `.` browse-all) / `Values` / `Meta` scope pills, a dynamic **`Formats ▾`** checkbox popout (`dripgrep --type-list --json`, configurable via `dripgrep.excludeFormats` defaulting to `["json"]`, plus `--no-text`), regex (`.*`), case-sensitivity (`Aa`), and a collapsible **`⋯`** filters panel (`-c` column filters, folder/path filters, `-m` max matches per file, `--all-types` non-text scalar toggle, and `.gitignore` opt-in with an active-filter indicator dot)
- **Optional live database search (`dataSearchSource` v1)** — Automatically discovers companion database providers such as **DripDB** (`dripgrep.dripdb`) in the **`Formats ▾`** popout (with per-connection toggles, `+ Add` / `Manage`, `↗` open-in-DripView, cached schema search in `Text / Regex` mode, and Enter-triggered parameterized `Col : Value` row queries)
- **`SQL ▾` popout & row-level SQL actions** offering both exact matched-row queries (`file_row_number` / `QUALIFY`, or typed `WHERE` filters for MySQL/Postgres) and uncapped full-file filter queries (pinning hit columns via `* EXCLUDE (...)`), with inline disclaimers for truncation and DuckDB RE2 regex differences and one-click **Copy SQL** or **Open in Viewer** (`file + sql`)
- Open **`dataViewerDeepLink` v1** viewer handover ([docs/DATA_VIEWER_PROTOCOL.md](docs/DATA_VIEWER_PROTOCOL.md)): automatically discovers compatible viewers (preferring **DripView** by default, configurable via `dripgrep.viewer` and `dripgrep.viewerByFormat`), with `vscode.open` fallback for search-only formats; exposes `dripgrep.searchWhere` so compatible viewers like **DripView** can launch `Col : Value` traces directly from a table cell

## Development & Testing

```bash
npm install
npm run typecheck
npm run build
npm test
```

> **Note:** For local development or unsupported architectures, `dripgrep.binaryPath` (or a sibling `../dripgrep/target/{release,debug}/dripgrep` build / `PATH` binary) can override the bundled executable.

## AI-Native Development

This project is built using an **AI-native workflow**: AI coding agents write a large share of the implementation, while architecture, design decisions, review, and automated verification are human-directed. Every change is still expected to meet normal engineering standards — clean architecture, strict typing, tests, and real verification against actual data files.

**Contributions:** AI-assisted PRs and issues are explicitly welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)). The bar is the same regardless of how the code was written: keep changes focused, make sure tests and checks pass, and be able to explain and stand behind what you submit.

If you prefer software developed strictly without AI assistance, this probably isn't the project for you — no hard feelings.

## Acknowledgments & Licenses

- **[ripgrep](https://github.com/BurntSushi/ripgrep)** (Andrew Gallant / BurntSushi) — Search UX and CLI inspiration.
- **[dripgrep](https://github.com/jonasfoe/dripgrep)** — Native Rust search engine powering this extension (built on Apache Arrow®, Apache Parquet®, DuckDB, SQLite, and `calamine`).
- **[DripView](https://github.com/jonasfoe/dripview)** & **[DripDB](https://github.com/jonasfoe/dripgrep-vscode-db)** — Companion data viewer and MySQL / PostgreSQL connection provider.

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
