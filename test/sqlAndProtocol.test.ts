import assert from "node:assert/strict";
import { test } from "vitest";
import { getFormatCapabilities } from "../src/capabilities";
import {
  DATA_SEARCH_SOURCE_PROTOCOL_VERSION,
  discoverSearchSources,
} from "../src/dbSourceProtocol";
import { DEFAULT_FORMAT_SPECS } from "../src/shared/formats";
import {
  buildZipfsUri,
  generateFileSql,
  generateMatchSql,
  isRemoteDbFormat,
  isZipfsQueryableArchive,
} from "../src/sqlGenerator";
import {
  DATA_VIEWER_PROTOCOL_VERSION,
  discoverViewers,
  fileResultKey,
  inferArchiveType,
  resolveViewer,
} from "../src/viewerProtocol";

test("getFormatCapabilities separates DuckDB-queryable and search-only formats", () => {
  assert.equal(getFormatCapabilities("parquet").duckdbQueryable, true);
  assert.equal(getFormatCapabilities("duckdb").duckdbQueryable, true);
  assert.equal(getFormatCapabilities("mysql").duckdbQueryable, true);
  assert.equal(getFormatCapabilities("postgres").duckdbQueryable, true);
  assert.equal(isRemoteDbFormat("mysql"), true);
  assert.equal(isRemoteDbFormat("postgres"), true);
  assert.equal(isRemoteDbFormat("sqlite"), false);
  assert.equal(getFormatCapabilities("arrow_ipc").label, "arrow");
  assert.equal(getFormatCapabilities("hdf5").duckdbQueryable, false);
  assert.equal(getFormatCapabilities("hdf5").label, "hdf5");
  assert.equal(getFormatCapabilities("bam").duckdbQueryable, false);
  assert.equal(getFormatCapabilities("custom_bio").duckdbQueryable, false);
});

test("generateMatchSql uses file_row_number + EXCLUDE for Parquet and QUALIFY for other formats", () => {
  const pq = generateMatchSql({
    path: "/tmp/O'Brien/users.parquet",
    format: "parquet",
    match: {
      type: "match",
      path: "/tmp/O'Brien/users.parquet",
      table: null,
      kind: "value",
      row: 42,
      column: 'weird"col',
      value: "alice",
      spans: [{ start: 0, end: 5 }],
    },
  });
  assert.ok(pq);
  assert.equal(pq.approximate, false);
  assert.equal(
    pq.sql,
    `SELECT file_row_number AS _row, "weird""col", * EXCLUDE ("weird""col", file_row_number)\n` +
      `FROM read_parquet('/tmp/O''Brien/users.parquet', file_row_number = true)\n` +
      `WHERE file_row_number = 42;`
  );

  const csv = generateMatchSql({
    path: "/tmp/penguins.csv",
    format: "csv",
    match: {
      type: "match",
      path: "/tmp/penguins.csv",
      table: null,
      kind: "value",
      row: 7,
      column: "species",
      value: "Adelie",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.ok(csv);
  assert.equal(
    csv.sql,
    `SELECT row_number() OVER () - 1 AS _row, "species", * EXCLUDE ("species")\n` +
      `FROM read_csv_auto('/tmp/penguins.csv')\n` +
      `QUALIFY _row = 7;`
  );

  const csvGz = generateMatchSql({
    path: "/tmp/penguins.csv.gz",
    format: "csv",
    match: {
      type: "match",
      path: "/tmp/penguins.csv.gz",
      table: null,
      kind: "value",
      row: 1,
      column: "species",
      value: "Gentoo",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.ok(csvGz);
  assert.equal(
    csvGz.sql,
    `SELECT row_number() OVER () - 1 AS _row, "species", * EXCLUDE ("species")\n` +
      `FROM read_csv_auto('/tmp/penguins.csv.gz')\n` +
      `QUALIFY _row = 1;`
  );

  const tsvGz = generateMatchSql({
    path: "/tmp/events.tsv.gz",
    format: "tsv",
    match: {
      type: "match",
      path: "/tmp/events.tsv.gz",
      table: null,
      kind: "value",
      row: 0,
      column: "status",
      value: "ok",
      spans: [{ start: 0, end: 2 }],
    },
  });
  assert.ok(tsvGz);
  assert.equal(
    tsvGz.sql,
    `SELECT row_number() OVER () - 1 AS _row, "status", * EXCLUDE ("status")\n` +
      `FROM read_csv_auto('/tmp/events.tsv.gz', delim = '\\t')\n` +
      `QUALIFY _row = 0;`
  );

  const jsonlGz = generateMatchSql({
    path: "/tmp/records.jsonl.gz",
    format: "jsonl",
    match: {
      type: "match",
      path: "/tmp/records.jsonl.gz",
      table: null,
      kind: "value",
      row: 3,
      column: "city",
      value: "Berlin",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.ok(jsonlGz);
  assert.equal(
    jsonlGz.sql,
    `SELECT row_number() OVER () - 1 AS _row, "city", * EXCLUDE ("city")\n` +
      `FROM read_json_auto('/tmp/records.jsonl.gz')\n` +
      `QUALIFY _row = 3;`
  );

  const schemaMatch = generateMatchSql({
    path: "/tmp/sample.duckdb",
    format: "duckdb",
    table: "users",
    match: {
      type: "match",
      path: "/tmp/sample.duckdb",
      table: "users",
      kind: "schema",
      column: "email",
      data_type: "VARCHAR",
      spans: [{ start: 0, end: 5 }],
    },
  });
  assert.ok(schemaMatch);
  assert.match(schemaMatch.sql, /^-- Database: \/tmp\/sample\.duckdb\nSELECT "email", \* EXCLUDE \("email"\)\nFROM "users"\nLIMIT 100;$/);

  const sqliteMatch = generateMatchSql({
    path: "/tmp/chinook.sqlite",
    format: "sqlite",
    table: "Customer",
    match: {
      type: "match",
      path: "/tmp/chinook.sqlite",
      table: "Customer",
      kind: "value",
      row: 35,
      column: "Email",
      value: "hannah.schneider@yahoo.de",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.ok(sqliteMatch);
  assert.match(
    sqliteMatch.sql,
    /^-- SQLite database: \/tmp\/chinook\.sqlite \(ATTACH '\/tmp\/chinook\.sqlite' AS db \(TYPE sqlite, READ_ONLY\); USE db;\)\nSELECT row_number\(\) OVER \(\) - 1 AS _row, "Email", \* EXCLUDE \("Email"\)\nFROM "Customer"\nQUALIFY _row = 35;$/
  );

  const xlsxMatch = generateMatchSql({
    path: "/tmp/chinook.xlsx",
    format: "xlsx",
    table: "Customer",
    match: {
      type: "match",
      path: "/tmp/chinook.xlsx",
      table: "Customer",
      kind: "value",
      row: 35,
      column: "City",
      value: "Berlin",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.ok(xlsxMatch);
  assert.equal(
    xlsxMatch.sql,
    `SELECT row_number() OVER () - 1 AS _row, "City", * EXCLUDE ("City")\n` +
      `FROM read_xlsx('/tmp/chinook.xlsx', sheet = 'Customer', empty_as_varchar = true)\n` +
      `QUALIFY _row = 35;`
  );

  const meta = generateMatchSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    match: {
      type: "match",
      path: "/tmp/users.parquet",
      table: null,
      kind: "metadata",
      key: "author",
      value: "alice",
      spans: [{ start: 0, end: 5 }],
    },
  });
  assert.equal(meta, null);

  const hdf5Sql = generateMatchSql({
    path: "/tmp/pbmc.h5ad",
    format: "hdf5",
    match: {
      type: "match",
      path: "/tmp/pbmc.h5ad",
      table: "obs",
      kind: "value",
      row: 1,
      column: "cell_type",
      value: "T-cell",
      spans: [{ start: 0, end: 6 }],
    },
  });
  assert.equal(hdf5Sql, null);
});

test("generateFileSql handles exact row IDs, truncation notes, and RE2 regex caveat", () => {
  const matches = [
    {
      type: "match" as const,
      path: "/tmp/users.parquet",
      table: null,
      kind: "value" as const,
      row: 41,
      column: "notes",
      value: "Contact via email",
      spans: [{ start: 12, end: 17 }],
    },
    {
      type: "match" as const,
      path: "/tmp/users.parquet",
      table: null,
      kind: "value" as const,
      row: 2,
      column: "email",
      value: "bob@berlin.de",
      spans: [{ start: 4, end: 10 }],
    },
    {
      type: "match" as const,
      path: "/tmp/users.parquet",
      table: null,
      kind: "value" as const,
      row: 41,
      column: "email",
      value: "email@berlin.de",
      spans: [{ start: 0, end: 5 }],
    },
  ];

  const exact = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches,
    truncated: true,
    pattern: "email|berlin",
    useRegex: true,
    matchCase: false,
    mode: "exact",
  });
  assert.ok(exact);
  assert.equal(exact.approximate, false);
  assert.equal(exact.truncated, true);
  assert.ok(exact.warning?.includes("first 2 matched rows"));
  assert.ok(exact.sql.startsWith("-- Note: capped at first 2 matched rows"));
  assert.ok(
    exact.sql.includes(
      'SELECT file_row_number AS _row, "notes", "email", * EXCLUDE ("notes", "email", file_row_number)'
    )
  );
  assert.ok(exact.sql.includes("WHERE file_row_number IN (2, 41);"));

  const regexFull = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches,
    truncated: true,
    pattern: "\\w+@berlin\\.de",
    useRegex: true,
    matchCase: false,
    mode: "full_filter",
  });
  assert.ok(regexFull);
  assert.equal(regexFull.approximate, true);
  assert.ok(regexFull.warning?.includes("RE2"));
  assert.ok(regexFull.sql.includes("Approximate full-file filter"));
  assert.ok(
    regexFull.sql.includes("regexp_matches(CAST(\"notes\" AS VARCHAR), '\\w+@berlin\\.de', 'i')")
  );

  const literalFull = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches,
    truncated: true,
    pattern: "berlin",
    useRegex: false,
    matchCase: true,
    mode: "full_filter",
  });
  assert.ok(literalFull);
  assert.equal(literalFull.approximate, false);
  assert.ok(literalFull.sql.includes("contains(CAST(\"email\" AS VARCHAR), 'berlin')"));

  const whereFull = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches: [
      {
        type: "match",
        path: "/tmp/users.parquet",
        table: null,
        kind: "value",
        row: 0,
        column: "user_id",
        value: "1000",
        spans: [{ start: 0, end: 4 }],
      },
    ],
    truncated: true,
    mode: "full_filter",
    searchMode: "where",
    pattern: "",
    whereValue: "1000",
    useRegex: false,
    matchCase: true,
  });
  assert.ok(whereFull);
  assert.equal(whereFull.approximate, false);
  assert.ok(whereFull.sql.includes("CAST(\"user_id\" AS VARCHAR) = '1000'"));

  const whereGlob = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches: [
      {
        type: "match",
        path: "/tmp/users.parquet",
        table: null,
        kind: "value",
        row: 0,
        column: "user_id",
        value: "usr_1000",
        spans: [{ start: 0, end: 8 }],
      },
    ],
    truncated: true,
    mode: "full_filter",
    searchMode: "where",
    pattern: "",
    whereValue: "usr_1*",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(whereGlob);
  assert.equal(whereGlob.approximate, false);
  assert.ok(
    whereGlob.sql.includes("CAST(\"user_id\" AS VARCHAR) ILIKE 'usr\\_1%' ESCAPE '\\'")
  );
});

test("discoverViewers and resolveViewer implement dataViewerDeepLink v1 priority and overrides", () => {
  const viewers = discoverViewers([
    {
      id: "acme.parquet-viewer",
      packageJSON: {
        dataViewerDeepLink: {
          version: DATA_VIEWER_PROTOCOL_VERSION,
          command: "acme.openParquet",
          formats: ["parquet"],
        },
      },
    },
    {
      id: "dripgrep.dripview",
      packageJSON: {
        dataViewerDeepLink: {
          version: 1,
          command: "dripview.openAt",
          formats: ["duckdb", "parquet", "csv"],
        },
      },
    },
    {
      id: "ignored.v2",
      packageJSON: {
        dataViewerDeepLink: {
          version: 2,
          command: "future.open",
          formats: ["*"],
        },
      },
    },
  ]);

  assert.equal(viewers.length, 2);

  // Auto prefers dripgrep.dripview when multiple compatible viewers exist
  assert.deepEqual(
    resolveViewer("parquet", viewers, { viewer: "auto", viewerByFormat: {} }),
    { kind: "deepLink", command: "dripview.openAt", extensionId: "dripgrep.dripview" }
  );

  // Per-format override selects another compatible extension
  assert.deepEqual(
    resolveViewer("parquet", viewers, {
      viewer: "auto",
      viewerByFormat: { parquet: "acme.parquet-viewer" },
    }),
    { kind: "deepLink", command: "acme.openParquet", extensionId: "acme.parquet-viewer" }
  );

  // Explicit command: and viewType: overrides
  assert.deepEqual(
    resolveViewer("hdf5", viewers, {
      viewer: "auto",
      viewerByFormat: { hdf5: "viewType:h5web.viewer" },
    }),
    { kind: "openWith", viewType: "h5web.viewer" }
  );
  assert.deepEqual(
    resolveViewer("bam", viewers, {
      viewer: "command:igv.openFile",
      viewerByFormat: {},
    }),
    { kind: "deepLink", command: "igv.openFile" }
  );

  // Unsupported format falls back cleanly
  assert.deepEqual(
    resolveViewer("hdf5", viewers, { viewer: "auto", viewerByFormat: {} }),
    { kind: "fallback" }
  );
});

test("inferArchiveType and archive-aware resolveViewer filter viewers by archive capability", () => {
  assert.equal(inferArchiveType("/data/backups/q4.zip"), "zip");
  assert.equal(inferArchiveType("/data/run.MZPEAK"), "mzpeak");
  assert.equal(inferArchiveType("/data/dump.tar"), "tar");
  assert.equal(inferArchiveType("/data/dump.tar.gz"), "tar.gz");
  assert.equal(inferArchiveType("/data/dump.tgz"), "tar.gz");
  assert.equal(inferArchiveType("/data/dump.tar.zst"), "tar.zst");
  assert.equal(inferArchiveType("/data/dump.tzst"), "tar.zst");
  assert.equal(inferArchiveType("/data/users.parquet"), undefined);
  assert.equal(inferArchiveType("/data/events.csv.gz"), undefined);

  const viewers = discoverViewers([
    {
      id: "acme.parquet-only",
      packageJSON: {
        dataViewerDeepLink: {
          version: DATA_VIEWER_PROTOCOL_VERSION,
          command: "acme.openParquet",
          formats: ["parquet"],
        },
      },
    },
    {
      id: "other.archive-viewer",
      packageJSON: {
        dataViewerDeepLink: {
          version: 1,
          command: "other.openArchive",
          formats: ["parquet", "csv"],
          archives: ["zip", "tar"],
        },
      },
    },
    {
      id: "dripgrep.dripview",
      packageJSON: {
        dataViewerDeepLink: {
          version: 1,
          command: "dripview.openAt",
          formats: ["parquet", "sqlite"],
          archives: ["zip", "tar", "tar.gz", "mzpeak"],
        },
      },
    },
  ]);

  assert.equal(viewers.length, 3);
  assert.equal(viewers[0].archives, undefined);
  assert.deepEqual(viewers[1].archives, ["zip", "tar"]);
  assert.deepEqual(viewers[2].archives, ["zip", "tar", "tar.gz", "mzpeak"]);

  // Auto with archiveType skips non-archive viewers and prefers dripgrep.dripview when compatible
  assert.deepEqual(
    resolveViewer(
      "parquet",
      viewers,
      { viewer: "auto", viewerByFormat: {} },
      { archiveType: "zip" }
    ),
    {
      kind: "deepLink",
      command: "dripview.openAt",
      extensionId: "dripgrep.dripview",
    }
  );

  // Archive format supported only by other.archive-viewer selects it instead of parquet-only
  assert.deepEqual(
    resolveViewer(
      "csv",
      viewers,
      { viewer: "auto", viewerByFormat: {} },
      { archiveType: "zip" }
    ),
    {
      kind: "deepLink",
      command: "other.openArchive",
      extensionId: "other.archive-viewer",
    }
  );

  // Unsupported archiveType falls back cleanly even if format is supported
  assert.deepEqual(
    resolveViewer(
      "parquet",
      viewers,
      { viewer: "auto", viewerByFormat: {} },
      { archiveType: "tar.zst" }
    ),
    { kind: "fallback" }
  );
});

test("discoverSearchSources discovers dataSearchSource v1 providers and generates MySQL WHERE SQL", () => {
  const sources = discoverSearchSources([
    {
      id: "dripgrep.dripdb",
      packageJSON: {
        dataSearchSource: {
          version: DATA_SEARCH_SOURCE_PROTOCOL_VERSION,
          label: "Databases (MySQL)",
          addCommand: "dripgrepDb.addConnection",
          manageCommand: "dripgrepDb.manageConnections",
        },
      },
    },
    {
      id: "ignored.v2",
      packageJSON: {
        dataSearchSource: {
          version: 2,
          label: "Future",
        },
      },
    },
  ]);

  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0], {
    extensionId: "dripgrep.dripdb",
    label: "Databases (MySQL)",
    addCommand: "dripgrepDb.addConnection",
    manageCommand: "dripgrepDb.manageConnections",
  });

  const mysqlMatchSql = generateMatchSql({
    path: "dripdb://mysql/chinook-1",
    format: "mysql",
    table: "Customer",
    match: {
      type: "match",
      path: "dripdb://mysql/chinook-1",
      table: "Customer",
      kind: "value",
      row: 0,
      column: "CustomerId",
      value: "36",
      spans: [{ start: 0, end: 2 }],
    },
  });
  assert.ok(mysqlMatchSql);
  assert.equal(
    mysqlMatchSql.sql,
    `-- MySQL connection: dripdb://mysql/chinook-1\n` +
      `SELECT "CustomerId", * EXCLUDE ("CustomerId")\n` +
      `FROM "Customer"\n` +
      `WHERE "CustomerId" = 36\n` +
      `LIMIT 200;`
  );

  const mysqlFileSql = generateFileSql({
    path: "dripdb://mysql/chinook-1",
    format: "mysql",
    table: "Customer",
    matches: [
      {
        type: "match",
        path: "dripdb://mysql/chinook-1",
        table: "Customer",
        kind: "value",
        row: 0,
        column: "Country",
        value: "Germany",
        spans: [{ start: 0, end: 7 }],
      },
    ],
    truncated: false,
    mode: "full_filter",
    searchMode: "where",
    pattern: "",
    whereValue: "Ger*",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(mysqlFileSql);
  assert.match(mysqlFileSql.sql, /WHERE CAST\("Country" AS VARCHAR\) ILIKE 'Ger%' ESCAPE '\\'/);

  const pgMatchSql = generateMatchSql({
    path: "dripdb://postgres/pg-1",
    format: "postgres",
    table: "analytics.events",
    match: {
      type: "match",
      path: "dripdb://postgres/pg-1",
      table: "analytics.events",
      kind: "value",
      row: 0,
      column: "CustomerId",
      value: "36",
      spans: [{ start: 0, end: 2 }],
    },
  });
  assert.ok(pgMatchSql);
  assert.equal(
    pgMatchSql.sql,
    `-- Postgres connection: dripdb://postgres/pg-1\n` +
      `SELECT "CustomerId", * EXCLUDE ("CustomerId")\n` +
      `FROM "analytics"."events"\n` +
      `WHERE "CustomerId" = 36\n` +
      `LIMIT 200;`
  );
});

test("generateFileSql emits plain SELECT * for empty-pattern schema browse and pins matched columns otherwise", () => {
  const schemaMatches = [
    {
      type: "match" as const,
      path: "dripdb://mysql/chinook-1",
      table: "Employee",
      kind: "schema" as const,
      column: "EmployeeId",
      data_type: "INT",
      spans: [],
    },
    {
      type: "match" as const,
      path: "dripdb://mysql/chinook-1",
      table: "Employee",
      kind: "schema" as const,
      column: "FirstName",
      data_type: "VARCHAR",
      spans: [],
    },
    {
      type: "match" as const,
      path: "dripdb://mysql/chinook-1",
      table: "Employee",
      kind: "schema" as const,
      column: "LastName",
      data_type: "VARCHAR",
      spans: [],
    },
  ];

  const browseSql = generateFileSql({
    path: "dripdb://mysql/chinook-1",
    format: "mysql",
    table: "Employee",
    matches: schemaMatches,
    truncated: false,
    pattern: "",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(browseSql);
  assert.equal(
    browseSql.sql,
    `-- MySQL connection: dripdb://mysql/chinook-1\n` +
      `SELECT *\n` +
      `FROM "Employee"\n` +
      `LIMIT 100;`
  );

  const filteredSchemaSql = generateFileSql({
    path: "dripdb://mysql/chinook-1",
    format: "mysql",
    table: "Employee",
    matches: schemaMatches.slice(1),
    truncated: false,
    pattern: "Name",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(filteredSchemaSql);
  assert.equal(
    filteredSchemaSql.sql,
    `-- MySQL connection: dripdb://mysql/chinook-1\n` +
      `SELECT "FirstName", "LastName", * EXCLUDE ("FirstName", "LastName")\n` +
      `FROM "Employee"\n` +
      `LIMIT 100;`
  );
});

test("fileResultKey separates multi-member archive hits and fallback specs include .zst", () => {
  assert.equal(fileResultKey("/tmp/users.parquet"), "/tmp/users.parquet");
  assert.equal(
    fileResultKey("/tmp/bundle.zip", ["a/one.csv"]),
    "/tmp/bundle.zip!/a/one.csv"
  );
  assert.notEqual(
    fileResultKey("/tmp/bundle.zip", ["a/one.csv"]),
    fileResultKey("/tmp/bundle.zip", ["b/two.csv"])
  );

  const byId = Object.fromEntries(
    DEFAULT_FORMAT_SPECS.map((s) => [s.id, s.extensions])
  );
  assert.ok(byId.csv.includes(".csv.zst"));
  assert.ok(byId.tsv.includes(".tsv.zst"));
  assert.ok(byId.jsonl.includes(".jsonl.zst"));
  assert.ok(byId.jsonl.includes(".ndjson.zst"));
  assert.ok(byId.json.includes(".json.zst"));
});

test("generateMatchSql and generateFileSql handle table/sheet schema matches cleanly", () => {
  const tableMatch = {
    type: "match" as const,
    path: "/tmp/book.xlsx",
    table: "Orders",
    kind: "table" as const,
    object_type: "sheet",
    spans: [{ start: 0, end: 6 }],
  };
  const single = generateMatchSql({
    path: "/tmp/book.xlsx",
    format: "xlsx",
    table: "Orders",
    match: tableMatch,
  });
  assert.ok(single);
  assert.match(single.sql, /SELECT \*\nFROM read_xlsx\('\/tmp\/book\.xlsx', sheet = 'Orders'/);
  assert.match(single.sql, /LIMIT 100;/);

  const fileSql = generateFileSql({
    path: "/tmp/book.xlsx",
    format: "xlsx",
    table: "Orders",
    matches: [tableMatch],
    truncated: false,
    pattern: "Orders",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(fileSql);
  assert.match(fileSql.sql, /SELECT \*\nFROM read_xlsx\('\/tmp\/book\.xlsx', sheet = 'Orders'/);
});

test("inferArchiveType, isZipfsQueryableArchive, and buildZipfsUri handle .tacozip and zip:// URIs", () => {
  assert.equal(inferArchiveType("/data/sentinel.tacozip"), "tacozip");
  assert.equal(inferArchiveType("/data/run.mzpeak"), "mzpeak");
  assert.equal(inferArchiveType("/data/bundle.zip"), "zip");
  assert.equal(inferArchiveType("/data/bundle.tar"), "tar");
  assert.equal(inferArchiveType("/data/bundle.tar.gz"), "tar.gz");
  assert.equal(
    isZipfsQueryableArchive("/data/bundle.zip", "parquet", ["a/data.parquet"]),
    true
  );
  assert.equal(
    isZipfsQueryableArchive("/data/run.mzpeak", "csv", ["meta.csv"]),
    true
  );
  assert.equal(
    isZipfsQueryableArchive("/data/eo.tacozip", "json", ["COLLECTION.json"]),
    true
  );
  assert.equal(
    isZipfsQueryableArchive("/data/bundle.zip", "xlsx", ["sheet.xlsx"]),
    false
  );
  assert.equal(
    isZipfsQueryableArchive("/data/bundle.tar", "parquet", ["data.parquet"]),
    false
  );
  assert.equal(
    isZipfsQueryableArchive("/data/bundle.tar.gz", "csv", ["data.csv"]),
    false
  );
  assert.equal(
    isZipfsQueryableArchive("/data/bundle.zip", "parquet", [
      "inner.zip",
      "data.parquet",
    ]),
    false
  );

  assert.equal(
    buildZipfsUri("/tmp/run.tacozip", "/METADATA/samples.parquet"),
    "zip:///tmp/run.tacozip!/METADATA/samples.parquet"
  );
  assert.equal(
    buildZipfsUri("C:\\runs\\eo.tacozip", "\\METADATA\\samples.parquet"),
    "zip://C:/runs/eo.tacozip!/METADATA/samples.parquet"
  );
});

test("generateFileSql propagates matchWholeWord and excludes schema-only columns from WHERE", () => {
  const mixedMatches = [
    {
      type: "match" as const,
      path: "/tmp/users.parquet",
      table: null,
      kind: "value" as const,
      row: 0,
      column: "note",
      value: "user id hit",
      spans: [{ start: 5, end: 7 }],
    },
    {
      type: "match" as const,
      path: "/tmp/users.parquet",
      table: null,
      kind: "schema" as const,
      column: "user_id",
      data_type: "Int64",
      spans: [{ start: 5, end: 7 }],
    },
  ];

  // 1. Literal matchWholeWord uses RE2 \b(?:...)\b and marks approximate: true
  const wholeWord = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches: mixedMatches,
    truncated: false,
    pattern: "id",
    useRegex: false,
    matchCase: false,
    matchWholeWord: true,
    mode: "full_filter",
  });
  assert.ok(wholeWord);
  assert.equal(wholeWord.approximate, true);
  assert.match(wholeWord.sql, /SELECT "note", "user_id", \*/);
  assert.match(wholeWord.sql, /WHERE regexp_matches\(CAST\("note" AS VARCHAR\), '\\b\(\?:id\)\\b', 'i'\);/);
  assert.doesNotMatch(wholeWord.sql, /WHERE.*user_id/);

  // 2. Full-file WHERE mode pins schema-only column but filters only value-matched column
  const whereSql = generateFileSql({
    path: "/tmp/users.parquet",
    format: "parquet",
    matches: mixedMatches,
    truncated: false,
    pattern: "",
    useRegex: false,
    matchCase: true,
    mode: "full_filter",
    searchMode: "where",
    whereValue: "user id hit",
  });
  assert.ok(whereSql);
  assert.match(whereSql.sql, /SELECT "note", "user_id", \*/);
  assert.match(whereSql.sql, /WHERE CAST\("note" AS VARCHAR\) = 'user id hit';/);
  assert.doesNotMatch(whereSql.sql, /WHERE.*user_id/);
});

test("generateMatchSql and generateFileSql emit runnable zip:// SQL for zipfs archives", () => {
  const pqMatch = {
    type: "match" as const,
    path: "/data/eo.tacozip",
    archive_path: ["METADATA/samples.parquet"],
    table: null,
    kind: "value" as const,
    row: 5,
    column: "city",
    value: "Berlin",
    spans: [{ start: 0, end: 6 }],
  };

  const singlePq = generateMatchSql({
    path: "/data/eo.tacozip",
    archivePath: ["METADATA/samples.parquet"],
    format: "parquet",
    match: pqMatch,
  });
  assert.ok(singlePq);
  assert.match(
    singlePq.sql,
    /^-- Archive member: \/data\/eo\.tacozip!\/METADATA\/samples\.parquet\n-- Requires DuckDB zipfs: INSTALL zipfs FROM community; LOAD zipfs; SET zipfs_split = '!\/';\n/
  );
  assert.match(
    singlePq.sql,
    /FROM read_parquet\('zip:\/\/\/data\/eo\.tacozip!\/METADATA\/samples\.parquet', file_row_number = true\)\nWHERE file_row_number = 5;/
  );

  const exactFilePq = generateFileSql({
    path: "/data/eo.tacozip",
    archivePath: ["METADATA/samples.parquet"],
    format: "parquet",
    matches: [pqMatch],
    truncated: false,
    pattern: "Berlin",
    useRegex: false,
    matchCase: false,
    mode: "exact",
  });
  assert.ok(exactFilePq);
  assert.match(
    exactFilePq.sql,
    /WHERE file_row_number IN \(5\);/
  );

  const fullFileCsv = generateFileSql({
    path: "/data/bundle.zip",
    archivePath: ["nested/users.csv"],
    format: "csv",
    matches: [
      {
        type: "match",
        path: "/data/bundle.zip",
        archive_path: ["nested/users.csv"],
        table: null,
        kind: "value",
        row: 1,
        column: "email",
        value: "alice@example.org",
        spans: [{ start: 0, end: 5 }],
      },
    ],
    truncated: false,
    pattern: "alice",
    useRegex: false,
    matchCase: false,
    mode: "full_filter",
  });
  assert.ok(fullFileCsv);
  assert.match(
    fullFileCsv.sql,
    /FROM read_csv_auto\('zip:\/\/\/data\/bundle\.zip!\/nested\/users\.csv'\)\nWHERE contains\(lower\(CAST\("email" AS VARCHAR\)\), lower\('alice'\)\);/
  );

  assert.equal(
    generateFileSql({
      path: "/data/bundle.tar",
      archivePath: ["users.csv"],
      format: "csv",
      matches: [pqMatch],
      truncated: false,
      pattern: "Berlin",
      useRegex: false,
      matchCase: false,
    }),
    null
  );
});

test("Track A regressions: DuckDB multi-schema SQL, remote DB SQL quoting/truncation, and archive type inference", () => {
  // 1. DuckDB non-main schema qualification
  const duckRes = generateFileSql({
    path: "/data/warehouse.duckdb",
    format: "duckdb",
    table: "analytics.orders",
    matches: [
      {
        type: "match",
        path: "/data/warehouse.duckdb",
        table: "analytics.orders",
        kind: "schema",
        column: "order_id",
        data_type: "BIGINT",
        spans: [],
      },
    ],
    truncated: false,
    pattern: "order",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(duckRes);
  assert.match(duckRes.sql, /FROM "analytics"\."orders"/);

  // 2. Remote DB literal '*'/'?' and leading-zero strings remain exact quoted literals
  const matchStar = generateMatchSql({
    path: "dripdb://pg/1",
    format: "postgres",
    table: "public.notes",
    match: {
      type: "match",
      path: "dripdb://pg/1",
      table: "public.notes",
      kind: "value",
      row: 0,
      column: "body",
      value: "What?",
      spans: [],
    },
  });
  assert.ok(matchStar);
  assert.match(matchStar.sql, /WHERE "body" = 'What\?'/);

  const matchLeadingZero = generateMatchSql({
    path: "dripdb://mysql/1",
    format: "mysql",
    table: "orders",
    match: {
      type: "match",
      path: "dripdb://mysql/1",
      table: "orders",
      kind: "value",
      row: 0,
      column: "zip",
      value: "00123",
      spans: [],
    },
  });
  assert.ok(matchLeadingZero);
  assert.match(matchLeadingZero.sql, /WHERE "zip" = '00123'/);

  // 3. Remote DB IN (...) quotes uniformly when mixed and flags truncation > 50 distinct values
  const mixedFile = generateFileSql({
    path: "dripdb://pg/1",
    format: "postgres",
    table: "items",
    matches: [
      { type: "match", path: "dripdb://pg/1", table: "items", kind: "value", row: 0, column: "code", value: "42", spans: [] },
      { type: "match", path: "dripdb://pg/1", table: "items", kind: "value", row: 1, column: "code", value: "alice", spans: [] },
    ],
    truncated: false,
    pattern: "a",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(mixedFile);
  assert.match(mixedFile.sql, /WHERE "code" IN \('42', 'alice'\)/);
  assert.equal(mixedFile.truncated, false);

  const manyMatches = Array.from({ length: 55 }, (_, i) => ({
    type: "match" as const,
    path: "dripdb://pg/1",
    table: "items",
    kind: "value" as const,
    row: i,
    column: "id",
    value: String(i + 1),
    spans: [],
  }));
  const cappedFile = generateFileSql({
    path: "dripdb://pg/1",
    format: "postgres",
    table: "items",
    matches: manyMatches,
    truncated: false,
    pattern: "1",
    useRegex: false,
    matchCase: false,
  });
  assert.ok(cappedFile);
  assert.equal(cappedFile.truncated, true);
  assert.match(cappedFile.warning ?? "", /50/);
  assert.match(cappedFile.sql, /IN list capped at first 50/);

  // 4. inferArchiveType recognizes .7z, .tar.bz2/.tbz2/.tbz, and .tar.xz/.txz
  assert.equal(inferArchiveType("/tmp/a.7z"), "7z");
  assert.equal(inferArchiveType("/tmp/a.tar.bz2"), "tar.bz2");
  assert.equal(inferArchiveType("/tmp/a.tbz2"), "tar.bz2");
  assert.equal(inferArchiveType("/tmp/a.tbz"), "tar.bz2");
  assert.equal(inferArchiveType("/tmp/a.tar.xz"), "tar.xz");
  assert.equal(inferArchiveType("/tmp/a.txz"), "tar.xz");
});
