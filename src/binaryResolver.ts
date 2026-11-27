import * as fs from "fs";
import * as path from "path";

export type BinarySource = "config" | "bundled" | "workspace_dev" | "path";

export interface ResolvedBinary {
  command: string;
  source: BinarySource;
}

export interface ResolveBinaryResult {
  resolved: ResolvedBinary | null;
  searched: string[];
}

function isExecutableFile(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(names: string[], pathEnv: string | undefined): string | null {
  if (!pathEnv) return null;
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export interface ResolveBinaryOptions {
  configuredPath?: string;
  extensionPath: string;
  pathEnv?: string;
  platform?: NodeJS.Platform;
}

/**
 * Resolve the `dripgrep` (or `dg`) binary in priority order:
 * 1. Explicit `dripgrep.binaryPath` setting
 * 2. Bundled `<extensionPath>/bin/dripgrep(.exe)`
 * 3. Sibling Cargo dev builds (`../dripgrep/target/{release,debug}/{dripgrep,dg}`)
 * 4. `dripgrep` or `dg` on `PATH`
 */
export function resolveBinary(options: ResolveBinaryOptions): ResolveBinaryResult {
  const platform = options.platform ?? process.platform;
  const ext = platform === "win32" ? ".exe" : "";
  const searched: string[] = [];

  const configured = options.configuredPath?.trim();
  if (configured) {
    searched.push(configured);
    if (isExecutableFile(configured)) {
      return {
        resolved: { command: configured, source: "config" },
        searched,
      };
    }
  }

  const binNames = [`dripgrep${ext}`, `dg${ext}`];

  for (const name of binNames) {
    const bundled = path.join(options.extensionPath, "bin", name);
    searched.push(bundled);
    if (isExecutableFile(bundled)) {
      return {
        resolved: { command: bundled, source: "bundled" },
        searched,
      };
    }
  }

  for (const profile of ["release", "debug"]) {
    for (const name of binNames) {
      const devBin = path.resolve(
        options.extensionPath,
        "..",
        "dripgrep",
        "target",
        profile,
        name
      );
      searched.push(devBin);
      if (isExecutableFile(devBin)) {
        return {
          resolved: { command: devBin, source: "workspace_dev" },
          searched,
        };
      }
    }
  }

  const onPath = findOnPath(binNames, options.pathEnv ?? process.env.PATH);
  if (onPath) {
    return {
      resolved: { command: onPath, source: "path" },
      searched,
    };
  }

  searched.push(`PATH (${binNames.join(", ")})`);
  return { resolved: null, searched };
}
