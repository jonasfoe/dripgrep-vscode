import * as crypto from "crypto";

export const DRIPGREP_MCP_PROVIDER_ID = "dripgrep.mcp";
export const DRIPGREP_MCP_LABEL = "DripGrep Data Search";

export interface BuildMcpServerSpecInput {
  enabled: boolean;
  binaryPath: string | null | undefined;
  workspaceFolders: readonly string[];
  extensionVersion: string;
}

export interface McpServerSpec {
  label: string;
  command: string;
  args: string[];
  cwd?: string;
  version: string;
}

/**
 * Build a workspace-confined stdio MCP server launch specification for `dripgrep --mcp`.
 * When `workspaceFolders` is non-empty, roots are pinned via `--mcp-root`; otherwise a dynamic
 * spec (`args: ["--mcp"]`, no fixed `cwd`) is returned so hosts like the VS Code Agents window
 * supply workspace roots via MCP `roots/list` (falling back to the spawned process `cwd`).
 * Returns `null` when disabled or when no binary is resolved.
 */
export function buildMcpServerSpec(
  input: BuildMcpServerSpecInput
): McpServerSpec | null {
  if (!input.enabled) {
    return null;
  }
  const binaryPath = input.binaryPath?.trim();
  if (!binaryPath) {
    return null;
  }
  const roots = input.workspaceFolders
    .map((dir) => dir.trim())
    .filter((dir) => dir.length > 0);

  const args = ["--mcp"];
  for (const root of roots) {
    args.push("--mcp-root", root);
  }

  const hashPayload =
    roots.length > 0 ? [binaryPath, ...roots] : [binaryPath, "dynamic"];
  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify(hashPayload))
    .digest("hex")
    .slice(0, 8);

  return {
    label: DRIPGREP_MCP_LABEL,
    command: binaryPath,
    args,
    cwd: roots.length > 0 ? roots[0] : undefined,
    version: `${input.extensionVersion}-${hash}`,
  };
}
