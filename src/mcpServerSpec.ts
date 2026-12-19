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
  cwd: string;
  version: string;
}

/**
 * Build a workspace-confined stdio MCP server launch specification for `dripgrep --mcp`.
 * Returns `null` when disabled, when no binary is resolved, or when no local workspace folder is open.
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
  if (roots.length === 0) {
    return null;
  }

  const args = ["--mcp"];
  for (const root of roots) {
    args.push("--mcp-root", root);
  }

  const hash = crypto
    .createHash("sha256")
    .update(JSON.stringify([binaryPath, ...roots]))
    .digest("hex")
    .slice(0, 8);

  return {
    label: DRIPGREP_MCP_LABEL,
    command: binaryPath,
    args,
    cwd: roots[0],
    version: `${input.extensionVersion}-${hash}`,
  };
}
