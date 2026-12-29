import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");

const require = createRequire(import.meta.url);
const {
  normalizeResourcePath,
  normalizeSearchEventPath,
  resolveSearchRoots,
} = require(path.join(vscodeDir, "dist", "core.cjs"));

test("resolveSearchRoots requires a workspace or explicit folder filter when empty", () => {
  const res = resolveSearchRoots("", []);
  assert.equal(res.needsWorkspace, true);
  assert.deepEqual(res.roots, []);
  assert.equal(res.cwd, undefined);
});

test("resolveSearchRoots resolves workspace folders and relative folder filters", () => {
  const ws = ["/tmp/ws-one", "/tmp/ws-two"];
  const blank = resolveSearchRoots("  ", ws);
  assert.equal(blank.needsWorkspace, false);
  assert.deepEqual(blank.roots, [path.resolve(ws[0]), path.resolve(ws[1])]);
  assert.equal(blank.cwd, path.resolve(ws[0]));

  const dot = resolveSearchRoots(".", ws);
  assert.equal(dot.needsWorkspace, false);
  assert.deepEqual(dot.roots, [path.resolve(ws[0]), path.resolve(ws[1])]);

  const sub = resolveSearchRoots("data/nested", ws);
  assert.equal(sub.needsWorkspace, false);
  assert.deepEqual(sub.roots, [
    path.resolve(ws[0], "data/nested"),
    path.resolve(ws[1], "data/nested"),
  ]);
});

test("resolveSearchRoots allows explicit relative or absolute folder when no workspace is open", () => {
  const rel = resolveSearchRoots("datasets/sub", [], "/home/user/projects");
  assert.equal(rel.needsWorkspace, false);
  assert.deepEqual(rel.roots, [path.resolve("/home/user/projects", "datasets/sub")]);
  assert.equal(rel.cwd, path.resolve("/home/user/projects"));

  const abs = resolveSearchRoots("/var/data/parquet", []);
  assert.equal(abs.needsWorkspace, false);
  assert.deepEqual(abs.roots, [path.resolve("/var/data/parquet")]);
});

test("normalizeResourcePath resolves relative paths and preserves URI schemes", () => {
  assert.equal(
    normalizeResourcePath(
      "./!uploaded_to_delete/pci_db/pages.parquet",
      "/home/jonas"
    ),
    path.resolve("/home/jonas", "!uploaded_to_delete/pci_db/pages.parquet")
  );
  assert.equal(
    normalizeResourcePath("/var/data/./sub/file.parquet"),
    path.normalize("/var/data/./sub/file.parquet")
  );
  assert.equal(
    normalizeResourcePath("dripdb://prod-pg/public/users", "/home/jonas"),
    "dripdb://prod-pg/public/users"
  );
});

test("normalizeSearchEventPath converts relative event paths against baseDir", () => {
  const beginEvent = normalizeSearchEventPath(
    {
      type: "begin",
      path: "./!uploaded_to_delete/pages.parquet",
      format: "parquet",
    },
    "/home/jonas"
  );
  assert.equal(
    beginEvent.path,
    path.resolve("/home/jonas", "!uploaded_to_delete/pages.parquet")
  );

  const matchEvent = normalizeSearchEventPath(
    {
      type: "match",
      path: "sub/table.parquet",
      table: null,
      kind: "value",
      row: 12,
      column: "seq",
      value: "PRAME",
      spans: [],
    },
    "/srv/data"
  );
  assert.equal(matchEvent.path, path.resolve("/srv/data", "sub/table.parquet"));

  const dbEvent = normalizeSearchEventPath(
    {
      type: "begin",
      path: "dripdb://conn1",
      format: "postgres",
    },
    "/srv/data"
  );
  assert.equal(dbEvent.path, "dripdb://conn1");
});

test("resolveSearchRoots filters multi-root relative folder candidates to existing paths", () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-roots-"));
  try {
    const wsA = path.join(tmpBase, "ws-a");
    const wsB = path.join(tmpBase, "ws-b");
    const subInB = path.join(wsB, "only-in-b");
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(subInB, { recursive: true });

    const res = resolveSearchRoots("only-in-b", [wsA, wsB]);
    assert.equal(res.needsWorkspace, false);
    assert.deepEqual(res.roots, [path.resolve(subInB)]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
