import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import {
  buildMcpServerSpec,
  DRIPGREP_MCP_LABEL,
  DRIPGREP_MCP_PROVIDER_ID,
} from "../src/mcpServerSpec";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("buildMcpServerSpec handles disabled and missing binary", () => {
  assert.equal(DRIPGREP_MCP_PROVIDER_ID, "dripgrep.mcp");
  assert.equal(
    buildMcpServerSpec({
      enabled: false,
      binaryPath: "/usr/bin/dripgrep",
      workspaceFolders: ["/ws"],
      extensionVersion: "0.4.0",
    }),
    null
  );
  assert.equal(
    buildMcpServerSpec({
      enabled: true,
      binaryPath: "",
      workspaceFolders: ["/ws"],
      extensionVersion: "0.4.0",
    }),
    null
  );
});

test("buildMcpServerSpec returns a dynamic spec when no workspace folders are open", () => {
  const dynA = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: [],
    extensionVersion: "0.4.0",
  });
  const dynASame = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["  "],
    extensionVersion: "0.4.0",
  });
  const pinned = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one"],
    extensionVersion: "0.4.0",
  });

  assert.ok(dynA);
  assert.equal(dynA.label, DRIPGREP_MCP_LABEL);
  assert.equal(dynA.command, "/opt/bin/dripgrep");
  assert.deepEqual(dynA.args, ["--mcp"]);
  assert.equal("cwd" in dynA, false);
  assert.match(dynA.version, /^0\.4\.0-[0-9a-f]{8}$/);
  assert.equal(dynA.version, dynASame?.version);
  assert.notEqual(dynA.version, pinned?.version);
});

test("buildMcpServerSpec constructs multi-root args and deterministic version hash", () => {
  const specA = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one", "/ws/two"],
    extensionVersion: "0.4.0",
  });
  const specASame = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one", "/ws/two"],
    extensionVersion: "0.4.0",
  });
  const specOtherRoot = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one", "/ws/three"],
    extensionVersion: "0.4.0",
  });
  const specOtherBin = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/usr/local/bin/dripgrep",
    workspaceFolders: ["/ws/one", "/ws/two"],
    extensionVersion: "0.4.0",
  });

  assert.ok(specA);
  assert.equal(specA.label, DRIPGREP_MCP_LABEL);
  assert.equal(specA.command, "/opt/bin/dripgrep");
  assert.equal("cwd" in specA, false);
  assert.deepEqual(specA.args, [
    "--mcp",
    "--mcp-root",
    "/ws/one",
    "--mcp-root",
    "/ws/two",
  ]);
  assert.match(specA.version, /^0\.4\.0-[0-9a-f]{8}$/);
  assert.equal(specA.version, specASame?.version);
  assert.notEqual(specA.version, specOtherRoot?.version);
  assert.notEqual(specA.version, specOtherBin?.version);
});

test("buildMcpServerSpec appends and deduplicates extraRoots", () => {
  const spec = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one"],
    extraRoots: ["/ws/one", " /mnt/files ", "", "/mnt/files"],
    extensionVersion: "0.6.0",
  });
  assert.ok(spec);
  assert.deepEqual(spec.args, [
    "--mcp",
    "--mcp-root",
    "/ws/one",
    "--mcp-root",
    "/mnt/files",
  ]);
});

test("buildMcpServerSpec supports allowAnyPath and updates version hash", () => {
  const pinnedBase = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one"],
    extensionVersion: "0.6.0",
  });
  const pinnedAny = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: ["/ws/one"],
    allowAnyPath: true,
    extensionVersion: "0.6.0",
  });
  const dynamicAny = buildMcpServerSpec({
    enabled: true,
    binaryPath: "/opt/bin/dripgrep",
    workspaceFolders: [],
    allowAnyPath: true,
    extensionVersion: "0.6.0",
  });
  assert.ok(pinnedBase && pinnedAny && dynamicAny);
  assert.deepEqual(pinnedAny.args, [
    "--mcp",
    "--mcp-root",
    "/ws/one",
    "--mcp-allow-any-path",
  ]);
  assert.notEqual(pinnedAny.version, pinnedBase.version);
  assert.deepEqual(dynamicAny.args, ["--mcp", "--mcp-allow-any-path"]);
});

test("package.json declares mcpServerDefinitionProviders, Agents window support, and onStartupFinished", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
  );
  const providers = pkg.contributes?.mcpServerDefinitionProviders ?? [];
  assert.deepEqual(providers, [
    { id: "dripgrep.mcp", label: "DripGrep Data Search" },
  ]);
  assert.equal(
    (pkg.activationEvents ?? []).includes("onStartupFinished"),
    true
  );
  assert.equal(
    pkg.contributes?.configuration?.properties?.["dripgrep.enableMcpServer"]
      ?.default,
    true
  );
  assert.equal(pkg.capabilities?.agentsWindow?.supported, true);
});

test("live stdio MCP smoke test against sibling dripgrep binary (when built)", async (ctx) => {
  const ext = process.platform === "win32" ? ".exe" : "";
  const candidates = ["release", "debug"].map((profile) =>
    path.resolve(repoRoot, "..", "dripgrep", "target", profile, `dripgrep${ext}`)
  );
  const candidate = candidates.find((p) => fs.existsSync(p));
  if (!candidate) {
    ctx.skip("sibling dripgrep binary not built");
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-mcp-test-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "people.csv"),
      "id,name,email\n1,Alice,alice@example.org\n"
    );
    const spec = buildMcpServerSpec({
      enabled: true,
      binaryPath: candidate,
      workspaceFolders: [tmp],
      extensionVersion: "0.4.0",
    });
    assert.ok(spec);

    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(spec.command, spec.args, {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new Error(`dripgrep --mcp exited ${code}: ${stderr}`));
        } else {
          resolve(stdout);
        }
      });

      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {} },
        }) + "\n"
      );
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
        }) + "\n"
      );
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "catalog", arguments: {} },
        }) + "\n"
      );
      child.stdin.end();
    });

    const lines = output
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].result.serverInfo.name, "dripgrep");
    assert.deepEqual(
      lines[1].result.tools.map((tool: { name: string }) => tool.name),
      ["catalog", "head", "search", "where"]
    );
    assert.equal(lines[2].result.isError, false);
    assert.match(lines[2].result.content[0].text, /people\.csv \[csv,/);
    assert.match(lines[2].result.content[0].text, /email \(Utf8\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
