# DripGrep — Data Search (`dripgrep.dripgrep`)

VS Code sidebar Data Search extension powered by the [`dripgrep`](https://github.com/jonasfoe/dripgrep) CLI (`dripgrep --json`).

## Features

- Dedicated **Data Search** Activity Bar view (`Ctrl+Shift+Alt+F` / `Cmd+Shift+Alt+F`)
- Streams `dripgrep --json` NDJSON results live with automatic cancellation on new input
- Searches schema (column names/types) and UTF-8 text cell values simultaneously, with `All` / `Schema` / `Values` scope pills, regex (`.*`), case-sensitivity (`Aa`), column filters (`-c`), folder filters, and `.gitignore` opt-in
- Deep-links clicked matches directly to **DripView** (`dripview.openAt(...)`) when installed, falling back to `vscode.open` otherwise

## Binary Discovery

The extension resolves `dripgrep` (or `dg`) in order:
1. `dripgrep.binaryPath` user setting
2. Bundled `<extensionPath>/bin/dripgrep(.exe)`
3. Sibling Cargo dev build `../dripgrep/target/{release,debug}/{dripgrep,dg}`
4. `dripgrep` or `dg` on `PATH`

## Development & Testing

```bash
npm install
npm run typecheck
npm run build
npm test
```
