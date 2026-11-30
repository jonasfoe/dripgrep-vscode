# Changelog

All notable changes to **DripGrep — Data Search** (`dripgrep.dripgrep`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **PostgreSQL database search UI & SQL:** Updated `Formats ▾` Databases copy (`MySQL / Postgres`) and added schema-qualified `FROM "schema"."table"` quoting for `postgres` matches in `sqlGenerator.ts`.
- **Column schema search command (`dripgrep.searchSchema`):** Switches Data Search to `Schema` scope with literal matching for quick column trace-back from **DripView**.

## [0.1.0] - 2026-11-29

### Added
- **Data Search sidebar (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`):** Streams `dripgrep --json` NDJSON results live with automatic process cancellation on new queries.
- **Modes, scopes & filters:** `Text / Regex` vs. split `Col : Value` (`--where`) mode tabs, `All` / `Schema` / `Values` / `Meta` scope pills, dynamic `Formats ▾` popout (`--type-list --json`), `--no-text`, `--all-types`, `-c` column filters, folder filters, `-m` max matches per file, `.gitignore` opt-in, and one-level `File -> Table -> Matches` folding.
- **`SQL ▾` popout & viewer handover:** Exact row-ID (`file_row_number` / `QUALIFY`) and uncapped full-file SQL generation, plus open `dataViewerDeepLink` v1 discovery (preferring **DripView**) and `dripgrep.searchWhere` command for viewer trace-back.
- **Live database provider support (`dataSearchSource` v1):** Auto-discovers **DripDB** (`dripgrep.dripdb`) connections in `Formats ▾` for schema browsing and parameterized `Col : Value` queries.
- **Packaging & notices:** Per-platform `.vsix` CI/release workflows bundling `dripgrep`, self-contained mock `SearchRunner` tests, and `THIRD_PARTY_NOTICES.md`.
