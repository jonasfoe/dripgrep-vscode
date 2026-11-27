import * as crypto from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { resolveBinary } from "./binaryResolver";
import { openSearchMatch } from "./openResult";
import { buildArgs, SearchRunner } from "./searchRunner";
import type {
  HostToWebviewMessage,
  SearchRequest,
  WebviewToHostMessage,
} from "./shared/types";

export class DripGrepSearchViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "dripgrep.searchView";

  private view?: vscode.WebviewView;
  private isWebviewReady = false;
  private pendingFolder?: string;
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
      threads: cfg.get<number>("threads", 0),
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
        this.postMessage({
          type: "init",
          defaults: {
            respectGitignore: cfg.respectGitignore,
            maxMatchesPerFile: cfg.maxMatchesPerFile,
          },
          binaryAvailable: binResult.resolved !== null,
          binaryInfo: binResult.resolved
            ? `${binResult.resolved.command} (${binResult.resolved.source})`
            : "dripgrep binary not found. Set dripgrep.binaryPath or install dripgrep/dg on PATH.",
        });
        if (this.pendingFolder !== undefined) {
          this.postMessage({ type: "setFolder", folder: this.pendingFolder });
          this.pendingFolder = undefined;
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
        await openSearchMatch(msg.target);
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
    const pattern = request.pattern;
    if (!pattern) {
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
          "Could not locate the `dripgrep` (or `dg`) binary. Set `dripgrep.binaryPath` in Settings or add `dripgrep` to PATH.",
      });
      return;
    }

    const { roots, cwd } = this.resolveSearchRoots(request.folderFilter);
    const args = buildArgs(request, roots, {
      maxMatchesPerFile: cfg.maxMatchesPerFile,
      threads: cfg.threads,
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
