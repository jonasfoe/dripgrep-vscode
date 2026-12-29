import { getFormatCapabilities } from "../capabilities";
import { computeFormatFilters, DEFAULT_FORMAT_SPECS } from "../shared/formats";
import {
  collapseOneLayer,
  expandOneLayer,
  getTreeFoldCapabilities,
  type FoldableGroup,
} from "../shared/treeFold";
import type {
  DataFormat,
  DbProviderStatus,
  DbSourceConnectionInfo,
  FormatSpec,
  HostToWebviewMessage,
  MatchEvent,
  MatchSpan,
  SearchEvent,
  SearchMode,
  SearchScope,
  WarningEvent,
  WebviewToHostMessage,
} from "../shared/types";
import { isZipfsQueryableArchive } from "../sqlGenerator";
import { fileResultKey } from "../viewerProtocol";

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};

interface FileResultGroup {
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

interface PersistedWebviewState {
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

const vscode = acquireVsCodeApi();
const pendingDirtyFiles = new Set<string>();
let pendingWarningsRender = false;
let pendingStatusRender = false;
let renderRafId: number | null = null;
let didRestoreWebviewState = false;

const state = {
  nextSearchId: 1,
  activeSearchId: 0,
  searching: false,
  mode: "pattern" as SearchMode,
  pattern: "",
  whereColumn: "",
  whereValue: "",
  matchCase: false,
  matchWholeWord: false,
  useRegex: true,
  scope: "all" as SearchScope,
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
  formats: [...DEFAULT_FORMAT_SPECS] as FormatSpec[],
  excludedFormats: new Set<string>(["json"]),
  dbStatus: { installed: false, connections: [] } as DbProviderStatus,
  excludedDbConnections: new Set<string>(),
  pendingDbQuery: false,
  formatsPopoutOpen: false,
  filtersExpanded: false,
  warningsExpanded: false,
  openSqlPopoutFile: null as string | null,
  openSqlPopoutKey: null as string | null,
  maxMatchesPerFile: 200,
  defaultMaxMatchesPerFile: 200,
  hasWorkspace: true,
  binaryAvailable: true,
  binaryInfo: "",
  files: new Map<string, FileResultGroup>(),
  fileOrder: [] as string[],
  warnings: [] as WarningEvent[],
  totalMatches: 0,
  filesSearched: 0,
  durationMs: null as number | null,
  errorMessage: "",
};

let debounceTimer: number | null = null;

// --- DOM Construction ---

const app = document.getElementById("app")!;

const controlsEl = el("div", "controls");

// Mode switcher (Text / Regex vs Col : Value)
const modeRow = el("div", "mode-row");
const modeTabs = el("div", "mode-tabs");
modeTabs.setAttribute("role", "tablist");
modeTabs.setAttribute("aria-label", "Search mode");
const patternModeBtn = document.createElement("button");
patternModeBtn.type = "button";
patternModeBtn.className = "mode-tab active";
patternModeBtn.textContent = "Text / Regex";
patternModeBtn.setAttribute("role", "tab");
patternModeBtn.setAttribute("aria-selected", "true");

const whereModeBtn = document.createElement("button");
whereModeBtn.type = "button";
whereModeBtn.className = "mode-tab";
whereModeBtn.textContent = "Col : Value";
whereModeBtn.setAttribute("role", "tab");
whereModeBtn.setAttribute("aria-selected", "false");

modeTabs.append(patternModeBtn, whereModeBtn);
modeRow.appendChild(modeTabs);

// Search input row + Aa / .* toggles (plus split Col : Value input)
const searchRow = el("div", "search-row");
const inputWrap = el("div", "input-wrap");
const searchInput = document.createElement("input");
searchInput.type = "text";
searchInput.className = "search-input";
searchInput.placeholder = "Search data (schema & text values)";
searchInput.setAttribute("aria-label", "Search data pattern");

const matchCaseBtn = toggleButton("Aa", "Match Case", false);
const wholeWordBtn = toggleButton("Ab", "Match Whole Word (-w)", false);
const regexBtn = toggleButton(".*", "Use Regular Expression", true);
const toggleGroup = el("div", "input-toggles");
toggleGroup.append(matchCaseBtn, wholeWordBtn, regexBtn);

inputWrap.append(searchInput, toggleGroup);

const whereWrap = el("div", "where-wrap hidden");
const whereColInput = document.createElement("input");
whereColInput.type = "text";
whereColInput.className = "where-col-input";
whereColInput.placeholder = "column (e.g. user_id*)";
whereColInput.setAttribute("aria-label", "Column glob");

const whereColon = el("span", "where-colon", ":");

const whereValInput = document.createElement("input");
whereValInput.type = "text";
whereValInput.className = "where-val-input";
whereValInput.placeholder = "value (e.g. 1000)";
whereValInput.setAttribute("aria-label", "Typed value");

const whereMatchCaseBtn = toggleButton("Aa", "Match Case (string values)", false);
whereWrap.append(whereColInput, whereColon, whereValInput, whereMatchCaseBtn);

const filterToggleBtn = document.createElement("button");
filterToggleBtn.type = "button";
filterToggleBtn.className = "icon-btn";
filterToggleBtn.title = "Toggle Search Filters";
filterToggleBtn.setAttribute("aria-label", "Toggle search filters");
filterToggleBtn.setAttribute("aria-expanded", "false");
filterToggleBtn.textContent = "⋯";

searchRow.append(inputWrap, whereWrap, filterToggleBtn);

// Scope pills (All / Schema / Values) or Col:Value hint
const scopeRow = el("div", "scope-row");
const scopeGroup = el("div", "scope-pills");
scopeGroup.setAttribute("role", "radiogroup");
scopeGroup.setAttribute("aria-label", "Search scope");
const scopeButtons = new Map<SearchScope, HTMLButtonElement>();
for (const [scope, label] of [
  ["all", "All"],
  ["schema", "Schema"],
  ["values", "Values"],
  ["metadata", "Meta"],
] as const) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = scope === state.scope ? "scope-pill active" : "scope-pill";
  btn.textContent = label;
  btn.setAttribute("role", "radio");
  btn.setAttribute("aria-checked", String(scope === state.scope));
  btn.addEventListener("click", () => {
    state.scope = scope;
    updateScopeButtons();
    saveWebviewState();
    triggerSearchImmediate();
  });
  scopeButtons.set(scope, btn);
  scopeGroup.appendChild(btn);
}

const whereHintEl = el(
  "span",
  "where-hint hidden",
  "Typed match (numbers, bools, strings) · * glob on column"
);

const scopeRight = el("div", "scope-right");
const formatsBtn = document.createElement("button");
formatsBtn.type = "button";
formatsBtn.className = "formats-btn";
formatsBtn.textContent = "Formats ▾";
formatsBtn.title = "Choose searchable data file formats";
formatsBtn.setAttribute("aria-haspopup", "dialog");
formatsBtn.setAttribute("aria-expanded", "false");

const cancelBtn = document.createElement("button");
cancelBtn.type = "button";
cancelBtn.className = "cancel-btn hidden";
cancelBtn.textContent = "Cancel";
cancelBtn.addEventListener("click", () => {
  cancelSearch();
});

scopeRight.append(formatsBtn, cancelBtn);
scopeRow.append(scopeGroup, whereHintEl, scopeRight);

const formatsPopout = el("div", "formats-popout hidden");
formatsPopout.setAttribute("role", "dialog");
formatsPopout.setAttribute("aria-label", "Data formats and database connections");

// Collapsible Filters section
const filtersPanel = el("div", "filters-panel hidden");

const columnsField = el("label", "filter-field");
columnsField.appendChild(el("span", "filter-label", "columns to include (comma-separated)"));
const columnsInput = document.createElement("input");
columnsInput.type = "text";
columnsInput.className = "filter-input";
columnsInput.placeholder = "e.g. email, first_name";
columnsField.appendChild(columnsInput);

const folderField = el("label", "filter-field");
folderField.appendChild(el("span", "filter-label", "folder / path to include"));
const folderInput = document.createElement("input");
folderInput.type = "text";
folderInput.className = "filter-input";
folderInput.placeholder = "e.g. data/ or testdata/userdata1.parquet";
folderField.appendChild(folderInput);

const globField = el("label", "filter-field");
globField.appendChild(
  el("span", "filter-label", "files / globs to include or exclude (-g)")
);
const globInput = document.createElement("input");
globInput.type = "text";
globInput.className = "filter-input";
globInput.placeholder = "e.g. *.parquet, !*backup*";
globField.appendChild(globInput);

const maxMatchesField = el("label", "filter-field");
maxMatchesField.appendChild(
  el("span", "filter-label", "max matches per file (-m)")
);
const maxMatchesInput = document.createElement("input");
maxMatchesInput.type = "number";
maxMatchesInput.min = "1";
maxMatchesInput.step = "50";
maxMatchesInput.className = "filter-input";
maxMatchesInput.value = String(state.maxMatchesPerFile);
maxMatchesField.appendChild(maxMatchesInput);

const allTypesLabel = el("label", "checkbox-row");
allTypesLabel.title =
  "Search numbers, booleans, dates, and DuckDB VARIANT values (--all-types)";
const allTypesCheckbox = document.createElement("input");
allTypesCheckbox.type = "checkbox";
allTypesLabel.append(
  allTypesCheckbox,
  document.createTextNode("Search non-text values (numbers, bools, dates)")
);

const searchZipLabel = el("label", "checkbox-row");
searchZipLabel.title =
  "Search inside compressed archives (Deflate/Zstd/encrypted .zip, .tar.gz/.tgz, .tar.zst/.tzst, .tar.bz2, .tar.xz, .7z) (-z / --search-zip)";
const searchZipCheckbox = document.createElement("input");
searchZipCheckbox.type = "checkbox";
searchZipLabel.append(
  searchZipCheckbox,
  document.createTextNode("Search compressed archives (-z)")
);

const gitignoreLabel = el("label", "checkbox-row");
const gitignoreCheckbox = document.createElement("input");
gitignoreCheckbox.type = "checkbox";
gitignoreLabel.append(gitignoreCheckbox, document.createTextNode("Respect .gitignore"));

const hiddenLabel = el("label", "checkbox-row");
hiddenLabel.title =
  "Also search hidden files and dot-directories like .cache or .dvc (skips .git) (--hidden)";
const hiddenCheckbox = document.createElement("input");
hiddenCheckbox.type = "checkbox";
hiddenLabel.append(hiddenCheckbox, document.createTextNode("Search hidden files (--hidden)"));

filtersPanel.append(
  columnsField,
  folderField,
  globField,
  maxMatchesField,
  allTypesLabel,
  searchZipLabel,
  gitignoreLabel,
  hiddenLabel
);

controlsEl.append(modeRow, searchRow, scopeRow, formatsPopout, filtersPanel);

// Status & banner area
const bannerEl = el("div", "banner hidden");
const statusBar = el("div", "status-bar");
const statusText = el("span", "status-text");
statusText.setAttribute("role", "status");
statusText.setAttribute("aria-live", "polite");
statusBar.appendChild(statusText);
const dbModeHintEl = el("div", "db-mode-hint hidden");

const warningsBox = el("div", "warnings-box hidden");
const resultsEl = el("div", "results");

app.append(controlsEl, bannerEl, statusBar, dbModeHintEl, warningsBox, resultsEl);

// --- Event Listeners ---

function saveWebviewState(): void {
  const payload: PersistedWebviewState = {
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
  vscode.setState(payload);
}

function restoreWebviewState(): boolean {
  const saved = vscode.getState<Partial<PersistedWebviewState>>();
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
  if (typeof saved.matchWholeWord === "boolean") state.matchWholeWord = saved.matchWholeWord;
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
  if (typeof saved.folderFilter === "string") state.folderFilter = saved.folderFilter;
  if (typeof saved.fileGlobs === "string") state.fileGlobs = saved.fileGlobs;
  if (typeof saved.respectGitignore === "boolean") state.respectGitignore = saved.respectGitignore;
  if (typeof saved.searchHidden === "boolean") state.searchHidden = saved.searchHidden;
  if (typeof saved.noText === "boolean") state.noText = saved.noText;
  if (typeof saved.allTypes === "boolean") state.allTypes = saved.allTypes;
  if (typeof saved.searchZip === "boolean") state.searchZip = saved.searchZip;
  if (typeof saved.maxMatchesPerFile === "number" && saved.maxMatchesPerFile > 0) {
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

  const isWhere = state.mode === "where";
  patternModeBtn.classList.toggle("active", !isWhere);
  whereModeBtn.classList.toggle("active", isWhere);
  patternModeBtn.setAttribute("aria-selected", String(!isWhere));
  whereModeBtn.setAttribute("aria-selected", String(isWhere));
  inputWrap.classList.toggle("hidden", isWhere);
  whereWrap.classList.toggle("hidden", !isWhere);
  scopeGroup.classList.toggle("hidden", isWhere);
  whereHintEl.classList.toggle("hidden", !isWhere);
  allTypesLabel.classList.toggle("hidden", isWhere);

  searchInput.value = state.pattern;
  whereColInput.value = state.whereColumn;
  whereValInput.value = state.whereValue;
  columnsInput.value = state.columns;
  folderInput.value = state.folderFilter;
  globInput.value = state.fileGlobs;
  maxMatchesInput.value = String(state.maxMatchesPerFile);
  gitignoreCheckbox.checked = state.respectGitignore;
  hiddenCheckbox.checked = state.searchHidden;
  allTypesCheckbox.checked = state.allTypes;
  searchZipCheckbox.checked = state.searchZip;

  for (const btn of [matchCaseBtn, whereMatchCaseBtn]) {
    btn.classList.toggle("active", state.matchCase);
    btn.setAttribute("aria-pressed", String(state.matchCase));
  }
  wholeWordBtn.classList.toggle("active", state.matchWholeWord);
  wholeWordBtn.setAttribute("aria-pressed", String(state.matchWholeWord));
  regexBtn.classList.toggle("active", state.useRegex);
  regexBtn.setAttribute("aria-pressed", String(state.useRegex));

  filtersPanel.classList.toggle("hidden", !state.filtersExpanded);
  filterToggleBtn.classList.toggle("active", state.filtersExpanded);
  filterToggleBtn.setAttribute("aria-expanded", String(state.filtersExpanded));
  return true;
}

function setSearchMode(mode: SearchMode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  const isWhere = mode === "where";
  patternModeBtn.classList.toggle("active", !isWhere);
  whereModeBtn.classList.toggle("active", isWhere);
  patternModeBtn.setAttribute("aria-selected", String(!isWhere));
  whereModeBtn.setAttribute("aria-selected", String(isWhere));
  inputWrap.classList.toggle("hidden", isWhere);
  whereWrap.classList.toggle("hidden", !isWhere);
  scopeGroup.classList.toggle("hidden", isWhere);
  whereHintEl.classList.toggle("hidden", !isWhere);
  allTypesLabel.classList.toggle("hidden", isWhere);
  updateFilterToggleIndicator();
  saveWebviewState();
  if (isWhere) {
    whereColInput.focus();
  } else {
    searchInput.focus();
  }
  triggerSearchImmediate();
}

patternModeBtn.addEventListener("click", () => setSearchMode("pattern"));
whereModeBtn.addEventListener("click", () => setSearchMode("where"));

searchInput.addEventListener("input", () => {
  state.pattern = searchInput.value;
  saveWebviewState();
  scheduleSearch();
});

searchInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    triggerSearchImmediate();
  } else if (ev.key === "Escape") {
    ev.preventDefault();
    if (state.searching) {
      cancelSearch();
    }
  }
});

whereColInput.addEventListener("input", () => {
  state.whereColumn = whereColInput.value;
  saveWebviewState();
  scheduleSearch();
});

whereColInput.addEventListener("keydown", (ev) => {
  if (ev.key === ":") {
    ev.preventDefault();
    whereValInput.focus();
    whereValInput.select();
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    triggerSearchImmediate();
  } else if (ev.key === "Escape" && state.searching) {
    ev.preventDefault();
    cancelSearch();
  }
});

whereValInput.addEventListener("input", () => {
  state.whereValue = whereValInput.value;
  saveWebviewState();
  scheduleSearch();
});

whereValInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Backspace" && whereValInput.value === "") {
    ev.preventDefault();
    whereColInput.focus();
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    triggerSearchImmediate();
  } else if (ev.key === "Escape" && state.searching) {
    ev.preventDefault();
    cancelSearch();
  }
});

function toggleMatchCase(): void {
  state.matchCase = !state.matchCase;
  for (const btn of [matchCaseBtn, whereMatchCaseBtn]) {
    btn.classList.toggle("active", state.matchCase);
    btn.setAttribute("aria-pressed", String(state.matchCase));
  }
  saveWebviewState();
  triggerSearchImmediate();
}

matchCaseBtn.addEventListener("click", toggleMatchCase);
whereMatchCaseBtn.addEventListener("click", toggleMatchCase);

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (
    state.formatsPopoutOpen &&
    !target?.closest(".formats-popout") &&
    !target?.closest(".formats-btn")
  ) {
    closeFormatsPopout(false);
  }
  if (
    state.openSqlPopoutFile &&
    !target?.closest(".sql-popout") &&
    !target?.closest(".sql-popout-trigger")
  ) {
    closeSqlPopout(false);
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    if (state.formatsPopoutOpen) {
      closeFormatsPopout(true);
    }
    if (state.openSqlPopoutFile) {
      closeSqlPopout(true);
    }
  }
});

formatsBtn.addEventListener("click", () => {
  state.formatsPopoutOpen = !state.formatsPopoutOpen;
  if (state.formatsPopoutOpen) {
    renderFormatsPopout();
  }
  formatsPopout.classList.toggle("hidden", !state.formatsPopoutOpen);
  updateFormatsButton();
});

wholeWordBtn.addEventListener("click", () => {
  state.matchWholeWord = !state.matchWholeWord;
  wholeWordBtn.classList.toggle("active", state.matchWholeWord);
  wholeWordBtn.setAttribute("aria-pressed", String(state.matchWholeWord));
  saveWebviewState();
  triggerSearchImmediate();
});

regexBtn.addEventListener("click", () => {
  state.useRegex = !state.useRegex;
  regexBtn.classList.toggle("active", state.useRegex);
  regexBtn.setAttribute("aria-pressed", String(state.useRegex));
  saveWebviewState();
  triggerSearchImmediate();
});

filterToggleBtn.addEventListener("click", () => {
  state.filtersExpanded = !state.filtersExpanded;
  filtersPanel.classList.toggle("hidden", !state.filtersExpanded);
  filterToggleBtn.classList.toggle("active", state.filtersExpanded);
  filterToggleBtn.setAttribute("aria-expanded", String(state.filtersExpanded));
  saveWebviewState();
});

columnsInput.addEventListener("input", () => {
  state.columns = columnsInput.value;
  updateFilterToggleIndicator();
  saveWebviewState();
  scheduleSearch();
});

folderInput.addEventListener("input", () => {
  state.folderFilter = folderInput.value;
  updateFilterToggleIndicator();
  renderBanner();
  saveWebviewState();
  scheduleSearch();
});

globInput.addEventListener("input", () => {
  state.fileGlobs = globInput.value;
  updateFilterToggleIndicator();
  saveWebviewState();
  scheduleSearch();
});

maxMatchesInput.addEventListener("input", () => {
  const parsed = Number.parseInt(maxMatchesInput.value, 10);
  state.maxMatchesPerFile =
    Number.isFinite(parsed) && parsed > 0
      ? parsed
      : state.defaultMaxMatchesPerFile;
  updateFilterToggleIndicator();
  saveWebviewState();
  scheduleSearch();
});

allTypesCheckbox.addEventListener("change", () => {
  state.allTypes = allTypesCheckbox.checked;
  updateFilterToggleIndicator();
  saveWebviewState();
  triggerSearchImmediate();
});

searchZipCheckbox.addEventListener("change", () => {
  state.searchZip = searchZipCheckbox.checked;
  updateFilterToggleIndicator();
  saveWebviewState();
  triggerSearchImmediate();
});

gitignoreCheckbox.addEventListener("change", () => {
  state.respectGitignore = gitignoreCheckbox.checked;
  updateFilterToggleIndicator();
  saveWebviewState();
  triggerSearchImmediate();
});

hiddenCheckbox.addEventListener("change", () => {
  state.searchHidden = hiddenCheckbox.checked;
  updateFilterToggleIndicator();
  saveWebviewState();
  triggerSearchImmediate();
});

window.addEventListener("message", (ev: MessageEvent<HostToWebviewMessage>) => {
  handleHostMessage(ev.data);
});

vscode.postMessage({ type: "ready" });
renderStatus();
renderResultsEmptyHint();

// --- Search Control ---

function getEnabledDbConnections(): DbSourceConnectionInfo[] {
  return state.dbStatus.connections.filter(
    (c) => !state.excludedDbConnections.has(c.id)
  );
}

function scheduleSearch(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    runSearch("debounce");
  }, 250);
}

function triggerSearchImmediate(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  runSearch("immediate");
}

function hasActiveQuery(): boolean {
  if (state.mode === "where") {
    return Boolean(state.whereColumn.trim()) && state.whereValue !== "";
  }
  return state.scope === "schema" || Boolean(state.pattern);
}

function runSearch(trigger: "debounce" | "immediate" = "immediate"): void {
  const searchId = state.nextSearchId++;
  state.activeSearchId = searchId;
  state.errorMessage = "";
  state.pendingDbQuery = false;
  resetResults();

  if (!hasActiveQuery()) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    renderResultsEmptyHint();
    return;
  }

  const fmtFilters = computeFormatFilters(state.formats, [
    ...state.excludedFormats,
  ]);
  const enabledDb = getEnabledDbConnections();
  const enabledDbIds = enabledDb.map((c) => c.id);

  if (fmtFilters.noneSelected && enabledDbIds.length === 0) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    resultsEl.replaceChildren(
      el(
        "div",
        "empty-hint",
        "No formats or databases selected — enable at least one source in Formats ▾."
      )
    );
    return;
  }

  if (
    fmtFilters.noneSelected &&
    enabledDbIds.length > 0 &&
    state.mode === "pattern" &&
    (state.scope === "values" || state.scope === "metadata")
  ) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    const hint = el("div", "empty-hint");
    hint.appendChild(
      document.createTextNode(
        "Live DBs do not search Values or Meta in Text mode. "
      )
    );
    const schemaBtn = document.createElement("button");
    schemaBtn.type = "button";
    schemaBtn.className = "formats-link-btn";
    schemaBtn.textContent = "Switch to Schema";
    schemaBtn.addEventListener("click", () => {
      state.scope = "schema";
      updateScopeButtons();
      saveWebviewState();
      triggerSearchImmediate();
    });
    const whereBtn = document.createElement("button");
    whereBtn.type = "button";
    whereBtn.className = "formats-link-btn";
    whereBtn.textContent = "Switch to Col : Value";
    whereBtn.addEventListener("click", () => setSearchMode("where"));
    hint.append(schemaBtn, document.createTextNode(" · "), whereBtn);
    resultsEl.replaceChildren(hint);
    return;
  }

  const willQueryDb =
    enabledDbIds.length > 0 &&
    (state.mode !== "where" || trigger === "immediate");
  state.pendingDbQuery =
    state.mode === "where" &&
    enabledDbIds.length > 0 &&
    trigger === "debounce";

  if (fmtFilters.noneSelected && !willQueryDb) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    resultsEl.replaceChildren(
      el(
        "div",
        "empty-hint",
        "Press Enter or click Query DBs to search enabled database connections."
      )
    );
    return;
  }

  state.searching = true;
  renderStatus();

  vscode.postMessage({
    type: "search",
    request: {
      searchId,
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
      includeTypes: fmtFilters.includeTypes,
      excludeTypes: fmtFilters.excludeTypes,
      enabledDbConnections: enabledDbIds,
      skipLocalFiles: fmtFilters.noneSelected,
      trigger,
    },
  });
}

function cancelSearch(): void {
  if (!state.searching) return;
  state.searching = false;
  state.pendingDbQuery = false;
  vscode.postMessage({ type: "cancel", searchId: state.activeSearchId });
  renderStatus();
}

function flushPendingRender(): void {
  if (renderRafId !== null) {
    window.cancelAnimationFrame(renderRafId);
    renderRafId = null;
  }
  if (pendingDirtyFiles.size > 0) {
    const keys = [...pendingDirtyFiles];
    pendingDirtyFiles.clear();
    for (const groupKey of keys) {
      renderOrUpdateFileGroup(groupKey);
    }
  }
  if (pendingWarningsRender) {
    pendingWarningsRender = false;
    renderWarnings();
  }
  if (pendingStatusRender) {
    pendingStatusRender = false;
    renderStatus();
  }
}

function scheduleRenderFlush(): void {
  if (renderRafId !== null) return;
  renderRafId = window.requestAnimationFrame(() => {
    renderRafId = null;
    flushPendingRender();
  });
}

function resetResults(): void {
  if (renderRafId !== null) {
    window.cancelAnimationFrame(renderRafId);
    renderRafId = null;
  }
  pendingDirtyFiles.clear();
  pendingWarningsRender = false;
  pendingStatusRender = false;
  state.files.clear();
  state.fileOrder = [];
  state.warnings = [];
  state.openSqlPopoutFile = null;
  state.openSqlPopoutKey = null;
  state.totalMatches = 0;
  state.filesSearched = 0;
  state.durationMs = null;
  warningsBox.classList.add("hidden");
  warningsBox.replaceChildren();
  resultsEl.replaceChildren();
}

// --- Host Messages ---

function applyDbStatus(dbStatus: DbProviderStatus, resetExcluded: boolean): void {
  const prevKnown = new Set(state.dbStatus.connections.map((c) => c.id));
  state.dbStatus = dbStatus;
  if (resetExcluded) {
    state.excludedDbConnections = new Set(
      dbStatus.connections.filter((c) => !c.defaultEnabled).map((c) => c.id)
    );
  } else {
    const validIds = new Set(dbStatus.connections.map((c) => c.id));
    for (const id of [...state.excludedDbConnections]) {
      if (!validIds.has(id)) {
        state.excludedDbConnections.delete(id);
      }
    }
    for (const conn of dbStatus.connections) {
      if (!prevKnown.has(conn.id) && !conn.defaultEnabled) {
        state.excludedDbConnections.add(conn.id);
      }
    }
  }
  updateFormatsButton();
  if (state.formatsPopoutOpen) {
    renderFormatsPopout();
  }
}

function handleHostMessage(msg: HostToWebviewMessage): void {
  switch (msg.type) {
    case "init": {
      state.defaultRespectGitignore = msg.defaults.respectGitignore;
      state.defaultSearchHidden = msg.defaults.searchHidden;
      state.defaultMaxMatchesPerFile = msg.defaults.maxMatchesPerFile;
      state.defaultAllTypes = msg.defaults.allTypes;
      state.defaultSearchZip = msg.defaults.searchZip;
      state.formats =
        msg.defaults.formats.length > 0
          ? msg.defaults.formats
          : [...DEFAULT_FORMAT_SPECS];
      didRestoreWebviewState = restoreWebviewState();
      if (!didRestoreWebviewState) {
        state.respectGitignore = msg.defaults.respectGitignore;
        state.searchHidden = msg.defaults.searchHidden;
        state.maxMatchesPerFile = msg.defaults.maxMatchesPerFile;
        state.noText = msg.defaults.noText;
        state.allTypes = msg.defaults.allTypes;
        state.searchZip = msg.defaults.searchZip;
        state.excludedFormats = new Set(msg.defaults.excludeFormats);
        gitignoreCheckbox.checked = msg.defaults.respectGitignore;
        hiddenCheckbox.checked = msg.defaults.searchHidden;
        maxMatchesInput.value = String(msg.defaults.maxMatchesPerFile);
        allTypesCheckbox.checked = msg.defaults.allTypes;
        searchZipCheckbox.checked = msg.defaults.searchZip;
      } else {
        const validFormats = new Set(state.formats.map((f) => f.id));
        for (const id of [...state.excludedFormats]) {
          if (!validFormats.has(id)) {
            state.excludedFormats.delete(id);
          }
        }
      }
      state.hasWorkspace = msg.hasWorkspace;
      state.binaryAvailable = msg.binaryAvailable;
      state.binaryInfo = msg.binaryInfo;
      applyDbStatus(msg.dbStatus, !didRestoreWebviewState);
      updateFilterToggleIndicator();
      updateScopeButtons();
      renderBanner();
      renderStatus();
      saveWebviewState();
      break;
    }

    case "workspaceChanged": {
      state.hasWorkspace = msg.hasWorkspace;
      renderBanner();
      renderStatus();
      if (msg.hasWorkspace && hasActiveQuery()) {
        triggerSearchImmediate();
      }
      break;
    }

    case "binaryStatusUpdated": {
      state.binaryAvailable = msg.binaryAvailable;
      state.binaryInfo = msg.binaryInfo;
      if (msg.formats && msg.formats.length > 0) {
        state.formats = msg.formats;
      }
      if (
        msg.binaryAvailable &&
        /dripgrep|binary/i.test(state.errorMessage)
      ) {
        state.errorMessage = "";
      }
      updateFormatsButton();
      renderBanner();
      renderStatus();
      break;
    }

    case "dbSourcesUpdated": {
      applyDbStatus(msg.dbStatus, false);
      renderBanner();
      break;
    }

    case "setFolder": {
      state.folderFilter = msg.folder;
      folderInput.value = msg.folder;
      updateFilterToggleIndicator();
      if (!state.filtersExpanded) {
        state.filtersExpanded = true;
        filtersPanel.classList.remove("hidden");
        filterToggleBtn.classList.add("active");
        filterToggleBtn.setAttribute("aria-expanded", "true");
      }
      saveWebviewState();
      renderBanner();
      renderStatus();
      if (hasActiveQuery()) {
        triggerSearchImmediate();
      }
      break;
    }

    case "setWhereQuery": {
      state.mode = "where";
      patternModeBtn.classList.remove("active");
      whereModeBtn.classList.add("active");
      patternModeBtn.setAttribute("aria-selected", "false");
      whereModeBtn.setAttribute("aria-selected", "true");
      inputWrap.classList.add("hidden");
      whereWrap.classList.remove("hidden");
      scopeGroup.classList.add("hidden");
      whereHintEl.classList.remove("hidden");
      allTypesLabel.classList.add("hidden");
      updateFilterToggleIndicator();
      state.whereColumn = msg.column;
      state.whereValue = msg.value;
      whereColInput.value = msg.column;
      whereValInput.value = msg.value;
      saveWebviewState();
      if (!msg.column) {
        whereColInput.focus();
      } else {
        whereValInput.focus();
      }
      if (hasActiveQuery()) {
        triggerSearchImmediate();
      } else {
        renderStatus();
        renderResultsEmptyHint();
      }
      break;
    }

    case "setSchemaQuery": {
      state.mode = "pattern";
      patternModeBtn.classList.add("active");
      whereModeBtn.classList.remove("active");
      patternModeBtn.setAttribute("aria-selected", "true");
      whereModeBtn.setAttribute("aria-selected", "false");
      inputWrap.classList.remove("hidden");
      whereWrap.classList.add("hidden");
      scopeGroup.classList.remove("hidden");
      whereHintEl.classList.add("hidden");
      allTypesLabel.classList.remove("hidden");
      state.scope = "schema";
      updateScopeButtons();
      state.useRegex = false;
      regexBtn.classList.toggle("active", false);
      regexBtn.setAttribute("aria-pressed", "false");
      state.matchWholeWord = false;
      wholeWordBtn.classList.toggle("active", false);
      wholeWordBtn.setAttribute("aria-pressed", "false");
      state.pattern = msg.pattern;
      searchInput.value = msg.pattern;
      updateFilterToggleIndicator();
      saveWebviewState();
      searchInput.focus();
      triggerSearchImmediate();
      break;
    }

    case "focusInput": {
      if (state.mode === "where") {
        whereColInput.focus();
        whereColInput.select();
      } else {
        searchInput.focus();
        searchInput.select();
      }
      break;
    }

    case "searchStarted": {
      if (msg.searchId !== state.activeSearchId) return;
      state.searching = true;
      renderStatus();
      break;
    }

    case "searchEvents": {
      if (msg.searchId !== state.activeSearchId) return;
      applyEvents(msg.events);
      break;
    }

    case "searchFinished": {
      if (msg.searchId !== state.activeSearchId) return;
      flushPendingRender();
      state.searching = false;
      state.durationMs = msg.durationMs;
      if (msg.exitCode === 2 && msg.stderr) {
        state.errorMessage = msg.stderr;
      }
      renderBanner();
      renderStatus();
      if (state.totalMatches === 0 && !state.errorMessage && hasActiveQuery()) {
        if (isLocalBlockedByNoWorkspace()) {
          renderResultsEmptyHint();
        } else {
          renderNoMatches();
        }
      }
      break;
    }

    case "searchError": {
      if (msg.searchId !== state.activeSearchId) return;
      flushPendingRender();
      state.searching = false;
      state.errorMessage = msg.message;
      renderBanner();
      renderStatus();
      break;
    }
  }
}

function applyEvents(events: SearchEvent[]): void {
  for (const event of events) {
    switch (event.type) {
      case "begin": {
        state.filesSearched += 1;
        const key = fileResultKey(event.path, event.archive_path);
        const existing = state.files.get(key);
        if (!existing) {
          state.files.set(key, {
            path: event.path,
            archivePath: event.archive_path,
            format: event.format,
            displayName: event.displayName,
            displayDetail: event.displayDetail,
            matches: [],
            collapsed: false,
            collapsedTables: new Set<string>(),
            done: false,
            truncated: false,
            containerEl: null,
            matchListEl: null,
            countBadgeEl: null,
            renderedCount: 0,
            renderedTruncated: false,
            renderedTableGrouped: false,
          });
        } else {
          existing.format = event.format;
          if (event.displayName) existing.displayName = event.displayName;
          if (event.displayDetail) existing.displayDetail = event.displayDetail;
        }
        break;
      }

      case "match": {
        const key = fileResultKey(event.path, event.archive_path);
        let group = state.files.get(key);
        if (!group) {
          group = {
            path: event.path,
            archivePath: event.archive_path,
            format: "parquet",
            matches: [],
            collapsed: false,
            collapsedTables: new Set<string>(),
            done: false,
            truncated: false,
            containerEl: null,
            matchListEl: null,
            countBadgeEl: null,
            renderedCount: 0,
            renderedTruncated: false,
            renderedTableGrouped: false,
          };
          state.files.set(key, group);
        }
        if (group.matches.length === 0) {
          state.fileOrder.push(key);
        }
        group.matches.push(event);
        state.totalMatches += 1;
        pendingDirtyFiles.add(key);
        break;
      }

      case "end": {
        const key = fileResultKey(event.path, event.archive_path);
        const group = state.files.get(key);
        if (group) {
          group.done = true;
          const totalInFile =
            event.stats.schema_matches +
            event.stats.value_matches +
            (event.stats.metadata_matches ?? 0);
          if (totalInFile >= state.maxMatchesPerFile) {
            group.truncated = true;
            pendingDirtyFiles.add(key);
          }
        }
        break;
      }

      case "warning": {
        state.warnings.push(event);
        pendingWarningsRender = true;
        break;
      }
    }
  }

  pendingStatusRender = true;
  scheduleRenderFlush();
}

// --- Rendering ---

function updateFilterToggleIndicator(): void {
  const hasActive =
    Boolean(state.columns.trim()) ||
    Boolean(state.folderFilter.trim()) ||
    Boolean(state.fileGlobs.trim()) ||
    state.respectGitignore !== state.defaultRespectGitignore ||
    state.searchHidden !== state.defaultSearchHidden ||
    (state.mode !== "where" && state.allTypes !== state.defaultAllTypes) ||
    state.searchZip !== state.defaultSearchZip ||
    state.maxMatchesPerFile !== state.defaultMaxMatchesPerFile;
  filterToggleBtn.classList.toggle("has-active-filters", hasActive);
}

function isDbOnlyMode(): boolean {
  return (
    computeFormatFilters(state.formats, [...state.excludedFormats]).noneSelected &&
    getEnabledDbConnections().length > 0
  );
}

function updateScopeButtons(): void {
  const dbOnly = isDbOnlyMode();
  for (const [scope, btn] of scopeButtons.entries()) {
    const active = scope === state.scope;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
    const dbUnavailable = dbOnly && (scope === "values" || scope === "metadata");
    btn.classList.toggle("db-unavailable", dbUnavailable);
    btn.title = dbUnavailable
      ? "Local file formats are disabled — live DBs search schemas in Text mode or rows in Col : Value mode"
      : "";
  }
  switch (state.scope) {
    case "schema":
      searchInput.placeholder = "Filter schema columns (leave empty to list all)";
      break;
    case "values":
      searchInput.placeholder = "Search cell values (regex or text)";
      break;
    case "metadata":
      searchInput.placeholder = "Search file & container metadata";
      break;
    default:
      searchInput.placeholder = "Search data (schema & text values)";
      break;
  }
  renderDbModeHint();
}

function isUsingDefaultFormats(): boolean {
  if (state.noText) return false;
  return state.formats.every((f) =>
    f.defaultEnabled
      ? !state.excludedFormats.has(f.id)
      : state.excludedFormats.has(f.id)
  );
}

function updateFormatsButton(): void {
  const enabledCount = state.formats.filter(
    (f) => !state.excludedFormats.has(f.id)
  ).length;
  const enabledDbCount = getEnabledDbConnections().length;
  const isDefault = isUsingDefaultFormats();
  const dbSuffix = enabledDbCount > 0 ? ` + ${enabledDbCount} DB` : "";

  formatsBtn.textContent = isDefault
    ? `Formats${dbSuffix} ▾`
    : `Formats: ${enabledCount}/${state.formats.length}${state.noText ? " · binary" : ""}${dbSuffix} ▾`;
  formatsBtn.classList.toggle(
    "active",
    !isDefault || enabledDbCount > 0 || state.formatsPopoutOpen
  );
  formatsBtn.setAttribute("aria-expanded", String(state.formatsPopoutOpen));
  updateScopeButtons();
}

function closeFormatsPopout(restoreFocus = false): void {
  if (!state.formatsPopoutOpen) return;
  state.formatsPopoutOpen = false;
  formatsPopout.classList.add("hidden");
  updateFormatsButton();
  if (restoreFocus) {
    formatsBtn.focus();
  }
}

function renderFormatsPopout(): void {
  formatsPopout.replaceChildren();

  const header = el("div", "formats-popout-header");
  header.appendChild(el("span", "formats-popout-title", "Data formats"));

  const quick = el("div", "formats-quick-actions");
  const defaultsLink = document.createElement("button");
  defaultsLink.type = "button";
  defaultsLink.className = "formats-link-btn";
  defaultsLink.textContent = "Defaults";
  defaultsLink.addEventListener("click", () => {
    state.excludedFormats = new Set(
      state.formats.filter((f) => !f.defaultEnabled).map((f) => f.id)
    );
    state.noText = false;
    updateFormatsButton();
    renderFormatsPopout();
    triggerSearchImmediate();
  });

  const allLink = document.createElement("button");
  allLink.type = "button";
  allLink.className = "formats-link-btn";
  allLink.textContent = "All";
  allLink.addEventListener("click", () => {
    state.excludedFormats.clear();
    state.noText = false;
    updateFormatsButton();
    renderFormatsPopout();
    triggerSearchImmediate();
  });

  const noneLink = document.createElement("button");
  noneLink.type = "button";
  noneLink.className = "formats-link-btn";
  noneLink.textContent = "None";
  noneLink.addEventListener("click", () => {
    state.excludedFormats = new Set(state.formats.map((f) => f.id));
    updateFormatsButton();
    renderFormatsPopout();
    triggerSearchImmediate();
  });

  quick.append(defaultsLink, allLink, noneLink);
  header.appendChild(quick);
  formatsPopout.appendChild(header);

  const list = el("div", "formats-list");
  for (const spec of state.formats) {
    const row = el("label", "checkbox-row format-opt-row");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !state.excludedFormats.has(spec.id);
    cb.addEventListener("change", () => {
      if (cb.checked) {
        state.excludedFormats.delete(spec.id);
      } else {
        state.excludedFormats.add(spec.id);
      }
      updateFormatsButton();
      triggerSearchImmediate();
    });
    const extsText = spec.extensions.join(", ");
    row.title = extsText ? `${spec.label} (${extsText})` : spec.label;
    const labelSpan = el("span", "format-opt-label", spec.label);
    const extsSpan = el("span", "format-opt-exts", extsText);
    row.append(cb, labelSpan, extsSpan);
    list.appendChild(row);
  }
  formatsPopout.appendChild(list);

  const footer = el("div", "formats-popout-footer");
  const noTextLabel = el("label", "checkbox-row format-opt-row");
  noTextLabel.title =
    "Skip text-based formats (CSV, TSV, JSONL, JSON), including .gz/.zst streams and archived copies — search binary formats only";
  const noTextCb = document.createElement("input");
  noTextCb.type = "checkbox";
  noTextCb.checked = state.noText;
  noTextCb.addEventListener("change", () => {
    state.noText = noTextCb.checked;
    updateFormatsButton();
    triggerSearchImmediate();
  });
  noTextLabel.append(
    noTextCb,
    el("span", "format-opt-label", "Skip text formats (--no-text)"),
    el("span", "format-opt-exts", "binary formats only")
  );
  footer.appendChild(noTextLabel);
  formatsPopout.appendChild(footer);

  // Databases section (discovered via dataSearchSource v1)
  const dbSection = el("div", "formats-popout-section");
  const dbHeader = el("div", "formats-popout-header");
  dbHeader.appendChild(
    el("span", "formats-popout-title", state.dbStatus.label ?? "Databases")
  );

  if (state.dbStatus.installed) {
    const dbActions = el("div", "formats-quick-actions");
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "formats-link-btn";
    addBtn.textContent = "+ Add";
    addBtn.addEventListener("click", () => {
      closeFormatsPopout();
      vscode.postMessage({ type: "addDbConnection" });
    });

    const manageBtn = document.createElement("button");
    manageBtn.type = "button";
    manageBtn.className = "formats-link-btn";
    manageBtn.textContent = "Manage";
    manageBtn.addEventListener("click", () => {
      closeFormatsPopout();
      vscode.postMessage({ type: "manageDbConnections" });
    });

    dbActions.append(addBtn, manageBtn);
    dbHeader.appendChild(dbActions);
    dbSection.appendChild(dbHeader);

    if (state.dbStatus.connections.length === 0) {
      dbSection.appendChild(
        el(
          "div",
          "formats-db-note",
          "No saved connections yet. Click + Add to connect MySQL or Postgres."
        )
      );
    } else {
      const dbModeBadgeText =
        state.mode === "where"
          ? "Col : Value"
          : state.scope === "schema"
          ? "schema"
          : state.scope === "all"
          ? "schema only"
          : "skipped";

      const dbList = el("div", "formats-list");
      for (const conn of state.dbStatus.connections) {
        const rowWrap = el("div", "format-db-row");
        const row = el("label", "checkbox-row format-opt-row format-db-label");
        row.title = conn.detail ? `${conn.name} — ${conn.detail}` : conn.name;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !state.excludedDbConnections.has(conn.id);
        cb.addEventListener("change", () => {
          if (cb.checked) {
            state.excludedDbConnections.delete(conn.id);
          } else {
            state.excludedDbConnections.add(conn.id);
          }
          updateFormatsButton();
          renderDbModeHint();
          triggerSearchImmediate();
        });
        row.append(
          cb,
          el("span", "format-opt-label", conn.name),
          el("span", "format-opt-exts", conn.detail)
        );

        const modeBadge = el("span", "format-db-badge", dbModeBadgeText);

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "action-pill";
        openBtn.textContent = "↗";
        openBtn.title = `Open ${conn.name} in DripView`;
        openBtn.addEventListener("click", () => {
          closeFormatsPopout();
          vscode.postMessage({
            type: "openDbConnection",
            uri: conn.uri,
            format: conn.format,
          });
        });

        rowWrap.append(row, modeBadge, openBtn);
        dbList.appendChild(rowWrap);
      }
      dbSection.appendChild(dbList);
      dbSection.appendChild(
        el(
          "div",
          "formats-db-note",
          "Text mode searches cached schema · Col : Value queries rows (Enter)"
        )
      );
    }
  } else {
    dbSection.appendChild(dbHeader);
    const installBtn = document.createElement("button");
    installBtn.type = "button";
    installBtn.className = "formats-install-btn";
    installBtn.append(
      el("span", "format-opt-label", "+ Connect MySQL / Postgres…"),
      el("span", "format-opt-exts", "Install DripDB extension")
    );
    installBtn.addEventListener("click", () => {
      closeFormatsPopout();
      vscode.postMessage({ type: "installDbExtension" });
    });
    dbSection.appendChild(installBtn);
  }

  formatsPopout.appendChild(dbSection);
}

function isLocalBlockedByNoWorkspace(): boolean {
  return (
    !state.hasWorkspace &&
    !state.folderFilter.trim() &&
    getEnabledDbConnections().length === 0
  );
}

function renderBanner(): void {
  bannerEl.replaceChildren();
  if (state.errorMessage) {
    bannerEl.className = "banner error";
    bannerEl.textContent = state.errorMessage;
    return;
  }
  if (!state.binaryAvailable && getEnabledDbConnections().length === 0) {
    bannerEl.className = "banner warn";
    bannerEl.textContent = state.binaryInfo;
    return;
  }
  if (isLocalBlockedByNoWorkspace()) {
    bannerEl.className = "banner warn";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "formats-link-btn";
    openBtn.textContent = "Open Folder…";
    openBtn.addEventListener("click", () => {
      vscode.postMessage({ type: "openFolder" });
    });
    bannerEl.append(
      document.createTextNode("No folder open. "),
      openBtn,
      document.createTextNode(
        " or enter a path in Folder filter (or enable a DripDB connection)."
      )
    );
    return;
  }
  bannerEl.className = "banner hidden";
}

function renderDbModeHint(): void {
  const showHint =
    getEnabledDbConnections().length > 0 &&
    state.mode === "pattern" &&
    state.scope !== "schema" &&
    hasActiveQuery();

  if (!showHint) {
    dbModeHintEl.classList.add("hidden");
    dbModeHintEl.replaceChildren();
    return;
  }

  const msg =
    state.scope === "all"
      ? "Live DBs search schema only in Text mode · "
      : "Live DBs skipped in Values/Meta mode · ";

  const switchBtn = document.createElement("button");
  switchBtn.type = "button";
  switchBtn.className = "formats-link-btn";
  switchBtn.textContent = "Use Col : Value for rows";
  switchBtn.addEventListener("click", () => {
    setSearchMode("where");
  });

  dbModeHintEl.replaceChildren(document.createTextNode(msg), switchBtn);
  dbModeHintEl.classList.remove("hidden");
}

function renderStatus(): void {
  cancelBtn.classList.toggle("hidden", !state.searching);
  statusBar.replaceChildren(statusText);

  if (!hasActiveQuery()) {
    statusText.textContent =
      state.mode === "where"
        ? "Enter a column glob and typed value (e.g. user_id* : 1000)."
        : "Type a regex or text pattern to search data files.";
    renderDbModeHint();
    return;
  }

  const matchedFileCount = state.fileOrder.length;
  const matchWord = state.totalMatches === 1 ? "result" : "results";
  const fileWord = matchedFileCount === 1 ? "source" : "sources";

  if (state.searching) {
    statusText.textContent = `Searching… ${state.totalMatches} ${matchWord} in ${matchedFileCount} ${fileWord} (${state.filesSearched} scanned)`;
  } else if (isLocalBlockedByNoWorkspace() && state.totalMatches === 0) {
    statusText.textContent =
      "Open a folder or enter a Folder path to search local files.";
  } else {
    const timePart =
      state.durationMs !== null ? ` · ${state.durationMs}ms` : "";
    statusText.textContent = `${state.totalMatches} ${matchWord} in ${matchedFileCount} ${fileWord} (${state.filesSearched} scanned${timePart})`;
  }

  if (state.pendingDbQuery || state.fileOrder.length > 0) {
    const actionsEl = el("div", "status-actions");

    if (state.pendingDbQuery) {
      const queryDbBtn = document.createElement("button");
      queryDbBtn.type = "button";
      queryDbBtn.className = "status-action-btn";
      queryDbBtn.textContent = "Query DBs (Enter)";
      queryDbBtn.title = "Run Col : Value query against enabled database connections";
      queryDbBtn.addEventListener("click", () => {
        triggerSearchImmediate();
      });
      actionsEl.appendChild(queryDbBtn);
    }

    if (state.fileOrder.length > 0) {
      const foldGroups = collectFoldableGroups();
      const caps = getTreeFoldCapabilities(foldGroups);

      const collapseBtn = document.createElement("button");
      collapseBtn.type = "button";
      collapseBtn.className = "tree-fold-btn";
      collapseBtn.textContent = "−";
      collapseBtn.disabled = !caps.canCollapse;
      collapseBtn.title =
        caps.nextCollapseTarget === "tables"
          ? "Collapse tables (one level)"
          : "Collapse all sources";
      collapseBtn.setAttribute("aria-label", collapseBtn.title);
      collapseBtn.addEventListener("click", () => {
        if (collapseOneLayer(collectFoldableGroups()) !== "none") {
          renderAllFileGroups();
        }
      });

      const expandBtn = document.createElement("button");
      expandBtn.type = "button";
      expandBtn.className = "tree-fold-btn";
      expandBtn.textContent = "+";
      expandBtn.disabled = !caps.canExpand;
      expandBtn.title =
        caps.nextExpandTarget === "sources"
          ? "Expand all sources (one level)"
          : "Expand all tables";
      expandBtn.setAttribute("aria-label", expandBtn.title);
      expandBtn.addEventListener("click", () => {
        if (expandOneLayer(collectFoldableGroups()) !== "none") {
          renderAllFileGroups();
        }
      });

      actionsEl.append(collapseBtn, expandBtn);
    }

    statusBar.appendChild(actionsEl);
  }
  renderDbModeHint();
}

function collectFoldableGroups(): FoldableGroup[] {
  const out: FoldableGroup[] = [];
  for (const filePath of state.fileOrder) {
    const group = state.files.get(filePath);
    if (!group || group.matches.length === 0) continue;
    const tableSet = new Set<string>();
    for (const m of group.matches) {
      if (m.kind !== "table" && m.table !== null && m.table !== "") {
        tableSet.add(m.table);
      }
    }
    out.push({
      get collapsed() {
        return group.collapsed;
      },
      set collapsed(v: boolean) {
        group.collapsed = v;
      },
      collapsedTables: group.collapsedTables,
      tableNames: [...tableSet],
    });
  }
  return out;
}

function renderAllFileGroups(): void {
  for (const filePath of state.fileOrder) {
    renderOrUpdateFileGroup(filePath);
  }
  renderStatus();
}

function renderResultsEmptyHint(): void {
  const hint =
    state.mode === "where"
      ? "Matches typed values (integers, floats, booleans, strings) across columns matching the glob. Skips files without matching columns via schema headers."
      : "Searches structured data schemas, metadata, and text columns simultaneously. Supports full regex.";
  resultsEl.replaceChildren(el("div", "empty-hint", hint));
}

function renderNoMatches(): void {
  resultsEl.replaceChildren(el("div", "empty-hint", "No results found."));
}

function rerunWithCompressedArchives(): void {
  if (state.searchZip) return;
  state.searchZip = true;
  searchZipCheckbox.checked = true;
  updateFilterToggleIndicator();
  triggerSearchImmediate();
}

function renderWarnings(): void {
  if (state.warnings.length === 0) {
    warningsBox.classList.add("hidden");
    return;
  }
  warningsBox.classList.remove("hidden");
  warningsBox.replaceChildren();

  const compressedSkippedCount = state.warnings.filter(
    (w) => w.code === "compressed_archive_skipped"
  ).length;
  const encryptedCount = state.warnings.filter(
    (w) => w.code === "encrypted"
  ).length;

  const headerRow = el("div", "warnings-header-row");
  const header = document.createElement("button");
  header.type = "button";
  header.className = "warnings-header";
  header.textContent = `${state.warningsExpanded ? "▾" : "▸"} ${state.warnings.length} warning${state.warnings.length === 1 ? "" : "s"}`;
  header.addEventListener("click", () => {
    state.warningsExpanded = !state.warningsExpanded;
    renderWarnings();
  });
  headerRow.appendChild(header);

  if (compressedSkippedCount > 0 && !state.searchZip) {
    const rerunBtn = document.createElement("button");
    rerunBtn.type = "button";
    rerunBtn.className = "warning-action-btn";
    rerunBtn.textContent = "Re-run with -z";
    rerunBtn.title = `Enable compressed archive search (-z) for ${compressedSkippedCount} skipped archive${compressedSkippedCount === 1 ? "" : "s"}`;
    rerunBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      rerunWithCompressedArchives();
    });
    headerRow.appendChild(rerunBtn);
  } else if (encryptedCount > 0 && compressedSkippedCount === 0) {
    headerRow.appendChild(
      el("span", "warning-hint-badge", "encrypted (--password in CLI)")
    );
  }

  warningsBox.appendChild(headerRow);

  if (state.warningsExpanded) {
    const list = el("div", "warnings-list");
    for (const w of state.warnings) {
      const item = el("div", "warning-item");
      const labelPath = w.archive_path?.length
        ? `${shortPath(w.path)}!/${w.archive_path.join("!/")}`
        : shortPath(w.path);
      const fullPath = fileResultKey(w.path, w.archive_path);
      const textSpan = el("span", "warning-item-text", `${labelPath}: ${w.message}`);
      textSpan.title = `${fullPath}: ${w.message}`;
      item.appendChild(textSpan);

      if (w.code === "compressed_archive_skipped" && !state.searchZip) {
        const inlineBtn = document.createElement("button");
        inlineBtn.type = "button";
        inlineBtn.className = "warning-action-btn";
        inlineBtn.textContent = "Re-run with -z";
        inlineBtn.addEventListener("click", () => {
          rerunWithCompressedArchives();
        });
        item.appendChild(inlineBtn);
      } else if (w.code === "encrypted") {
        item.appendChild(
          el("span", "warning-hint-badge", "encrypted · pass --password in CLI")
        );
      } else if (w.code === "permission_denied") {
        item.appendChild(
          el("span", "warning-hint-badge", "permission denied")
        );
      } else if (w.code === "unsupported_format") {
        item.appendChild(
          el("span", "warning-hint-badge", "unsupported format")
        );
      } else if (w.code === "excluded_by_filter") {
        item.appendChild(
          el("span", "warning-hint-badge", "filtered out")
        );
      }
      list.appendChild(item);
    }
    warningsBox.appendChild(list);
  }
}

function formatColumnLabel(column: string, fieldPath?: string): string {
  if (!fieldPath) return column;
  return fieldPath.startsWith("[]")
    ? `${column}${fieldPath}`
    : `${column}.${fieldPath}`;
}

function closeSqlPopout(restoreFocus = false): void {
  const prevFile = state.openSqlPopoutFile;
  const prevKey = state.openSqlPopoutKey;
  if (!prevFile && !prevKey) return;
  state.openSqlPopoutFile = null;
  state.openSqlPopoutKey = null;
  if (prevFile) {
    renderOrUpdateFileGroup(prevFile, true);
  }
  if (restoreFocus && prevKey) {
    const trigger = resultsEl.querySelector<HTMLButtonElement>(
      `.sql-popout-trigger[data-popout-key="${CSS.escape(prevKey)}"]`
    );
    trigger?.focus();
  }
}

function isRemoteDbFormat(format: DataFormat): boolean {
  return format === "mysql" || format === "postgres";
}

function renderSqlPopout(
  filePath: string,
  archivePath: string[] | undefined,
  format: DataFormat,
  table: string | null,
  matches: MatchEvent[],
  truncated: boolean,
  hasValueMatches: boolean
): HTMLElement {
  const popout = el("div", "sql-popout");
  const isRemoteDb = isRemoteDbFormat(format);
  const isZipArchive = Boolean(archivePath?.length);
  const archiveFields = isZipArchive ? { archivePath } : {};
  const uniqueRows = new Set(
    matches
      .filter((m): m is Extract<MatchEvent, { kind: "value" }> => m.kind === "value")
      .map((m) => m.row)
  );

  if (isZipArchive) {
    popout.appendChild(
      el(
        "div",
        "sql-popout-note",
        "Uses DuckDB zip:// URI (requires zipfs extension)"
      )
    );
  }

  // Variant 1: Exact matched rows (or WHERE filter for remote DBs)
  const exactSec = el("div", "sql-popout-section");
  const exactHeader = el(
    "div",
    "sql-popout-title",
    isRemoteDb && hasValueMatches ? "Filtered query (WHERE)" : "Matched rows (exact)"
  );
  const exactMeta = el(
    "div",
    truncated ? "sql-popout-note warn" : "sql-popout-note",
    !hasValueMatches
      ? "Schema preview (top 100 rows, matched columns pinned)"
      : isRemoteDb
      ? "Filters remote table by matched value (LIMIT 200)"
      : truncated
      ? `⚠ Capped at first ${uniqueRows.size} matched row${uniqueRows.size === 1 ? "" : "s"}`
      : `Exact · ${uniqueRows.size} matched row${uniqueRows.size === 1 ? "" : "s"}`
  );
  const exactBtns = el("div", "sql-popout-actions");

  const copyExactBtn = document.createElement("button");
  copyExactBtn.type = "button";
  copyExactBtn.className = "popout-btn";
  copyExactBtn.textContent = "Copy SQL";
  copyExactBtn.addEventListener("click", () => {
    closeSqlPopout();
    vscode.postMessage({
      type: "copySql",
      scope: "file",
      path: filePath,
      ...archiveFields,
      format,
      table,
      matches,
      truncated,
      mode: isRemoteDb ? "full_filter" : "exact",
      searchMode: state.mode,
      pattern: state.pattern,
      whereColumn: state.whereColumn,
      whereValue: state.whereValue,
      useRegex: state.useRegex,
      matchCase: state.matchCase,
      matchWholeWord: state.matchWholeWord,
    });
  });

  const openExactBtn = document.createElement("button");
  openExactBtn.type = "button";
  openExactBtn.className = "popout-btn primary";
  openExactBtn.textContent = "Open in Viewer";
  openExactBtn.addEventListener("click", () => {
    closeSqlPopout();
    vscode.postMessage({
      type: "openFileMatches",
      path: filePath,
      ...archiveFields,
      format,
      table,
      matches,
      truncated,
      sqlMode: isRemoteDb ? "full_filter" : "exact",
      searchMode: state.mode,
      pattern: state.pattern,
      whereColumn: state.whereColumn,
      whereValue: state.whereValue,
      useRegex: state.useRegex,
      matchCase: state.matchCase,
      matchWholeWord: state.matchWholeWord,
    });
  });

  exactBtns.append(copyExactBtn, openExactBtn);
  exactSec.append(exactHeader, exactMeta, exactBtns);
  popout.appendChild(exactSec);

  // Variant 2: Full-file filter (uncapped, local file formats only)
  if (hasValueMatches && !isRemoteDb) {
    const fullSec = el("div", "sql-popout-section");
    const fullHeader = el("div", "sql-popout-title", "Full-file filter (uncapped)");
    const isRegexNote =
      state.mode === "pattern" && (state.useRegex || state.matchWholeWord);
    const fullMeta = el(
      "div",
      isRegexNote ? "sql-popout-note warn" : "sql-popout-note",
      isRegexNote
        ? "⚠ Uses DuckDB RE2 regexp_matches(); may differ from dripgrep (Rust regex) on Unicode \\w/\\b or nested types."
        : "Uncapped · filters entire file across hit columns"
    );
    const fullBtns = el("div", "sql-popout-actions");

    const copyFullBtn = document.createElement("button");
    copyFullBtn.type = "button";
    copyFullBtn.className = "popout-btn";
    copyFullBtn.textContent = "Copy SQL";
    copyFullBtn.addEventListener("click", () => {
      closeSqlPopout();
      vscode.postMessage({
        type: "copySql",
        scope: "file",
        path: filePath,
        ...archiveFields,
        format,
        table,
        matches,
        truncated,
        mode: "full_filter",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
        matchWholeWord: state.matchWholeWord,
      });
    });

    const openFullBtn = document.createElement("button");
    openFullBtn.type = "button";
    openFullBtn.className = "popout-btn primary";
    openFullBtn.textContent = "Open in Viewer";
    openFullBtn.addEventListener("click", () => {
      closeSqlPopout();
      vscode.postMessage({
        type: "openFileMatches",
        path: filePath,
        ...archiveFields,
        format,
        table,
        matches,
        truncated,
        sqlMode: "full_filter",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
        matchWholeWord: state.matchWholeWord,
      });
    });

    fullBtns.append(copyFullBtn, openFullBtn);
    fullSec.append(fullHeader, fullMeta, fullBtns);
    popout.appendChild(fullSec);
  }

  return popout;
}

function buildOpenMatchesButton(
  group: FileResultGroup,
  table: string | null,
  matches: MatchEvent[],
  title: string
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "action-pill";
  btn.textContent = "↗";
  btn.title = title;
  btn.addEventListener("click", () => {
    vscode.postMessage({
      type: "openFileMatches",
      path: group.path,
      ...(group.archivePath?.length ? { archivePath: group.archivePath } : {}),
      format: group.format,
      table,
      matches,
      truncated: group.truncated,
      sqlMode: "exact",
      searchMode: state.mode,
      pattern: state.pattern,
      whereColumn: state.whereColumn,
      whereValue: state.whereValue,
      useRegex: state.useRegex,
      matchCase: state.matchCase,
      matchWholeWord: state.matchWholeWord,
    });
  });
  return btn;
}

function buildSqlAndOpenActions(
  group: FileResultGroup,
  groupKey: string,
  table: string | null,
  matches: MatchEvent[],
  popoutKey: string
): HTMLElement {
  const actions = el("div", "file-actions");
  const isPopOpen = state.openSqlPopoutKey === popoutKey;
  if (isPopOpen) {
    actions.classList.add("pinned");
  }

  const sqlPopBtn = document.createElement("button");
  sqlPopBtn.type = "button";
  sqlPopBtn.className = isPopOpen
    ? "action-pill sql-popout-trigger active"
    : "action-pill sql-popout-trigger";
  sqlPopBtn.dataset.popoutKey = popoutKey;
  sqlPopBtn.setAttribute("aria-haspopup", "dialog");
  sqlPopBtn.setAttribute("aria-expanded", String(isPopOpen));
  sqlPopBtn.textContent = "SQL ▾";
  sqlPopBtn.title = "SQL options (exact matched rows vs. full-file filter)";
  sqlPopBtn.addEventListener("click", () => {
    const prevFile = state.openSqlPopoutFile;
    if (state.openSqlPopoutKey === popoutKey) {
      state.openSqlPopoutKey = null;
      state.openSqlPopoutFile = null;
    } else {
      state.openSqlPopoutKey = popoutKey;
      state.openSqlPopoutFile = groupKey;
    }
    if (prevFile && prevFile !== groupKey) {
      renderOrUpdateFileGroup(prevFile, true);
    }
    renderOrUpdateFileGroup(groupKey, true);
  });
  actions.appendChild(sqlPopBtn);

  actions.appendChild(
    buildOpenMatchesButton(
      group,
      table,
      matches,
      table ? `Open matched rows in ${table}` : "Open matched rows in data viewer"
    )
  );

  return actions;
}

function renderOrUpdateFileGroup(groupKey: string, forceRebuild = false): void {
  const group = state.files.get(groupKey);
  if (!group || group.matches.length === 0) return;

  // Clear empty-hint placeholder if present
  if (resultsEl.firstElementChild?.classList.contains("empty-hint")) {
    resultsEl.replaceChildren();
  }

  let container = group.containerEl;
  if (!container) {
    container = el("div", "file-group");
    container.dataset.file = groupKey;
    group.containerEl = container;
    resultsEl.appendChild(container);
  }

  const hasTableGrouping = group.matches.some((m) => m.table !== null);

  // Fast incremental append path for streaming flat-file matches
  if (
    !forceRebuild &&
    !group.collapsed &&
    group.matchListEl &&
    !hasTableGrouping &&
    !group.renderedTableGrouped &&
    group.truncated === group.renderedTruncated &&
    state.openSqlPopoutKey !== groupKey &&
    group.matches.length > group.renderedCount
  ) {
    const frag = document.createDocumentFragment();
    for (let i = group.renderedCount; i < group.matches.length; i++) {
      frag.appendChild(renderMatchRow(group.matches[i], group.format));
    }
    group.matchListEl.appendChild(frag);
    group.renderedCount = group.matches.length;
    if (group.countBadgeEl) {
      group.countBadgeEl.textContent = group.truncated
        ? `${group.matches.length}+`
        : String(group.matches.length);
    }
    return;
  }

  container.replaceChildren();

  const caps = getFormatCapabilities(group.format);
  const isArchive = Boolean(group.archivePath?.length);
  const canGenerateArchiveSql =
    isArchive &&
    isZipfsQueryableArchive(group.path, group.format, group.archivePath);
  const hasQueryableMatches = group.matches.some((m) => m.kind !== "metadata");
  const hasValueMatches = group.matches.some((m) => m.kind === "value");

  const headerRow = el("div", "file-header-row");

  const header = document.createElement("button");
  header.type = "button";
  header.className = "file-header";
  header.title = groupKey;
  header.setAttribute("aria-expanded", String(!group.collapsed));

  let displayName = group.displayName ?? basename(group.path);
  let displayDetail = group.displayDetail ?? dirnameLabel(group.path);
  if (isArchive) {
    const memberJoined = group.archivePath!.join("!/");
    displayName = basename(memberJoined);
    const memberDir = dirnameLabel(memberJoined);
    displayDetail = memberDir
      ? `${basename(group.path)}!/${memberDir}`
      : `${basename(group.path)}!/`;
  }

  const chevron = el("span", "chevron", group.collapsed ? "▸" : "▾");
  const nameEl = el("span", "file-name", displayName);
  const dirEl = el("span", "file-dir", displayDetail);
  header.append(chevron, nameEl, dirEl);
  header.addEventListener("click", () => {
    group.collapsed = !group.collapsed;
    renderOrUpdateFileGroup(groupKey, true);
    renderStatus();
  });

  let actions: HTMLElement;
  if (!hasTableGrouping && caps.duckdbQueryable && hasQueryableMatches) {
    if (isArchive && !canGenerateArchiveSql) {
      actions = el("div", "file-actions");
      actions.appendChild(
        buildOpenMatchesButton(
          group,
          null,
          group.matches,
          "Open archive member in data viewer"
        )
      );
    } else {
      actions = buildSqlAndOpenActions(
        group,
        groupKey,
        null,
        group.matches,
        groupKey
      );
    }
  } else {
    actions = el("div", "file-actions");
    if (caps.duckdbQueryable) {
      const firstTable =
        group.matches.find((m) => m.table !== null)?.table ?? null;
      const firstTableMatches = firstTable
        ? group.matches.filter((m) => m.table === firstTable)
        : group.matches;
      actions.appendChild(
        buildOpenMatchesButton(
          group,
          firstTable,
          firstTableMatches,
          "Open database in data viewer"
        )
      );
    }
  }

  const formatBadge = el("span", "format-badge", caps.label);
  const countBadge = el(
    "span",
    "count-badge",
    group.truncated ? `${group.matches.length}+` : String(group.matches.length)
  );
  if (group.truncated) {
    countBadge.title = `Results capped at ${state.maxMatchesPerFile} matches for this file — increase maxMatchesPerFile in filters (⋯) to see more.`;
  }
  group.countBadgeEl = countBadge;

  headerRow.append(header, actions, formatBadge, countBadge);
  container.appendChild(headerRow);

  if (
    (!isArchive || canGenerateArchiveSql) &&
    !hasTableGrouping &&
    state.openSqlPopoutKey === groupKey
  ) {
    container.appendChild(
      renderSqlPopout(
        group.path,
        group.archivePath,
        group.format,
        null,
        group.matches,
        group.truncated,
        hasValueMatches
      )
    );
  }

  group.renderedCount = group.matches.length;
  group.renderedTruncated = group.truncated;
  group.renderedTableGrouped = hasTableGrouping;

  if (group.collapsed) {
    group.matchListEl = null;
    return;
  }

  if (!hasTableGrouping) {
    const list = el("div", "match-list");
    const frag = document.createDocumentFragment();
    for (const match of group.matches) {
      frag.appendChild(renderMatchRow(match, group.format));
    }
    list.appendChild(frag);
    group.matchListEl = list;
    container.appendChild(list);
  } else {
    group.matchListEl = null;
    // Group multi-table results (`sqlite`, `duckdb`, `xlsx`, DB) as File -> Table -> Matches
    const byTable = new Map<string, MatchEvent[]>();
    for (const match of group.matches) {
      const key = match.table ?? "";
      let arr = byTable.get(key);
      if (!arr) {
        arr = [];
        byTable.set(key, arr);
      }
      arr.push(match);
    }

    const isBrowseAll =
      state.scope === "schema" &&
      ["", ".", ".*"].includes(state.pattern.trim());

    for (const [tableName, tableMatches] of byTable.entries()) {
      const tableGroup = el("div", "table-group");
      const tableMatch = tableMatches.find(
        (m): m is Extract<MatchEvent, { kind: "table" }> => m.kind === "table"
      );
      const childMatches = tableMatches.filter((m) => m.kind !== "table");
      const hasChildren = childMatches.length > 0;
      const isTableCollapsed =
        tableName !== "" && hasChildren && group.collapsedTables.has(tableName);

      if (tableName !== "") {
        const objLabel = tableMatch?.object_type === "sheet" ? "sheet" : "table";
        const tableHeader = el("div", "table-header-row");
        const tableBtn = document.createElement("button");
        tableBtn.type = "button";
        tableBtn.className = "table-header";
        const tableNameEl = el("span", "table-name");
        tableNameEl.appendChild(document.createTextNode(`${objLabel}: `));
        appendHighlightedText(
          tableNameEl,
          tableName,
          isBrowseAll ? [] : (tableMatch?.spans ?? []),
          false
        );
        tableBtn.append(
          el("span", "chevron", hasChildren ? (isTableCollapsed ? "▸" : "▾") : "•"),
          tableNameEl
        );

        if (hasChildren) {
          tableBtn.title = `Toggle ${objLabel} ${tableName}`;
          tableBtn.setAttribute("aria-expanded", String(!isTableCollapsed));
          tableBtn.addEventListener("click", () => {
            if (group.collapsedTables.has(tableName)) {
              group.collapsedTables.delete(tableName);
            } else {
              group.collapsedTables.add(tableName);
            }
            renderOrUpdateFileGroup(groupKey, true);
            renderStatus();
          });
        } else {
          tableBtn.title = `Open ${objLabel} ${tableName}`;
          tableBtn.addEventListener("click", () => {
            vscode.postMessage({
              type: "openResult",
              target: {
                path: group.path,
                ...(isArchive ? { archivePath: group.archivePath } : {}),
                format: group.format,
                kind: "table",
                table: tableName,
                pattern: state.pattern,
                useRegex: state.useRegex,
                matchCase: state.matchCase,
              },
            });
          });
        }
        tableHeader.appendChild(tableBtn);

        const tableHasQueryable = tableMatches.some((m) => m.kind !== "metadata");
        const tableHasValues = tableMatches.some((m) => m.kind === "value");
        const popKey = `${groupKey}::${tableName}`;

        if (caps.duckdbQueryable && tableHasQueryable) {
          if (isArchive && !canGenerateArchiveSql) {
            const tActions = el("div", "file-actions");
            tActions.appendChild(
              buildOpenMatchesButton(
                group,
                tableName,
                tableMatches,
                `Open matched rows in ${tableName}`
              )
            );
            tableHeader.appendChild(tActions);
          } else {
            tableHeader.appendChild(
              buildSqlAndOpenActions(
                group,
                groupKey,
                tableName,
                tableMatches,
                popKey
              )
            );
          }
        }

        tableHeader.appendChild(
          hasChildren
            ? el("span", "count-badge", String(childMatches.length))
            : el("span", "format-badge", objLabel)
        );
        tableGroup.appendChild(tableHeader);

        if (
          (!isArchive || canGenerateArchiveSql) &&
          state.openSqlPopoutKey === popKey
        ) {
          tableGroup.appendChild(
            renderSqlPopout(
              group.path,
              group.archivePath,
              group.format,
              tableName,
              tableMatches,
              group.truncated,
              tableHasValues
            )
          );
        }
      }

      if (hasChildren && !isTableCollapsed) {
        const list = el("div", "match-list");
        for (const match of childMatches) {
          list.appendChild(renderMatchRow(match, group.format));
        }
        tableGroup.appendChild(list);
      }
      container.appendChild(tableGroup);
    }
  }

  if (group.truncated) {
    const footer = el("div", "truncation-footer");
    footer.appendChild(
      document.createTextNode(
        `Capped at ${state.maxMatchesPerFile} matches — narrow your search or `
      )
    );
    const adjustBtn = document.createElement("button");
    adjustBtn.type = "button";
    adjustBtn.className = "truncation-footer-btn";
    adjustBtn.textContent = "adjust limit";
    adjustBtn.title = "Open Filters to adjust maxMatchesPerFile (-m)";
    adjustBtn.addEventListener("click", () => {
      if (!state.filtersExpanded) {
        state.filtersExpanded = true;
        filtersPanel.classList.remove("hidden");
        filterToggleBtn.classList.add("active");
      }
      maxMatchesInput.focus();
      maxMatchesInput.select();
    });
    footer.append(adjustBtn, document.createTextNode("."));
    container.appendChild(footer);
  }
}

function renderMatchRow(match: MatchEvent, groupFormat: DataFormat): HTMLElement {
  const item = el("div", "match-item");
  const rowBtn = document.createElement("button");
  rowBtn.type = "button";
  rowBtn.className = "match-row";

  const caps = getFormatCapabilities(groupFormat);
  const isArchive = Boolean(match.archive_path?.length);
  const archiveField = isArchive ? { archivePath: match.archive_path } : {};

  if (match.kind === "table") {
    const objLabel = match.object_type === "sheet" ? "sheet" : "table";
    const badge = el("span", "kind-badge schema", objLabel);
    const tblEl = el("span", "col-name");
    const isBrowseAll =
      state.scope === "schema" &&
      ["", ".", ".*"].includes(state.pattern.trim());
    appendHighlightedText(
      tblEl,
      match.table ?? "",
      isBrowseAll ? [] : match.spans,
      false
    );
    rowBtn.append(badge, tblEl);
    rowBtn.title = `Open ${objLabel} ${match.table ?? ""}`;
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
          ...archiveField,
          format: groupFormat,
          kind: "table",
          table: match.table,
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        },
      });
    });
  } else if (match.kind === "schema") {
    const colLabel = formatColumnLabel(match.column, match.field_path);
    const badge = el("span", "kind-badge schema", "schema");
    const colEl = el("span", "col-name");
    const isBrowseAll =
      state.scope === "schema" &&
      ["", ".", ".*"].includes(state.pattern.trim());
    appendHighlightedText(colEl, colLabel, isBrowseAll ? [] : match.spans, false);
    const typeEl = el("span", "col-type", `(${match.data_type})`);
    rowBtn.append(badge, colEl, typeEl);
    rowBtn.title = `Open schema column ${colLabel}`;
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
          ...archiveField,
          format: groupFormat,
          kind: "schema",
          table: match.table,
          column: match.column,
          fieldPath: match.field_path,
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        },
      });
    });
  } else if (match.kind === "metadata") {
    const badge = el("span", "kind-badge meta", "meta");
    const keyEl = el("span", "col-name");
    appendHighlightedText(keyEl, match.key, match.key_spans ?? [], false);
    const sepEl = el("span", "row-loc", ":");
    const valEl = el("span", "val-snippet");
    appendHighlightedText(valEl, match.value, match.spans, true);
    rowBtn.append(badge, keyEl, sepEl, valEl);
    rowBtn.title = `Metadata ${match.key}: ${match.value}`;
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
          ...archiveField,
          format: groupFormat,
          kind: "metadata",
          table: match.table,
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        },
      });
    });
  } else {
    const colLabel = formatColumnLabel(match.column, match.field_path);
    const isRemote = isRemoteDbFormat(groupFormat);
    const colBadge = el("span", "col-badge", colLabel);
    const valEl = el("span", "val-snippet");
    appendHighlightedText(valEl, match.value, match.spans, true);
    if (isRemote) {
      rowBtn.append(colBadge, valEl);
      rowBtn.title = `Column ${colLabel}: ${match.value}`;
    } else {
      const locEl = el("span", "row-loc", `${match.row}:`);
      rowBtn.append(locEl, colBadge, valEl);
      rowBtn.title = `Row ${match.row}, Column ${colLabel}: ${match.value}`;
    }
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
          ...archiveField,
          format: groupFormat,
          kind: "value",
          table: match.table,
          row: isRemote ? undefined : match.row,
          column: match.column,
          fieldPath: match.field_path,
          value: match.value,
          where: isRemote
            ? {
                column: match.column,
                value: match.value,
                matchCase: state.matchCase,
              }
            : undefined,
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        },
      });
    });
  }

  item.appendChild(rowBtn);

  const canGenerateRowSql =
    !isArchive ||
    isZipfsQueryableArchive(match.path, groupFormat, match.archive_path);
  if (caps.duckdbQueryable && match.kind !== "metadata" && canGenerateRowSql) {
    const sqlBtn = document.createElement("button");
    sqlBtn.type = "button";
    sqlBtn.className = "row-action-btn";
    sqlBtn.textContent = "SQL";
    sqlBtn.title = "Copy DuckDB SQL query for this match";
    sqlBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "copySql",
        scope: "match",
        path: match.path,
        ...archiveField,
        format: groupFormat,
        table: match.table,
        matches: [match],
        truncated: false,
        mode: "exact",
        pattern: state.pattern,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
      });
    });
    item.appendChild(sqlBtn);
  } else {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "row-action-btn";
    copyBtn.textContent = "Copy";
    copyBtn.title =
      match.kind === "metadata"
        ? "Copy metadata entry"
        : match.kind === "table"
        ? "Copy table name"
        : match.kind === "schema"
        ? "Copy column name"
        : "Copy matched value";
    copyBtn.addEventListener("click", () => {
      const text =
        match.kind === "metadata"
          ? `${match.key}: ${match.value}`
          : match.kind === "table"
          ? match.table ?? ""
          : match.kind === "schema"
          ? formatColumnLabel(match.column, match.field_path)
          : match.value;
      vscode.postMessage({
        type: "copyText",
        text,
        label: match.kind === "metadata" ? "metadata" : match.kind === "value" ? "value" : match.kind,
      });
    });
    item.appendChild(copyBtn);
  }

  return item;
}

// --- Helpers ---

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function toggleButton(
  label: string,
  title: string,
  initial: boolean
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = initial ? "toggle-btn active" : "toggle-btn";
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute("aria-pressed", String(initial));
  return btn;
}

function basename(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function dirnameLabel(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (idx <= 0) return "";
  const dir = filePath.slice(0, idx);
  const parts = dir.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return dir;
  return `…/${parts.slice(-2).join("/")}`;
}

function shortPath(filePath: string): string {
  const dir = dirnameLabel(filePath);
  const name = basename(filePath);
  return dir ? `${dir}/${name}` : name;
}

function utf8ByteLengthOfCodePoint(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/**
 * Convert Rust UTF-8 byte spans into JS UTF-16 code-unit spans without per-char TextEncoder allocations.
 */
function utf8SpansToUtf16(text: string, spans: MatchSpan[]): MatchSpan[] {
  if (spans.length === 0) return [];
  let hasNonAscii = false;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) {
      hasNonAscii = true;
      break;
    }
  }
  if (!hasNonAscii) {
    return spans;
  }

  const byteToChar = new Map<number, number>();
  byteToChar.set(0, 0);
  let byteOffset = 0;
  let charOffset = 0;
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const charStep = cp > 0xffff ? 2 : 1;
    byteOffset += utf8ByteLengthOfCodePoint(cp);
    charOffset += charStep;
    byteToChar.set(byteOffset, charOffset);
    i += charStep;
  }

  return spans.map((s) => ({
    start: byteToChar.get(s.start) ?? 0,
    end: byteToChar.get(s.end) ?? text.length,
  }));
}

function appendHighlightedText(
  container: HTMLElement,
  text: string,
  utf8Spans: MatchSpan[],
  truncateAroundMatch: boolean
): void {
  const spans = utf8SpansToUtf16(text, utf8Spans);
  let displayStart = 0;
  let displayEnd = text.length;
  let prefix = "";
  let suffix = "";

  if (truncateAroundMatch && text.length > 140) {
    const first = spans[0] ?? { start: 0, end: 0 };
    displayStart = Math.max(0, first.start - 36);
    displayEnd = Math.min(text.length, Math.max(first.end + 64, displayStart + 120));
    if (displayStart > 0) prefix = "…";
    if (displayEnd < text.length) suffix = "…";
  }

  if (prefix) {
    container.appendChild(document.createTextNode(prefix));
  }

  let cursor = displayStart;
  for (const span of spans) {
    const start = Math.max(displayStart, span.start);
    const end = Math.min(displayEnd, span.end);
    if (end <= start || start < cursor) continue;
    if (start > cursor) {
      container.appendChild(document.createTextNode(text.slice(cursor, start)));
    }
    const mark = document.createElement("mark");
    mark.className = "match-hit";
    mark.textContent = text.slice(start, end);
    container.appendChild(mark);
    cursor = end;
  }

  if (cursor < displayEnd) {
    container.appendChild(document.createTextNode(text.slice(cursor, displayEnd)));
  }
  if (suffix) {
    container.appendChild(document.createTextNode(suffix));
  }
}
