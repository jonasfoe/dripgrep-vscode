import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");

test("required runtime assets exist and repo-only assets are excluded by .vscodeignore", () => {
  const requiredAssets = [
    "media/webview.css",
    "media/icon.svg",
    "images/icon.png",
    "images/screenshot-search.png",
    "images/walkthrough-poster.png",
  ];
  for (const relPath of requiredAssets) {
    assert.equal(
      fs.existsSync(path.join(vscodeDir, relPath)),
      true,
      `Expected asset ${relPath} to exist on disk`
    );
  }

  const rawIgnore = fs.readFileSync(
    path.join(vscodeDir, ".vscodeignore"),
    "utf8"
  );
  const rules = new Set(
    rawIgnore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"))
  );

  const forbiddenRules = [
    "media/**",
    "media/*",
    "media/",
    "media",
    "media/webview.css",
    "media/icon.svg",
    "images/icon.png",
  ];
  for (const rule of forbiddenRules) {
    assert.equal(
      rules.has(rule),
      false,
      `.vscodeignore must not exclude runtime assets via "${rule}"`
    );
  }

  assert.equal(
    rules.has("assets/**"),
    true,
    ".vscodeignore should exclude assets/** from VSIX builds"
  );
  assert.equal(
    rules.has("**/*.mp4"),
    true,
    ".vscodeignore should exclude **/*.mp4 from VSIX builds"
  );
});

test("executable and command settings are scoped to machine or application", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(vscodeDir, "package.json"), "utf8")
  );
  const props = pkg.contributes.configuration.properties;
  assert.equal(props["dripgrep.binaryPath"].scope, "machine");
  assert.equal(props["dripgrep.enableMcpServer"].scope, "application");
  assert.equal(props["dripgrep.mcpExtraRoots"].scope, "machine");
  assert.equal(props["dripgrep.mcpAllowAnyPath"].scope, "machine");
  assert.equal(props["dripgrep.mcpAllowAnyPath"].default, false);
  assert.equal(props["dripgrep.viewer"].scope, "application");
  assert.equal(props["dripgrep.viewerByFormat"].scope, "application");
});
