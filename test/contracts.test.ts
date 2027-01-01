import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { getFormatCapabilities } from "../src/capabilities";
import { computeFormatFilters } from "../src/shared/formats";
import type { SearchEvent, ValueMatchEvent } from "../src/shared/types";
import { generateFileSql, generateMatchSql } from "../src/sqlGenerator";
import { discoverViewers, resolveViewer } from "../src/viewerProtocol";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");

const GOLDEN_TYPE_LIST = [
  {
    id: "parquet",
    label: "Parquet",
    aliases: ["pq"],
    extensions: [".parquet", ".geoparquet"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "csv",
    label: "CSV",
    aliases: [],
    extensions: [".csv", ".csv.gz", ".csv.zst"],
    hasPlainText: true,
    defaultEnabled: true,
  },
  {
    id: "json",
    label: "JSON",
    aliases: [],
    extensions: [".json", ".json.gz", ".json.zst"],
    hasPlainText: true,
    defaultEnabled: false,
  },
  {
    id: "hdf5",
    label: "HDF5",
    aliases: ["h5", "h5ad"],
    extensions: [".h5", ".hdf5", ".h5ad"],
    hasPlainText: false,
    defaultEnabled: true,
  },
];

const GOLDEN_PQ_MATCH: ValueMatchEvent = {
  type: "match",
  path: "/data/users.parquet",
  table: null,
  kind: "value",
  row: 4,
  column: "email",
  field_path: "contact.email",
  value: "alice@example.com",
  spans: [{ start: 0, end: 5 }],
};

const GOLDEN_ZIP_MATCH: ValueMatchEvent = {
  type: "match",
  path: "/data/bundle.zip",
  archive_path: ["nested/events.csv"],
  table: null,
  kind: "value",
  row: 1,
  column: "msg",
  value: "alice",
  spans: [{ start: 0, end: 5 }],
};

const GOLDEN_NDJSON_EVENTS = [
  { type: "begin", path: "/data/users.parquet", format: "parquet" },
  GOLDEN_PQ_MATCH,
  GOLDEN_ZIP_MATCH,
  {
    type: "warning",
    path: "/data/locked.duckdb",
    message: "file is locked by another process",
    code: "permission_denied",
  },
  {
    type: "end",
    path: "/data/users.parquet",
    stats: {
      schema_matches: 0,
      value_matches: 1,
      metadata_matches: 0,
      rows_scanned: 100,
      columns_scanned: 5,
    },
  },
  {
    type: "summary",
    files_scanned: 1,
    matches: 2,
    rows_scanned: 100,
    warnings: 1,
    scanned_by_format: { parquet: 1 },
    skipped: {
      opt_in_json: 0,
      compressed_archives: 0,
      compressed_members: 0,
      filtered: 0,
    },
  },
];

test("contracts: golden --type-list --json feeds computeFormatFilters and getFormatCapabilities", () => {
  const filters = computeFormatFilters(GOLDEN_TYPE_LIST, ["json", "hdf5"]);
  assert.deepEqual(filters, {
    includeTypes: [],
    excludeTypes: ["hdf5"],
    noneSelected: false,
  });

  for (const spec of GOLDEN_TYPE_LIST) {
    const caps = getFormatCapabilities(spec.id);
    assert.equal(typeof caps.duckdbQueryable, "boolean");
    assert.ok(caps.label.length > 0);
  }
  assert.equal(getFormatCapabilities("parquet").duckdbQueryable, true);
  assert.equal(getFormatCapabilities("hdf5").duckdbQueryable, false);
});

test("contracts: golden NDJSON matches generate valid SQL and DataTargetV1 viewer routing", () => {
  const pqMatch = GOLDEN_NDJSON_EVENTS[1] as ValueMatchEvent;
  const pqSql = generateMatchSql({
    path: pqMatch.path,
    format: "parquet",
    table: pqMatch.table,
    match: pqMatch,
  });
  assert.ok(pqSql && pqSql.sql.includes("read_parquet"));
  assert.ok(pqSql.sql.includes("file_row_number"));

  const fileSql = generateFileSql({
    path: pqMatch.path,
    format: "parquet",
    table: pqMatch.table,
    matches: [pqMatch],
    truncated: false,
    pattern: "alice",
    useRegex: false,
    matchCase: false,
    mode: "full_filter",
  });
  assert.ok(fileSql && fileSql.sql.includes("alice"));

  const viewers = discoverViewers([
    {
      id: "dripgrep.dripview",
      packageJSON: {
        dataViewerDeepLink: {
          version: 1,
          command: "dripview.openAt",
          formats: ["parquet", "csv"],
          archives: ["zip"],
        },
      },
    },
  ]);
  assert.equal(viewers.length, 1);

  const action = resolveViewer("parquet", viewers, {
    viewer: "auto",
    viewerByFormat: {},
  });
  assert.deepEqual(action, {
    kind: "deepLink",
    command: "dripview.openAt",
    extensionId: "dripgrep.dripview",
  });

  const zipAction = resolveViewer(
    "csv",
    viewers,
    { viewer: "auto", viewerByFormat: {} },
    { archiveType: "zip" }
  );
  assert.equal(zipAction.kind, "deepLink");

  const dataTargetV1 = {
    version: 1,
    kind: pqMatch.kind,
    row: pqMatch.row,
    column: pqMatch.column,
    fieldPath: pqMatch.field_path,
    sql: pqSql.sql,
  };
  assert.equal(dataTargetV1.version, 1);
  assert.equal(dataTargetV1.fieldPath, "contact.email");
});

test("contracts: live sibling dripgrep binary matches expected type-list and NDJSON schemas", (ctx) => {
  const exe = process.platform === "win32" ? "dripgrep.exe" : "dripgrep";
  const candidates = [
    path.resolve(vscodeDir, "..", "dripgrep", "target", "debug", exe),
    path.resolve(vscodeDir, "..", "dripgrep", "target", "release", exe),
  ];
  const binPath = candidates.find((p) => fs.existsSync(p));
  if (!binPath) {
    ctx.skip("sibling dripgrep binary not built");
    return;
  }

  const listRes = spawnSync(binPath, ["--type-list", "--json"], {
    encoding: "utf8",
  });
  assert.equal(listRes.status, 0, listRes.stderr);
  const specs = JSON.parse(listRes.stdout) as Array<{ id: string }>;
  assert.ok(Array.isArray(specs) && specs.length > 0);
  for (const spec of specs) {
    const caps = getFormatCapabilities(spec.id);
    assert.ok(caps.label.length > 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dg-contract-"));
  try {
    const csvPath = path.join(tmpDir, "users.csv");
    fs.writeFileSync(csvPath, "id,name,email\n1,alice,alice@example.com\n");

    const searchRes = spawnSync(
      binPath,
      ["--json", "--stats", "alice", tmpDir],
      { encoding: "utf8" }
    );
    assert.equal(searchRes.status, 0, searchRes.stderr);
    const events = searchRes.stdout
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as SearchEvent);

    const match = events.find(
      (e): e is ValueMatchEvent => e.type === "match" && e.kind === "value"
    );
    assert.ok(match, "expected live value match event");
    assert.equal(match.column, "name");
    assert.equal(match.row, 0);

    const sql = generateMatchSql({
      path: match.path,
      format: "csv",
      table: match.table,
      match,
    });
    assert.ok(sql && sql.sql.includes("read_csv"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
