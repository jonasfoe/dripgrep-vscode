export type DataFormat = "parquet" | "arrow_ipc";

export type SearchScope = "all" | "schema" | "values";

export interface MatchSpan {
  start: number;
  end: number;
}

export interface FileStats {
  schema_matches: number;
  value_matches: number;
  rows_scanned: number;
  columns_scanned: number;
}

export interface BeginEvent {
  type: "begin";
  path: string;
  format: DataFormat;
}

export interface SchemaMatchEvent {
  type: "match";
  path: string;
  table: string | null;
  kind: "schema";
  column: string;
  data_type: string;
  spans: MatchSpan[];
}

export interface ValueMatchEvent {
  type: "match";
  path: string;
  table: string | null;
  kind: "value";
  row: number;
  column: string;
  value: string;
  spans: MatchSpan[];
}

export type MatchEvent = SchemaMatchEvent | ValueMatchEvent;

export interface WarningEvent {
  type: "warning";
  path: string;
  message: string;
}

export interface EndEvent {
  type: "end";
  path: string;
  stats: FileStats;
}

export type SearchEvent = BeginEvent | MatchEvent | WarningEvent | EndEvent;

export interface SearchRequest {
  searchId: number;
  pattern: string;
  matchCase: boolean;
  useRegex: boolean;
  scope: SearchScope;
  columns: string;
  folderFilter: string;
  respectGitignore: boolean;
}

export interface OpenResultPayload {
  path: string;
  table?: string | null;
  row?: number;
  column?: string;
  pattern?: string;
}

export type WebviewToHostMessage =
  | { type: "ready" }
  | { type: "search"; request: SearchRequest }
  | { type: "cancel"; searchId: number }
  | { type: "openResult"; target: OpenResultPayload }
  | { type: "openFile"; path: string };

export interface InitDefaults {
  respectGitignore: boolean;
  maxMatchesPerFile: number;
}

export type HostToWebviewMessage =
  | {
      type: "init";
      defaults: InitDefaults;
      binaryAvailable: boolean;
      binaryInfo: string;
    }
  | {
      type: "setFolder";
      folder: string;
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
