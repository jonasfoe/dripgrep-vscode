import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { resolveBinary, type ResolveBinaryResult } from "./binaryResolver";
import {
  discoverSearchSources,
  type DataSearchSourceApiV1,
  type DbProviderStatus,
  type SearchSourceRegistration,
} from "./dbSourceProtocol";
import { openDataTarget } from "./openResult";
import {
  normalizeResourcePath,
  resolveSearchRoots as resolveSearchRootsForFolders,
  type ResolveSearchRootsResult,
} from "./searchRoots";
import {
  buildArgs,
  querySupportedFormats,
  SearchRunner,
} from "./searchRunner";
import { DEFAULT_FORMAT_SPECS } from "./shared/formats";
import {
  generateFileSql,
  generateMatchSql,
  isZipfsQueryableArchive,
} from "./sqlGenerator";
import type {
  HostToWebviewMessage,
  MatchEvent,
  SearchRequest,
  WebviewToHostMessage,
} from "./shared/types";
import type { DataTargetV1, ViewerPreferences } from "./viewerProtocol";

const PREFERRED_DB_EXTENSION_ID = "dripgrep.dripdb";

export class DripGrepSearchViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "dripgrep.searchView";

  private view?: vscode.WebviewView;
  private isWebviewReady = false;
  private pendingFolder?: string;
  private pendingWhereQuery?: { column: string; value: string };
  private pendingSchemaQuery?: { pattern: string };
  private readonly runner = new SearchRunner();
  private activeDbCancel: vscode.CancellationTokenSource | null = null;
  private activeSearchId = 0;

  private dbSourceReg: SearchSourceRegistration | null = null;
  private dbApi: DataSearchSourceApiV1 | null = null;
  private dbConnSub: vscode.Disposable | null = null;
  private readonly extChangeSub: vscode.Disposable;
  private readonly workspaceFoldersSub: vscode.Disposable;
  private readonly configChangeSub: vscode.Disposable;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.extChangeSub = vscode.extensions.onDidChange(() => {
      void this.refreshDbProviderAndNotify();
    });
    this.workspaceFoldersSub = vscode.workspace.onDidChangeWorkspaceFolders(
      () => {
        if (this.isWebviewReady) {
          this.postMessage({
            type: "workspaceChanged",
            hasWorkspace:
              (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
          });
        }
      }
    );
    this.configChangeSub = vscode.workspace.onDidChangeConfiguration(
      (event) => {
        if (event.affectsConfiguration("dripgrep.binaryPath") && this.isWebviewReady) {
          void this.refreshBinaryStatusAndNotify();
        }
      }
    );
  }

  private formatBinaryUnavailableMessage(binResult: ResolveBinaryResult): string {
    if (binResult.configuredPathInvalid) {
      return `Configured dripgrep.binaryPath "${binResult.configuredPathInvalid}" is not an executable file. Update or clear dripgrep.binaryPath in Settings.`;
    }
    return "dripgrep binary not found. Set dripgrep.binaryPath or install dripgrep on PATH.";
  }

  private async refreshBinaryStatusAndNotify(): Promise<void> {
    if (!this.isWebviewReady) return;
    const cfg = this.getConfig();
    const binResult = resolveBinary({
      configuredPath: cfg.binaryPath,
      extensionPath: this.context.extensionPath,
    });
    const formats = binResult.resolved
      ? await querySupportedFormats(binResult.resolved.command)
      : undefined;
    this.postMessage({
      type: "binaryStatusUpdated",
      binaryAvailable: binResult.resolved !== null,
      binaryInfo: binResult.resolved
        ? `${binResult.resolved.command} (${binResult.resolved.source})`
        : this.formatBinaryUnavailableMessage(binResult),
      formats,
    });
  }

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
      this.cancelActiveSearch();
      this.isWebviewReady = false;
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });

    webviewView.webview.onDidReceiveMessage((msg: WebviewToHostMessage) => {
      void this.handleMessage(msg).catch((err: unknown) => {
        const detail = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(`DripGrep: ${detail}`);
      });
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
    this.pendingSchemaQuery = undefined;
    if (this.isWebviewReady) {
      this.postMessage({ type: "setWhereQuery", column: cleanCol, value });
    } else {
      this.pendingWhereQuery = { column: cleanCol, value };
    }
    await vscode.commands.executeCommand("dripgrep.searchView.focus");
  }

  public async focusWithSchema(pattern: string): Promise<void> {
    const cleanPattern = pattern.trim();
    this.pendingWhereQuery = undefined;
    if (this.isWebviewReady) {
      this.postMessage({ type: "setSchemaQuery", pattern: cleanPattern });
    } else {
      this.pendingSchemaQuery = { pattern: cleanPattern };
    }
    await vscode.commands.executeCommand("dripgrep.searchView.focus");
  }

  public dispose(): void {
    this.cancelActiveSearch();
    this.dbConnSub?.dispose();
    this.extChangeSub.dispose();
    this.workspaceFoldersSub.dispose();
    this.configChangeSub.dispose();
  }

  private cancelActiveSearch(): void {
    this.activeSearchId += 1;
    this.runner.cancel();
    if (this.activeDbCancel) {
      this.activeDbCancel.cancel();
      this.activeDbCancel.dispose();
      this.activeDbCancel = null;
    }
  }

  private async getDbProvider(): Promise<{
    reg: SearchSourceRegistration | null;
    api: DataSearchSourceApiV1 | null;
  }> {
    const sources = discoverSearchSources(vscode.extensions.all);
    const preferred =
      sources.find(
        (s) => s.extensionId.toLowerCase() === PREFERRED_DB_EXTENSION_ID
      ) ??
      sources[0] ??
      null;

    if (!preferred) {
      this.dbSourceReg = null;
      this.dbApi = null;
      this.dbConnSub?.dispose();
      this.dbConnSub = null;
      return { reg: null, api: null };
    }

    if (this.dbSourceReg?.extensionId === preferred.extensionId && this.dbApi) {
      return { reg: this.dbSourceReg, api: this.dbApi };
    }

    this.dbSourceReg = preferred;
    const ext = vscode.extensions.getExtension<DataSearchSourceApiV1>(
      preferred.extensionId
    );
    if (!ext) {
      return { reg: preferred, api: null };
    }

    try {
      const api = ext.isActive ? ext.exports : await ext.activate();
      if (api && api.version === 1) {
        this.dbApi = api;
        this.dbConnSub?.dispose();
        this.dbConnSub = api.onDidChangeConnections(() => {
          void this.refreshDbProviderAndNotify();
        });
        return { reg: preferred, api };
      }
    } catch {
      // Ignore activation failure; status falls back to empty connection list.
    }
    return { reg: preferred, api: null };
  }

  private async getDbStatus(): Promise<DbProviderStatus> {
    const { reg, api } = await this.getDbProvider();
    if (!reg) {
      return { installed: false, connections: [] };
    }
    const connections = api ? await api.listConnections().catch(() => []) : [];
    return {
      installed: true,
      extensionId: reg.extensionId,
      label: reg.label,
      addCommand: reg.addCommand,
      manageCommand: reg.manageCommand,
      connections,
    };
  }

  private async refreshDbProviderAndNotify(): Promise<void> {
    if (!this.isWebviewReady) return;
    const dbStatus = await this.getDbStatus();
    this.postMessage({ type: "dbSourcesUpdated", dbStatus });
  }

  private toWorkspaceRelativeOrAbsolute(folderPath: string): string {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (folders.length > 1) {
      return folderPath;
    }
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
    const globalOrDefault = <T>(key: string, fallback: T): T =>
      cfg.inspect<T>(key)?.globalValue ?? fallback;
    return {
      binaryPath: globalOrDefault<string>("binaryPath", ""),
      maxMatchesPerFile: cfg.get<number>("maxMatchesPerFile", 200),
      respectGitignore: cfg.get<boolean>("respectGitignore", false),
      searchHidden: cfg.get<boolean>("searchHidden", false),
      noText: cfg.get<boolean>("noText", false),
      allTypes: cfg.get<boolean>("allTypes", false),
      searchZip: cfg.get<boolean>("searchZip", false),
      excludeFormats: cfg.get<string[]>("excludeFormats", ["json"]),
      threads: cfg.get<number>("threads", 0),
      viewer: globalOrDefault<string>("viewer", "auto"),
      viewerByFormat: globalOrDefault<Record<string, string>>(
        "viewerByFormat",
        {}
      ),
    };
  }

  private getViewerPreferences(): ViewerPreferences {
    const cfg = this.getConfig();
    return {
      viewer: cfg.viewer,
      viewerByFormat: cfg.viewerByFormat,
    };
  }

  private resolveSearchRoots(folderFilter: string): ResolveSearchRootsResult {
    const workspaceFolders = (vscode.workspace.workspaceFolders ?? []).map(
      (f) => f.uri.fsPath
    );
    return resolveSearchRootsForFolders(folderFilter, workspaceFolders);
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
        const [formats, dbStatus] = await Promise.all([
          binResult.resolved
            ? querySupportedFormats(binResult.resolved.command)
            : Promise.resolve([...DEFAULT_FORMAT_SPECS]),
          this.getDbStatus(),
        ]);
        this.postMessage({
          type: "init",
          defaults: {
            respectGitignore: cfg.respectGitignore,
            searchHidden: cfg.searchHidden,
            maxMatchesPerFile: cfg.maxMatchesPerFile,
            noText: cfg.noText,
            allTypes: cfg.allTypes,
            searchZip: cfg.searchZip,
            excludeFormats: cfg.excludeFormats,
            formats,
          },
          hasWorkspace: (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
          binaryAvailable: binResult.resolved !== null,
          binaryInfo: binResult.resolved
            ? `${binResult.resolved.command} (${binResult.resolved.source})`
            : this.formatBinaryUnavailableMessage(binResult),
          dbStatus,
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
        if (this.pendingSchemaQuery !== undefined) {
          this.postMessage({
            type: "setSchemaQuery",
            pattern: this.pendingSchemaQuery.pattern,
          });
          this.pendingSchemaQuery = undefined;
        }
        break;
      }

      case "search": {
        void this.startSearch(msg.request);
        break;
      }

      case "cancel": {
        this.cancelActiveSearch();
        break;
      }

      case "addDbConnection": {
        const { reg } = await this.getDbProvider();
        if (reg?.addCommand) {
          await vscode.commands.executeCommand(reg.addCommand);
          await this.refreshDbProviderAndNotify();
        } else {
          await this.promptInstallDbExtension();
        }
        break;
      }

      case "manageDbConnections": {
        const { reg } = await this.getDbProvider();
        if (reg?.manageCommand) {
          await vscode.commands.executeCommand(reg.manageCommand);
          await this.refreshDbProviderAndNotify();
        } else {
          await this.promptInstallDbExtension();
        }
        break;
      }

      case "installDbExtension": {
        await this.promptInstallDbExtension();
        break;
      }

      case "openDbConnection": {
        await openDataTarget(
          msg.uri,
          msg.format,
          { version: 1 },
          this.getViewerPreferences()
        );
        break;
      }

      case "openResult": {
        const t = msg.target;
        const isArchive = Boolean(t.archivePath?.length);
        let sql: string | undefined;
        if (!isArchive && t.kind === "value" && t.row !== undefined && t.column) {
          const match: MatchEvent = {
            type: "match",
            path: t.path,
            table: t.table ?? null,
            kind: "value",
            row: t.row,
            column: t.column,
            field_path: t.fieldPath,
            value: t.value ?? "",
            spans: [],
          };
          sql = generateMatchSql({
            path: t.path,
            format: t.format,
            table: t.table,
            match,
          })?.sql;
        } else if (!isArchive && t.kind === "schema" && t.column) {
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

        const whereTarget =
          t.where ??
          (t.kind === "value" && t.column && t.value !== undefined
            ? { column: t.column, value: t.value, matchCase: t.matchCase }
            : undefined);

        const dataTarget: DataTargetV1 = {
          version: 1,
          kind: t.kind === "table" ? "schema" : t.kind,
          ...(isArchive
            ? { archivePath: t.archivePath, innerFormat: t.format }
            : {}),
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
          where: whereTarget,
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
        const isArchive = Boolean(msg.archivePath?.length);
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
          valueMatches[0]?.table ??
          schemaMatches[0]?.table ??
          msg.matches[0]?.table ??
          msg.table ??
          undefined;

        const isEmptySchemaBrowse =
          rows.length === 0 &&
          (msg.searchMode ?? "pattern") !== "where" &&
          !msg.pattern.trim();

        if (isEmptySchemaBrowse) {
          const dataTarget: DataTargetV1 = {
            version: 1,
            kind: "schema",
            ...(isArchive
              ? { archivePath: msg.archivePath, innerFormat: msg.format }
              : {}),
            table: effectiveTable,
          };
          await openDataTarget(
            msg.path,
            msg.format,
            dataTarget,
            this.getViewerPreferences()
          );
          break;
        }

        const sqlMode = msg.sqlMode ?? "exact";
        const canGenerateSql =
          !isArchive ||
          isZipfsQueryableArchive(msg.path, msg.format, msg.archivePath);
        const sqlRes = canGenerateSql
          ? generateFileSql({
              path: msg.path,
              archivePath: msg.archivePath,
              format: msg.format,
              table: effectiveTable,
              matches: msg.matches,
              truncated: msg.truncated,
              pattern: msg.pattern,
              useRegex: msg.useRegex,
              matchCase: msg.matchCase,
              matchWholeWord: msg.matchWholeWord,
              mode: sqlMode,
              searchMode: msg.searchMode,
              whereValue: msg.whereValue,
            })
          : undefined;

        if (sqlRes?.approximate && sqlRes.warning) {
          void vscode.window.showWarningMessage(sqlRes.warning);
        }

        const whereTarget =
          msg.searchMode === "where" && firstCol
            ? {
                column: firstCol,
                value: msg.whereValue ?? valueMatches[0]?.value ?? "",
                matchCase: msg.matchCase,
              }
            : firstCol && valueMatches[0]
            ? {
                column: firstCol,
                value: valueMatches[0].value,
                matchCase: true,
              }
            : undefined;

        const dataTarget: DataTargetV1 = {
          version: 1,
          kind: rows.length > 0 ? "value" : "schema",
          ...(isArchive
            ? { archivePath: msg.archivePath, innerFormat: msg.format }
            : {}),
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
          where: whereTarget,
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
                archivePath: msg.archivePath,
                format: msg.format,
                table: msg.table,
                match: msg.matches[0],
              })
            : generateFileSql({
                path: msg.path,
                archivePath: msg.archivePath,
                format: msg.format,
                table: msg.table,
                matches: msg.matches,
                truncated: msg.truncated,
                pattern: msg.pattern,
                useRegex: msg.useRegex,
                matchCase: msg.matchCase,
                matchWholeWord: msg.matchWholeWord,
                mode: msg.mode,
                searchMode: msg.searchMode,
                whereValue: msg.whereValue,
              });

        if (!sqlRes) {
          void vscode.window.showInformationMessage(
            msg.archivePath?.length
              ? "DuckDB SQL is not available for this archive member."
              : `DuckDB SQL is not available for ${msg.format} matches.`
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
          vscode.Uri.file(normalizeResourcePath(msg.path))
        );
        break;
      }

      case "openFolder": {
        await vscode.commands.executeCommand("workbench.action.files.openFolder");
        break;
      }
    }
  }

  private async promptInstallDbExtension(): Promise<void> {
    try {
      await vscode.commands.executeCommand(
        "extension.open",
        PREFERRED_DB_EXTENSION_ID
      );
    } catch {
      void vscode.window.showInformationMessage(
        "Install DripDB (dripgrep.dripdb) to manage MySQL and PostgreSQL connections for DripGrep and DripView."
      );
    }
  }

  private async startSearch(request: SearchRequest): Promise<void> {
    const isSchemaBrowse =
      (request.mode ?? "pattern") === "pattern" && request.scope === "schema";
    const isEmptyQuery =
      request.mode === "where"
        ? !request.whereColumn?.trim() || (request.whereValue ?? "") === ""
        : !isSchemaBrowse && !request.pattern;

    if (isEmptyQuery) {
      this.cancelActiveSearch();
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

    this.cancelActiveSearch();
    this.activeSearchId = request.searchId;

    const cfg = this.getConfig();
    const enabledDbIds = request.enabledDbConnections ?? [];
    const shouldRunLocal = !request.skipLocalFiles;
    const shouldRunDb =
      enabledDbIds.length > 0 &&
      (request.mode === "where"
        ? request.trigger === "immediate"
        : request.scope === "all" || request.scope === "schema");

    const binResult = shouldRunLocal
      ? resolveBinary({
          configuredPath: cfg.binaryPath,
          extensionPath: this.context.extensionPath,
        })
      : { resolved: null, searched: [] };

    if (shouldRunLocal && !binResult.resolved && !shouldRunDb) {
      this.postMessage({
        type: "searchError",
        searchId: request.searchId,
        message: this.formatBinaryUnavailableMessage(binResult),
      });
      return;
    }

    const localResolution = shouldRunLocal
      ? this.resolveSearchRoots(request.folderFilter)
      : null;
    const canRunLocal = Boolean(
      shouldRunLocal &&
        binResult.resolved &&
        localResolution &&
        !localResolution.needsWorkspace &&
        localResolution.roots.length > 0
    );

    if (!canRunLocal && !shouldRunDb) {
      this.postMessage({
        type: "searchFinished",
        searchId: request.searchId,
        exitCode: 0,
        durationMs: 0,
        cancelled: false,
        stderr: "",
      });
      return;
    }

    const startedAt = Date.now();
    this.postMessage({ type: "searchStarted", searchId: request.searchId });

    const tasks: Array<
      Promise<{ exitCode: number | null; cancelled: boolean; stderr: string }>
    > = [];

    if (canRunLocal && binResult.resolved && localResolution) {
      const { roots, cwd } = localResolution;
      const args = buildArgs(request, roots, {
        maxMatchesPerFile: request.maxMatchesPerFile ?? cfg.maxMatchesPerFile,
        threads: cfg.threads,
        noText: request.noText ?? cfg.noText,
        allTypes: request.allTypes ?? cfg.allTypes,
        searchZip: request.searchZip ?? cfg.searchZip,
        searchHidden: request.searchHidden ?? cfg.searchHidden,
      });

      const resolvedCmd = binResult.resolved.command;
      tasks.push(
        new Promise((resolve) => {
          this.runner.start(
            resolvedCmd,
            args,
            request.searchId,
            {
              onEvents: (searchId, events) => {
                if (this.activeSearchId === searchId) {
                  this.postMessage({ type: "searchEvents", searchId, events });
                }
              },
              onDone: (res) => {
                resolve({
                  exitCode: res.exitCode,
                  cancelled: res.cancelled,
                  stderr: res.stderr,
                });
              },
              onError: (searchId, message) => {
                resolve({
                  exitCode: 2,
                  cancelled: false,
                  stderr: message,
                });
              },
            },
            cwd
          );
        })
      );
    }

    if (shouldRunDb) {
      const dbCancel = new vscode.CancellationTokenSource();
      this.activeDbCancel = dbCancel;
      tasks.push(
        (async () => {
          try {
            const { api } = await this.getDbProvider();
            if (!api || dbCancel.token.isCancellationRequested) {
              return { exitCode: 0, cancelled: dbCancel.token.isCancellationRequested, stderr: "" };
            }
            const cols = request.columns
              .split(",")
              .map((c) => c.trim())
              .filter(Boolean);
            await api.search(
              {
                mode: request.mode ?? "pattern",
                pattern: request.pattern,
                whereColumn: request.whereColumn,
                whereValue: request.whereValue,
                matchCase: request.matchCase,
                matchWholeWord: request.matchWholeWord,
                useRegex: request.useRegex,
                scope: request.scope,
                columns: cols,
                maxMatchesPerSource:
                  request.maxMatchesPerFile ?? cfg.maxMatchesPerFile,
                connectionIds: enabledDbIds,
              },
              (events) => {
                if (
                  this.activeSearchId === request.searchId &&
                  !dbCancel.token.isCancellationRequested
                ) {
                  this.postMessage({
                    type: "searchEvents",
                    searchId: request.searchId,
                    events,
                  });
                }
              },
              dbCancel.token
            );
            return {
              exitCode: 0,
              cancelled: dbCancel.token.isCancellationRequested,
              stderr: "",
            };
          } catch (err: unknown) {
            return {
              exitCode: 2,
              cancelled: dbCancel.token.isCancellationRequested,
              stderr: err instanceof Error ? err.message : String(err),
            };
          } finally {
            if (this.activeDbCancel === dbCancel) {
              this.activeDbCancel = null;
            }
            dbCancel.dispose();
          }
        })()
      );
    }

    const results = await Promise.all(tasks);
    if (this.activeSearchId !== request.searchId) {
      return;
    }

    const anyCancelled = results.some((r) => r.cancelled);
    const errors = results
      .filter((r) => !r.cancelled && r.exitCode !== 0 && r.exitCode !== 1)
      .map(
        (r) =>
          r.stderr ||
          `Search process exited unexpectedly with code ${r.exitCode ?? "unknown"}.`
      );

    this.postMessage({
      type: "searchFinished",
      searchId: request.searchId,
      exitCode: errors.length > 0 ? 2 : 0,
      durationMs: Date.now() - startedAt,
      cancelled: anyCancelled,
      stderr: errors.join("\n"),
    });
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
