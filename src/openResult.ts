import * as path from "path";
import * as vscode from "vscode";
import { getFormatCapabilities } from "./capabilities";
import { normalizeResourcePath } from "./searchRoots";
import type { DataFormat } from "./shared/types";
import {
  discoverViewers,
  inferArchiveType,
  resolveViewer,
  type DataTargetV1,
  type ViewerPreferences,
} from "./viewerProtocol";

let warnedMissingDripView = false;

export function toTargetUri(resourcePath: string): vscode.Uri {
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(resourcePath)) {
    return vscode.Uri.parse(resourcePath);
  }
  return vscode.Uri.file(normalizeResourcePath(resourcePath));
}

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
  const uri = toTargetUri(filePath);
  const viewers = discoverViewers(vscode.extensions.all);
  const archiveType = target.archivePath?.length
    ? (inferArchiveType(filePath) ?? "archive")
    : undefined;
  const resolved = resolveViewer(
    format,
    viewers,
    prefs,
    archiveType ? { archiveType } : undefined
  );

  if (resolved.kind === "deepLink") {
    await vscode.commands.executeCommand(resolved.command, uri, target);
    return;
  }

  if (resolved.kind === "openWith") {
    await vscode.commands.executeCommand("vscode.openWith", uri, resolved.viewType);
    return;
  }

  const caps = getFormatCapabilities(format);
  if (!archiveType && caps.duckdbQueryable) {
    const commands = await vscode.commands.getCommands(true);
    if (commands.includes("dripview.openAt")) {
      await vscode.commands.executeCommand("dripview.openAt", uri, target);
      return;
    }
  }

  if (uri.scheme !== "file") {
    const choice = await vscode.window.showInformationMessage(
      "Install DripView (dripgrep.dripview) — or any dataViewerDeepLink-compatible viewer — to open live database connections and matches.",
      "View DripView in Marketplace"
    );
    if (choice) {
      await vscode.commands.executeCommand("extension.open", "dripgrep.dripview");
    }
    return;
  }

  if (archiveType) {
    const archiveName = path.basename(filePath);
    const memberLabel = (target.archivePath ?? []).join("!/");
    const choice = await vscode.window.showInformationMessage(
      `Archive member "${archiveName}!/${memberLabel}" cannot be opened directly (no archive-capable viewer installed).`,
      "Reveal Archive"
    );
    if (choice === "Reveal Archive") {
      await vscode.commands.executeCommand("revealFileInOS", uri);
    }
    return;
  }

  await vscode.commands.executeCommand("vscode.open", uri);

  if (caps.duckdbQueryable && !warnedMissingDripView) {
    warnedMissingDripView = true;
    void vscode.window.showInformationMessage(
      "Install DripView (dripgrep.dripview) — or any dataViewerDeepLink-compatible viewer — to jump directly to matching tables, rows, and columns."
    );
  }
}
