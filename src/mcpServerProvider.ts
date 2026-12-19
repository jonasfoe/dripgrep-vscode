import * as vscode from "vscode";
import { resolveBinary } from "./binaryResolver";
import { buildMcpServerSpec, DRIPGREP_MCP_PROVIDER_ID } from "./mcpServerSpec";

function getLocalWorkspaceFolders(): string[] {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return [];
  }
  return folders
    .filter((folder) => folder.uri.scheme === "file")
    .map((folder) => folder.uri.fsPath);
}

/**
 * Register the bundled `dripgrep` binary as a lazy-activated, read-only stdio MCP server
 * confined strictly to the open workspace folders.
 */
export function registerDripGrepMcpProvider(
  context: vscode.ExtensionContext
): vscode.Disposable {
  if (
    typeof vscode.lm?.registerMcpServerDefinitionProvider !== "function" ||
    typeof vscode.McpStdioServerDefinition !== "function"
  ) {
    return new vscode.Disposable(() => {});
  }

  const didChange = new vscode.EventEmitter<void>();
  const extensionVersion =
    typeof context.extension?.packageJSON?.version === "string"
      ? context.extension.packageJSON.version
      : "0.0.0";

  const provider: vscode.McpServerDefinitionProvider = {
    onDidChangeMcpServerDefinitions: didChange.event,
    provideMcpServerDefinitions() {
      const cfg = vscode.workspace.getConfiguration("dripgrep");
      const enabled = cfg.get<boolean>("enableMcpServer", true);
      if (!enabled) {
        return [];
      }
      const configuredPath = cfg.get<string>("binaryPath", "");
      const { resolved } = resolveBinary({
        configuredPath,
        extensionPath: context.extensionPath,
      });
      const spec = buildMcpServerSpec({
        enabled,
        binaryPath: resolved?.command,
        workspaceFolders: getLocalWorkspaceFolders(),
        extensionVersion,
      });
      if (!spec) {
        return [];
      }
      const def = new vscode.McpStdioServerDefinition(
        spec.label,
        spec.command,
        spec.args,
        {},
        spec.version
      );
      if (spec.cwd) {
        def.cwd = vscode.Uri.file(spec.cwd);
      }
      return [def];
    },
  };

  const registration = vscode.lm.registerMcpServerDefinitionProvider(
    DRIPGREP_MCP_PROVIDER_ID,
    provider
  );
  const foldersSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    didChange.fire();
  });
  const configSub = vscode.workspace.onDidChangeConfiguration((event) => {
    if (
      event.affectsConfiguration("dripgrep.enableMcpServer") ||
      event.affectsConfiguration("dripgrep.binaryPath")
    ) {
      didChange.fire();
    }
  });

  return vscode.Disposable.from(registration, foldersSub, configSub, didChange);
}
