import { computeFormatFilters, DEFAULT_FORMAT_SPECS } from "../shared/formats";
import type {
  DataFormat,
  DbProviderStatus,
  DbSourceConnectionInfo,
  FormatSpec,
  MatchEvent,
  SearchMode,
  SearchScope,
  WarningEvent,
} from "../shared/types";

export interface FileResultGroup {
  path: string;
  archivePath?: string[];
  format: DataFormat;
  displayName?: string;
  displayDetail?: string;
  matches: MatchEvent[];
  collapsed: boolean;
  collapsedTables: Set<string>;
  done: boolean;
  truncated: boolean;
  containerEl: HTMLElement | null;
  matchListEl: HTMLElement | null;
  countBadgeEl: HTMLElement | null;
  renderedCount: number;
  renderedTruncated: boolean;
  renderedTableGrouped: boolean;
}

export interface PersistedWebviewState {
  mode: SearchMode;
  pattern: string;
  whereColumn: string;
  whereValue: string;
  matchCase: boolean;
  matchWholeWord: boolean;
  useRegex: boolean;
  scope: SearchScope;
  columns: string;
  folderFilter: string;
  fileGlobs: string;
  respectGitignore: boolean;
  searchHidden: boolean;
  noText: boolean;
  allTypes: boolean;
  searchZip: boolean;
  maxMatchesPerFile: number;
  filtersExpanded: boolean;
  excludedFormats: string[];
  excludedDbConnections: string[];
}

export interface WebviewState {
  nextSearchId: number;
  activeSearchId: number;
  searching: boolean;
  mode: SearchMode;
  pattern: string;
  whereColumn: string;
  whereValue: string;
  matchCase: boolean;
  matchWholeWord: boolean;
  useRegex: boolean;
  scope: SearchScope;
  columns: string;
  folderFilter: string;
  fileGlobs: string;
  respectGitignore: boolean;
  defaultRespectGitignore: boolean;
  searchHidden: boolean;
  defaultSearchHidden: boolean;
  noText: boolean;
  allTypes: boolean;
  defaultAllTypes: boolean;
  searchZip: boolean;
  defaultSearchZip: boolean;
  formats: FormatSpec[];
  excludedFormats: Set<string>;
  dbStatus: DbProviderStatus;
  excludedDbConnections: Set<string>;
  pendingDbQuery: boolean;
  formatsPopoutOpen: boolean;
  filtersExpanded: boolean;
  warningsExpanded: boolean;
  openSqlPopoutFile: string | null;
  openSqlPopoutKey: string | null;
  maxMatchesPerFile: number;
  defaultMaxMatchesPerFile: number;
  hasWorkspace: boolean;
  binaryAvailable: boolean;
  binaryInfo: string;
  files: Map<string, FileResultGroup>;
  fileOrder: string[];
  warnings: WarningEvent[];
  totalMatches: number;
  filesSearched: number;
  durationMs: number | null;
  errorMessage: string;
}

export function createInitialWebviewState(): WebviewState {
  return {
    nextSearchId: 1,
    activeSearchId: 0,
    searching: false,
    mode: "pattern",
    pattern: "",
    whereColumn: "",
    whereValue: "",
    matchCase: false,
    matchWholeWord: false,
    useRegex: true,
    scope: "all",
    columns: "",
    folderFilter: "",
    fileGlobs: "",
    respectGitignore: false,
    defaultRespectGitignore: false,
    searchHidden: false,
    defaultSearchHidden: false,
    noText: false,
    allTypes: false,
    defaultAllTypes: false,
    searchZip: false,
    defaultSearchZip: false,
    formats: [...DEFAULT_FORMAT_SPECS],
    excludedFormats: new Set<string>(["json"]),
    dbStatus: { installed: false, connections: [] },
    excludedDbConnections: new Set<string>(),
    pendingDbQuery: false,
    formatsPopoutOpen: false,
    filtersExpanded: false,
    warningsExpanded: false,
    openSqlPopoutFile: null,
    openSqlPopoutKey: null,
    maxMatchesPerFile: 200,
    defaultMaxMatchesPerFile: 200,
    hasWorkspace: true,
    binaryAvailable: true,
    binaryInfo: "",
    files: new Map<string, FileResultGroup>(),
    fileOrder: [],
    warnings: [],
    totalMatches: 0,
    filesSearched: 0,
    durationMs: null,
    errorMessage: "",
  };
}

export function serializePersistedState(
  state: WebviewState
): PersistedWebviewState {
  return {
    mode: state.mode,
    pattern: state.pattern,
    whereColumn: state.whereColumn,
    whereValue: state.whereValue,
    matchCase: state.matchCase,
    matchWholeWord: state.matchWholeWord,
    useRegex: state.useRegex,
    scope: state.scope,
    columns: state.columns,
    folderFilter: state.folderFilter,
    fileGlobs: state.fileGlobs,
    respectGitignore: state.respectGitignore,
    searchHidden: state.searchHidden,
    noText: state.noText,
    allTypes: state.allTypes,
    searchZip: state.searchZip,
    maxMatchesPerFile: state.maxMatchesPerFile,
    filtersExpanded: state.filtersExpanded,
    excludedFormats: [...state.excludedFormats],
    excludedDbConnections: [...state.excludedDbConnections],
  };
}

export function applyPersistedState(
  state: WebviewState,
  saved: Partial<PersistedWebviewState> | undefined
): boolean {
  if (!saved || typeof saved !== "object") {
    return false;
  }
  if (saved.mode === "pattern" || saved.mode === "where") {
    state.mode = saved.mode;
  }
  if (typeof saved.pattern === "string") state.pattern = saved.pattern;
  if (typeof saved.whereColumn === "string") state.whereColumn = saved.whereColumn;
  if (typeof saved.whereValue === "string") state.whereValue = saved.whereValue;
  if (typeof saved.matchCase === "boolean") state.matchCase = saved.matchCase;
  if (typeof saved.matchWholeWord === "boolean") {
    state.matchWholeWord = saved.matchWholeWord;
  }
  if (typeof saved.useRegex === "boolean") state.useRegex = saved.useRegex;
  if (
    saved.scope === "all" ||
    saved.scope === "schema" ||
    saved.scope === "values" ||
    saved.scope === "metadata"
  ) {
    state.scope = saved.scope;
  }
  if (typeof saved.columns === "string") state.columns = saved.columns;
  if (typeof saved.folderFilter === "string") {
    state.folderFilter = saved.folderFilter;
  }
  if (typeof saved.fileGlobs === "string") state.fileGlobs = saved.fileGlobs;
  if (typeof saved.respectGitignore === "boolean") {
    state.respectGitignore = saved.respectGitignore;
  }
  if (typeof saved.searchHidden === "boolean") {
    state.searchHidden = saved.searchHidden;
  }
  if (typeof saved.noText === "boolean") state.noText = saved.noText;
  if (typeof saved.allTypes === "boolean") state.allTypes = saved.allTypes;
  if (typeof saved.searchZip === "boolean") state.searchZip = saved.searchZip;
  if (
    typeof saved.maxMatchesPerFile === "number" &&
    saved.maxMatchesPerFile > 0
  ) {
    state.maxMatchesPerFile = saved.maxMatchesPerFile;
  }
  if (typeof saved.filtersExpanded === "boolean") {
    state.filtersExpanded = saved.filtersExpanded;
  }
  if (Array.isArray(saved.excludedFormats)) {
    state.excludedFormats = new Set(saved.excludedFormats);
  }
  if (Array.isArray(saved.excludedDbConnections)) {
    state.excludedDbConnections = new Set(saved.excludedDbConnections);
  }
  return true;
}

export function getEnabledDbConnections(
  state: WebviewState
): DbSourceConnectionInfo[] {
  return state.dbStatus.connections.filter(
    (c) => !state.excludedDbConnections.has(c.id)
  );
}

export function isDbOnlyMode(state: WebviewState): boolean {
  return (
    computeFormatFilters(state.formats, [...state.excludedFormats])
      .noneSelected && getEnabledDbConnections(state).length > 0
  );
}

export function isUsingDefaultFormats(state: WebviewState): boolean {
  if (state.noText) return false;
  return state.formats.every((f) =>
    f.defaultEnabled
      ? !state.excludedFormats.has(f.id)
      : state.excludedFormats.has(f.id)
  );
}

export function isLocalBlockedByNoWorkspace(state: WebviewState): boolean {
  return (
    !state.hasWorkspace &&
    !state.folderFilter.trim() &&
    getEnabledDbConnections(state).length === 0
  );
}

export function hasActiveQuery(state: WebviewState): boolean {
  if (state.mode === "where") {
    return Boolean(state.whereColumn.trim()) && state.whereValue !== "";
  }
  return state.scope === "schema" || Boolean(state.pattern);
}
