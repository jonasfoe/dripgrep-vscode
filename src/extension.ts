import * as vscode from "vscode";
import { registerDripGrepMcpProvider } from "./mcpServerProvider";
import { DripGrepSearchViewProvider } from "./searchViewProvider";

export function activate(context: vscode.ExtensionContext): void {
  const provider = new DripGrepSearchViewProvider(context);

  const viewRegistration = vscode.window.registerWebviewViewProvider(
    DripGrepSearchViewProvider.viewType,
    provider,
    { webviewOptions: { retainContextWhenHidden: true } }
  );

  const focusCmd = vscode.commands.registerCommand("dripgrep.focusSearch", () =>
    provider.focus()
  );

  const searchInFolderCmd = vscode.commands.registerCommand(
    "dripgrep.searchInFolder",
    (uri?: vscode.Uri) => {
      if (uri?.fsPath) {
        return provider.focusWithFolder(uri.fsPath);
      }
      return provider.focus();
    }
  );

  const searchWhereCmd = vscode.commands.registerCommand(
    "dripgrep.searchWhere",
    (
      arg?: string | { column?: string; value?: unknown },
      positionalValue?: unknown
    ) => {
      let column = "";
      let value = "";
      if (typeof arg === "string") {
        column = arg;
        value =
          positionalValue === null || positionalValue === undefined
            ? ""
            : String(positionalValue);
      } else if (arg && typeof arg === "object") {
        column = typeof arg.column === "string" ? arg.column : "";
        value =
          arg.value === null || arg.value === undefined
            ? ""
            : String(arg.value);
      }
      if (!column.trim()) {
        return provider.focus();
      }
      return provider.focusWithWhere(column, value);
    }
  );

  const searchSchemaCmd = vscode.commands.registerCommand(
    "dripgrep.searchSchema",
    (arg?: string | { pattern?: string; column?: string }) => {
      let pattern = "";
      if (typeof arg === "string") {
        pattern = arg;
      } else if (arg && typeof arg === "object") {
        if (typeof arg.pattern === "string") {
          pattern = arg.pattern;
        } else if (typeof arg.column === "string") {
          pattern = arg.column;
        }
      }
      if (!pattern.trim()) {
        return provider.focus();
      }
      return provider.focusWithSchema(pattern);
    }
  );

  const mcpRegistration = registerDripGrepMcpProvider(context);

  context.subscriptions.push(
    viewRegistration,
    focusCmd,
    searchInFolderCmd,
    searchWhereCmd,
    searchSchemaCmd,
    mcpRegistration,
    provider
  );
}

export function deactivate(): void {}
