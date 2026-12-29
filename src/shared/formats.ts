import type { DataFormat, FormatSpec } from "./types";

/**
 * Return `true` when `format` represents a live remote SQL database source.
 */
export function isRemoteDbFormat(format: DataFormat): boolean {
  return format === "mysql" || format === "postgres";
}

/**
 * Fallback format specs used if an older `dripgrep` binary lacks `--type-list`.
 * Keeping this in a pure TypeScript module lets both the Node extension host
 * and the browser webview share `computeFormatFilters` without bundling Node built-ins.
 */
export const DEFAULT_FORMAT_SPECS: readonly FormatSpec[] = [
  {
    id: "parquet",
    label: "Parquet",
    aliases: ["pq"],
    extensions: [".parquet", ".geoparquet"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "arrow_ipc",
    label: "Arrow / IPC",
    aliases: ["arrow", "feather", "ipc"],
    extensions: [".arrow", ".arrows", ".ipc", ".feather"],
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
    id: "tsv",
    label: "TSV",
    aliases: [],
    extensions: [".tsv", ".tsv.gz", ".tsv.zst"],
    hasPlainText: true,
    defaultEnabled: true,
  },
  {
    id: "jsonl",
    label: "JSONL",
    aliases: ["ndjson"],
    extensions: [
      ".jsonl",
      ".ndjson",
      ".jsonl.gz",
      ".ndjson.gz",
      ".jsonl.zst",
      ".ndjson.zst",
    ],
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
    id: "sqlite",
    label: "SQLite",
    aliases: ["sqlite3", "db"],
    extensions: [".sqlite", ".sqlite3", ".db"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "xlsx",
    label: "Excel",
    aliases: ["excel"],
    extensions: [".xlsx"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "duckdb",
    label: "DuckDB",
    aliases: ["ddb"],
    extensions: [".duckdb", ".ddb", ".db"],
    hasPlainText: false,
    defaultEnabled: true,
  },
  {
    id: "hdf5",
    label: "HDF5",
    aliases: ["h5", "h5ad", "h5mu", "loom", "nc", "netcdf"],
    extensions: [".h5", ".hdf5", ".h5ad", ".h5mu", ".loom", ".nc"],
    hasPlainText: false,
    defaultEnabled: true,
  },
];

export interface ComputedFormatFilters {
  includeTypes: string[];
  excludeTypes: string[];
  noneSelected: boolean;
}

/**
 * Compute minimal `-t` / `-T` CLI flags from the discovered format list and
 * the user's currently excluded format IDs.
 *
 * When any off-by-default format (such as `json`) is enabled, we emit `-t` for
 * all currently checked formats so `dripgrep` enables it alongside the rest.
 * Otherwise we emit `-T` only for checked-off default-enabled formats so future
 * formats stay enabled automatically.
 */
export function computeFormatFilters(
  formats: readonly FormatSpec[],
  excludedIds: readonly string[]
): ComputedFormatFilters {
  const excludedSet = new Set(excludedIds);
  const enabled = formats.filter((f) => !excludedSet.has(f.id));
  if (enabled.length === 0) {
    return { includeTypes: [], excludeTypes: [], noneSelected: true };
  }

  const includesNonDefault = enabled.some((f) => !f.defaultEnabled);
  if (includesNonDefault) {
    return {
      includeTypes: enabled.map((f) => f.id),
      excludeTypes: [],
      noneSelected: false,
    };
  }

  const excludeTypes = formats
    .filter((f) => f.defaultEnabled && excludedSet.has(f.id))
    .map((f) => f.id);

  return {
    includeTypes: [],
    excludeTypes,
    noneSelected: false,
  };
}
