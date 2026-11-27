import * as vscode from "vscode";
import type { OpenResultPayload } from "./shared/types";

let warnedMissingDripView = false;

/**
 * Open a DripGrep match in DripView (`dripview.openAt`) when installed,
 * otherwise fall back to `vscode.open`.
 */
export async function openSearchMatch(target: OpenResultPayload): Promise<void> {
  const uri = vscode.Uri.file(target.path);
  const commands = await vscode.commands.getCommands(true);

  if (commands.includes("dripview.openAt")) {
    await vscode.commands.executeCommand("dripview.openAt", uri, {
      table: target.table ?? undefined,
      row: target.row,
      column: target.column,
      searchTerm: target.pattern,
    });
    return;
  }

  await vscode.commands.executeCommand("vscode.open", uri);

  if (!warnedMissingDripView) {
    warnedMissingDripView = true;
    void vscode.window.showInformationMessage(
      "Install DripView (dripgrep.dripview) to jump directly to matching tables, rows, and columns."
    );
  }
}
