import type { DbProviderStatus } from "../dbSourceProtocol";

export type { DbProviderStatus, DbSourceConnectionInfo } from "../dbSourceProtocol";

export type DataFormat =
  | "parquet"
  | "arrow_ipc"
  | "duckdb"
  | "csv"
  | "tsv"
  | "jsonl"
  | "json"
  | "sqlite"
  | "xlsx"
  | "mysql"
  | "postgres"
  | "hdf5"
  | "zarr"
  | "vcf"
  | "bcf"
  | "bam"
  | "cram"
  | "gtf"
  | "bed"
  | (string & {});

export interface FormatSpec {
  id: string;
  label: string;
  aliases?: string[];
  extensions: string[];
  hasPlainText: boolean;
  defaultEnabled: boolean;
}

export type SearchScope = "all" | "schema" | "values" | "metadata";

export type SearchMode = "pattern" | "where";

export interface MatchSpan {
  start: number;
  end: number;
}

export interface FileStats {
  schema_matches: number;
  value_matches: number;
  metadata_matches?: number;
  rows_scanned: number;
  columns_scanned: number;
}

export type WarningCode =
  | "encrypted"
  | "compressed_archive_skipped"
  | "member_too_large"
  | "archive_depth_exceeded"
  | "depth_truncated"
  | "locked"
  | "permission_denied"
  | "unsupported_format"
  | "excluded_by_filter"
  | "corrupt"
  | (string & {});

export interface BeginEvent {
  type: "begin";
  path: string;
  archive_path?: string[];
  format: DataFormat;
  displayName?: string;
  displayDetail?: string;
}

export interface TableMatchEvent {
  type: "match";
  path: string;
  archive_path?: string[];
  table: string | null;
  kind: "table";
  object_type: "table" | "sheet" | (string & {});
  spans: MatchSpan[];
}

export interface SchemaMatchEvent {
  type: "match";
  path: string;
  archive_path?: string[];
  table: string | null;
  kind: "schema";
  column: string;
  field_path?: string;
  data_type: string;
  spans: MatchSpan[];
}

export interface ValueMatchEvent {
  type: "match";
  path: string;
  archive_path?: string[];
  table: string | null;
  kind: "value";
  row: number;
  column: string;
  field_path?: string;
  value: string;
  spans: MatchSpan[];
}

export interface MetadataMatchEvent {
  type: "match";
  path: string;
  archive_path?: string[];
  table: string | null;
  kind: "metadata";
  key: string;
  value: string;
  key_spans?: MatchSpan[];
  spans: MatchSpan[];
}

export type MatchEvent =
  | TableMatchEvent
  | SchemaMatchEvent
  | ValueMatchEvent
  | MetadataMatchEvent;

export interface WarningEvent {
  type: "warning";
  path: string;
  archive_path?: string[];
  code?: WarningCode;
  message: string;
}

export interface EndEvent {
  type: "end";
  path: string;
  archive_path?: string[];
  stats: FileStats;
}

export interface SummaryEvent {
  type: "summary";
  files_scanned: number;
  matches?: number;
  rows_scanned?: number;
  warnings: number;
  scanned_by_format: Record<string, number>;
  skipped: {
    opt_in_json: number;
    compressed_archives: number;
    compressed_members: number;
    filtered: number;
    unsupported?: Record<string, number>;
  };
}

export type SearchEvent = BeginEvent | MatchEvent | WarningEvent | EndEvent;

export interface SearchRequest {
  searchId: number;
  mode?: SearchMode;
  pattern: string;
  whereColumn?: string;
  whereValue?: string;
  matchCase: boolean;
  matchWholeWord?: boolean;
  useRegex: boolean;
  scope: SearchScope;
  columns: string;
  folderFilter: string;
  fileGlobs?: string;
  respectGitignore: boolean;
  searchHidden?: boolean;
  noText?: boolean;
  allTypes?: boolean;
  searchZip?: boolean;
  maxMatchesPerFile?: number;
  includeTypes?: string[];
  excludeTypes?: string[];
  enabledDbConnections?: string[];
  skipLocalFiles?: boolean;
  trigger?: "debounce" | "immediate";
}

export interface OpenResultPayload {
  path: string;
  archivePath?: string[];
  format: DataFormat;
  kind: "table" | "schema" | "value" | "metadata";
  table?: string | null;
  row?: number;
  column?: string;
  fieldPath?: string;
  value?: string;
  where?: {
    column: string;
    value: string;
    matchCase?: boolean;
  };
  pattern?: string;
  useRegex?: boolean;
  matchCase?: boolean;
}

export type WebviewToHostMessage =
  | { type: "ready" }
  | { type: "search"; request: SearchRequest }
  | { type: "cancel"; searchId: number }
  | { type: "openResult"; target: OpenResultPayload }
  | {
      type: "openFileMatches";
      path: string;
      archivePath?: string[];
      format: DataFormat;
      table?: string | null;
      matches: MatchEvent[];
      truncated: boolean;
      sqlMode?: "exact" | "full_filter";
      searchMode?: SearchMode;
      pattern: string;
      whereColumn?: string;
      whereValue?: string;
      useRegex: boolean;
      matchCase: boolean;
      matchWholeWord?: boolean;
    }
  | {
      type: "copySql";
      scope: "match" | "file";
      path: string;
      archivePath?: string[];
      format: DataFormat;
      table?: string | null;
      matches: MatchEvent[];
      truncated: boolean;
      mode: "exact" | "full_filter";
      searchMode?: SearchMode;
      pattern: string;
      whereColumn?: string;
      whereValue?: string;
      useRegex: boolean;
      matchCase: boolean;
      matchWholeWord?: boolean;
    }
  | { type: "copyText"; text: string; label: string }
  | { type: "openFile"; path: string }
  | { type: "openFolder" }
  | { type: "addDbConnection" }
  | { type: "manageDbConnections" }
  | { type: "installDbExtension" }
  | { type: "openDbConnection"; uri: string; format: DataFormat };

export interface InitDefaults {
  respectGitignore: boolean;
  searchHidden: boolean;
  maxMatchesPerFile: number;
  noText: boolean;
  allTypes: boolean;
  searchZip: boolean;
  excludeFormats: string[];
  formats: FormatSpec[];
}

export type HostToWebviewMessage =
  | {
      type: "init";
      defaults: InitDefaults;
      hasWorkspace: boolean;
      binaryAvailable: boolean;
      binaryInfo: string;
      dbStatus: DbProviderStatus;
    }
  | {
      type: "workspaceChanged";
      hasWorkspace: boolean;
    }
  | {
      type: "binaryStatusUpdated";
      binaryAvailable: boolean;
      binaryInfo: string;
      formats?: FormatSpec[];
    }
  | {
      type: "dbSourcesUpdated";
      dbStatus: DbProviderStatus;
    }
  | {
      type: "setFolder";
      folder: string;
    }
  | {
      type: "setWhereQuery";
      column: string;
      value: string;
    }
  | {
      type: "setSchemaQuery";
      pattern: string;
    }
  | {
      type: "focusInput";
    }
  | {
      type: "searchStarted";
      searchId: number;
    }
  | {
      type: "searchEvents";
      searchId: number;
      events: SearchEvent[];
    }
  | {
      type: "searchFinished";
      searchId: number;
      exitCode: number | null;
      durationMs: number;
      cancelled: boolean;
      stderr: string;
    }
  | {
      type: "searchError";
      searchId: number;
      message: string;
    };
