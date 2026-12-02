import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");

test("required runtime assets exist and are not excluded by .vscodeignore", () => {
  const requiredAssets = [
    "media/webview.css",
    "media/icon.svg",
    "images/icon.png",
  ];
  for (const relPath of requiredAssets) {
    assert.equal(
      fs.existsSync(path.join(vscodeDir, relPath)),
      true,
      `Expected runtime asset ${relPath} to exist on disk`
    );
  }

  const rawIgnore = fs.readFileSync(
    path.join(vscodeDir, ".vscodeignore"),
    "utf8"
  );
  const rules = rawIgnore
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  const forbiddenRules = new Set([
    "media/**",
    "media/*",
    "media/",
    "media",
    "media/webview.css",
    "media/icon.svg",
    "images/icon.png",
  ]);
  for (const rule of rules) {
    assert.equal(
      forbiddenRules.has(rule),
      false,
      `.vscodeignore must not exclude runtime assets via "${rule}"`
    );
  }

  const videoIgnorePatterns = new Set([
    "media/**/*.mp4",
    "media/*.mp4",
    "**/*.mp4",
    "media/walkthrough.mp4",
  ]);
  assert.equal(
    rules.some((rule) => videoIgnorePatterns.has(rule)),
    true,
    ".vscodeignore should exclude media/walkthrough.mp4 from VSIX builds"
  );
});
