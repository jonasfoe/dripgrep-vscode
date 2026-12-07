<div align="center">
  <img src="images/icon.png" alt="DripGrep logo" width="80" />
  <h1>DripGrep — Data Search (<code>dripgrep.dripgrep</code>)</h1>
  <p>
    <code>Ctrl+Shift+F</code> for your datasets, with a little extra drip — powered by the <a href="https://github.com/jonasfoe/dripgrep"><code>dripgrep</code></a> CLI (<code>dripgrep --json</code>).
  </p>
  <p>
    <strong>Lightweight by design:</strong> lazy-activated, no Python or external runtimes, no telemetry, and leaves your built-in <code>Ctrl+Shift+F</code> untouched.
  </p>
  <p>
    <a href="#features"><img src="https://img.shields.io/badge/Parquet-50ABF1?style=flat-square" alt="Apache Parquet" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/Arrow_%2F_Feather-1E293B?style=flat-square" alt="Apache Arrow / Feather" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/DuckDB-FFF000?style=flat-square" alt="DuckDB" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square" alt="SQLite" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/Excel_(.xlsx)-217346?style=flat-square" alt="Excel (.xlsx)" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/CSV_%2F_TSV-475569?style=flat-square" alt="CSV / TSV" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/JSONL_%2F_JSON-334155?style=flat-square" alt="JSONL / JSON" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/.gz_Streams-64748B?style=flat-square" alt="Gzip Streams" /></a>
    <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb"><img src="https://img.shields.io/badge/MySQL_(DripDB)-4479A1?style=flat-square" alt="MySQL via DripDB" /></a>
    <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb"><img src="https://img.shields.io/badge/PostgreSQL_(DripDB)-4169E1?style=flat-square" alt="PostgreSQL via DripDB" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/%2B_more…-06B6D4?style=flat-square" alt="and many more" /></a>
  </p>
  <p>
    <a href="#ai-native-development"><img src="https://img.shields.io/badge/development-AI--native-06B6D4?style=flat-square" alt="AI-Native Development" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0F172A?style=flat-square" alt="MIT License" /></a>
  </p>
</div>

<p align="center">
  <img src="images/screenshot-search.png" alt="DripGrep Data Search in VS Code" width="860" />
  <br />
  <sub><em>DripGrep searching across formats in VS Code, shown alongside optional companions <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripview">DripView</a> (with <code>@dripview</code> Chat) and <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb">DripDB</a>.</em></sub>
</p>

<details>
<summary><strong>▶ Watch the 2-minute ecosystem walkthrough (DripGrep + DripView + DripDB)</strong></summary>

<p align="center">
  <a href="https://github.com/user-attachments/assets/18856807-bc88-4644-b72c-54ca81bec99d">
    <img src="images/walkthrough-poster.png" alt="2-minute ecosystem walkthrough video (DripGrep + DripView + DripDB)" width="780" />
  </a>
  <br />
  <sub><em>2-minute walkthrough (1080p MP4) — Cross-format search in DripGrep, relational trace into DripView, <code>@dripview</code> AI Postgres join &amp; chart, and live DripDB browsing. Click the preview to watch.</em></sub>
</p>

</details>

## Features

- **Broad format compatibility** — Searches Parquet, Arrow/Feather, DuckDB (`.duckdb`, `.ddb`, `.db`), SQLite (`.sqlite`, `.sqlite3`, `.db`), Excel (`.xlsx`), CSV, TSV, JSONL/NDJSON, opt-in JSON (including `.gz` and `.zst` compressed streams), uncompressed archives (`.tar`, `Stored` `.zip`, `.mzpeak`) by default, and opt-in compressed archives (`.zip`, `.tar.gz`/`.tgz`, `.tar.zst`/`.tzst`) via `-z`
- **Schema, values, and metadata together** — Inspects column names (including nested `Struct`/`List`/`Map` paths), UTF-8 cell values, and file metadata (`[meta]`) in one search, with `All` / `Schema` (supports empty / `.` browse-all) / `Values` / `Meta` scope pills and collapsible `File → Table → Matches` grouping
- **Dedicated Data Search sidebar** — `Ctrl+Shift+F`-style Activity Bar view (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`) with live results, regex (`.*`), case-sensitivity (`Aa`), a dynamic **`Formats ▾`** checkbox popout (`--no-text`, format include/exclude), and a collapsible **`⋯`** filters panel (`-c` columns, folder/path filters, `-m` match cap, `--all-types`, `-z` compressed archives, and `.gitignore` opt-in)
- **Typed `Col : Value` tracing** — Split `Col : Value` (`--where`) mode to trace IDs, foreign keys, and exact values across mixed numeric, boolean, and string columns
- **Instant viewer handover & SQL generation** — Click any result to jump straight to the matching table, row, and column in **DripView** (or any `dataViewerDeepLink` v1 viewer, configurable via `dripgrep.viewer` / `dripgrep.viewerByFormat`, with `vscode.open` fallback for search-only formats), or use the **`SQL ▾`** popout to copy or run exact matched-row and full-file DuckDB queries; exposes `dripgrep.searchWhere` and `dripgrep.searchSchema` for cell-level and column-schema trace-back from viewers
- **Zero-setup native engine** — Marketplace and Open VSX packages bundle the native `dripgrep` binary for your OS and architecture automatically
- **Optional live database search (`DripDB`)** — Automatically discovers **DripDB** (`dripgrep.dripdb`) in **`Formats ▾`** (with per-connection toggles, `+ Add` / `Manage`, and `↗` open-in-DripView) for cached MySQL & PostgreSQL schema search in `Text / Regex` mode and Enter-triggered parameterized lookups in `Col : Value` mode

## Drip Ecosystem

Each tool works standalone and integrates seamlessly when installed together (`code --install-extension dripgrep.<id>`):

| Project | Role | Links |
| --- | --- | --- |
| **DripGrep** *(this extension)* | `Ctrl+Shift+F`-style Data Search sidebar (`dripgrep.dripgrep`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripgrep) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripgrep) · [GitHub](https://github.com/jonasfoe/dripgrep-vscode) |
| **DripView** | DuckDB, Parquet, Arrow, SQLite, Excel & CSV/TSV viewer + `@dripview` AI (`dripgrep.dripview`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripview) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripview) · [GitHub](https://github.com/jonasfoe/dripview) |
| **DripDB** | Optional MySQL & PostgreSQL connection provider (`dripgrep.dripdb`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripdb) · [GitHub](https://github.com/jonasfoe/dripgrep-vscode-db) |
| **`dripgrep` CLI** | Standalone Rust CLI & Python (`uvx dripgrep`) search engine | [GitHub](https://github.com/jonasfoe/dripgrep) |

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
