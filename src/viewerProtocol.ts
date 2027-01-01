export const DATA_VIEWER_PROTOCOL_VERSION = 1 as const;

export interface DataTargetV1 {
  version: 1;
  kind?: "schema" | "value" | "metadata";
  archivePath?: string[];
  innerFormat?: string;
  table?: string;
  row?: number;
  rows?: number[];
  column?: string;
  fieldPath?: string;
  query?: {
    pattern?: string;
    isRegex?: boolean;
    caseSensitive?: boolean;
  };
  where?: {
    column: string;
    value: string;
    matchCase?: boolean;
  };
  sql?: string;
}

export interface ViewerRegistration {
  extensionId: string;
  command: string;
  formats: string[];
  archives?: string[];
}

export interface ViewerPreferences {
  viewer: string;
  viewerByFormat: Record<string, string>;
}

export type ResolvedViewerAction =
  | { kind: "deepLink"; command: string; extensionId?: string }
  | { kind: "openWith"; viewType: string }
  | { kind: "fallback" };

const PREFERRED_DEFAULT_VIEWER_ID = "dripgrep.dripview";

/**
 * Build a unique UI/grouping key separating distinct archive members inside the
 * same container file (e.g., `archive.zip!/nested/users.csv`).
 */
export function fileResultKey(
  filePath: string,
  archivePath?: readonly string[]
): string {
  return archivePath && archivePath.length > 0
    ? `${filePath}!/${archivePath.join("!/")}`
    : filePath;
}

/**
 * Inspect installed extensions' `package.json` manifests (without activating them)
 * for the vendor-neutral `dataViewerDeepLink` v1 declaration.
 */
export function discoverViewers(
  extensions: ReadonlyArray<{ id: string; packageJSON?: unknown }>
): ViewerRegistration[] {
  const viewers: ViewerRegistration[] = [];

  for (const ext of extensions) {
    const pkg = ext.packageJSON;
    if (!pkg || typeof pkg !== "object") continue;

    const raw = (pkg as Record<string, unknown>).dataViewerDeepLink;
    if (!raw || typeof raw !== "object") continue;

    const decl = raw as Record<string, unknown>;
    if (decl.version !== DATA_VIEWER_PROTOCOL_VERSION) continue;
    if (typeof decl.command !== "string" || !decl.command.trim()) continue;
    if (!Array.isArray(decl.formats)) continue;

    const formats = decl.formats
      .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
      .map((f) => f.trim());
    if (formats.length === 0) continue;

    const archives = Array.isArray(decl.archives)
      ? decl.archives
          .filter((a): a is string => typeof a === "string" && a.trim().length > 0)
          .map((a) => a.trim())
      : undefined;

    viewers.push({
      extensionId: ext.id,
      command: decl.command.trim(),
      formats,
      ...(archives && archives.length > 0 ? { archives } : {}),
    });
  }

  return viewers;
}

/**
 * Infer the archive container type (`"zip"`, `"mzpeak"`, `"tacozip"`, `"tar"`,
 * `"tar.gz"`, `"tar.zst"`, `"tar.bz2"`, `"tar.xz"`, `"7z"`) from a file path,
 * or `undefined` if the path is not a recognized archive extension.
 */
export function inferArchiveType(filePath: string): string | undefined {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    return "tar.gz";
  }
  if (lower.endsWith(".tar.zst") || lower.endsWith(".tzst")) {
    return "tar.zst";
  }
  if (
    lower.endsWith(".tar.bz2") ||
    lower.endsWith(".tbz2") ||
    lower.endsWith(".tbz")
  ) {
    return "tar.bz2";
  }
  if (lower.endsWith(".tar.xz") || lower.endsWith(".txz")) {
    return "tar.xz";
  }
  if (lower.endsWith(".7z")) {
    return "7z";
  }
  if (lower.endsWith(".tar")) {
    return "tar";
  }
  if (lower.endsWith(".zip")) {
    return "zip";
  }
  if (lower.endsWith(".mzpeak")) {
    return "mzpeak";
  }
  if (lower.endsWith(".tacozip")) {
    return "tacozip";
  }
  return undefined;
}

function supportsFormat(viewer: ViewerRegistration, format: string): boolean {
  return viewer.formats.includes("*") || viewer.formats.includes(format);
}

function supportsArchive(
  viewer: ViewerRegistration,
  archiveType: string
): boolean {
  return Boolean(
    viewer.archives &&
      (viewer.archives.includes("*") || viewer.archives.includes(archiveType))
  );
}

/**
 * Resolve which viewer action should open a file of `format` given discovered
 * `dataViewerDeepLink` providers and user preferences.
 */
export function resolveViewer(
  format: string,
  viewers: readonly ViewerRegistration[],
  prefs: ViewerPreferences,
  options?: { archiveType?: string }
): ResolvedViewerAction {
  const viewerByFormat = prefs.viewerByFormat;
  const rawOverride =
    viewerByFormat &&
    typeof viewerByFormat === "object" &&
    Object.hasOwn(viewerByFormat, format)
      ? viewerByFormat[format]
      : undefined;
  const override = typeof rawOverride === "string" ? rawOverride.trim() : "";
  const defaultViewer =
    typeof prefs.viewer === "string" ? prefs.viewer.trim() : "";
  const choice = override || defaultViewer || "auto";

  if (choice.startsWith("command:")) {
    const command = choice.slice("command:".length).trim();
    if (command) {
      return { kind: "deepLink", command };
    }
  }

  if (choice.startsWith("viewType:")) {
    const viewType = choice.slice("viewType:".length).trim();
    if (viewType) {
      return { kind: "openWith", viewType };
    }
  }

  if (choice !== "auto") {
    const lowerChoice = choice.toLowerCase();
    const matched = viewers.find(
      (v) => v.extensionId.toLowerCase() === lowerChoice
    );
    if (matched) {
      return {
        kind: "deepLink",
        command: matched.command,
        extensionId: matched.extensionId,
      };
    }
    return { kind: "fallback" };
  }

  const archiveType = options?.archiveType;
  const compatible = viewers.filter(
    (v) =>
      supportsFormat(v, format) &&
      (!archiveType || supportsArchive(v, archiveType))
  );
  if (compatible.length === 0) {
    return { kind: "fallback" };
  }

  const preferred =
    compatible.find(
      (v) => v.extensionId.toLowerCase() === PREFERRED_DEFAULT_VIEWER_ID
    ) ?? compatible[0];

  return {
    kind: "deepLink",
    command: preferred.command,
    extensionId: preferred.extensionId,
  };
}
