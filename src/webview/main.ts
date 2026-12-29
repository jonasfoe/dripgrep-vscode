import { computeFormatFilters, DEFAULT_FORMAT_SPECS } from "../shared/formats";
import {
  collapseOneLayer,
  expandOneLayer,
  getTreeFoldCapabilities,
} from "../shared/treeFold";
import type {
  DbProviderStatus,
  HostToWebviewMessage,
  SearchEvent,
  SearchMode,
  SearchScope,
  WebviewToHostMessage,
} from "../shared/types";
import { fileResultKey } from "../viewerProtocol";
import { el, toggleButton } from "./dom";
import { createPopoutsController } from "./popouts";
import { createResultsTreeController, type ResultsTreeController } from "./resultsTree";
import {
  applyPersistedState,
  createInitialWebviewState,
  getEnabledDbConnections,
  hasActiveQuery,
  isDbOnlyMode,
  isLocalBlockedByNoWorkspace,
  serializePersistedState,
  type PersistedWebviewState,
} from "./state";

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};

const vscode = acquireVsCodeApi();
const state = createInitialWebviewState();

const pendingDirtyFiles = new Set<string>();
let pendingWarningsRender = false;
let pendingStatusRender = false;
let renderRafId: number | null = null;
let didRestoreWebviewState = false;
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

// Search input row + Aa / Ab / .* toggles (plus split Col : Value input)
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

const whereMatchCaseBtn = toggleButton(
  "Aa",
  "Match Case (string values)",
  false
);
whereWrap.append(whereColInput, whereColon, whereValInput, whereMatchCaseBtn);

const filterToggleBtn = document.createElement("button");
filterToggleBtn.type = "button";
filterToggleBtn.className = "icon-btn";
filterToggleBtn.title = "Toggle Search Filters";
filterToggleBtn.setAttribute("aria-label", "Toggle search filters");
filterToggleBtn.setAttribute("aria-expanded", "false");
filterToggleBtn.textContent = "⋯";

searchRow.append(inputWrap, whereWrap, filterToggleBtn);

// Scope pills (All / Schema / Values / Meta) or Col:Value hint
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
columnsField.appendChild(
  el("span", "filter-label", "columns to include (comma-separated)")
);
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
gitignoreLabel.append(
  gitignoreCheckbox,
  document.createTextNode("Respect .gitignore")
);

const hiddenLabel = el("label", "checkbox-row");
hiddenLabel.title =
  "Also search hidden files and dot-directories like .cache or .dvc (skips .git) (--hidden)";
const hiddenCheckbox = document.createElement("input");
hiddenCheckbox.type = "checkbox";
hiddenLabel.append(
  hiddenCheckbox,
  document.createTextNode("Search hidden files (--hidden)")
);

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

// --- Controllers ---

let resultsTree!: ResultsTreeController;

const popouts = createPopoutsController({
  state,
  formatsBtn,
  formatsPopout,
  resultsEl,
  postMessage: (msg) => vscode.postMessage(msg),
  onUpdateScopeButtons: () => updateScopeButtons(),
  onRenderDbModeHint: () => renderDbModeHint(),
  onTriggerSearchImmediate: () => triggerSearchImmediate(),
  onRenderOrUpdateFileGroup: (key, forceRebuild) =>
    resultsTree.renderOrUpdateFileGroup(key, forceRebuild),
});

resultsTree = createResultsTreeController({
  state,
  resultsEl,
  warningsBox,
  filtersPanel,
  filterToggleBtn,
  maxMatchesInput,
  popouts,
  postMessage: (msg) => vscode.postMessage(msg),
  onRenderStatus: () => renderStatus(),
  onRerunWithCompressedArchives: () => rerunWithCompressedArchives(),
});

// --- State Persistence & Controls ---

function saveWebviewState(): void {
  vscode.setState(serializePersistedState(state));
}

function syncControlsFromState(): void {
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

function toggleMatchCase(): void {
  state.matchCase = !state.matchCase;
  for (const btn of [matchCaseBtn, whereMatchCaseBtn]) {
    btn.classList.toggle("active", state.matchCase);
    btn.setAttribute("aria-pressed", String(state.matchCase));
  }
  saveWebviewState();
  triggerSearchImmediate();
}

function rerunWithCompressedArchives(): void {
  if (state.searchZip) return;
  state.searchZip = true;
  searchZipCheckbox.checked = true;
  updateFilterToggleIndicator();
  saveWebviewState();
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

matchCaseBtn.addEventListener("click", toggleMatchCase);
whereMatchCaseBtn.addEventListener("click", toggleMatchCase);

document.addEventListener("click", (ev) => {
  const target = ev.target as HTMLElement | null;
  if (
    state.formatsPopoutOpen &&
    !target?.closest?.(".formats-popout") &&
    !target?.closest?.(".formats-btn")
  ) {
    popouts.closeFormatsPopout(false);
  }
  if (
    state.openSqlPopoutFile &&
    !target?.closest?.(".sql-popout") &&
    !target?.closest?.(".sql-popout-trigger")
  ) {
    popouts.closeSqlPopout(false);
  }
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape") {
    if (state.formatsPopoutOpen) {
      popouts.closeFormatsPopout(true);
    }
    if (state.openSqlPopoutFile) {
      popouts.closeSqlPopout(true);
    }
  }
});

formatsBtn.addEventListener("click", () => {
  state.formatsPopoutOpen = !state.formatsPopoutOpen;
  if (state.formatsPopoutOpen) {
    popouts.renderFormatsPopout();
  }
  formatsPopout.classList.toggle("hidden", !state.formatsPopoutOpen);
  popouts.updateFormatsButton();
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
resultsTree.renderResultsEmptyHint();

// --- Search Control ---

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

function runSearch(trigger: "debounce" | "immediate" = "immediate"): void {
  const searchId = state.nextSearchId++;
  state.activeSearchId = searchId;
  state.errorMessage = "";
  state.pendingDbQuery = false;
  resetResults();

  if (!hasActiveQuery(state)) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    resultsTree.renderResultsEmptyHint();
    return;
  }

  const fmtFilters = computeFormatFilters(state.formats, [
    ...state.excludedFormats,
  ]);
  const enabledDbIds = getEnabledDbConnections(state).map((c) => c.id);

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
      resultsTree.renderOrUpdateFileGroup(groupKey);
    }
  }
  if (pendingWarningsRender) {
    pendingWarningsRender = false;
    resultsTree.renderWarnings();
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

function applyDbStatus(
  dbStatus: DbProviderStatus,
  resetExcluded: boolean
): void {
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
  popouts.updateFormatsButton();
  if (state.formatsPopoutOpen) {
    popouts.renderFormatsPopout();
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
      didRestoreWebviewState = applyPersistedState(
        state,
        vscode.getState<Partial<PersistedWebviewState>>()
      );
      if (didRestoreWebviewState) {
        syncControlsFromState();
        const validFormats = new Set(state.formats.map((f) => f.id));
        for (const id of [...state.excludedFormats]) {
          if (!validFormats.has(id)) {
            state.excludedFormats.delete(id);
          }
        }
      } else {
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
      if (msg.hasWorkspace && hasActiveQuery(state)) {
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
      if (msg.binaryAvailable && /dripgrep|binary/i.test(state.errorMessage)) {
        state.errorMessage = "";
      }
      popouts.updateFormatsButton();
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
      if (hasActiveQuery(state)) {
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
      if (hasActiveQuery(state)) {
        triggerSearchImmediate();
      } else {
        renderStatus();
        resultsTree.renderResultsEmptyHint();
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
      if (state.totalMatches === 0 && !state.errorMessage && hasActiveQuery(state)) {
        if (isLocalBlockedByNoWorkspace(state)) {
          resultsTree.renderResultsEmptyHint();
        } else {
          resultsTree.renderNoMatches();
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

// --- Chrome Rendering ---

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

function updateScopeButtons(): void {
  const dbOnly = isDbOnlyMode(state);
  for (const [scope, btn] of scopeButtons.entries()) {
    const active = scope === state.scope;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", String(active));
    const dbUnavailable = dbOnly && (scope === "values" || scope === "metadata");
    btn.classList.toggle("db-unavailable", dbUnavailable);
    btn.setAttribute("aria-disabled", String(dbUnavailable));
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

function renderBanner(): void {
  bannerEl.replaceChildren();
  if (state.errorMessage) {
    bannerEl.className = "banner error";
    bannerEl.textContent = state.errorMessage;
    return;
  }
  if (!state.binaryAvailable && getEnabledDbConnections(state).length === 0) {
    bannerEl.className = "banner warn";
    bannerEl.textContent = state.binaryInfo;
    return;
  }
  if (isLocalBlockedByNoWorkspace(state)) {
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
    getEnabledDbConnections(state).length > 0 &&
    state.mode === "pattern" &&
    state.scope !== "schema" &&
    hasActiveQuery(state);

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

  if (!hasActiveQuery(state)) {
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
  } else if (isLocalBlockedByNoWorkspace(state) && state.totalMatches === 0) {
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
      const foldGroups = resultsTree.collectFoldableGroups();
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
        if (collapseOneLayer(resultsTree.collectFoldableGroups()) !== "none") {
          resultsTree.renderAllFileGroups();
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
        if (expandOneLayer(resultsTree.collectFoldableGroups()) !== "none") {
          resultsTree.renderAllFileGroups();
        }
      });

      actionsEl.append(collapseBtn, expandBtn);
    }

    statusBar.appendChild(actionsEl);
  }
  renderDbModeHint();
}
