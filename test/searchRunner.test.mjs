import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vscodeDir = path.resolve(__dirname, "..");
const testdataDir = path.resolve(vscodeDir, "..", "testdata");

const require = createRequire(import.meta.url);
const {
  buildArgs,
  collapseOneLayer,
  computeFormatFilters,
  DEFAULT_FORMAT_SPECS,
  expandOneLayer,
  formatSignalTerminationError,
  formatSpawnError,
  formatUnexpectedExitError,
  getTreeFoldCapabilities,
  querySupportedFormats,
  resolveBinary,
  SearchRunner,
} = require(path.join(vscodeDir, "dist", "core.cjs"));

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

test("resolveBinary discovers sibling dripgrep/target/debug/dripgrep and explicit configured path", async (t) => {
  const res = resolveBinary({
    configuredPath: "",
    extensionPath: vscodeDir,
    pathEnv: "",
  });

  if (!res.resolved) {
    t.skip(`no workspace or bundled dripgrep binary present (searched: ${res.searched.join(", ")})`);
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

test("SearchRunner streams dripgrep --json events and supports cancellation", async (t) => {
  if (!fs.existsSync(testdataDir)) {
    t.skip("external ../testdata directory not present");
    return;
  }
  const { resolved } = resolveBinary({
    configuredPath: "",
    extensionPath: vscodeDir,
    pathEnv: "",
  });
  if (!resolved) {
    t.skip("no dripgrep binary available for live end-to-end test");
    return;
  }

  const runner = new SearchRunner();
  const events = [];

  const done = await new Promise((resolve, reject) => {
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
      [testdataDir],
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

  // Nested Parquet streaming check (nested_structs.rust.parquet -> field_path: "variance")
  const nestedEvents = [];
  const nestedDone = await new Promise((resolve, reject) => {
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
      [path.join(testdataDir, "nested_structs.rust.parquet")],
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

  // Typed --where search (`id:42` in testdata/userdata1.parquet)
  const whereEvents = [];
  const whereDone = await new Promise((resolve, reject) => {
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
      [path.join(testdataDir, "userdata1.parquet")],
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

  // SQLite live end-to-end check (`testdata/chinook/chinook.sqlite`)
  const chinookSqlite = path.join(testdataDir, "chinook", "chinook.sqlite");
  if (fs.existsSync(chinookSqlite)) {
    const sqliteEvents = [];
    const sqliteDone = await new Promise((resolve, reject) => {
      const args = buildArgs(
        {
          searchId: 14,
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
        [chinookSqlite],
        { maxMatchesPerFile: 20, threads: 1 }
      );
      runner.start(resolved.command, args, 14, {
        onEvents: (_id, batch) => sqliteEvents.push(...batch),
        onDone: resolve,
        onError: (_id, msg) => reject(new Error(msg)),
      });
    });
    assert.equal(sqliteDone.exitCode, 0);
    assert.ok(
      sqliteEvents.some((e) => e.type === "begin" && e.format === "sqlite")
    );
    const sqliteMatches = sqliteEvents.filter((e) => e.type === "match");
    assert.ok(
      sqliteMatches.some(
        (m) => m.kind === "value" && m.table === "Customer" && m.row === 35
      )
    );
    assert.ok(
      sqliteMatches.some((m) => m.kind === "value" && m.table === "Invoice")
    );
  }

  // Multi-sheet XLSX and DuckDB live end-to-end checks (`testdata/chinook/`)
  const chinookXlsx = path.join(testdataDir, "chinook", "chinook.xlsx");
  const chinookDuck = path.join(testdataDir, "chinook", "chinook.duckdb");
  for (const [label, filePath, expectedFmt] of [
    ["xlsx", chinookXlsx, "xlsx"],
    ["duckdb", chinookDuck, "duckdb"],
  ]) {
    if (!fs.existsSync(filePath)) continue;
    const evs = [];
    const doneRes = await new Promise((resolve, reject) => {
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
      ms.some((m) => m.kind === "value" && m.table === "Customer" && m.row === 35),
      `${label} Customer row 35`
    );
    assert.ok(
      ms.some((m) => m.kind === "value" && m.table === "Invoice"),
      `${label} Invoice hit`
    );
  }

  // Cancellation test: start a search and cancel immediately
  const cancelResult = await new Promise((resolve, reject) => {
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
      [testdataDir],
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

  // `--all-types` live check against Chinook SQLite numeric column (skipped by default, found with allTypes: true)
  const chinookSqlitePath = path.join(testdataDir, "chinook", "chinook.sqlite");
  if (fs.existsSync(chinookSqlitePath)) {
    const runNum = (allTypes) =>
      new Promise((resolve, reject) => {
        const evs = [];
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
          [chinookSqlitePath],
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
          m.row === 35 &&
          m.column === "CustomerId"
      ),
      "Customer row 35 CustomerId=36 matched under --all-types"
    );
  }
});

test("collapseOneLayer and expandOneLayer step cleanly across File -> Table -> Matches", () => {
  // Mixed multi-table + flat file groups (2 layers)
  const mixed = [
    {
      collapsed: false,
      collapsedTables: new Set(),
      tableNames: ["Customer", "Invoice"],
    },
    {
      collapsed: false,
      collapsedTables: new Set(),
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
    { collapsed: false, collapsedTables: new Set(), tableNames: [] },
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

  const streamedEvents = [];
  const streamDone = await new Promise((resolve, reject) => {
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
  assert.equal(streamedEvents[1].value, "Berlin");

  // 2. Non-zero exit + stderr capture
  const errDone = await new Promise((resolve, reject) => {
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
  const cancelDone = await new Promise((resolve, reject) => {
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

test("SearchRunner formats EACCES from child error event on non-executable file", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("Non-executable mode 0644 EACCES check applies only to non-root POSIX");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-eacces-"));
  const fakeBin = path.join(tmpDir, "dripgrep-noexec");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o644 });
  fs.chmodSync(fakeBin, 0o644);

  const runner = new SearchRunner();
  try {
    const errMessage = await new Promise((resolve, reject) => {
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

test("SearchRunner surfaces onError on SIGKILL termination", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX SIGKILL test does not apply on win32");
    return;
  }

  const runner = new SearchRunner();
  try {
    const errMessage = await new Promise((resolve, reject) => {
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
    const errMessage = await new Promise((resolve, reject) => {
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
