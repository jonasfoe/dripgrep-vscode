import { getFormatCapabilities } from "./capabilities";
import type { DataFormat, MatchEvent } from "./shared/types";
import { inferArchiveType } from "./viewerProtocol";

const ZIPFS_ARCHIVE_TYPES = new Set(["zip", "mzpeak", "tacozip"]);
const ZIPFS_INNER_FORMATS = new Set<DataFormat>([
  "parquet",
  "csv",
  "tsv",
  "jsonl",
  "json",
]);

function sanitizeSqlComment(s: string): string {
  return s.replace(/[\r\n\0]+/g, " ");
}

function isValidRowIndex(row: unknown): row is number {
  return typeof row === "number" && Number.isSafeInteger(row) && row >= 0;
}

function normalizeZipfsMember(memberPath: string): string {
  return memberPath.replace(/\\/g, "/").replace(/^\/+/, "");
}

function isSafeZipfsPathPair(filePath: string, memberPath: string): boolean {
  if (filePath.includes("\0") || memberPath.includes("\0")) {
    return false;
  }
  const normFile = filePath.replace(/\\/g, "/");
  if (normFile.includes("!/")) {
    return false;
  }
  const normMember = normalizeZipfsMember(memberPath);
  if (!normMember || normMember.endsWith("/") || normMember.includes("!/")) {
    return false;
  }
  const segments = normMember.split("/");
  if (segments.some((seg) => seg === "..")) {
    return false;
  }
  return true;
}

export function isZipfsQueryableArchive(
  filePath: string,
  format: DataFormat,
  archivePath?: readonly string[]
): boolean {
  if (!archivePath || archivePath.length !== 1 || !archivePath[0]) {
    return false;
  }
  const archiveType = inferArchiveType(filePath);
  if (!archiveType || !ZIPFS_ARCHIVE_TYPES.has(archiveType)) {
    return false;
  }
  if (!ZIPFS_INNER_FORMATS.has(format)) {
    return false;
  }
  return isSafeZipfsPathPair(filePath, archivePath[0]);
}

export function buildZipfsUri(archivePath: string, memberPath: string): string {
  const normArchive = archivePath.replace(/\\/g, "/").replace(/!\//g, "%21/");
  const normMember = normalizeZipfsMember(memberPath).replace(/!\//g, "%21/");
  return `zip://${normArchive}!/${normMember}`;
}

function resolveArchiveSource(
  filePath: string,
  format: DataFormat,
  archivePath?: readonly string[]
): { sourcePath: string; headerPrefix: string } | null {
  if (!archivePath || archivePath.length === 0) {
    return { sourcePath: filePath, headerPrefix: "" };
  }
  if (!isZipfsQueryableArchive(filePath, format, archivePath)) {
    return null;
  }
  const member = normalizeZipfsMember(archivePath[0]);
  return {
    sourcePath: buildZipfsUri(filePath, member),
    headerPrefix:
      `-- Archive member: ${sanitizeSqlComment(filePath)}!/${sanitizeSqlComment(member)}\n` +
      `-- Requires DuckDB zipfs: INSTALL zipfs FROM community; LOAD zipfs; SET zipfs_split = '!/';\n`,
  };
}

export interface SqlQueryResult {
  sql: string;
  approximate: boolean;
  truncated: boolean;
  warning?: string;
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function escapeSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

import { isRemoteDbFormat } from "./shared/formats";
export { isRemoteDbFormat };

function quoteQualifiedTable(
  table: string | null | undefined,
  format: DataFormat
): string {
  const name = table ?? "data";
  if ((format === "postgres" || format === "duckdb") && name.includes(".")) {
    const parts = name.split(".").filter(Boolean);
    if (parts.length > 1) {
      return parts.map(quoteIdent).join(".");
    }
  }
  return quoteIdent(name);
}

const STRICT_NUMERIC_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function buildTypedEqPredicate(
  col: string,
  rawVal: string,
  matchCase: boolean,
  allowGlob = true
): string {
  const qCol = quoteIdent(col);
  const trimmed = rawVal.trim();
  const hasGlob = allowGlob && (rawVal.includes("*") || rawVal.includes("?"));

  if (!hasGlob && STRICT_NUMERIC_RE.test(trimmed)) {
    return `${qCol} = ${trimmed}`;
  }

  const expr = `CAST(${qCol} AS VARCHAR)`;
  if (hasGlob) {
    const likePat = rawVal
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "\\%")
      .replace(/_/g, "\\_")
      .replace(/\*/g, "%")
      .replace(/\?/g, "_");
    return matchCase
      ? `${expr} LIKE ${escapeSqlString(likePat)} ESCAPE '\\'`
      : `${expr} ILIKE ${escapeSqlString(likePat)} ESCAPE '\\'`;
  }

  return matchCase
    ? `${qCol} = ${escapeSqlString(rawVal)}`
    : `lower(${expr}) = lower(${escapeSqlString(rawVal)})`;
}

function buildSourceClause(
  path: string,
  format: DataFormat,
  table: string | null | undefined,
  includeParquetRowNumber: boolean
): { header: string; from: string } {
  const escaped = escapeSqlString(path);
  switch (format) {
    case "parquet":
      return {
        header: "",
        from: includeParquetRowNumber
          ? `read_parquet(${escaped}, file_row_number = true)`
          : `read_parquet(${escaped})`,
      };
    case "arrow_ipc":
      return { header: "", from: `read_arrow(${escaped})` };
    case "csv":
      return { header: "", from: `read_csv_auto(${escaped})` };
    case "tsv":
      return { header: "", from: `read_csv_auto(${escaped}, delim = '\\t')` };
    case "jsonl":
    case "json":
      return { header: "", from: `read_json_auto(${escaped})` };
    case "duckdb":
      return {
        header: `-- Database: ${sanitizeSqlComment(path)}\n`,
        from: quoteQualifiedTable(table, "duckdb"),
      };
    case "sqlite":
      return {
        header: `-- SQLite database: ${sanitizeSqlComment(path)} (ATTACH ${sanitizeSqlComment(escaped)} AS db (TYPE sqlite, READ_ONLY); USE db;)\n`,
        from: quoteIdent(table ?? "data"),
      };
    case "mysql":
      return {
        header: `-- MySQL connection: ${sanitizeSqlComment(path)}\n`,
        from: quoteIdent(table ?? "data"),
      };
    case "postgres":
      return {
        header: `-- Postgres connection: ${sanitizeSqlComment(path)}\n`,
        from: quoteQualifiedTable(table, "postgres"),
      };
    case "xlsx":
      return {
        header: "",
        from: table
          ? `read_xlsx(${escaped}, sheet = ${escapeSqlString(table)}, empty_as_varchar = true)`
          : `read_xlsx(${escaped}, empty_as_varchar = true)`,
      };
    default:
      return { header: "", from: `read_csv_auto(${escaped})` };
  }
}

function buildPinnedSelect(
  columns: readonly string[],
  excludeExtras: readonly string[] = []
): string {
  const uniqueCols: string[] = [];
  const seen = new Set<string>();
  for (const col of columns) {
    if (!seen.has(col)) {
      seen.add(col);
      uniqueCols.push(col);
    }
  }

  if (uniqueCols.length === 0) {
    return excludeExtras.length > 0
      ? `* EXCLUDE (${excludeExtras.join(", ")})`
      : "*";
  }

  const pinned = uniqueCols.map(quoteIdent).join(", ");
  const excluded = [...uniqueCols.map(quoteIdent), ...excludeExtras].join(", ");
  return `${pinned}, * EXCLUDE (${excluded})`;
}

/**
 * Generate a DuckDB SQL query for an individual DripGrep match.
 * Returns `null` for search-only formats or metadata matches.
 */
export function generateMatchSql(opts: {
  path: string;
  archivePath?: readonly string[];
  format: DataFormat;
  table?: string | null;
  match: MatchEvent;
}): SqlQueryResult | null {
  if (!getFormatCapabilities(opts.format).duckdbQueryable) {
    return null;
  }
  const { match } = opts;
  if (match.kind === "metadata") {
    return null;
  }
  const archiveSource = resolveArchiveSource(
    opts.path,
    opts.format,
    opts.archivePath
  );
  if (!archiveSource) {
    return null;
  }
  const { sourcePath, headerPrefix } = archiveSource;

  const effectiveTable = match.table ?? opts.table;

  if (match.kind === "table") {
    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      false
    );
    return {
      sql: `${headerPrefix}${header}SELECT *\nFROM ${from}\nLIMIT 100;`,
      approximate: false,
      truncated: false,
    };
  }

  if (match.kind === "schema") {
    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      false
    );
    const selectList = buildPinnedSelect([match.column]);
    return {
      sql: `${headerPrefix}${header}SELECT ${selectList}\nFROM ${from}\nLIMIT 100;`,
      approximate: false,
      truncated: false,
    };
  }

  if (isRemoteDbFormat(opts.format)) {
    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      false
    );
    const selectList = buildPinnedSelect([match.column]);
    const predicate = buildTypedEqPredicate(match.column, match.value, true, false);
    return {
      sql: `${headerPrefix}${header}SELECT ${selectList}\nFROM ${from}\nWHERE ${predicate}\nLIMIT 200;`,
      approximate: false,
      truncated: false,
    };
  }

  if (!isValidRowIndex(match.row)) {
    return null;
  }

  const { header, from } = buildSourceClause(
    sourcePath,
    opts.format,
    effectiveTable,
    opts.format === "parquet"
  );

  if (opts.format === "parquet") {
    const selectList = buildPinnedSelect([match.column], ["file_row_number"]);
    return {
      sql: `${headerPrefix}${header}SELECT file_row_number AS _row, ${selectList}\nFROM ${from}\nWHERE file_row_number = ${match.row};`,
      approximate: false,
      truncated: false,
    };
  }

  const selectList = buildPinnedSelect([match.column]);
  return {
    sql: `${headerPrefix}${header}SELECT row_number() OVER () - 1 AS _row, ${selectList}\nFROM ${from}\nQUALIFY _row = ${match.row};`,
    approximate: false,
    truncated: false,
  };
}

/**
 * Generate a DuckDB SQL query covering a file's matched rows (exact row-ID filter)
 * or an uncapped pattern filter across hit columns (`mode: "full_filter"`).
 */
export function generateFileSql(opts: {
  path: string;
  archivePath?: readonly string[];
  format: DataFormat;
  table?: string | null;
  matches: readonly MatchEvent[];
  truncated: boolean;
  pattern: string;
  useRegex: boolean;
  matchCase: boolean;
  matchWholeWord?: boolean;
  mode?: "exact" | "full_filter";
  searchMode?: "pattern" | "where";
  whereValue?: string;
}): SqlQueryResult | null {
  if (!getFormatCapabilities(opts.format).duckdbQueryable) {
    return null;
  }
  const archiveSource = resolveArchiveSource(
    opts.path,
    opts.format,
    opts.archivePath
  );
  if (!archiveSource) {
    return null;
  }
  const { sourcePath, headerPrefix } = archiveSource;

  const valueMatches = opts.matches.filter(
    (m): m is Extract<MatchEvent, { kind: "value" }> => m.kind === "value"
  );
  const schemaMatches = opts.matches.filter(
    (m): m is Extract<MatchEvent, { kind: "schema" }> => m.kind === "schema"
  );
  const tableMatches = opts.matches.filter(
    (m): m is Extract<MatchEvent, { kind: "table" }> => m.kind === "table"
  );

  const hitColumns: string[] = [];
  const valueColumns: string[] = [];
  const seenCols = new Set<string>();
  const seenValueCols = new Set<string>();
  for (const m of valueMatches) {
    if (!seenValueCols.has(m.column)) {
      seenValueCols.add(m.column);
      valueColumns.push(m.column);
    }
    if (!seenCols.has(m.column)) {
      seenCols.add(m.column);
      hitColumns.push(m.column);
    }
  }
  for (const m of schemaMatches) {
    if (!seenCols.has(m.column)) {
      seenCols.add(m.column);
      hitColumns.push(m.column);
    }
  }
  const filterColumns = valueColumns.length > 0 ? valueColumns : hitColumns;

  const effectiveTable =
    valueMatches[0]?.table ??
    schemaMatches[0]?.table ??
    tableMatches[0]?.table ??
    opts.table;

  const uniqueRows = Array.from(
    new Set(valueMatches.map((m) => m.row).filter(isValidRowIndex))
  ).sort((a, b) => a - b);

  // Schema-only file hit: emit plain SELECT * on empty-query browse or table-only match,
  // or pin matched columns first when filtering by pattern/column.
  if (uniqueRows.length === 0) {
    if (hitColumns.length === 0 && tableMatches.length === 0) {
      return null;
    }
    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      false
    );
    const isUnfilteredBrowse =
      (opts.searchMode ?? "pattern") !== "where" && !opts.pattern.trim();
    const selectList = isUnfilteredBrowse ? "*" : buildPinnedSelect(hitColumns);
    return {
      sql: `${headerPrefix}${header}SELECT ${selectList}\nFROM ${from}\nLIMIT 100;`,
      approximate: false,
      truncated: false,
    };
  }

  if (isRemoteDbFormat(opts.format)) {
    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      false
    );
    const selectList = buildPinnedSelect(hitColumns);
    if (opts.searchMode === "where") {
      const rawVal = opts.whereValue ?? valueMatches[0]?.value ?? "";
      const predicates = filterColumns.map((col) =>
        buildTypedEqPredicate(col, rawVal, opts.matchCase)
      );
      return {
        sql: `${headerPrefix}${header}SELECT ${selectList}\nFROM ${from}\nWHERE ${predicates.join("\n   OR ")}\nLIMIT 200;`,
        approximate: false,
        truncated: false,
      };
    }

    const byCol = new Map<string, string[]>();
    for (const m of valueMatches) {
      let vals = byCol.get(m.column);
      if (!vals) {
        vals = [];
        byCol.set(m.column, vals);
      }
      if (!vals.includes(m.value)) {
        vals.push(m.value);
      }
    }
    const predicates: string[] = [];
    let inListTruncated = false;
    for (const [col, vals] of byCol.entries()) {
      const qCol = quoteIdent(col);
      if (vals.length === 1) {
        predicates.push(buildTypedEqPredicate(col, vals[0], true, false));
      } else {
        if (vals.length > 50) {
          inListTruncated = true;
        }
        const capped = vals.slice(0, 50);
        const allNumeric = capped.every((v) => STRICT_NUMERIC_RE.test(v));
        const list = capped
          .map((v) => (allNumeric ? v : escapeSqlString(v)))
          .join(", ");
        predicates.push(`${qCol} IN (${list})`);
      }
    }
    const inTruncComment = inListTruncated
      ? "-- Note: IN list capped at first 50 distinct matched values per column.\n"
      : "";
    return {
      sql: `${headerPrefix}${header}${inTruncComment}SELECT ${selectList}\nFROM ${from}\nWHERE ${predicates.join("\n   OR ")}\nLIMIT 200;`,
      approximate: false,
      truncated: opts.truncated || inListTruncated,
      ...(inListTruncated
        ? {
            warning:
              "SQL IN list capped at the first 50 distinct matched values per column.",
          }
        : {}),
    };
  }

  const mode = opts.mode ?? "exact";

  if (mode === "exact") {
    const rowList = uniqueRows.join(", ");
    const truncComment = opts.truncated
      ? `-- Note: capped at first ${uniqueRows.length} matched row${uniqueRows.length === 1 ? "" : "s"} from DripGrep.\n`
      : "";
    const warning = opts.truncated
      ? `Copied SQL for the first ${uniqueRows.length} matched rows (file results were capped by maxMatchesPerFile).`
      : undefined;

    const { header, from } = buildSourceClause(
      sourcePath,
      opts.format,
      effectiveTable,
      opts.format === "parquet"
    );

    if (opts.format === "parquet") {
      const selectList = buildPinnedSelect(hitColumns, ["file_row_number"]);
      return {
        sql: `${headerPrefix}${header}${truncComment}SELECT file_row_number AS _row, ${selectList}\nFROM ${from}\nWHERE file_row_number IN (${rowList});`,
        approximate: false,
        truncated: opts.truncated,
        warning,
      };
    }

    const selectList = buildPinnedSelect(hitColumns);
    return {
      sql: `${headerPrefix}${header}${truncComment}SELECT row_number() OVER () - 1 AS _row, ${selectList}\nFROM ${from}\nQUALIFY _row IN (${rowList});`,
      approximate: false,
      truncated: opts.truncated,
      warning,
    };
  }

  // mode === "full_filter"
  const { header, from } = buildSourceClause(
    sourcePath,
    opts.format,
    effectiveTable,
    false
  );
  const selectList = buildPinnedSelect(hitColumns);
  const hasNested = valueMatches.some((m) => Boolean(m.field_path));

  if (opts.searchMode === "where") {
    const rawVal = opts.whereValue ?? "";
    const hasGlob = rawVal.includes("*") || rawVal.includes("?");
    const predicates = filterColumns.map((col) => {
      const expr = `CAST(${quoteIdent(col)} AS VARCHAR)`;
      if (hasGlob) {
        const likePat = rawVal
          .replace(/\\/g, "\\\\")
          .replace(/%/g, "\\%")
          .replace(/_/g, "\\_")
          .replace(/\*/g, "%")
          .replace(/\?/g, "_");
        return opts.matchCase
          ? `${expr} LIKE ${escapeSqlString(likePat)} ESCAPE '\\'`
          : `${expr} ILIKE ${escapeSqlString(likePat)} ESCAPE '\\'`;
      }
      return opts.matchCase
        ? `${expr} = ${escapeSqlString(rawVal)}`
        : `lower(${expr}) = lower(${escapeSqlString(rawVal)})`;
    });
    const nestedComment = hasNested
      ? "-- Note: nested column values are matched via CAST(... AS VARCHAR).\n"
      : "";
    return {
      sql: `${headerPrefix}${header}${nestedComment}SELECT ${selectList}\nFROM ${from}\nWHERE ${predicates.join("\n   OR ")};`,
      approximate: hasNested,
      truncated: false,
      warning: hasNested
        ? "Copied full-file predicate (nested columns are cast to VARCHAR)."
        : undefined,
    };
  }

  const escapeRegexForRe2 = (text: string): string =>
    text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const useRegexFilter = opts.useRegex || Boolean(opts.matchWholeWord);
  const effectiveRegex = opts.matchWholeWord
    ? `\\b(?:${opts.useRegex ? opts.pattern : escapeRegexForRe2(opts.pattern)})\\b`
    : opts.pattern;
  const escapedPattern = escapeSqlString(useRegexFilter ? effectiveRegex : opts.pattern);

  const predicates = filterColumns.map((col) => {
    const expr = `CAST(${quoteIdent(col)} AS VARCHAR)`;
    if (useRegexFilter) {
      return opts.matchCase
        ? `regexp_matches(${expr}, ${escapedPattern})`
        : `regexp_matches(${expr}, ${escapedPattern}, 'i')`;
    }
    return opts.matchCase
      ? `contains(${expr}, ${escapedPattern})`
      : `contains(lower(${expr}), lower(${escapedPattern}))`;
  });

  const whereClause = predicates.join("\n   OR ");

  if (useRegexFilter) {
    const comment =
      "-- Approximate full-file filter: DuckDB uses RE2 regexp_matches(),\n" +
      "-- which may differ from dripgrep (Rust regex) on Unicode classes (\\w, \\b) or nested types.\n";
    return {
      sql: `${headerPrefix}${header}${comment}SELECT ${selectList}\nFROM ${from}\nWHERE ${whereClause};`,
      approximate: true,
      truncated: false,
      warning:
        "Copied approximate DuckDB regex query (DuckDB RE2 may differ slightly from dripgrep's Rust regex).",
    };
  }

  const nestedComment = hasNested
    ? "-- Note: nested column values are matched via CAST(... AS VARCHAR).\n"
    : "";
  return {
    sql: `${headerPrefix}${header}${nestedComment}SELECT ${selectList}\nFROM ${from}\nWHERE ${whereClause};`,
    approximate: hasNested,
    truncated: false,
    warning: hasNested
      ? "Copied full-file literal filter (nested columns are cast to VARCHAR)."
      : undefined,
  };
}
