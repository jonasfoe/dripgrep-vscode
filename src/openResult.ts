import * as vscode from "vscode";
import { getFormatCapabilities } from "./capabilities";
import type { DataFormat } from "./shared/types";
import {
  discoverViewers,
  resolveViewer,
  type DataTargetV1,
  type ViewerPreferences,
} from "./viewerProtocol";

let warnedMissingDripView = false;

/**
 * Open a DripGrep match or file-level target using the `dataViewerDeepLink` v1
 * protocol (or user-configured viewer override), falling back cleanly when no
 * compatible viewer is installed.
 */
export async function openDataTarget(
  filePath: string,
  format: DataFormat,
  target: DataTargetV1,
  prefs: ViewerPreferences
): Promise<void> {
  const uri = vscode.Uri.file(filePath);
  const viewers = discoverViewers(vscode.extensions.all);
  const resolved = resolveViewer(format, viewers, prefs);

  if (resolved.kind === "deepLink") {
    await vscode.commands.executeCommand(resolved.command, uri, target);
    return;
  }

  if (resolved.kind === "openWith") {
    await vscode.commands.executeCommand("vscode.openWith", uri, resolved.viewType);
    return;
  }

  const caps = getFormatCapabilities(format);
  if (caps.duckdbQueryable) {
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes("dripview.openAt")) {
      await vscode.commands.executeCommand("dripview.openAt", uri, target);
      return;
    }
  }

  await vscode.commands.executeCommand("vscode.open", uri);

  if (caps.duckdbQueryable && !warnedMissingDripView) {
    warnedMissingDripView = true;
    void vscode.window.showInformationMessage(
      "Install DripView (dripgrep.dripview) — or any dataViewerDeepLink-compatible viewer — to jump directly to matching tables, rows, and columns."
    );
  }
}
