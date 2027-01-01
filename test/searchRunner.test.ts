import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { test } from "vitest";
import { resolveBinary } from "../src/binaryResolver";
import {
  buildArgs,
  formatSignalTerminationError,
  formatSpawnError,
  formatUnexpectedExitError,
  querySupportedFormats,
  SearchRunner,
  type SearchDoneEvent,
} from "../src/searchRunner";
import { computeFormatFilters, DEFAULT_FORMAT_SPECS } from "../src/shared/formats";
import {
  collapseOneLayer,
  expandOneLayer,
  getTreeFoldCapabilities,
} from "../src/shared/treeFold";
import type { SearchEvent } from "../src/shared/types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeStoredZip(outPath: string, files: Array<[string, string | Buffer]>): void {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const sum = crc32(dataBuf);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, dataBuf);
    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  fs.writeFileSync(outPath, Buffer.concat([...localParts, centralBuf, eocd]));
}

function createSelfContainedFixtures(dir: string) {
  const csvPath = path.join(dir, "users.csv");
  fs.writeFileSync(
    csvPath,
    "id,first_name,email\n1,Alice,alice@example.com\n42,Frances,frances@example.com\n",
    "utf8"
  );

  const jsonlPath = path.join(dir, "nested.jsonl");
  fs.writeFileSync(
    jsonlPath,
    '{"roll_num":{"variance":1.25,"label":"alpha"}}\n{"roll_num":{"variance":2.5,"label":"beta"}}\n',
    "utf8"
  );

  const sqlitePath = path.join(dir, "mini.sqlite");
  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec(`
      CREATE TABLE Customer (
        CustomerId INTEGER PRIMARY KEY,
        FirstName TEXT NOT NULL,
        Email TEXT NOT NULL
      );
      CREATE TABLE Invoice (
        InvoiceId INTEGER PRIMARY KEY,
        CustomerId INTEGER NOT NULL,
        Total REAL NOT NULL
      );
      INSERT INTO Customer VALUES (1, 'Alice', 'alice@example.com'), (36, 'Hannah', 'hannah@example.com');
      INSERT INTO Invoice VALUES (29, 36, 1.98);
    `);
  } finally {
    db.close();
  }

  const xlsxPath = path.join(dir, "mini.xlsx");
  writeStoredZip(xlsxPath, [
    [
      "[Content_Types].xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ],
    [
      "_rels/.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ],
    [
      "xl/workbook.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Customer" sheetId="1" r:id="rId1"/><sheet name="Invoice" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ],
    [
      "xl/_rels/workbook.xml.rels",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    ],
    [
      "xl/worksheets/sheet1.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>CustomerId</t></is></c><c r="B1" t="inlineStr"><is><t>FirstName</t></is></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2" t="inlineStr"><is><t>Alice</t></is></c></row><row r="3"><c r="A3"><v>36</v></c><c r="B3" t="inlineStr"><is><t>Hannah</t></is></c></row></sheetData></worksheet>',
    ],
    [
      "xl/worksheets/sheet2.xml",
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>InvoiceId</t></is></c><c r="B1" t="inlineStr"><is><t>CustomerId</t></is></c></row><row r="2"><c r="A2"><v>29</v></c><c r="B2"><v>36</v></c></row></sheetData></worksheet>',
    ],
  ]);

  return { csvPath, jsonlPath, sqlitePath, xlsxPath };
}

test("buildArgs constructs expected dripgrep CLI flags and -- separator", () => {
  const args = buildArgs(
    {
      searchId: 1,
      pattern: "-42|Germany",
      matchCase: false,
      useRegex: true,
      scope: "values",
      columns: "first_name, email ",
      folderFilter: "",
      respectGitignore: true,
    },
    ["/tmp/data"],
    { maxMatchesPerFile: 50, threads: 4 }
  );

  assert.deepEqual(args, [
    "--json",
    "-i",
    "--values-only",
    "-c",
    "first_name",
    "-c",
    "email",
    "-m",
    "50",
    "--respect-gitignore",
    "-j",
    "4",
    "--",
    "-42|Germany",
    "/tmp/data",
  ]);
});

test("buildArgs passes -w, -g file globs, and --hidden when enabled", () => {
  const patternArgs = buildArgs(
    {
      searchId: 2,
      pattern: "US",
      matchCase: true,
      matchWholeWord: true,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      fileGlobs: "*.parquet, !*backup* , ",
      respectGitignore: false,
      searchHidden: true,
    },
    ["/tmp/data"]
  );
  assert.deepEqual(patternArgs, [
    "--json",
    "-w",
    "--hidden",
    "-g",
    "*.parquet",
    "-g",
    "!*backup*",
    "--",
    "US",
    "/tmp/data",
  ]);

  const whereArgs = buildArgs(
    {
      searchId: 3,
      mode: "where",
      pattern: "",
      whereColumn: "id",
      whereValue: "42",
      matchCase: true,
      matchWholeWord: true,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
    },
    ["/tmp/data"],
    { searchHidden: true }
  );
  assert.equal(whereArgs.includes("-w"), false);
  assert.equal(whereArgs.includes("--hidden"), true);
});

test("buildArgs respects matchCase, fixed strings, and schema-only scope", () => {
  const args = buildArgs(
    {
      searchId: 2,
      pattern: "a+b",
      matchCase: true,
      useRegex: false,
      scope: "schema",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
    },
    ["/tmp/a", "/tmp/b"],
    { maxMatchesPerFile: 0, threads: 0 }
  );

  assert.deepEqual(args, [
    "--json",
    "-F",
    "--schema-only",
    "--",
    "a+b",
    "/tmp/a",
    "/tmp/b",
  ]);
});

test("buildArgs constructs --where arguments for Col : Value mode", () => {
  const args = buildArgs(
    {
      searchId: 3,
      mode: "where",
      pattern: "",
      whereColumn: " user_id* ",
      whereValue: "1000",
      matchCase: false,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
    },
    ["/tmp/data"],
    { maxMatchesPerFile: 25, threads: 2 }
  );

  assert.deepEqual(args, [
    "--json",
    "-i",
    "--where",
    "user_id*:1000",
    "-m",
    "25",
    "-j",
    "2",
    "--",
    "/tmp/data",
  ]);
});

test("buildArgs passes --no-text and format include/exclude flags", () => {
  const args = buildArgs(
    {
      searchId: 4,
      pattern: "berlin",
      matchCase: true,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
      noText: true,
      excludeTypes: ["csv"],
    },
    ["/tmp/data"]
  );

  assert.deepEqual(args, [
    "--json",
    "--no-text",
    "-T",
    "csv",
    "--",
    "berlin",
    "/tmp/data",
  ]);
});

test("buildArgs passes --metadata-only, --all-types, and request maxMatchesPerFile", () => {
  const args = buildArgs(
    {
      searchId: 5,
      pattern: "^36$",
      matchCase: true,
      useRegex: true,
      scope: "metadata",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
      allTypes: true,
      maxMatchesPerFile: 500,
    },
    ["/tmp/data"],
    { maxMatchesPerFile: 200, allTypes: false }
  );

  assert.deepEqual(args, [
    "--json",
    "--metadata-only",
    "--all-types",
    "-m",
    "500",
    "--",
    "^36$",
    "/tmp/data",
  ]);
});

test("buildArgs passes -z for compressed archives and respects request override", () => {
  const patternArgs = buildArgs(
    {
      searchId: 6,
      pattern: "Queen",
      matchCase: true,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
      searchZip: true,
    },
    ["/tmp/data"]
  );
  assert.deepEqual(patternArgs, [
    "--json",
    "-z",
    "--",
    "Queen",
    "/tmp/data",
  ]);

  const whereFallbackArgs = buildArgs(
    {
      searchId: 7,
      mode: "where",
      pattern: "",
      whereColumn: "ArtistId",
      whereValue: "51",
      matchCase: true,
      useRegex: false,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
    },
    ["/tmp/data"],
    { searchZip: true }
  );
  assert.deepEqual(whereFallbackArgs, [
    "--json",
    "--where",
    "ArtistId:51",
    "-z",
    "--",
    "/tmp/data",
  ]);

  const overriddenArgs = buildArgs(
    {
      searchId: 8,
      pattern: "Queen",
      matchCase: true,
      useRegex: true,
      scope: "all",
      columns: "",
      folderFilter: "",
      respectGitignore: false,
      searchZip: false,
    },
    ["/tmp/data"],
    { searchZip: true }
  );
  assert.deepEqual(overriddenArgs, [
    "--json",
    "--",
    "Queen",
    "/tmp/data",
  ]);
});

test("computeFormatFilters computes -t/-T flags cleanly from defaults and exclusions", () => {
  // Default exclusion ["json"] emits zero -t/-T flags (lets future formats stay enabled)
  assert.deepEqual(computeFormatFilters(DEFAULT_FORMAT_SPECS, ["json"]), {
    includeTypes: [],
    excludeTypes: [],
    noneSelected: false,
  });

  // Checking off csv while keeping json excluded uses -T csv
  assert.deepEqual(computeFormatFilters(DEFAULT_FORMAT_SPECS, ["json", "csv"]), {
    includeTypes: [],
    excludeTypes: ["csv"],
    noneSelected: false,
  });

  // Enabling off-by-default json emits explicit -t include list
  assert.deepEqual(computeFormatFilters(DEFAULT_FORMAT_SPECS, []), {
    includeTypes: [
      "parquet",
      "arrow_ipc",
      "csv",
      "tsv",
      "jsonl",
      "json",
      "sqlite",
      "xlsx",
      "duckdb",
      "hdf5",
    ],
    excludeTypes: [],
    noneSelected: false,
  });

  // Excluding all formats reports noneSelected: true
  assert.deepEqual(
    computeFormatFilters(
      DEFAULT_FORMAT_SPECS,
      DEFAULT_FORMAT_SPECS.map((f) => f.id)
    ),
    { includeTypes: [], excludeTypes: [], noneSelected: true }
  );
});

test("resolveBinary discovers sibling dripgrep/target/debug/dripgrep and explicit configured path", async (ctx) => {
  const res = resolveBinary({
    configuredPath: "",
    extensionPath: vscodeDir,
    pathEnv: "",
  });

  if (!res.resolved) {
    const msg = `no workspace or bundled dripgrep binary present (searched: ${res.searched.join(", ")})`;
    if (process.env.DRIPGREP_REQUIRE_CLI === "1") {
      assert.fail(msg);
    }
    ctx.skip(msg);
    return;
  }
  assert.ok(
    res.resolved.source === "workspace_dev" || res.resolved.source === "bundled"
  );
  assert.ok(fs.existsSync(res.resolved.command));

  const formats = await querySupportedFormats(res.resolved.command);
  assert.ok(formats.some((f) => f.id === "parquet" && f.defaultEnabled));
  assert.ok(formats.some((f) => f.id === "json" && !f.defaultEnabled));

  const explicit = resolveBinary({
    configuredPath: res.resolved.command,
    extensionPath: "/nonexistent",
    pathEnv: "",
  });
  assert.equal(explicit.resolved?.source, "config");
  assert.equal(explicit.resolved?.command, res.resolved.command);
});

test("SearchRunner streams dripgrep --json events and supports cancellation", async (ctx) => {
  const { resolved } = resolveBinary({
    configuredPath: "",
    extensionPath: vscodeDir,
    pathEnv: "",
  });
  if (!resolved) {
    const msg = "no dripgrep binary available for live end-to-end test";
    if (process.env.DRIPGREP_REQUIRE_CLI === "1") {
      assert.fail(msg);
    }
    ctx.skip(msg);
    return;
  }

  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-vscode-fixtures-"));
  const fixtures = createSelfContainedFixtures(fixtureDir);
  const runner = new SearchRunner();
  try {
    const events: SearchEvent[] = [];

    const done = await new Promise<SearchDoneEvent>((resolve, reject) => {
      const args = buildArgs(
        {
          searchId: 10,
          pattern: "Frances|email",
          matchCase: true,
          useRegex: true,
          scope: "all",
          columns: "",
          folderFilter: "",
          respectGitignore: false,
        },
        [fixtureDir],
        { maxMatchesPerFile: 3, threads: 2 }
      );

      runner.start(resolved.command, args, 10, {
        onEvents: (searchId, batch) => {
          assert.equal(searchId, 10);
          events.push(...batch);
        },
        onDone: resolve,
        onError: (_id, msg) => reject(new Error(msg)),
      });
    });

    assert.equal(done.cancelled, false);
    assert.equal(done.exitCode, 0);

    const begins = events.filter((e) => e.type === "begin");
    const matches = events.filter((e) => e.type === "match");
    const ends = events.filter((e) => e.type === "end");

    assert.ok(begins.length >= 4);
    assert.equal(begins.length, ends.length);
    assert.ok(matches.some((m) => m.kind === "schema" && m.column === "email"));
    assert.ok(matches.some((m) => m.kind === "value" && m.value === "Frances"));

    // Nested JSONL streaming check (`nested.jsonl` -> field_path: "variance")
    const nestedEvents: SearchEvent[] = [];
    const nestedDone = await new Promise<SearchDoneEvent>((resolve, reject) => {
      const args = buildArgs(
        {
          searchId: 12,
          pattern: "^variance$",
          matchCase: true,
          useRegex: true,
          scope: "schema",
          columns: "",
          folderFilter: "",
          respectGitignore: false,
        },
        [fixtures.jsonlPath],
        { maxMatchesPerFile: 5, threads: 1 }
      );
      runner.start(resolved.command, args, 12, {
        onEvents: (_id, batch) => nestedEvents.push(...batch),
        onDone: resolve,
        onError: (_id, msg) => reject(new Error(msg)),
      });
    });
    assert.equal(nestedDone.exitCode, 0);
    const nestedMatches = nestedEvents.filter((e) => e.type === "match");
    assert.ok(
      nestedMatches.some(
        (m) => m.kind === "schema" && m.column === "roll_num" && m.field_path === "variance"
      )
    );

    // Typed --where search (`id:42` in generated `users.csv`)
    const whereEvents: SearchEvent[] = [];
    const whereDone = await new Promise<SearchDoneEvent>((resolve, reject) => {
      const args = buildArgs(
        {
          searchId: 13,
          mode: "where",
          pattern: "",
          whereColumn: "id",
          whereValue: "42",
          matchCase: false,
          useRegex: true,
          scope: "all",
          columns: "",
          folderFilter: "",
          respectGitignore: false,
        },
        [fixtures.csvPath],
        { maxMatchesPerFile: 10, threads: 1 }
      );
      runner.start(resolved.command, args, 13, {
        onEvents: (_id, batch) => whereEvents.push(...batch),
        onDone: resolve,
        onError: (_id, msg) => reject(new Error(msg)),
      });
    });
    assert.equal(whereDone.exitCode, 0);
    const whereMatches = whereEvents.filter((e) => e.type === "match");
    assert.ok(
      whereMatches.some(
        (m) => m.kind === "value" && m.column === "id" && m.value === "42"
      )
    );

    // Multi-table SQLite and multi-sheet XLSX live end-to-end checks
    for (const [label, filePath, expectedFmt] of [
      ["sqlite", fixtures.sqlitePath, "sqlite"],
      ["xlsx", fixtures.xlsxPath, "xlsx"],
    ]) {
      const evs: SearchEvent[] = [];
      const doneRes = await new Promise<SearchDoneEvent>((resolve, reject) => {
        const args = buildArgs(
          {
            searchId: 15,
            mode: "where",
            pattern: "",
            whereColumn: "CustomerId",
            whereValue: "36",
            matchCase: false,
            useRegex: true,
            scope: "all",
            columns: "",
            folderFilter: "",
            respectGitignore: false,
          },
          [filePath],
          { maxMatchesPerFile: 20, threads: 1 }
        );
        runner.start(resolved.command, args, 15, {
          onEvents: (_id, batch) => evs.push(...batch),
          onDone: resolve,
          onError: (_id, msg) => reject(new Error(`${label}: ${msg}`)),
        });
      });
      assert.equal(doneRes.exitCode, 0, `${label} should exit 0`);
      assert.ok(
        evs.some((e) => e.type === "begin" && e.format === expectedFmt),
        `${label} format event`
      );
      const ms = evs.filter((e) => e.type === "match");
      assert.ok(
        ms.some((m) => m.kind === "value" && m.table === "Customer" && m.row === 1),
        `${label} Customer row 1`
      );
      assert.ok(
        ms.some((m) => m.kind === "value" && m.table === "Invoice"),
        `${label} Invoice hit`
      );
    }

    // Cancellation test: start a search and cancel immediately
    const cancelResult = await new Promise<SearchDoneEvent>((resolve, reject) => {
      const args = buildArgs(
        {
          searchId: 11,
          pattern: ".*",
          matchCase: true,
          useRegex: true,
          scope: "all",
          columns: "",
          folderFilter: "",
          respectGitignore: false,
        },
        [fixtureDir],
        { maxMatchesPerFile: 200, threads: 1 }
      );

      runner.start(resolved.command, args, 11, {
        onEvents: () => {},
        onDone: resolve,
        onError: (_id, msg) => reject(new Error(msg)),
      });
      runner.cancel();
    });

    assert.equal(cancelResult.cancelled, true);

    // `--all-types` live check against generated SQLite numeric column (skipped by default, found with allTypes: true)
    const runNum = (allTypes: boolean) =>
      new Promise<{ res: SearchDoneEvent; evs: SearchEvent[] }>((resolve, reject) => {
        const evs: SearchEvent[] = [];
        const args = buildArgs(
          {
            searchId: allTypes ? 17 : 16,
            pattern: "^36$",
            matchCase: false,
            useRegex: true,
            scope: "values",
            columns: "CustomerId",
            folderFilter: "",
            respectGitignore: false,
            allTypes,
          },
          [fixtures.sqlitePath],
          { maxMatchesPerFile: 20, threads: 1 }
        );
        runner.start(resolved.command, args, allTypes ? 17 : 16, {
          onEvents: (_id, batch) => evs.push(...batch),
          onDone: (res) => resolve({ res, evs }),
          onError: (_id, msg) => reject(new Error(msg)),
        });
      });

    const defRun = await runNum(false);
    assert.equal(defRun.res.exitCode, 1, "numeric column skipped when allTypes is false");
    const allRun = await runNum(true);
    assert.equal(allRun.res.exitCode, 0, "numeric column matched when allTypes is true");
    assert.ok(
      allRun.evs.some(
        (m) =>
          m.type === "match" &&
          m.kind === "value" &&
          m.table === "Customer" &&
          m.row === 1 &&
          m.column === "CustomerId"
      ),
      "Customer row 1 CustomerId=36 matched under --all-types"
    );
  } finally {
    runner.dispose();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("collapseOneLayer and expandOneLayer step cleanly across File -> Table -> Matches", () => {
  // Mixed multi-table + flat file groups (2 layers)
  const mixed = [
    {
      collapsed: false,
      collapsedTables: new Set<string>(),
      tableNames: ["Customer", "Invoice"],
    },
    {
      collapsed: false,
      collapsedTables: new Set<string>(),
      tableNames: [],
    },
  ];

  assert.deepEqual(getTreeFoldCapabilities(mixed), {
    canCollapse: true,
    canExpand: false,
    nextCollapseTarget: "tables",
    nextExpandTarget: null,
  });

  // Step 1 collapse -> collapses tables first
  assert.equal(collapseOneLayer(mixed), "tables");
  assert.equal(mixed[0].collapsed, false);
  assert.deepEqual([...mixed[0].collapsedTables].sort(), ["Customer", "Invoice"]);
  assert.equal(mixed[1].collapsed, false);
  assert.deepEqual(getTreeFoldCapabilities(mixed), {
    canCollapse: true,
    canExpand: true,
    nextCollapseTarget: "sources",
    nextExpandTarget: "tables",
  });

  // Step 2 collapse -> collapses sources
  assert.equal(collapseOneLayer(mixed), "sources");
  assert.equal(mixed[0].collapsed, true);
  assert.equal(mixed[1].collapsed, true);
  assert.deepEqual(getTreeFoldCapabilities(mixed), {
    canCollapse: false,
    canExpand: true,
    nextCollapseTarget: null,
    nextExpandTarget: "sources",
  });
  assert.equal(collapseOneLayer(mixed), "none");

  // Step 1 expand -> expands sources first (tables stay collapsed for overview)
  assert.equal(expandOneLayer(mixed), "sources");
  assert.equal(mixed[0].collapsed, false);
  assert.equal(mixed[1].collapsed, false);
  assert.deepEqual([...mixed[0].collapsedTables].sort(), ["Customer", "Invoice"]);

  // Step 2 expand -> expands tables
  assert.equal(expandOneLayer(mixed), "tables");
  assert.equal(mixed[0].collapsedTables.size, 0);
  assert.equal(expandOneLayer(mixed), "none");

  // Single-layer flat files only -> 1 collapse step & 1 expand step
  const flatOnly = [
    { collapsed: false, collapsedTables: new Set<string>(), tableNames: [] },
  ];
  assert.equal(getTreeFoldCapabilities(flatOnly).nextCollapseTarget, "sources");
  assert.equal(collapseOneLayer(flatOnly), "sources");
  assert.equal(flatOnly[0].collapsed, true);
  assert.equal(expandOneLayer(flatOnly), "sources");
  assert.equal(flatOnly[0].collapsed, false);
});

test("SearchRunner streams chunked NDJSON, captures stderr errors, and cancels via mock CLI", async () => {
  const runner = new SearchRunner();

  // 1. Chunk-split NDJSON lines + trailing EOF line without newline + non-JSON noise
  const streamScript = [
    'const ev1 = JSON.stringify({ type: "begin", path: "/tmp/a.parquet", format: "parquet" });',
    'const ev2 = JSON.stringify({ type: "match", path: "/tmp/a.parquet", table: null, kind: "value", row: 0, column: "city", value: "Berlin", spans: [{ start: 0, end: 6 }] });',
    'const ev3 = JSON.stringify({ type: "end", path: "/tmp/a.parquet", stats: { schema_matches: 0, value_matches: 1, metadata_matches: 0, rows_scanned: 1, columns_scanned: 1 } });',
    'process.stdout.write(ev1.slice(0, 12));',
    'setTimeout(() => {',
    '  process.stdout.write(ev1.slice(12) + "\\nnot-json-noise\\n" + ev2 + "\\n" + ev3);',
    '}, 15);',
  ].join("\n");

  const streamedEvents: SearchEvent[] = [];
  const streamDone = await new Promise<SearchDoneEvent>((resolve, reject) => {
    runner.start(process.execPath, ["-e", streamScript], 101, {
      onEvents(id, batch) {
        assert.equal(id, 101);
        streamedEvents.push(...batch);
      },
      onDone: resolve,
      onError: (_id, err) => reject(new Error(err)),
    });
  });

  assert.equal(streamDone.cancelled, false);
  assert.equal(streamDone.exitCode, 0);
  assert.deepEqual(
    streamedEvents.map((e) => e.type),
    ["begin", "match", "end"]
  );
  assert.equal(
    streamedEvents[1].type === "match" && streamedEvents[1].kind === "value"
      ? streamedEvents[1].value
      : undefined,
    "Berlin"
  );

  // 2. Non-zero exit + stderr capture
  const errDone = await new Promise<SearchDoneEvent>((resolve, reject) => {
    runner.start(
      process.execPath,
      ["-e", 'process.stderr.write("bad regex\\n"); process.exit(2);'],
      102,
      {
        onEvents() {},
        onDone: resolve,
        onError: (_id, err) => reject(new Error(err)),
      }
    );
  });

  assert.equal(errDone.cancelled, false);
  assert.equal(errDone.exitCode, 2);
  assert.equal(errDone.stderr, "bad regex");

  // 3. Cancellation terminates long-running child promptly
  const cancelDone = await new Promise<SearchDoneEvent>((resolve, reject) => {
    runner.start(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000);"],
      103,
      {
        onEvents() {},
        onDone: resolve,
        onError: (_id, err) => reject(new Error(err)),
      }
    );
    setTimeout(() => runner.cancel(), 30);
  });

  assert.equal(cancelDone.cancelled, true);
  runner.dispose();
});

test("formatSpawnError explains Windows policy/antivirus EPERM and POSIX EACCES", () => {
  const winEperm = Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
  const winMsg = formatSpawnError("C:\\Users\\JF\\.vscode\\dripgrep.exe", winEperm, "win32");
  assert.match(winMsg, /^Failed to spawn C:\\Users\\JF\\\.vscode\\dripgrep\.exe: spawn EPERM\n/);
  assert.match(winMsg, /AppLocker\/WDAC/);
  assert.match(winMsg, /dripgrep\.binaryPath/);
  assert.match(winMsg, /Remote\/WSL/);
  assert.match(winMsg, /Formats ▾/);

  // Message-only fallback without .code
  const winMsgFallback = formatSpawnError("dripgrep.exe", new Error("spawn EPERM"), "win32");
  assert.match(winMsgFallback, /AppLocker\/WDAC/);

  const winEacces = Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
  assert.match(formatSpawnError("dripgrep.exe", winEacces, "win32"), /AppLocker\/WDAC/);

  const linuxEacces = Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
  const linuxMsg = formatSpawnError("/usr/local/bin/dripgrep", linuxEacces, "linux");
  assert.match(linuxMsg, /chmod \+x/);
  assert.match(linuxMsg, /dripgrep\.binaryPath/);
  assert.doesNotMatch(linuxMsg, /AppLocker/);
  assert.doesNotMatch(linuxMsg, /Gatekeeper/);

  const linuxEperm = Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
  assert.match(formatSpawnError("/usr/local/bin/dripgrep", linuxEperm, "linux"), /chmod \+x/);

  const darwinEacces = Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
  const darwinMsg = formatSpawnError("/usr/local/bin/dripgrep", darwinEacces, "darwin");
  assert.match(darwinMsg, /Gatekeeper/);
  assert.match(darwinMsg, /xattr -d com\.apple\.quarantine/);
  assert.match(darwinMsg, /Privacy & Security/);
  assert.match(darwinMsg, /dripgrep\.binaryPath/);
  assert.doesNotMatch(darwinMsg, /AppLocker/);

  const darwinEperm = Object.assign(new Error("spawn EPERM"), { code: "EPERM" });
  assert.match(formatSpawnError("/usr/local/bin/dripgrep", darwinEperm, "darwin"), /Gatekeeper/);

  const enoent = Object.assign(new Error("spawn dripgrep ENOENT"), { code: "ENOENT" });
  assert.equal(
    formatSpawnError("dripgrep", enoent, "win32"),
    "Failed to spawn dripgrep: spawn dripgrep ENOENT"
  );
});

test("SearchRunner formats EACCES from child error event on non-executable file", async (ctx) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    ctx.skip("Non-executable mode 0644 EACCES check applies only to non-root POSIX");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-eacces-"));
  const fakeBin = path.join(tmpDir, "dripgrep-noexec");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o644 });
  fs.chmodSync(fakeBin, 0o644);

  const runner = new SearchRunner();
  try {
    const errMessage = await new Promise<string>((resolve, reject) => {
      runner.start(fakeBin, ["--version"], 201, {
        onEvents() {},
        onDone: (res) =>
          reject(new Error(`Expected spawn error, got onDone(${JSON.stringify(res)})`)),
        onError: (_id, msg) => resolve(msg),
      });
    });

    assert.match(errMessage, /^Failed to spawn /);
    assert.match(errMessage, /EACCES/);
    assert.match(errMessage, /chmod \+x/);
    assert.match(errMessage, /dripgrep\.binaryPath/);
  } finally {
    runner.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("formatSignalTerminationError and formatUnexpectedExitError surface platform hints", () => {
  const darwinSigkill = formatSignalTerminationError("/path/dripgrep", "SIGKILL", "", "darwin");
  assert.match(darwinSigkill, /^\/path\/dripgrep was terminated by signal SIGKILL\.\n/);
  assert.match(darwinSigkill, /Gatekeeper/);
  assert.match(darwinSigkill, /AMFI/);
  assert.match(darwinSigkill, /xattr -d com\.apple\.quarantine/);
  assert.match(darwinSigkill, /Privacy & Security/);

  const linuxSigkill = formatSignalTerminationError("/path/dripgrep", "SIGKILL", "", "linux");
  assert.match(linuxSigkill, /out-of-memory killer|security policy/);
  assert.doesNotMatch(linuxSigkill, /Gatekeeper/);

  const sigsegv = formatSignalTerminationError("/path/dripgrep", "SIGSEGV", "core dumped", "darwin");
  assert.equal(sigsegv, "core dumped\n/path/dripgrep was terminated by signal SIGSEGV.");

  const winNtstatus = formatUnexpectedExitError("dripgrep.exe", 0xc0000005, "", "win32");
  assert.match(winNtstatus, /^dripgrep\.exe exited unexpectedly with code 3221225477\.\n/);
  assert.match(winNtstatus, /Windows antivirus, security policy, or a missing runtime DLL/);

  const winNegNtstatus = formatUnexpectedExitError("dripgrep.exe", -1073741515, "dll err", "win32");
  assert.match(winNegNtstatus, /^dll err\ndripgrep\.exe exited unexpectedly with code -1073741515\.\n/);
  assert.match(winNegNtstatus, /dripgrep\.binaryPath/);

  const genericExit = formatUnexpectedExitError("/path/dripgrep", 126, "", "linux");
  assert.equal(genericExit, "/path/dripgrep exited unexpectedly with code 126.");
});

test("SearchRunner surfaces onError on SIGKILL termination", async (ctx) => {
  if (process.platform === "win32") {
    ctx.skip("POSIX SIGKILL test does not apply on win32");
    return;
  }

  const runner = new SearchRunner();
  try {
    const errMessage = await new Promise<string>((resolve, reject) => {
      runner.start(
        process.execPath,
        ["-e", "process.kill(process.pid, 'SIGKILL');"],
        202,
        {
          onEvents() {},
          onDone: (res) =>
            reject(new Error(`Expected signal error, got onDone(${JSON.stringify(res)})`)),
          onError: (_id, msg) => resolve(msg),
        }
      );
    });

    assert.match(errMessage, /terminated by signal SIGKILL/);
  } finally {
    runner.dispose();
  }
});

test("SearchRunner surfaces onError on unexpected non-zero exit code", async () => {
  const runner = new SearchRunner();
  try {
    const errMessage = await new Promise<string>((resolve, reject) => {
      runner.start(process.execPath, ["-e", "process.exit(126);"], 203, {
        onEvents() {},
        onDone: (res) =>
          reject(new Error(`Expected unexpected exit error, got onDone(${JSON.stringify(res)})`)),
        onError: (_id, msg) => resolve(msg),
      });
    });

    assert.match(errMessage, /exited unexpectedly with code 126/);
  } finally {
    runner.dispose();
  }
});

test("resolveBinary does not fall back when explicit configuredPath is invalid", () => {
  const invalid = "/nonexistent/dripgrep-missing-binary";
  const res = resolveBinary({
    configuredPath: invalid,
    extensionPath: vscodeDir,
    pathEnv: process.env.PATH,
  });
  assert.equal(res.resolved, null);
  assert.equal(res.configuredPathInvalid, invalid);
});

test("SearchRunner isolates stale child on searchId reuse and bounds stderrBuffer", async () => {
  const runner = new SearchRunner();
  try {
    const eventsSeen: SearchEvent[] = [];
    const done2 = await new Promise<Partial<SearchDoneEvent> & { stderr: string; cancelled: boolean }>((resolve) => {
      // Child 1: delayed output reusing searchId = 999
      runner.start(
        process.execPath,
        [
          "-e",
          "setTimeout(() => { console.log(JSON.stringify({ type: 'warning', path: '/stale', message: 'stale' })); }, 80);",
        ],
        999,
        {
          onEvents(_id, evs) {
            eventsSeen.push(...evs);
          },
          onDone() {},
          onError() {},
        }
      );

      // Child 2: immediate output ALSO reusing searchId = 999
      runner.start(
        process.execPath,
        [
          "-e",
          "console.log(JSON.stringify({ type: 'warning', path: '/fresh', message: 'fresh' })); process.stderr.write('x'.repeat(100000), () => process.exit(2));",
        ],
        999,
        {
          onEvents(_id, evs) {
            eventsSeen.push(...evs);
          },
          onDone: (res) => resolve(res),
          onError: (id, msg) => resolve({ searchId: id, stderr: msg, cancelled: false }),
        }
      );
    });

    // Give delayed child 1 time to fire if cancellation didn't isolate it
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(done2.cancelled, false);
    assert.ok(eventsSeen.some((e) => e.path === "/fresh"));
    assert.ok(!eventsSeen.some((e) => e.path === "/stale"), "stale child leaked events on searchId reuse");
    assert.match(done2.stderr, /stderr truncated/);
    assert.ok(done2.stderr.length < 70_000, `stderr should be bounded, got ${done2.stderr.length}`);
  } finally {
    runner.dispose();
  }
});
