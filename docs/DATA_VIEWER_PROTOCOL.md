# `dataViewerDeepLink` v1 — Open Data Viewer Handover Protocol

DripGrep discovers compatible VS Code data viewers dynamically at click time using a zero-dependency, manifest-based protocol (`dataViewerDeepLink`, version `1`). Any DuckDB, Parquet, Arrow, CSV, SQLite, or HDF5 viewer extension can adopt it without depending on DripGrep.

## 1. Declare Support in `package.json`

Add a `dataViewerDeepLink` block to your extension's `package.json` so DripGrep can discover your viewer from `vscode.extensions.all` without activating it upfront:

```json
{
  "dataViewerDeepLink": {
    "version": 1,
    "command": "myViewer.openDataTarget",
    "formats": ["parquet", "duckdb", "csv", "tsv", "arrow_ipc", "jsonl", "json"]
  }
}
```

- `version`: Must be `1`.
- `command`: VS Code command ID invoked when the user clicks a result.
- `formats`: List of `dripgrep` format identifiers supported (`"*"` matches all formats).

## 2. Command Signature & Payload (`DataTargetV1`)

When a user opens a match or file-level result, DripGrep calls:

```ts
await vscode.commands.executeCommand(command, uri, target);
```

- `uri`: Standard `vscode.Uri` pointing to the local/remote file.
- `target`: Optional `DataTargetV1` object (all fields beyond `version` are optional so viewers can adopt progressively):

```ts
export interface DataTargetV1 {
  version: 1;
  kind?: "schema" | "value" | "metadata";
  table?: string;        // Table, view, sheet, or container group (e.g. "obs")
  row?: number;          // 0-based data row index (single-match handover)
  rows?: number[];       // 0-based matched row indices (file-level handover)
  column?: string;       // Top-level column name
  fieldPath?: string;    // Optional nested path inside `column` (e.g. "address.city")
  query?: {
    pattern?: string;    // Pattern to highlight in the viewer
    isRegex?: boolean;
    caseSensitive?: boolean;
  };
  sql?: string;          // Optional ready-to-run DuckDB SQL for this target
}
```

### Indexing & `file + sql` Contract

- `row` and `rows` are **0-based** data row indices (excluding header lines).
- `column` is always the **top-level** column name; nested location details live in `fieldPath`.
- For **file-level handovers** (where `sql` is supplied without `row`), SQL-capable viewers should prefer executing `target.sql` directly when present (falling back to synthesizing a query from `rows` only when `sql` is omitted). For **single-row handovers** (`row` set), viewers should jump to `row` inside the full table so surrounding rows remain visible.

## 3. Minimal Reference Handler (~15 lines)

A minimal viewer only needs to open the file, switch to `target?.table`, and scroll/highlight `target?.row` (or run `target?.sql` if SQL-first):

```ts
vscode.commands.registerCommand(
  "myViewer.openDataTarget",
  async (uri: vscode.Uri, target?: DataTargetV1) => {
    const panel = await openMyViewer(uri);
    if (!target) return;
    if (target.rows?.length && target.sql) {
      await panel.runSql(target.sql);
    } else if (target.row !== undefined) {
      await panel.scrollToRow(target.table, target.row, target.column);
    } else if (target.column) {
      await panel.focusColumn(target.table, target.column);
    }
  }
);
```

## 4. User Selection Settings in DripGrep

Users can override automatic viewer selection in VS Code settings:

- `dripgrep.viewer`: `"auto"` (default, prefers `dripgrep.dripview` if compatible), an extension ID (`"publisher.name"`), `"command:<commandId>"`, or `"viewType:<customEditorViewType>"`.
- `dripgrep.viewerByFormat`: Per-format overrides (e.g. `{ "parquet": "publisher.otherViewer", "h5ad": "viewType:h5web.viewer" }`).
