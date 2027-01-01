import * as fs from "fs";
import * as path from "path";
import type { SearchEvent } from "./shared/types";

export interface ResolveSearchRootsResult {
  roots: string[];
  cwd?: string;
  needsWorkspace: boolean;
}

const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]+:\/\//i;

/**
 * Resolves the search roots and working directory for a local `dripgrep` run.
 * When no workspace folder is open and `folderFilter` is blank, returns
 * `needsWorkspace: true` instead of silently scanning `process.cwd()`.
 */
export function resolveSearchRoots(
  folderFilter: string,
  workspaceFolders: readonly string[],
  fallbackCwd?: string
): ResolveSearchRootsResult {
  const trimmed = folderFilter.trim();
  const resolvedFolders = Array.from(
    new Set(
      workspaceFolders
        .map((f) => f.trim())
        .filter((f) => f.length > 0)
        .map((f) => path.resolve(f))
    )
  );
  const primaryCwd = resolvedFolders[0];

  if (!trimmed) {
    if (resolvedFolders.length > 0) {
      return {
        roots: resolvedFolders,
        cwd: primaryCwd,
        needsWorkspace: false,
      };
    }
    return { roots: [], cwd: undefined, needsWorkspace: true };
  }

  if (path.isAbsolute(trimmed)) {
    return {
      roots: [path.resolve(trimmed)],
      cwd: primaryCwd,
      needsWorkspace: false,
    };
  }

  if (resolvedFolders.length > 0) {
    if (trimmed === ".") {
      return {
        roots: resolvedFolders,
        cwd: primaryCwd,
        needsWorkspace: false,
      };
    }
    if (resolvedFolders.length > 1) {
      const candidates = resolvedFolders.map((f) => path.resolve(f, trimmed));
      const existing = candidates.filter((p) => fs.existsSync(p));
      return {
        roots: existing.length > 0 ? existing : candidates,
        cwd: primaryCwd,
        needsWorkspace: false,
      };
    }
    return {
      roots: resolvedFolders.map((f) => path.resolve(f, trimmed)),
      cwd: primaryCwd,
      needsWorkspace: false,
    };
  }

  const base = path.resolve(fallbackCwd ?? process.cwd());
  return {
    roots: [path.resolve(base, trimmed)],
    cwd: base,
    needsWorkspace: false,
  };
}

/**
 * Ensures non-URI filesystem paths are resolved to clean absolute paths before
 * passing them into `vscode.Uri.file(...)` (preventing `/./...` URIs on POSIX).
 */
export function normalizeResourcePath(
  resourcePath: string,
  baseDir?: string
): string {
  if (URI_SCHEME_RE.test(resourcePath)) {
    return resourcePath;
  }
  if (!path.isAbsolute(resourcePath)) {
    return path.resolve(baseDir ?? process.cwd(), resourcePath);
  }
  return path.normalize(resourcePath);
}

/**
 * Resolves relative filesystem `event.path` values emitted by `dripgrep` against
 * the runner's `baseDir` so UI state and viewer handover always carry absolute paths.
 */
export function normalizeSearchEventPath<T extends SearchEvent>(
  event: T,
  baseDir?: string
): T {
  if (!event.path || URI_SCHEME_RE.test(event.path) || path.isAbsolute(event.path)) {
    return event;
  }
  return {
    ...event,
    path: path.resolve(baseDir ?? process.cwd(), event.path),
  };
}
