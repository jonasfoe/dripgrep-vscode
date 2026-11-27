import * as vscode from "vscode";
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

  context.subscriptions.push(
    viewRegistration,
    focusCmd,
    searchInFolderCmd,
    provider
  );
}

export function deactivate(): void {}
