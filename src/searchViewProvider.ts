import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { resolveBinary } from "./binaryResolver";
import { openDataTarget } from "./openResult";
import {
  buildArgs,
  querySupportedFormats,
  SearchRunner,
} from "./searchRunner";
import { DEFAULT_FORMAT_SPECS } from "./shared/formats";
import { generateFileSql, generateMatchSql } from "./sqlGenerator";
import type {
  HostToWebviewMessage,
  MatchEvent,
  SearchRequest,
  WebviewToHostMessage,
} from "./shared/types";
import type { DataTargetV1, ViewerPreferences } from "./viewerProtocol";

export class DripGrepSearchViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "dripgrep.searchView";

  private view?: vscode.WebviewView;
  private isWebviewReady = false;
  private pendingFolder?: string;
  private pendingWhereQuery?: { column: string; value: string };
  private readonly runner = new SearchRunner();

  constructor(private readonly context: vscode.ExtensionContext) {}

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.isWebviewReady = false;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    webviewView.onDidDispose(() => {
      this.runner.dispose();
      this.isWebviewReady = false;
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });

    webviewView.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
      void this.handleMessage(msg);
    });
  }

  public async focus(): Promise<void> {
    await vscode.commands.executeCommand("dripgrep.searchView.focus");
    if (this.isWebviewReady) {
      this.postMessage({ type: "focusInput" });
    }
  }

  public async focusWithFolder(folderPath: string): Promise<void> {
    const relative = this.toWorkspaceRelativeOrAbsolute(folderPath);
    if (this.isWebviewReady) {
      this.postMessage({ type: "setFolder", folder: relative });
    } else {
      this.pendingFolder = relative;
    }
    await this.focus();
  }

  public async focusWithWhere(column: string, value: string): Promise<void> {
    const cleanCol = column.trim();
    if (!cleanCol) {
      await this.focus();
      return;
    }
    if (this.isWebviewReady) {
      this.postMessage({ type: "setWhereQuery", column: cleanCol, value });
    } else {
      this.pendingWhereQuery = { column: cleanCol, value };
    }
    await vscode.commands.executeCommand("dripgrep.searchView.focus");
  }

  public dispose(): void {
    this.runner.dispose();
  }

  private toWorkspaceRelativeOrAbsolute(folderPath: string): string {
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (const wf of folders) {
      const rel = path.relative(wf.uri.fsPath, folderPath);
      if (rel === "") return ".";
      if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
        return rel;
      }
    }
    return folderPath;
  }

  private getConfig() {
    const cfg = vscode.workspace.getConfiguration("dripgrep");
    return {
      binaryPath: cfg.get<string>("binaryPath", ""),
      maxMatchesPerFile: cfg.get<number>("maxMatchesPerFile", 200),
      respectGitignore: cfg.get<boolean>("respectGitignore", false),
      noText: cfg.get<boolean>("noText", false),
      allTypes: cfg.get<boolean>("allTypes", false),
      excludeFormats: cfg.get<string[]>("excludeFormats", ["json"]),
      threads: cfg.get<number>("threads", 0),
      viewer: cfg.get<string>("viewer", "auto"),
      viewerByFormat: cfg.get<Record<string, string>>("viewerByFormat", {}),
    };
  }

  private getViewerPreferences(): ViewerPreferences {
    const cfg = this.getConfig();
    return {
      viewer: cfg.viewer,
      viewerByFormat: cfg.viewerByFormat,
    };
  }

  private resolveSearchRoots(folderFilter: string): {
    roots: string[];
    cwd?: string;
  } {
    const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
    const primaryCwd = workspaceFolders[0]?.uri.fsPath;
    const trimmed = folderFilter.trim();

    if (!trimmed || trimmed === ".") {
      if (workspaceFolders.length > 0) {
        return {
          roots: workspaceFolders.map((f) => f.uri.fsPath),
          cwd: primaryCwd,
        };
      }
      return { roots: ["."] };
    }

    if (path.isAbsolute(trimmed)) {
      return { roots: [trimmed], cwd: primaryCwd };
    }

    if (workspaceFolders.length > 0) {
      return {
        roots: workspaceFolders.map((f) => path.resolve(f.uri.fsPath, trimmed)),
        cwd: primaryCwd,
      };
    }

    return { roots: [trimmed] };
  }

  private async handleMessage(msg: WebviewToHostMessage): Promise<void> {
    switch (msg.type) {
      case "ready": {
        this.isWebviewReady = true;
        const cfg = this.getConfig();
        const binResult = resolveBinary({
          configuredPath: cfg.binaryPath,
          extensionPath: this.context.extensionPath,
        });
        const formats = binResult.resolved
          ? await querySupportedFormats(binResult.resolved.command)
          : [...DEFAULT_FORMAT_SPECS];
        this.postMessage({
          type: "init",
          defaults: {
            respectGitignore: cfg.respectGitignore,
            maxMatchesPerFile: cfg.maxMatchesPerFile,
            noText: cfg.noText,
            allTypes: cfg.allTypes,
            excludeFormats: cfg.excludeFormats,
            formats,
          },
          binaryAvailable: binResult.resolved !== null,
          binaryInfo: binResult.resolved
            ? `${binResult.resolved.command} (${binResult.resolved.source})`
            : "dripgrep binary not found. Set dripgrep.binaryPath or install dripgrep on PATH.",
        });
        if (this.pendingFolder !== undefined) {
          this.postMessage({ type: "setFolder", folder: this.pendingFolder });
          this.pendingFolder = undefined;
        }
        if (this.pendingWhereQuery !== undefined) {
          this.postMessage({
            type: "setWhereQuery",
            column: this.pendingWhereQuery.column,
            value: this.pendingWhereQuery.value,
          });
          this.pendingWhereQuery = undefined;
        }
        break;
      }

      case "search": {
        this.startSearch(msg.request);
        break;
      }

      case "cancel": {
        this.runner.cancel();
        break;
      }

      case "openResult": {
        const t = msg.target;
        let sql: string | undefined;
        if (t.kind === "value" && t.row !== undefined && t.column) {
          const match: MatchEvent = {
            type: "match",
            path: t.path,
            table: t.table ?? null,
            kind: "value",
            row: t.row,
            column: t.column,
            field_path: t.fieldPath,
            value: "",
            spans: [],
          };
          sql = generateMatchSql({
            path: t.path,
            format: t.format,
            table: t.table,
            match,
          })?.sql;
        } else if (t.kind === "schema" && t.column) {
          const match: MatchEvent = {
            type: "match",
            path: t.path,
            table: t.table ?? null,
            kind: "schema",
            column: t.column,
            field_path: t.fieldPath,
            data_type: "",
            spans: [],
          };
          sql = generateMatchSql({
            path: t.path,
            format: t.format,
            table: t.table,
            match,
          })?.sql;
        }

        const dataTarget: DataTargetV1 = {
          version: 1,
          kind: t.kind,
          table: t.table ?? undefined,
          row: t.row,
          column: t.column,
          fieldPath: t.fieldPath,
          query: t.pattern
            ? {
                pattern: t.pattern,
                isRegex: t.useRegex,
                caseSensitive: t.matchCase,
              }
            : undefined,
          sql,
        };
        await openDataTarget(
          t.path,
          t.format,
          dataTarget,
          this.getViewerPreferences()
        );
        break;
      }

      case "openFileMatches": {
        const valueMatches = msg.matches.filter(
          (m): m is Extract<MatchEvent, { kind: "value" }> => m.kind === "value"
        );
        const schemaMatches = msg.matches.filter(
          (m): m is Extract<MatchEvent, { kind: "schema" }> => m.kind === "schema"
        );
        const rows = Array.from(
          new Set(valueMatches.map((m) => m.row))
        ).sort((a, b) => a - b);
        const firstCol =
          valueMatches[0]?.column ?? schemaMatches[0]?.column ?? undefined;
        const effectiveTable =
          valueMatches[0]?.table ?? schemaMatches[0]?.table ?? msg.table ?? undefined;

        const sqlMode = msg.sqlMode ?? "exact";
        const sqlRes = generateFileSql({
          path: msg.path,
          format: msg.format,
          table: effectiveTable,
          matches: msg.matches,
          truncated: msg.truncated,
          pattern: msg.pattern,
          useRegex: msg.useRegex,
          matchCase: msg.matchCase,
          mode: sqlMode,
          searchMode: msg.searchMode,
          whereValue: msg.whereValue,
        });

        if (sqlRes?.approximate && sqlRes.warning) {
          void vscode.window.showWarningMessage(sqlRes.warning);
        }

        const dataTarget: DataTargetV1 = {
          version: 1,
          kind: rows.length > 0 ? "value" : "schema",
          table: effectiveTable,
          rows:
            sqlMode === "exact" && rows.length > 0 ? rows : undefined,
          column: firstCol,
          query: msg.pattern
            ? {
                pattern: msg.pattern,
                isRegex: msg.useRegex,
                caseSensitive: msg.matchCase,
              }
            : undefined,
          sql: sqlRes?.sql,
        };
        await openDataTarget(
          msg.path,
          msg.format,
          dataTarget,
          this.getViewerPreferences()
        );
        break;
      }

      case "copySql": {
        const sqlRes =
          msg.scope === "match" && msg.matches.length === 1
            ? generateMatchSql({
                path: msg.path,
                format: msg.format,
                table: msg.table,
                match: msg.matches[0],
              })
            : generateFileSql({
                path: msg.path,
                format: msg.format,
                table: msg.table,
                matches: msg.matches,
                truncated: msg.truncated,
                pattern: msg.pattern,
                useRegex: msg.useRegex,
                matchCase: msg.matchCase,
                mode: msg.mode,
                searchMode: msg.searchMode,
                whereValue: msg.whereValue,
              });

        if (!sqlRes) {
          void vscode.window.showInformationMessage(
            `DuckDB SQL is not available for ${msg.format} matches.`
          );
          break;
        }

        await vscode.env.clipboard.writeText(sqlRes.sql);
        if (sqlRes.approximate) {
          void vscode.window.showWarningMessage(
            sqlRes.warning ??
              "Copied approximate DuckDB query (DuckDB RE2 regex may differ slightly from dripgrep)."
          );
        } else {
          void vscode.window.showInformationMessage(
            sqlRes.warning ?? "Copied DuckDB SQL query to clipboard."
          );
        }
        break;
      }

      case "copyText": {
        await vscode.env.clipboard.writeText(msg.text);
        void vscode.window.showInformationMessage(
          `Copied ${msg.label} to clipboard.`
        );
        break;
      }

      case "openFile": {
        await vscode.commands.executeCommand(
          "vscode.open",
          vscode.Uri.file(msg.path)
        );
        break;
      }
    }
  }

  private startSearch(request: SearchRequest): void {
    const isEmptyQuery =
      request.mode === "where"
        ? !request.whereColumn?.trim() || (request.whereValue ?? "") === ""
        : !request.pattern;
    if (isEmptyQuery) {
      this.runner.cancel();
      this.postMessage({
        type: "searchFinished",
        searchId: request.searchId,
        exitCode: 1,
        durationMs: 0,
        cancelled: false,
        stderr: "",
      });
      return;
    }

    const cfg = this.getConfig();
    const binResult = resolveBinary({
      configuredPath: cfg.binaryPath,
      extensionPath: this.context.extensionPath,
    });

    if (!binResult.resolved) {
      this.postMessage({
        type: "searchError",
        searchId: request.searchId,
        message:
          "Could not locate the `dripgrep` binary. Set `dripgrep.binaryPath` in Settings or add `dripgrep` to PATH.",
      });
      return;
    }

    const { roots, cwd } = this.resolveSearchRoots(request.folderFilter);
    const args = buildArgs(request, roots, {
      maxMatchesPerFile: request.maxMatchesPerFile ?? cfg.maxMatchesPerFile,
      threads: cfg.threads,
      noText: request.noText ?? cfg.noText,
      allTypes: request.allTypes ?? cfg.allTypes,
    });

    this.postMessage({ type: "searchStarted", searchId: request.searchId });

    this.runner.start(
      binResult.resolved.command,
      args,
      request.searchId,
      {
        onEvents: (searchId, events) => {
          this.postMessage({ type: "searchEvents", searchId, events });
        },
        onDone: (res) => {
          this.postMessage({
            type: "searchFinished",
            searchId: res.searchId,
            exitCode: res.exitCode,
            durationMs: res.durationMs,
            cancelled: res.cancelled,
            stderr: res.stderr,
          });
        },
        onError: (searchId, message) => {
          this.postMessage({ type: "searchError", searchId, message });
        },
      },
      cwd
    );
  }

  private postMessage(msg: HostToWebviewMessage): void {
    void this.view?.webview.postMessage(msg);
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString("base64");
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "dist", "webview.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "webview.css")
    );

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';"
  />
  <link rel="stylesheet" href="${styleUri.toString()}" />
  <title>DripGrep Data Search</title>
</head>
<body>
  <div id="app"></div>
  <script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}
