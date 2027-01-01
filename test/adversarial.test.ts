import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "vitest";
import { resolveBinary } from "../src/binaryResolver";
import { getFormatCapabilities } from "../src/capabilities";
import { discoverSearchSources } from "../src/dbSourceProtocol";
import { buildMcpServerSpec } from "../src/mcpServerSpec";
import {
  normalizeResourcePath,
  normalizeSearchEventPath,
  resolveSearchRoots,
} from "../src/searchRoots";
import {
  buildArgs,
  formatSignalTerminationError,
  formatSpawnError,
  formatUnexpectedExitError,
  querySupportedFormats,
  SearchRunner,
} from "../src/searchRunner";
import {
  collapseOneLayer,
  expandOneLayer,
  getTreeFoldCapabilities,
} from "../src/shared/treeFold";
import type { SearchEvent, SearchRequest } from "../src/shared/types";
import {
  buildZipfsUri,
  escapeSqlString,
  generateFileSql,
  generateMatchSql,
  isZipfsQueryableArchive,
  quoteIdent,
} from "../src/sqlGenerator";
import {
  discoverViewers,
  fileResultKey,
  inferArchiveType,
  resolveViewer,
} from "../src/viewerProtocol";

function baseRequest(overrides: Partial<SearchRequest> = {}): SearchRequest {
  return {
    searchId: 1,
    pattern: "needle",
    matchCase: true,
    useRegex: false,
    scope: "all",
    columns: "",
    folderFilter: "",
    respectGitignore: false,
    ...overrides,
  };
}

/**
 * Minimal DuckDB SQL tokenizer used to verify that generated SQL contains
 * strictly a single top-level statement and that untrusted strings never break
 * out of single-quoted literals, double-quoted identifiers, or `--` comments.
 */
function countTopLevelSqlStatements(sql: string): {
  statements: number;
  unterminated: boolean;
  topLevelTokens: string[];
} {
  let i = 0;
  let statements = 0;
  let hasTokenInStmt = false;
  const topLevelTokens: string[] = [];

  while (i < sql.length) {
    const ch = sql[i];
    // Whitespace
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    // Single-line comment `-- ...` terminated by \n or \r (PostgreSQL/DuckDB lexer rule)
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") {
        i += 1;
      }
      continue;
    }
    // Block comment `/* ... */`
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "*" && sql[i + 1] === "/") {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { statements, unterminated: true, topLevelTokens };
      }
      continue;
    }
    // Single-quoted string literal ('...' with '' escape)
    if (ch === "'") {
      hasTokenInStmt = true;
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { statements, unterminated: true, topLevelTokens };
      }
      continue;
    }
    // Double-quoted identifier ("..." with "" escape)
    if (ch === '"') {
      hasTokenInStmt = true;
      i += 1;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return { statements, unterminated: true, topLevelTokens };
      }
      continue;
    }
    // Statement separator
    if (ch === ";") {
      if (hasTokenInStmt) {
        statements += 1;
        hasTokenInStmt = false;
      }
      i += 1;
      continue;
    }
    // Bareword / keyword / operator token
    hasTokenInStmt = true;
    const start = i;
    while (
      i < sql.length &&
      !/[\s'"();,]/.test(sql[i]) &&
      !(sql[i] === "-" && sql[i + 1] === "-") &&
      !(sql[i] === "/" && sql[i + 1] === "*")
    ) {
      i += 1;
    }
    if (i === start) {
      i += 1;
    } else {
      topLevelTokens.push(sql.slice(start, i).toUpperCase());
    }
  }
  if (hasTokenInStmt) {
    statements += 1;
  }
  return { statements, unterminated: false, topLevelTokens };
}

// ============================================================================
// 1. SQL & zipfs:// generation (src/sqlGenerator.ts)
// ============================================================================

describe("SQL & zipfs:// generation (src/sqlGenerator.ts)", () => {
  test("escapeSqlString and quoteIdent prevent breakout across quotes, SQL operators, comments, and metacharacters", () => {
    const payloads = [
      `'; DROP TABLE users; --`,
      `"; DROP TABLE users; --`,
      `\\'; DROP TABLE users; --`,
      `/* comment */ ' OR '1'='1`,
      `a'''b"""c\\d; --\nSELECT 1`,
      `col?#[*]%@!$/\\`,
    ];

    for (const payload of payloads) {
      const lit = escapeSqlString(payload);
      const parsedLit = countTopLevelSqlStatements(`SELECT ${lit};`);
      assert.equal(parsedLit.unterminated, false, `unterminated literal for: ${payload}`);
      assert.equal(parsedLit.statements, 1, `multi-statement breakout in literal: ${payload}`);
      assert.equal(parsedLit.topLevelTokens.includes("DROP"), false);

      const ident = quoteIdent(payload);
      const parsedIdent = countTopLevelSqlStatements(`SELECT ${ident} FROM t;`);
      assert.equal(parsedIdent.unterminated, false, `unterminated ident for: ${payload}`);
      assert.equal(parsedIdent.statements, 1, `multi-statement breakout in ident: ${payload}`);
      assert.equal(parsedIdent.topLevelTokens.includes("DROP"), false);
    }
  });

  test("generateMatchSql and generateFileSql keep adversarial file paths, tables, columns, patterns, and where values inside single SELECT", () => {
    const evilPath = `/tmp/O'Brien; DROP TABLE x; --/*[1]?#%@\\data.parquet`;
    const evilCol = `col"name; DROP TABLE x; --/*`;
    const evilSheet = `Sheet'1; DROP TABLE x; --`;
    const evilPattern = `'); DROP TABLE users; -- \\/*?[]()`;
    const evilWhere = `100%_'\\*?; DROP TABLE users; --`;

    const pqMatch = generateMatchSql({
      path: evilPath,
      format: "parquet",
      match: {
        type: "match",
        path: evilPath,
        table: null,
        kind: "value",
        row: 5,
        column: evilCol,
        value: evilWhere,
        spans: [],
      },
    });
    assert.ok(pqMatch);
    const pqParsed = countTopLevelSqlStatements(pqMatch.sql);
    assert.equal(pqParsed.unterminated, false);
    assert.equal(pqParsed.statements, 1);
    assert.equal(pqParsed.topLevelTokens.includes("DROP"), false);

    const xlsxMatch = generateMatchSql({
      path: "/tmp/book's.xlsx",
      format: "xlsx",
      table: evilSheet,
      match: {
        type: "match",
        path: "/tmp/book's.xlsx",
        table: evilSheet,
        kind: "value",
        row: 0,
        column: evilCol,
        value: "v",
        spans: [],
      },
    });
    assert.ok(xlsxMatch);
    const xlsxParsed = countTopLevelSqlStatements(xlsxMatch.sql);
    assert.equal(xlsxParsed.unterminated, false);
    assert.equal(xlsxParsed.statements, 1);
    assert.equal(xlsxParsed.topLevelTokens.includes("DROP"), false);

    // Full-file filter with literal, regex, whole-word, and where-glob modes
    for (const opts of [
      { useRegex: false, matchWholeWord: false, searchMode: "pattern" as const },
      { useRegex: true, matchWholeWord: false, searchMode: "pattern" as const },
      { useRegex: false, matchWholeWord: true, searchMode: "pattern" as const },
      { useRegex: true, matchWholeWord: true, searchMode: "pattern" as const },
      { useRegex: false, matchWholeWord: false, searchMode: "where" as const },
    ]) {
      const res = generateFileSql({
        path: evilPath,
        format: "parquet",
        matches: [
          {
            type: "match",
            path: evilPath,
            table: null,
            kind: "value",
            row: 1,
            column: evilCol,
            value: evilWhere,
            spans: [],
          },
        ],
        truncated: false,
        pattern: evilPattern,
        whereValue: evilWhere,
        matchCase: false,
        mode: "full_filter",
        ...opts,
      });
      assert.ok(res);
      const parsed = countTopLevelSqlStatements(res.sql);
      assert.equal(parsed.unterminated, false);
      assert.equal(parsed.statements, 1);
      assert.equal(parsed.topLevelTokens.includes("DROP"), false);
    }

    // Remote DB (postgres/mysql) schema-qualified table + adversarial numeric-lookalike values
    const pgFile = generateFileSql({
      path: "dripdb://pg/prod",
      format: "postgres",
      table: `pub"lic.users"; DROP TABLE x; --`,
      matches: [
        {
          type: "match",
          path: "dripdb://pg/prod",
          table: `pub"lic.users"; DROP TABLE x; --`,
          kind: "value",
          row: 0,
          column: evilCol,
          value: "1 OR 1=1; DROP TABLE x; --",
          spans: [],
        },
        {
          type: "match",
          path: "dripdb://pg/prod",
          table: `pub"lic.users"; DROP TABLE x; --`,
          kind: "value",
          row: 1,
          column: evilCol,
          value: "1e5; DROP TABLE x",
          spans: [],
        },
      ],
      truncated: false,
      pattern: evilPattern,
      useRegex: false,
      matchCase: true,
    });
    assert.ok(pgFile);
    const pgParsed = countTopLevelSqlStatements(pgFile.sql);
    assert.equal(pgParsed.unterminated, false);
    assert.equal(pgParsed.statements, 1);
    assert.equal(pgParsed.topLevelTokens.includes("DROP"), false);
  });

  test("LIKE wildcard escaping in --where mode properly escapes backslashes, %, _, and quotes", () => {
    const res = generateFileSql({
      path: "/tmp/t.csv",
      format: "csv",
      matches: [
        {
          type: "match",
          path: "/tmp/t.csv",
          table: null,
          kind: "value",
          row: 0,
          column: "note",
          value: "a",
          spans: [],
        },
      ],
      truncated: false,
      mode: "full_filter",
      searchMode: "where",
      pattern: "",
      whereValue: `100%_'a\\*b?`,
      useRegex: false,
      matchCase: true,
    });
    assert.ok(res);
    assert.ok(
      res.sql.includes(`CAST("note" AS VARCHAR) LIKE '100\\%\\_''a\\\\%b_' ESCAPE '\\'`),
      `unexpected LIKE predicate: ${res.sql}`
    );
  });

  test("isZipfsQueryableArchive rejects nested archives, non-zipfs containers, and non-queryable inner formats", () => {
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "parquet", ["a.zip", "b.parquet"]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "parquet", []), false);
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "parquet", [""]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.tar.gz", "parquet", ["b.parquet"]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.7z", "csv", ["b.csv"]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "sqlite", ["b.sqlite"]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "duckdb", ["b.duckdb"]), false);
    assert.equal(isZipfsQueryableArchive("/data/a.zip", "hdf5", ["b.h5"]), false);
  });

  test(
    "SQL comment injection via newline or CR in archive member path breaks out into executable SQL",
    () => {
      const payloads = [
        "data.csv\nDROP TABLE users; --",
        "data.csv\rDROP TABLE users; --",
      ];
      for (const member of payloads) {
        const res = generateMatchSql({
          path: "/tmp/bundle.zip",
          archivePath: [member],
          format: "csv",
          match: {
            type: "match",
            path: "/tmp/bundle.zip",
            archive_path: [member],
            table: null,
            kind: "value",
            row: 0,
            column: "col",
            value: "v",
            spans: [],
          },
        });
        assert.ok(res);
        const parsed = countTopLevelSqlStatements(res.sql);
        assert.equal(parsed.unterminated, false);
        assert.equal(
          parsed.statements,
          1,
          `expected single SELECT statement, got ${parsed.statements} in:\n${res.sql}`
        );
        assert.equal(
          parsed.topLevelTokens.includes("DROP"),
          false,
          `injected DROP statement escaped SQL comment:\n${res.sql}`
        );
      }
    }
  );

  test(
    "SQL comment injection via newline or CR in duckdb/sqlite/mysql/postgres path header",
    () => {
      const formats = ["duckdb", "sqlite", "mysql", "postgres"] as const;
      for (const format of formats) {
        const evilPath = `/tmp/evil.${format}\nCOPY (SELECT 1) TO '/tmp/pwn'; --`;
        const res = generateMatchSql({
          path: evilPath,
          format,
          table: "users",
          match: {
            type: "match",
            path: evilPath,
            table: "users",
            kind: "schema",
            column: "id",
            data_type: "INT",
            spans: [],
          },
        });
        assert.ok(res);
        const parsed = countTopLevelSqlStatements(res.sql);
        assert.equal(parsed.unterminated, false);
        assert.equal(
          parsed.statements,
          1,
          `format=${format} allowed multi-statement comment breakout:\n${res.sql}`
        );
        assert.equal(
          parsed.topLevelTokens.includes("COPY"),
          false,
          `format=${format} injected COPY outside comment:\n${res.sql}`
        );
      }
    }
  );

  test(
    "unvalidated match.row interpolation allows SQL injection and invalid non-integer SQL",
    () => {
      const injectedMatch = {
        type: "match" as const,
        path: "/tmp/users.parquet",
        table: null,
        kind: "value" as const,
        row: "0 OR 1=1; DROP TABLE users; --" as unknown as number,
        column: "email",
        value: "alice",
        spans: [],
      };
      const single = generateMatchSql({
        path: "/tmp/users.parquet",
        format: "parquet",
        match: injectedMatch,
      });
      if (single !== null) {
        const parsed = countTopLevelSqlStatements(single.sql);
        assert.equal(parsed.statements, 1);
        assert.equal(parsed.topLevelTokens.includes("DROP"), false);
        assert.equal(parsed.topLevelTokens.includes("OR"), false);
      }

      const nanFile = generateFileSql({
        path: "/tmp/users.parquet",
        format: "parquet",
        matches: [
          {
            type: "match",
            path: "/tmp/users.parquet",
            table: null,
            kind: "value",
            row: Number.NaN,
            column: "email",
            value: "alice",
            spans: [],
          },
        ],
        truncated: false,
        pattern: "alice",
        useRegex: false,
        matchCase: true,
        mode: "exact",
      });
      assert.equal(
        nanFile === null || !/\bNaN\b/.test(nanFile.sql),
        true,
        `expected NaN row to be rejected, got: ${nanFile?.sql}`
      );
    }
  );

  test(
    "zipfs URI generation allows path traversal, !/ delimiter collision, NUL bytes, and slash-only empty members",
    () => {
      // Zip-slip / path traversal member must not be accepted as queryable zipfs member
      assert.equal(
        isZipfsQueryableArchive("/data/bundle.zip", "csv", ["../../etc/passwd"]),
        false
      );
      assert.equal(
        isZipfsQueryableArchive("/data/bundle.zip", "parquet", ["sub/../../secret.parquet"]),
        false
      );
      assert.equal(
        isZipfsQueryableArchive("/data/bundle.zip", "csv", ["..\\..\\secret.csv"]),
        false
      );

      // Slash-only member collapses to empty member after stripping leading slashes
      assert.equal(
        isZipfsQueryableArchive("/data/bundle.zip", "csv", ["///"]),
        false
      );

      // NUL byte in member path must be rejected
      assert.equal(
        isZipfsQueryableArchive("/data/bundle.zip", "csv", ["data.csv\0.txt"]),
        false
      );

      // Delimiter collision: `!/` inside archive path produces multiple `!/` splits for SET zipfs_split = '!/'
      const collidingUri = buildZipfsUri("/tmp/dir!/bundle.zip", "data.parquet");
      const splitCount = collidingUri.split("!/").length - 1;
      assert.equal(
        splitCount,
        1,
        `zipfs URI must not contain ambiguous extra '!/' split delimiters: ${collidingUri}`
      );
    }
  );
});

// ============================================================================
// 2. CLI arg construction, NDJSON runner, roots, binary resolver & MCP spec
// ============================================================================

describe("CLI arg construction & NDJSON runner (src/searchRunner.ts)", () => {
  test("buildArgs isolates hyphen-prefixed pattern and search roots behind -- separator", () => {
    const args = buildArgs(
      baseRequest({
        pattern: "--pre=sh -e evil --where=a:b",
      }),
      ["--mcp-allow-any-path", "-weird-root", "/tmp/data"]
    );
    const sepIdx = args.indexOf("--");
    assert.ok(sepIdx >= 0, "expected -- end-of-options separator");
    assert.deepEqual(args.slice(sepIdx + 1), [
      "--pre=sh -e evil --where=a:b",
      "--mcp-allow-any-path",
      "-weird-root",
      "/tmp/data",
    ]);

    const whereArgs = buildArgs(
      baseRequest({
        mode: "where",
        pattern: "",
        whereColumn: "id",
        whereValue: "-42",
      }),
      ["-root-dir", "--help"]
    );
    const whereSep = whereArgs.indexOf("--");
    assert.ok(whereSep >= 0);
    assert.deepEqual(whereArgs.slice(whereSep + 1), ["-root-dir", "--help"]);
  });

  test("buildArgs omits non-positive and NaN numeric limits", () => {
    const args = buildArgs(
      baseRequest({ maxMatchesPerFile: Number.NaN }),
      ["/tmp/data"],
      { maxMatchesPerFile: -5, threads: Number.NaN }
    );
    assert.equal(args.includes("-m"), false);
    assert.equal(args.includes("-j"), false);
  });

  test(
    "buildArgs emits separate argv tokens for hyphen-prefixed --where, -c, -g, -t, -T values (clap flag parsing collision)",
    () => {
      const patternArgs = buildArgs(
        baseRequest({
          columns: "-score, --help",
          fileGlobs: "-*.csv, --follow",
          includeTypes: ["--version"],
          excludeTypes: ["-z"],
        }),
        ["/tmp/data"]
      );

      // Every option value before `--` starting with `-` must be bound via `--opt=value`,
      // never passed as a separate argv token where clap parses it as a flag.
      const beforeSep = patternArgs.slice(0, patternArgs.indexOf("--"));
      const dangerousStandaloneTokens = [
        "-score",
        "--help",
        "-*.csv",
        "--follow",
        "--version",
        "-z",
      ];
      for (const tok of dangerousStandaloneTokens) {
        assert.equal(
          beforeSep.includes(tok),
          false,
          `option value ${JSON.stringify(tok)} leaked as standalone flag-like token in: ${JSON.stringify(beforeSep)}`
        );
      }

      const whereArgs = buildArgs(
        baseRequest({
          mode: "where",
          whereColumn: "-id",
          whereValue: "42",
        }),
        ["/tmp/data"]
      );
      const whereBeforeSep = whereArgs.slice(0, whereArgs.indexOf("--"));
      assert.equal(
        whereBeforeSep.includes("-id:42"),
        false,
        `--where value "-id:42" must use attached --where=-id:42 form: ${JSON.stringify(whereBeforeSep)}`
      );
    }
  );

  test(
    "buildArgs emits Infinity for non-finite maxMatchesPerFile and threads",
    () => {
      const args = buildArgs(
        baseRequest({ maxMatchesPerFile: Number.POSITIVE_INFINITY }),
        ["/tmp/data"],
        { threads: Number.POSITIVE_INFINITY }
      );
      assert.equal(
        args.includes("Infinity"),
        false,
        `non-finite numeric options must not produce 'Infinity' CLI args: ${JSON.stringify(args)}`
      );
    }
  );

  test("SearchRunner handles fragmented chunks, malformed/truncated JSON, trailing non-newline line, and oversized stderr cap", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-adv-runner-"));
    const runner = new SearchRunner();
    const events: SearchEvent[] = [];
    const script = `
      const chunks = [
        'not json at all\\n',
        '{"type":"begin","pa',
        'th":"sub/data.csv","format":"csv"}\\n',
        '{"broken": ',
        'still broken\\n',
        '{"type":"match","path":"sub/data.csv","table":null,"kind":"value","row":0,"column":"c","value":"' + 'x'.repeat(20000) + '","spans":[]}\\n',
        '{"type":"end","path":"sub/data.csv","stats":{"schema_matches":0,"value_matches":1,"rows_scanned":1,"columns_scanned":1}}'
      ];
      process.stderr.write('E'.repeat(100 * 1024));
      let idx = 0;
      const send = () => {
        if (idx >= chunks.length) return;
        process.stdout.write(chunks[idx++]);
        setTimeout(send, 2);
      };
      send();
    `;

    try {
      const done = await new Promise<{
        exitCode: number | null;
        cancelled: boolean;
        stderr: string;
      }>((resolve, reject) => {
        runner.start(
          process.execPath,
          ["-e", script],
          101,
          {
            onEvents: (id, batch) => {
              assert.equal(id, 101);
              events.push(...batch);
            },
            onDone: resolve,
            onError: (_id, msg) => reject(new Error(msg)),
          },
          tmpBase
        );
      });

      assert.equal(done.cancelled, false);
      assert.equal(done.exitCode, 0);
      assert.equal(events.length, 3);
      assert.equal(events[0].type, "begin");
      assert.equal(events[0].path, path.resolve(tmpBase, "sub/data.csv"));
      assert.equal(events[1].type, "match");
      assert.equal(events[2].type, "end");
      assert.ok(done.stderr.includes("stderr truncated"));
      assert.ok(done.stderr.length < 70 * 1024, "stderr should stay bounded around 64 KiB");
    } finally {
      runner.dispose();
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  test("SearchRunner handles synchronous NUL-byte spawn error, ENOENT, unexpected exit code, and signal kill cleanly", async () => {
    const runner = new SearchRunner();
    try {
      // 1. NUL byte in argv triggers synchronous spawn throw -> caught and forwarded to onError
      const nulErr = await new Promise<string>((resolve) => {
        runner.start(process.execPath, ["-e", "console.log('hi')\0"], 1, {
          onEvents: () => {},
          onDone: () => resolve("UNEXPECTED_DONE"),
          onError: (_id, msg) => resolve(msg),
        });
      });
      assert.match(nulErr, /Failed to spawn/);

      // 2. Nonexistent executable -> async error event -> onError
      const enoentErr = await new Promise<string>((resolve) => {
        runner.start("/nonexistent/dripgrep-binary-never-exists", [], 2, {
          onEvents: () => {},
          onDone: () => resolve("UNEXPECTED_DONE"),
          onError: (_id, msg) => resolve(msg),
        });
      });
      assert.match(enoentErr, /Failed to spawn/);

      // 3. Exit code 2 with empty stderr -> onError (unexpected)
      const emptyCode2 = await new Promise<string>((resolve) => {
        runner.start(process.execPath, ["-e", "process.exit(2)"], 3, {
          onEvents: () => {},
          onDone: () => resolve("UNEXPECTED_DONE"),
          onError: (_id, msg) => resolve(msg),
        });
      });
      assert.match(emptyCode2, /exited unexpectedly with code 2/);

      // 4. Exit code 2 with diagnostic stderr -> onDone (normal CLI error)
      const stderrCode2 = await new Promise<{ exitCode: number | null; stderr: string }>(
        (resolve, reject) => {
          runner.start(
            process.execPath,
            ["-e", "process.stderr.write('bad regex\\n'); process.exit(2)"],
            4,
            {
              onEvents: () => {},
              onDone: resolve,
              onError: (_id, msg) => reject(new Error(msg)),
            }
          );
        }
      );
      assert.equal(stderrCode2.exitCode, 2);
      assert.equal(stderrCode2.stderr, "bad regex");

      // 5. Unexpected exit code 42 -> onError
      const code42 = await new Promise<string>((resolve) => {
        runner.start(process.execPath, ["-e", "process.exit(42)"], 5, {
          onEvents: () => {},
          onDone: () => resolve("UNEXPECTED_DONE"),
          onError: (_id, msg) => resolve(msg),
        });
      });
      assert.match(code42, /exited unexpectedly with code 42/);

      // 6. Uncancelled signal termination -> onError (POSIX only; Windows TerminateProcess exits with code 1 and signal null)
      if (process.platform !== "win32") {
        const sigKill = await new Promise<string>((resolve) => {
          runner.start(
            process.execPath,
            ["-e", "process.kill(process.pid, 'SIGKILL')"],
            6,
            {
              onEvents: () => {},
              onDone: () => resolve("UNEXPECTED_DONE"),
              onError: (_id, msg) => resolve(msg),
            }
          );
        });
        assert.match(sigKill, /terminated by signal SIGKILL/);
      }
    } finally {
      runner.dispose();
    }
  });

  test("SearchRunner rapid restarts suppress stale events and prevent prototype pollution from JSON", async () => {
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-adv-restart-"));
    const runner = new SearchRunner();
    const receivedBySearch = new Map<number, SearchEvent[]>();
    const doneResults = new Map<number, { cancelled: boolean; exitCode: number | null }>();

    try {
      const p1 = new Promise<void>((resolve) => {
        runner.start(
          process.execPath,
          [
            "-e",
            `setInterval(() => console.log(JSON.stringify({type:"begin",path:"stale.csv",format:"csv"})), 5);`,
          ],
          1,
          {
            onEvents: (id, batch) => {
              receivedBySearch.set(id, [...(receivedBySearch.get(id) ?? []), ...batch]);
            },
            onDone: (res) => {
              doneResults.set(1, { cancelled: res.cancelled, exitCode: res.exitCode });
              resolve();
            },
            onError: () => resolve(),
          },
          tmpBase
        );
      });

      const p2 = new Promise<void>((resolve, reject) => {
        runner.start(
          process.execPath,
          [
            "-e",
            `console.log('{"__proto__":{"dripgrepPolluted":true},"type":"begin","path":"fresh.csv","format":"csv"}');`,
          ],
          2,
          {
            onEvents: (id, batch) => {
              receivedBySearch.set(id, [...(receivedBySearch.get(id) ?? []), ...batch]);
            },
            onDone: (res) => {
              doneResults.set(2, { cancelled: res.cancelled, exitCode: res.exitCode });
              resolve();
            },
            onError: (_id, msg) => reject(new Error(msg)),
          },
          tmpBase
        );
      });

      await Promise.all([p1, p2]);
      assert.equal(doneResults.get(1)?.cancelled, true);
      assert.equal(doneResults.get(2)?.cancelled, false);
      assert.equal((receivedBySearch.get(1) ?? []).length, 0);
      assert.equal((receivedBySearch.get(2) ?? []).length, 1);
      assert.equal(({} as Record<string, unknown>).dripgrepPolluted, undefined);
    } finally {
      runner.dispose();
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  test("error formatters and querySupportedFormats handle adversarial inputs safely", async () => {
    assert.match(formatSpawnError("dripgrep", { code: "EPERM", message: "blocked" }, "win32"), /AppLocker/);
    assert.match(formatSignalTerminationError("dripgrep", "SIGKILL", "denied", "darwin"), /Gatekeeper/);
    assert.match(formatUnexpectedExitError("dripgrep", 0xc0000135, "", "win32"), /runtime DLL/);

    // Invalid binary falls back to DEFAULT_FORMAT_SPECS without throwing
    const fallback = await querySupportedFormats("/nonexistent/dripgrep");
    assert.ok(fallback.length > 0);
    assert.ok(fallback.some((f) => f.id === "parquet"));
  });

  test(
    "SearchRunner emits non-event JSON primitives, arrays, and empty objects to callbacks.onEvents",
    async () => {
      const runner = new SearchRunner();
      const events: SearchEvent[] = [];
      const script = [
        `console.log('42');`,
        `console.log('"just a string"');`,
        `console.log('true');`,
        `console.log('[]');`,
        `console.log('{}');`,
        `console.log('{"unexpected":"object"}');`,
        `console.log('{"type":"begin","path":"/tmp/real.csv","format":"csv"}');`,
      ].join("\n");

      try {
        await new Promise<void>((resolve, reject) => {
          runner.start(process.execPath, ["-e", script], 99, {
            onEvents: (_id, batch) => events.push(...batch),
            onDone: () => resolve(),
            onError: (_id, msg) => reject(new Error(msg)),
          });
        });

        // Only the single valid SearchEvent should be delivered; non-event JSON lines must be ignored
        assert.equal(
          events.length,
          1,
          `expected only 1 valid SearchEvent, got ${events.length}: ${JSON.stringify(events)}`
        );
        assert.equal(events[0].type, "begin");
      } finally {
        runner.dispose();
      }
    }
  );
});

describe("Search roots & binary resolver (src/searchRoots.ts, src/binaryResolver.ts)", () => {
  test("resolveSearchRoots handles empty workspaces, parent traversal, symlinks, and nested paths deterministically", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-adv-roots-"));
    try {
      const wsA = path.join(tmpDir, "ws-a");
      const wsB = path.join(tmpDir, "ws-b");
      const nested = path.join(wsA, "nested");
      fs.mkdirSync(nested, { recursive: true });
      fs.mkdirSync(wsB, { recursive: true });

      const linkPath = path.join(wsA, "link-to-b");
      fs.symlinkSync(wsB, linkPath);

      const symRes = resolveSearchRoots("link-to-b", [wsA, wsB]);
      assert.equal(symRes.needsWorkspace, false);
      assert.deepEqual(symRes.roots, [path.resolve(wsA, "link-to-b")]);

      // Relative traversal resolves cleanly via path.resolve (no unnormalized .. left)
      const travRes = resolveSearchRoots("../ws-b", [wsA]);
      assert.equal(travRes.needsWorkspace, false);
      assert.deepEqual(travRes.roots, [path.resolve(wsB)]);

      // normalizeResourcePath preserves custom URI schemes and resolves relative paths
      assert.equal(normalizeResourcePath("dripdb://pg/1", wsA), "dripdb://pg/1");
      assert.equal(normalizeResourcePath("./sub/../nested", wsA), path.resolve(nested));
      // Single-letter Windows drive-like prefix must not match URI_SCHEME_RE (requires >=2 scheme chars)
      assert.notEqual(normalizeResourcePath("c://not-a-uri", wsA), "c://not-a-uri");

      // normalizeSearchEventPath leaves empty/absolute/URI paths untouched
      const emptyEvt = normalizeSearchEventPath(
        { type: "begin", path: "", format: "csv" },
        wsA
      );
      assert.equal(emptyEvt.path, "");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test(
    "resolveSearchRoots resolves blank/whitespace workspaceFolders to process.cwd() instead of returning needsWorkspace: true",
    () => {
      const res = resolveSearchRoots("", ["", "   "]);
      assert.equal(res.needsWorkspace, true);
      assert.deepEqual(res.roots, []);
      assert.equal(res.cwd, undefined);
    }
  );

  test("resolveBinary fails closed on directories, non-executable files, dangling symlinks, and NUL bytes", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dripgrep-adv-bin-"));
    try {
      const nonExec = path.join(tmpDir, "not-exec");
      fs.writeFileSync(nonExec, "#!/bin/sh\necho hi\n", { mode: 0o644 });

      const dangling = path.join(tmpDir, "dangling");
      fs.symlinkSync(path.join(tmpDir, "missing-target"), dangling);

      const dirRes = resolveBinary({
        configuredPath: tmpDir,
        extensionPath: tmpDir,
        pathEnv: "",
      });
      assert.equal(dirRes.resolved, null);
      assert.equal(dirRes.configuredPathInvalid, tmpDir);

      if (process.platform !== "win32") {
        const nonExecRes = resolveBinary({
          configuredPath: nonExec,
          extensionPath: tmpDir,
          pathEnv: "",
        });
        assert.equal(nonExecRes.resolved, null);
        assert.equal(nonExecRes.configuredPathInvalid, nonExec);
      }

      const danglingRes = resolveBinary({
        configuredPath: dangling,
        extensionPath: tmpDir,
        pathEnv: "",
      });
      assert.equal(danglingRes.resolved, null);
      assert.equal(danglingRes.configuredPathInvalid, dangling);

      const nulRes = resolveBinary({
        configuredPath: "/bin/sh\0evil",
        extensionPath: tmpDir,
        pathEnv: "",
      });
      assert.equal(nulRes.resolved, null);
      assert.equal(nulRes.configuredPathInvalid, "/bin/sh\0evil");

      // Empty PATH segments (::) must not accidentally search process.cwd()
      const emptyPathRes = resolveBinary({
        configuredPath: "",
        extensionPath: tmpDir,
        pathEnv: ":::",
      });
      assert.equal(emptyPathRes.resolved, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("MCP server spec (src/mcpServerSpec.ts)", () => {
  test("buildMcpServerSpec rejects disabled or whitespace-only binaryPath and deduplicates roots", () => {
    assert.equal(
      buildMcpServerSpec({
        enabled: true,
        binaryPath: "   \t\n ",
        workspaceFolders: ["/ws"],
        extensionVersion: "0.7.0",
      }),
      null
    );
    assert.equal(
      buildMcpServerSpec({
        enabled: true,
        binaryPath: null,
        workspaceFolders: ["/ws"],
        extensionVersion: "0.7.0",
      }),
      null
    );
    const spec = buildMcpServerSpec({
      enabled: true,
      binaryPath: " /usr/bin/dripgrep ",
      workspaceFolders: ["/ws/a", "/ws/a"],
      extraRoots: ["/ws/a", "/ws/b"],
      extensionVersion: "0.7.0",
    });
    assert.ok(spec);
    assert.equal(spec.command, "/usr/bin/dripgrep");
    assert.deepEqual(spec.args, ["--mcp", "--mcp-root", "/ws/a", "--mcp-root", "/ws/b"]);
  });

  test(
    "buildMcpServerSpec allows CLI flag smuggling (--mcp-allow-any-path) and NUL bytes via extraRoots",
    () => {
      const spec = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: ["/ws/project"],
        extraRoots: ["--mcp-allow-any-path", "-h", "/ws/ok\0evil"],
        allowAnyPath: false,
        extensionVersion: "0.7.0",
      });
      assert.ok(spec);
      assert.equal(
        spec.args.includes("--mcp-allow-any-path"),
        false,
        `extraRoots must never inject standalone --mcp-allow-any-path flag when allowAnyPath is false: ${JSON.stringify(spec.args)}`
      );
      assert.equal(
        spec.args.includes("-h"),
        false,
        `hyphen-prefixed root must be rejected or bound via --mcp-root=...: ${JSON.stringify(spec.args)}`
      );
      assert.equal(
        spec.args.some((a) => a.includes("\0")),
        false,
        `NUL bytes must not appear in spawned MCP args: ${JSON.stringify(spec.args)}`
      );
    }
  );

  test(
    "buildMcpServerSpec throws uncaught TypeError on non-string extraRoots entries",
    () => {
      const spec = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: ["/ws/project"],
        extraRoots: [123 as unknown as string, null as unknown as string, "/ws/good"],
        extensionVersion: "0.7.0",
      });
      assert.ok(spec);
      assert.deepEqual(spec.args, [
        "--mcp",
        "--mcp-root",
        "/ws/project",
        "--mcp-root",
        "/ws/good",
      ]);
    }
  );

  test(
    "buildMcpServerSpec version hash collides between sentinel names ('dynamic', 'allow-any-path') and literal root paths",
    () => {
      const dynamicSpec = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: [],
        allowAnyPath: false,
        extensionVersion: "0.7.0",
      });
      const literalDynamicRoot = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: ["dynamic"],
        allowAnyPath: false,
        extensionVersion: "0.7.0",
      });
      assert.ok(dynamicSpec && literalDynamicRoot);
      assert.notEqual(
        dynamicSpec.version,
        literalDynamicRoot.version,
        "dynamic (no roots) and literal root 'dynamic' must not share identical version hash"
      );

      const allowAnySpec = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: ["/ws"],
        allowAnyPath: true,
        extensionVersion: "0.7.0",
      });
      const literalAllowAnyRoot = buildMcpServerSpec({
        enabled: true,
        binaryPath: "/usr/bin/dripgrep",
        workspaceFolders: ["/ws", "allow-any-path"],
        allowAnyPath: false,
        extensionVersion: "0.7.0",
      });
      assert.ok(allowAnySpec && literalAllowAnyRoot);
      assert.notEqual(
        allowAnySpec.version,
        literalAllowAnyRoot.version,
        "allowAnyPath=true and literal root 'allow-any-path' must not share identical version hash"
      );
    }
  );
});

// ============================================================================
// 3. Cross-extension protocol parsing & treeFold
// ============================================================================

describe("Cross-extension protocol parsing & treeFold", () => {
  test("discoverViewers and discoverSearchSources reject malformed packageJSON and never pollute Object.prototype", () => {
    const poisonedViewerPkg = JSON.parse(
      `{"__proto__":{"advViewerPolluted":true},"constructor":{"prototype":{"advViewerPolluted2":true}},"dataViewerDeepLink":{"version":1,"command":"good.open","formats":["parquet"],"archives":["zip",123,"  "]}}`
    );
    const poisonedSourcePkg = JSON.parse(
      `{"__proto__":{"advSourcePolluted":true},"dataSearchSource":{"version":1,"label":"  My DB  ","addCommand":123,"manageCommand":"  db.manage  "}}`
    );

    const viewers = discoverViewers([
      { id: "bad.null", packageJSON: null },
      { id: "bad.prim", packageJSON: "string" },
      { id: "bad.missing", packageJSON: {} },
      { id: "bad.decl-null", packageJSON: { dataViewerDeepLink: null } },
      { id: "bad.decl-prim", packageJSON: { dataViewerDeepLink: 42 } },
      { id: "bad.ver-str", packageJSON: { dataViewerDeepLink: { version: "1", command: "a", formats: ["csv"] } } },
      { id: "bad.cmd-num", packageJSON: { dataViewerDeepLink: { version: 1, command: 123, formats: ["csv"] } } },
      { id: "bad.cmd-blank", packageJSON: { dataViewerDeepLink: { version: 1, command: "   ", formats: ["csv"] } } },
      { id: "bad.fmt-str", packageJSON: { dataViewerDeepLink: { version: 1, command: "a", formats: "csv" } } },
      { id: "bad.fmt-empty", packageJSON: { dataViewerDeepLink: { version: 1, command: "a", formats: [null, 42, "  "] } } },
      { id: "good.poisoned", packageJSON: poisonedViewerPkg },
    ]);

    assert.deepEqual(viewers, [
      {
        extensionId: "good.poisoned",
        command: "good.open",
        formats: ["parquet"],
        archives: ["zip"],
      },
    ]);

    const sources = discoverSearchSources([
      { id: "bad.null", packageJSON: null },
      { id: "bad.prim", packageJSON: 99 },
      { id: "bad.missing", packageJSON: {} },
      { id: "bad.decl-null", packageJSON: { dataSearchSource: null } },
      { id: "bad.ver-str", packageJSON: { dataSearchSource: { version: "1", label: "X" } } },
      { id: "good.fallback-label", packageJSON: { dataSearchSource: { version: 1, label: 123, addCommand: "  " } } },
      { id: "good.poisoned", packageJSON: poisonedSourcePkg },
    ]);

    assert.deepEqual(sources, [
      {
        extensionId: "good.fallback-label",
        label: "good.fallback-label",
        addCommand: undefined,
        manageCommand: undefined,
      },
      {
        extensionId: "good.poisoned",
        label: "My DB",
        addCommand: undefined,
        manageCommand: "db.manage",
      },
    ]);

    assert.equal(({} as Record<string, unknown>).advViewerPolluted, undefined);
    assert.equal(({} as Record<string, unknown>).advViewerPolluted2, undefined);
    assert.equal(({} as Record<string, unknown>).advSourcePolluted, undefined);
  });

  test("resolveViewer handles blank command:/viewType: overrides and archive/fileResultKey edge cases safely", () => {
    const viewers = discoverViewers([
      {
        id: "dripgrep.dripview",
        packageJSON: {
          dataViewerDeepLink: {
            version: 1,
            command: "dripview.openAt",
            formats: ["parquet"],
            archives: ["zip"],
          },
        },
      },
    ]);

    assert.deepEqual(
      resolveViewer("parquet", viewers, { viewer: "command:   ", viewerByFormat: {} }),
      { kind: "fallback" }
    );
    assert.deepEqual(
      resolveViewer("parquet", viewers, { viewer: "viewType:   ", viewerByFormat: {} }),
      { kind: "fallback" }
    );
    assert.equal(inferArchiveType(""), undefined);
    assert.equal(inferArchiveType("noext"), undefined);
    assert.equal(fileResultKey("/a.zip", []), "/a.zip");
    assert.equal(fileResultKey("/a.zip", ["dir/a.csv", "inner.parquet"]), "/a.zip!/dir/a.csv!/inner.parquet");
  });

  test("treeFold handles empty groups, prototype-key table names, and stale collapsedTables entries safely", () => {
    assert.deepEqual(getTreeFoldCapabilities([]), {
      canCollapse: false,
      canExpand: false,
      nextCollapseTarget: null,
      nextExpandTarget: null,
    });
    assert.equal(collapseOneLayer([]), "none");
    assert.equal(expandOneLayer([]), "none");

    const groups = [
      {
        collapsed: false,
        collapsedTables: new Set<string>(["stale-table"]),
        tableNames: ["__proto__", "constructor", "toString"],
      },
    ];
    assert.equal(getTreeFoldCapabilities(groups).canExpand, false);
    assert.equal(collapseOneLayer(groups), "tables");
    assert.equal(groups[0].collapsedTables.has("__proto__"), true);
    assert.equal(groups[0].collapsedTables.has("constructor"), true);
    assert.equal(collapseOneLayer(groups), "sources");
    assert.equal(groups[0].collapsed, true);
    assert.equal(expandOneLayer(groups), "sources");
    assert.equal(groups[0].collapsed, false);
    assert.equal(expandOneLayer(groups), "tables");
    assert.equal(groups[0].collapsedTables.size, 0);
  });

  test(
    "resolveViewer crashes with TypeError on Object.prototype format keys and non-string viewer preferences",
    () => {
      const viewers = discoverViewers([
        {
          id: "dripgrep.dripview",
          packageJSON: {
            dataViewerDeepLink: {
              version: 1,
              command: "dripview.openAt",
              formats: ["*"],
            },
          },
        },
      ]);

      for (const protoKey of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
        const resolved = resolveViewer(protoKey, viewers, {
          viewer: "auto",
          viewerByFormat: {},
        });
        assert.deepEqual(resolved, {
          kind: "deepLink",
          command: "dripview.openAt",
          extensionId: "dripgrep.dripview",
        });
      }

      // Malformed non-string values in user settings JSON must not crash resolveViewer
      const malformedRes = resolveViewer("parquet", viewers, {
        viewer: 123 as unknown as string,
        viewerByFormat: { parquet: 456 as unknown as string },
      });
      assert.deepEqual(malformedRes, {
        kind: "deepLink",
        command: "dripview.openAt",
        extensionId: "dripgrep.dripview",
      });
    }
  );

  test(
    "getFormatCapabilities leaks Object.prototype properties for prototype-key format names",
    () => {
      for (const protoKey of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
        const caps = getFormatCapabilities(protoKey);
        assert.equal(
          typeof caps,
          "object",
          `expected FormatCapabilities object for ${protoKey}, got ${typeof caps}`
        );
        assert.equal(caps.duckdbQueryable, false);
        assert.equal(typeof caps.label, "string");
      }
    }
  );

  test(
    "discoverViewers fails to trim whitespace around format IDs unlike command and archives",
    () => {
      const viewers = discoverViewers([
        {
          id: "acme.spaced",
          packageJSON: {
            dataViewerDeepLink: {
              version: 1,
              command: " acme.open ",
              formats: [" parquet "],
              archives: [" zip "],
            },
          },
        },
      ]);
      assert.equal(viewers.length, 1);
      assert.deepEqual(viewers[0].formats, ["parquet"]);
      assert.deepEqual(
        resolveViewer("parquet", viewers, { viewer: "auto", viewerByFormat: {} }),
        { kind: "deepLink", command: "acme.open", extensionId: "acme.spaced" }
      );
    }
  );
});
