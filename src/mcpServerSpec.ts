import * as crypto from "crypto";

export const DRIPGREP_MCP_PROVIDER_ID = "dripgrep.mcp";
export const DRIPGREP_MCP_LABEL = "DripGrep Data Search";

export interface BuildMcpServerSpecInput {
  enabled: boolean;
  binaryPath: string | null | undefined;
  workspaceFolders: readonly string[];
  extraRoots?: readonly string[];
  allowAnyPath?: boolean;
  extensionVersion: string;
}

export interface McpServerSpec {
  label: string;
  command: string;
  args: string[];
  version: string;
}

/**
 * Build a workspace-confined stdio MCP server launch specification for `dripgrep --mcp`.
 * When `workspaceFolders` is non-empty, roots are pinned via `--mcp-root`; otherwise a dynamic
 * spec (`args: ["--mcp"]`) is returned so hosts like the VS Code Agents window supply workspace
 * roots via MCP `roots/list`. `cwd` is intentionally omitted for full compatibility with Copilot
 * and Agents window `.mcp.json` migration.
 * Returns `null` when disabled or when no binary is resolved.
 */
export function buildMcpServerSpec(
  input: BuildMcpServerSpecInput
): McpServerSpec | null {
  if (!input.enabled || typeof input.binaryPath !== "string") {
    return null;
  }
  const binaryPath = input.binaryPath.trim();
  if (!binaryPath || binaryPath.includes("\0")) {
    return null;
  }
  const seen = new Set<string>();
  const roots: string[] = [];
  const rawFolders = Array.isArray(input.workspaceFolders)
    ? input.workspaceFolders
    : [];
  const rawExtras = Array.isArray(input.extraRoots) ? input.extraRoots : [];
  for (const raw of [...rawFolders, ...rawExtras]) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      trimmed.includes("\0") ||
      trimmed.startsWith("-") ||
      seen.has(trimmed)
    ) {
      continue;
    }
    seen.add(trimmed);
    roots.push(trimmed);
  }

  const args = ["--mcp"];
  for (const root of roots) {
    args.push("--mcp-root", root);
  }
  const allowAnyPath = input.allowAnyPath === true;
  if (allowAnyPath) {
    args.push("--mcp-allow-any-path");
  }

  const hashPayload = { binaryPath, roots, allowAnyPath };
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(hashPayload))
    .digest("hex")
    .slice(0, 8);

  return {
    label: DRIPGREP_MCP_LABEL,
    command: binaryPath,
    args,
    version: `${input.extensionVersion}-${hash}`,
  };
}
