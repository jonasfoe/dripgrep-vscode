export interface FormatCapabilities {
  /** Whether DuckDB can query this format directly for DripView & SQL generation. */
  duckdbQueryable: boolean;
  /** Short badge label shown in the DripGrep UI. */
  label: string;
}

const FORMAT_CAPABILITIES: Record<string, FormatCapabilities> = {
  parquet: { duckdbQueryable: true, label: "parquet" },
  vortex: { duckdbQueryable: true, label: "vortex" },
  arrow_ipc: { duckdbQueryable: true, label: "arrow" },
  duckdb: { duckdbQueryable: true, label: "duckdb" },
  csv: { duckdbQueryable: true, label: "csv" },
  tsv: { duckdbQueryable: true, label: "tsv" },
  jsonl: { duckdbQueryable: true, label: "jsonl" },
  json: { duckdbQueryable: true, label: "json" },
  sqlite: { duckdbQueryable: true, label: "sqlite" },
  xlsx: { duckdbQueryable: true, label: "xlsx" },
  mysql: { duckdbQueryable: true, label: "mysql" },
  postgres: { duckdbQueryable: true, label: "postgres" },
  h5ad: { duckdbQueryable: false, label: "h5ad" },
  zarr: { duckdbQueryable: false, label: "zarr" },
  vcf: { duckdbQueryable: false, label: "vcf" },
  bcf: { duckdbQueryable: false, label: "bcf" },
  bam: { duckdbQueryable: false, label: "bam" },
  cram: { duckdbQueryable: false, label: "cram" },
  gtf: { duckdbQueryable: false, label: "gtf" },
  bed: { duckdbQueryable: false, label: "bed" },
};

/**
 * Return capability metadata for a `dripgrep` format identifier.
 * Unknown/domain formats default to search-only (`duckdbQueryable: false`).
 */
export function getFormatCapabilities(format: string): FormatCapabilities {
  return (
    FORMAT_CAPABILITIES[format] ?? {
      duckdbQueryable: false,
      label: format.replace(/_/g, " "),
    }
  );
}
