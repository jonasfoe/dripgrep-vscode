<div align="center">
  <img src="images/icon.png" alt="DripGrep logo" width="80" />
  <h1>DripGrep — Data Search (<code>dripgrep.dripgrep</code>)</h1>
  <p>
    <code>Ctrl+Shift+F</code> for your datasets, with a little extra drip — powered by the <a href="https://github.com/jonasfoe/dripgrep"><code>dripgrep</code></a> CLI (<code>dripgrep --json</code>).
  </p>
  <p>
    <strong>Lightweight by design:</strong> zero startup overhead, on-demand binary, no Python or external runtimes, no telemetry, and leaves your built-in <code>Ctrl+Shift+F</code> untouched.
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
    <a href="#ai-coding-agents-built-in-mcp"><img src="https://img.shields.io/badge/MCP_Server_(Read--Only)-10B981?style=flat-square" alt="Built-in Read-Only MCP Server" /></a>
    <a href="#features"><img src="https://img.shields.io/badge/%2B_more…-06B6D4?style=flat-square" alt="and many more" /></a>
  </p>
  <p>
    <a href="https://github.com/jonasfoe/dripgrep-vscode/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jonasfoe/dripgrep-vscode/ci.yml?branch=main&style=flat-square&label=CI" alt="CI" /></a>
    <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripgrep"><img src="https://img.shields.io/github/v/release/jonasfoe/dripgrep-vscode?style=flat-square&label=VS%20Code%20Marketplace&color=007ACC" alt="VS Code Marketplace" /></a>
    <a href="https://open-vsx.org/extension/dripgrep/dripgrep"><img src="https://img.shields.io/open-vsx/v/dripgrep/dripgrep?style=flat-square&label=Open%20VSX" alt="Open VSX" /></a>
    <a href="#ai-native-development"><img src="https://img.shields.io/badge/development-AI--native-06B6D4?style=flat-square" alt="AI-Native Development" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0F172A?style=flat-square" alt="MIT License" /></a>
  </p>
</div>

<p align="center">
  <img src="images/screenshot-search.png" alt="DripGrep Data Search in VS Code" width="860" />
  <br />
  <sub><em>DripGrep searching across formats in VS Code, shown alongside optional companions <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripview">DripView</a> (with <code>/dripview</code> Agent Skill) and <a href="https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb">DripDB</a>.</em></sub>
</p>

<details>
<summary><strong>▶ Watch the 2-minute ecosystem walkthrough (DripGrep + DripView + DripDB)</strong></summary>

<p align="center">
  <a href="https://github.com/user-attachments/assets/18856807-bc88-4644-b72c-54ca81bec99d">
    <img src="images/walkthrough-poster.png" alt="2-minute ecosystem walkthrough video (DripGrep + DripView + DripDB)" width="780" />
  </a>
  <br />
  <sub><em>2-minute walkthrough (1080p MP4) — Cross-format search in DripGrep, relational trace into DripView, <code>/dripview</code> AI Postgres join &amp; chart, and live DripDB browsing. Click the preview to watch.</em></sub>
</p>

</details>

## Features

- **Broad format support** — Search Parquet, Arrow/Feather, DuckDB, SQLite, Excel (`.xlsx`), HDF5 (`.h5`/`.h5ad`/`.h5mu`/`.loom`/`.nc`), CSV/TSV, JSON/JSONL (`.gz`/`.zst`), `.tar`/`.zip`/`.mzpeak`/`.tacozip`, and `-z` archives.
- **Schema, values & metadata** — Match column names (including nested paths), cell values, and file metadata in one search with `All` / `Schema` / `Values` / `Meta` scopes.
- **Dedicated Data Search sidebar** — `Ctrl+Shift+F`-style view (`Ctrl+Shift+Alt+F`) with live results, regex, case/whole-word matching, format toggles (`Formats ▾`), and column/folder/glob filters (`⋯`).
- **Typed `Col : Value` tracing** — Trace IDs, foreign keys, and exact values across numeric, boolean, and string columns in split `Col : Value` mode.
- **Deep-link viewer handover & SQL** — Click any match to jump straight to the table, row, and column in **DripView**, or copy/run exact DuckDB queries from **`SQL ▾`**.
- **Optional live database search** — Automatically integrates with **DripDB** to search cached MySQL & PostgreSQL schemas and run parameterized `Col : Value` lookups.
- **Built-in read-only MCP server** — Automatically registers the bundled `dripgrep` binary as a workspace-confined stdio MCP server (`catalog`, `head`, `search`, `where`) for Copilot and MCP agents.
- **Zero-setup native engine** — Bundles the native Rust `dripgrep` binary for your OS and architecture automatically.

## AI Coding Agents (Built-in MCP)

DripGrep automatically registers its bundled `dripgrep` binary as a **read-only stdio MCP server** (`DripGrep Data Search`) for VS Code Copilot and MCP agents — giving them **`ripgrep` for structured data and schemas** with zero extra setup, explicit format/extension advertising, and scan/skip coverage on every response:

- **`catalog`** — Fast, zero-scan map of data files, tables/sheets, sizes, cheap row counts (Parquet, DuckDB, HDF5), and column schemas.
- **`head`** — First-N-rows preview (compact TSV) across supported formats and archives.
- **`search`** — Regex or literal search across table/sheet names, column/nested field names, text cell values, and file metadata.
- **`where`** — Typed `COLUMN_GLOB:VALUE` predicates (ANDed per row) for tracing IDs and values across numeric, boolean, and string columns.

**Local, private & easy to disable:** Runs strictly locally with zero network access and zero writes (`readOnlyHint: true`), canonicalizes and confines every path to your open workspace folder(s) (`--mcp-root`, extendable via machine-scoped `dripgrep.mcpExtraRoots` or `dripgrep.mcpAllowAnyPath`), activates lazily only when an MCP client requests it, and can be turned off anytime via `"dripgrep.enableMcpServer": false`.

> **Using external agents (Claude Code, Cursor, Codex, Antigravity)?** Run `dripgrep --mcp --mcp-root /path/to/workspace` (or `uvx dripgrep --mcp`), or install the CLI skill at [`skills/dripgrep/SKILL.md`](https://github.com/jonasfoe/dripgrep/blob/main/skills/dripgrep/SKILL.md).

## Drip Ecosystem

Each tool works standalone and integrates seamlessly when installed together (`code --install-extension dripgrep.<id>`):

| Project | Role | Links |
| --- | --- | --- |
| **DripGrep** *(this extension)* | `Ctrl+Shift+F`-style Data Search sidebar (`dripgrep.dripgrep`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripgrep) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripgrep) · [GitHub](https://github.com/jonasfoe/dripgrep-vscode) |
| **DripView** | DuckDB, Parquet, Arrow, SQLite, Excel & CSV/TSV viewer + `/dripview` AI (`dripgrep.dripview`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripview) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripview) · [GitHub](https://github.com/jonasfoe/dripview) |
| **DripDB** | Optional MySQL & PostgreSQL connection provider (`dripgrep.dripdb`) | [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=dripgrep.dripdb) · [Open VSX](https://open-vsx.org/extension/dripgrep/dripdb) · [GitHub](https://github.com/jonasfoe/dripgrep-vscode-db) |
| **DripDB MCP** | Optional MySQL, MariaDB & PostgreSQL MCP server (`dripgrep.dripdb-mcp`) | [GitHub](https://github.com/jonasfoe/dripdb-mcp) |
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
