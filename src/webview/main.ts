import { getFormatCapabilities } from "../capabilities";
import type {
  DataFormat,
  HostToWebviewMessage,
  MatchEvent,
  MatchSpan,
  SearchEvent,
  SearchMode,
  SearchScope,
  WarningEvent,
  WebviewToHostMessage,
} from "../shared/types";

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState<T>(): T | undefined;
  setState<T>(state: T): void;
};

interface FileResultGroup {
  path: string;
  format: DataFormat;
  matches: MatchEvent[];
  collapsed: boolean;
  done: boolean;
  truncated: boolean;
}

const vscode = acquireVsCodeApi();
const utf8Encoder = new TextEncoder();

const state = {
  nextSearchId: 1,
  activeSearchId: 0,
  searching: false,
  mode: "pattern" as SearchMode,
  pattern: "",
  whereColumn: "",
  whereValue: "",
  matchCase: false,
  useRegex: true,
  scope: "all" as SearchScope,
  columns: "",
  folderFilter: "",
  respectGitignore: false,
  filtersExpanded: false,
  warningsExpanded: false,
  openSqlPopoutFile: null as string | null,
  maxMatchesPerFile: 200,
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
const patternModeBtn = document.createElement("button");
patternModeBtn.type = "button";
patternModeBtn.className = "mode-tab active";
patternModeBtn.textContent = "Text / Regex";

const whereModeBtn = document.createElement("button");
whereModeBtn.type = "button";
whereModeBtn.className = "mode-tab";
whereModeBtn.textContent = "Col : Value";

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
const regexBtn = toggleButton(".*", "Use Regular Expression", true);
const toggleGroup = el("div", "input-toggles");
toggleGroup.append(matchCaseBtn, regexBtn);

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
filterToggleBtn.textContent = "⋯";

searchRow.append(inputWrap, whereWrap, filterToggleBtn);

// Scope pills (All / Schema / Values) or Col:Value hint
const scopeRow = el("div", "scope-row");
const scopeGroup = el("div", "scope-pills");
const scopeButtons = new Map<SearchScope, HTMLButtonElement>();
for (const [scope, label] of [
  ["all", "All"],
  ["schema", "Schema"],
  ["values", "Values"],
] as const) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = scope === state.scope ? "scope-pill active" : "scope-pill";
  btn.textContent = label;
  btn.addEventListener("click", () => {
    state.scope = scope;
    updateScopeButtons();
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

const cancelBtn = document.createElement("button");
cancelBtn.type = "button";
cancelBtn.className = "cancel-btn hidden";
cancelBtn.textContent = "Cancel";
cancelBtn.addEventListener("click", () => {
  cancelSearch();
});

scopeRow.append(scopeGroup, whereHintEl, cancelBtn);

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

const gitignoreLabel = el("label", "checkbox-row");
const gitignoreCheckbox = document.createElement("input");
gitignoreCheckbox.type = "checkbox";
gitignoreLabel.append(gitignoreCheckbox, document.createTextNode("Respect .gitignore"));

filtersPanel.append(columnsField, folderField, gitignoreLabel);

controlsEl.append(modeRow, searchRow, scopeRow, filtersPanel);

// Status & banner area
const bannerEl = el("div", "banner hidden");
const statusBar = el("div", "status-bar");
const statusText = el("span", "status-text");
statusBar.appendChild(statusText);

const warningsBox = el("div", "warnings-box hidden");
const resultsEl = el("div", "results");

app.append(controlsEl, bannerEl, statusBar, warningsBox, resultsEl);

// --- Event Listeners ---

function setSearchMode(mode: SearchMode): void {
  if (state.mode === mode) return;
  state.mode = mode;
  const isWhere = mode === "where";
  patternModeBtn.classList.toggle("active", !isWhere);
  whereModeBtn.classList.toggle("active", isWhere);
  inputWrap.classList.toggle("hidden", isWhere);
  whereWrap.classList.toggle("hidden", !isWhere);
  scopeGroup.classList.toggle("hidden", isWhere);
  whereHintEl.classList.toggle("hidden", !isWhere);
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
  triggerSearchImmediate();
}

matchCaseBtn.addEventListener("click", toggleMatchCase);
whereMatchCaseBtn.addEventListener("click", toggleMatchCase);

document.addEventListener("click", (ev) => {
  if (!state.openSqlPopoutFile) return;
  const target = ev.target as HTMLElement | null;
  if (target?.closest(".sql-popout") || target?.closest(".sql-popout-trigger")) {
    return;
  }
  closeSqlPopout();
});

document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && state.openSqlPopoutFile) {
    closeSqlPopout();
  }
});

regexBtn.addEventListener("click", () => {
  state.useRegex = !state.useRegex;
  regexBtn.classList.toggle("active", state.useRegex);
  regexBtn.setAttribute("aria-pressed", String(state.useRegex));
  triggerSearchImmediate();
});

filterToggleBtn.addEventListener("click", () => {
  state.filtersExpanded = !state.filtersExpanded;
  filtersPanel.classList.toggle("hidden", !state.filtersExpanded);
  filterToggleBtn.classList.toggle("active", state.filtersExpanded);
});

columnsInput.addEventListener("input", () => {
  state.columns = columnsInput.value;
  scheduleSearch();
});

folderInput.addEventListener("input", () => {
  state.folderFilter = folderInput.value;
  scheduleSearch();
});

gitignoreCheckbox.addEventListener("change", () => {
  state.respectGitignore = gitignoreCheckbox.checked;
  triggerSearchImmediate();
});

window.addEventListener("message", (ev: MessageEvent<HostToWebviewMessage>) => {
  handleHostMessage(ev.data);
});

vscode.postMessage({ type: "ready" });
renderStatus();
renderResultsEmptyHint();

// --- Search Control ---

function scheduleSearch(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
  }
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    runSearch();
  }, 250);
}

function triggerSearchImmediate(): void {
  if (debounceTimer !== null) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  runSearch();
}

function hasActiveQuery(): boolean {
  return state.mode === "where"
    ? Boolean(state.whereColumn.trim()) && state.whereValue !== ""
    : Boolean(state.pattern);
}

function runSearch(): void {
  const searchId = state.nextSearchId++;
  state.activeSearchId = searchId;
  state.errorMessage = "";
  resetResults();

  if (!hasActiveQuery()) {
    state.searching = false;
    vscode.postMessage({ type: "cancel", searchId });
    renderStatus();
    renderResultsEmptyHint();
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
      useRegex: state.useRegex,
      scope: state.scope,
      columns: state.columns,
      folderFilter: state.folderFilter,
      respectGitignore: state.respectGitignore,
    },
  });
}

function cancelSearch(): void {
  if (!state.searching) return;
  state.searching = false;
  vscode.postMessage({ type: "cancel", searchId: state.activeSearchId });
  renderStatus();
}

function resetResults(): void {
  state.files.clear();
  state.fileOrder = [];
  state.warnings = [];
  state.openSqlPopoutFile = null;
  state.totalMatches = 0;
  state.filesSearched = 0;
  state.durationMs = null;
  warningsBox.classList.add("hidden");
  warningsBox.replaceChildren();
  resultsEl.replaceChildren();
}

// --- Host Messages ---

function handleHostMessage(msg: HostToWebviewMessage): void {
  switch (msg.type) {
    case "init": {
      state.respectGitignore = msg.defaults.respectGitignore;
      state.maxMatchesPerFile = msg.defaults.maxMatchesPerFile;
      gitignoreCheckbox.checked = msg.defaults.respectGitignore;
      state.binaryAvailable = msg.binaryAvailable;
      state.binaryInfo = msg.binaryInfo;
      renderBanner();
      break;
    }

    case "setFolder": {
      state.folderFilter = msg.folder;
      folderInput.value = msg.folder;
      if (!state.filtersExpanded) {
        state.filtersExpanded = true;
        filtersPanel.classList.remove("hidden");
        filterToggleBtn.classList.add("active");
      }
      if (hasActiveQuery()) {
        triggerSearchImmediate();
      }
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
      state.searching = false;
      state.durationMs = msg.durationMs;
      if (msg.exitCode === 2 && msg.stderr) {
        state.errorMessage = msg.stderr;
      }
      renderBanner();
      renderStatus();
      if (state.totalMatches === 0 && !state.errorMessage && hasActiveQuery()) {
        renderNoMatches();
      }
      break;
    }

    case "searchError": {
      if (msg.searchId !== state.activeSearchId) return;
      state.searching = false;
      state.errorMessage = msg.message;
      renderBanner();
      renderStatus();
      break;
    }
  }
}

function applyEvents(events: SearchEvent[]): void {
  const dirtyFiles = new Set<string>();
  let warningsAdded = false;

  for (const event of events) {
    switch (event.type) {
      case "begin": {
        state.filesSearched += 1;
        if (!state.files.has(event.path)) {
          state.files.set(event.path, {
            path: event.path,
            format: event.format,
            matches: [],
            collapsed: false,
            done: false,
            truncated: false,
          });
        }
        break;
      }

      case "match": {
        let group = state.files.get(event.path);
        if (!group) {
          group = {
            path: event.path,
            format: "parquet",
            matches: [],
            collapsed: false,
            done: false,
            truncated: false,
          };
          state.files.set(event.path, group);
        }
        if (group.matches.length === 0) {
          state.fileOrder.push(event.path);
        }
        group.matches.push(event);
        state.totalMatches += 1;
        dirtyFiles.add(event.path);
        break;
      }

      case "end": {
        const group = state.files.get(event.path);
        if (group) {
          group.done = true;
          const totalInFile =
            event.stats.schema_matches +
            event.stats.value_matches +
            (event.stats.metadata_matches ?? 0);
          if (totalInFile >= state.maxMatchesPerFile) {
            group.truncated = true;
            dirtyFiles.add(event.path);
          }
        }
        break;
      }

      case "warning": {
        state.warnings.push(event);
        warningsAdded = true;
        break;
      }
    }
  }

  for (const filePath of dirtyFiles) {
    renderOrUpdateFileGroup(filePath);
  }
  if (warningsAdded) {
    renderWarnings();
  }
  renderStatus();
}

// --- Rendering ---

function updateScopeButtons(): void {
  for (const [scope, btn] of scopeButtons.entries()) {
    btn.classList.toggle("active", scope === state.scope);
  }
}

function renderBanner(): void {
  bannerEl.replaceChildren();
  if (state.errorMessage) {
    bannerEl.className = "banner error";
    bannerEl.textContent = state.errorMessage;
    return;
  }
  if (!state.binaryAvailable) {
    bannerEl.className = "banner warn";
    bannerEl.textContent = state.binaryInfo;
    return;
  }
  bannerEl.className = "banner hidden";
}

function renderStatus(): void {
  cancelBtn.classList.toggle("hidden", !state.searching);

  if (!hasActiveQuery()) {
    statusText.textContent =
      state.mode === "where"
        ? "Enter a column glob and typed value (e.g. user_id* : 1000)."
        : "Type a regex or text pattern to search data files.";
    return;
  }

  const matchedFileCount = state.fileOrder.length;
  const matchWord = state.totalMatches === 1 ? "result" : "results";
  const fileWord = matchedFileCount === 1 ? "file" : "files";

  if (state.searching) {
    statusText.textContent = `Searching… ${state.totalMatches} ${matchWord} in ${matchedFileCount} ${fileWord} (${state.filesSearched} scanned)`;
  } else {
    const timePart =
      state.durationMs !== null ? ` · ${state.durationMs}ms` : "";
    statusText.textContent = `${state.totalMatches} ${matchWord} in ${matchedFileCount} ${fileWord} (${state.filesSearched} scanned${timePart})`;
  }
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

function renderWarnings(): void {
  if (state.warnings.length === 0) {
    warningsBox.classList.add("hidden");
    return;
  }
  warningsBox.classList.remove("hidden");
  warningsBox.replaceChildren();

  const header = document.createElement("button");
  header.type = "button";
  header.className = "warnings-header";
  header.textContent = `${state.warningsExpanded ? "▾" : "▸"} ${state.warnings.length} warning${state.warnings.length === 1 ? "" : "s"}`;
  header.addEventListener("click", () => {
    state.warningsExpanded = !state.warningsExpanded;
    renderWarnings();
  });
  warningsBox.appendChild(header);

  if (state.warningsExpanded) {
    const list = el("div", "warnings-list");
    for (const w of state.warnings) {
      const item = el("div", "warning-item");
      item.textContent = `${shortPath(w.path)}: ${w.message}`;
      item.title = `${w.path}: ${w.message}`;
      list.appendChild(item);
    }
    warningsBox.appendChild(list);
  }
}

function formatColumnLabel(column: string, fieldPath?: string): string {
  if (!fieldPath) return column;
  return fieldPath.startsWith("[")
    ? `${column}${fieldPath}`
    : `${column}.${fieldPath}`;
}

function closeSqlPopout(): void {
  const prev = state.openSqlPopoutFile;
  if (!prev) return;
  state.openSqlPopoutFile = null;
  renderOrUpdateFileGroup(prev);
}

function renderSqlPopout(group: FileResultGroup, hasValueMatches: boolean): HTMLElement {
  const popout = el("div", "sql-popout");
  const uniqueRows = new Set(
    group.matches
      .filter((m): m is Extract<MatchEvent, { kind: "value" }> => m.kind === "value")
      .map((m) => m.row)
  );

  // Variant 1: Exact matched rows (row-ID IN (...))
  const exactSec = el("div", "sql-popout-section");
  const exactHeader = el("div", "sql-popout-title", "Matched rows (exact)");
  const exactMeta = el(
    "div",
    group.truncated ? "sql-popout-note warn" : "sql-popout-note",
    !hasValueMatches
      ? "Schema preview (top 100 rows, matched columns pinned)"
      : group.truncated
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
      path: group.path,
      format: group.format,
      matches: group.matches,
      truncated: group.truncated,
      mode: "exact",
      searchMode: state.mode,
      pattern: state.pattern,
      whereColumn: state.whereColumn,
      whereValue: state.whereValue,
      useRegex: state.useRegex,
      matchCase: state.matchCase,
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
      path: group.path,
      format: group.format,
      matches: group.matches,
      truncated: group.truncated,
      sqlMode: "exact",
      searchMode: state.mode,
      pattern: state.pattern,
      whereColumn: state.whereColumn,
      whereValue: state.whereValue,
      useRegex: state.useRegex,
      matchCase: state.matchCase,
    });
  });

  exactBtns.append(copyExactBtn, openExactBtn);
  exactSec.append(exactHeader, exactMeta, exactBtns);
  popout.appendChild(exactSec);

  // Variant 2: Full-file filter (uncapped)
  if (hasValueMatches) {
    const fullSec = el("div", "sql-popout-section");
    const fullHeader = el("div", "sql-popout-title", "Full-file filter (uncapped)");
    const isRegexNote = state.mode === "pattern" && state.useRegex;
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
        path: group.path,
        format: group.format,
        matches: group.matches,
        truncated: group.truncated,
        mode: "full_filter",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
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
        path: group.path,
        format: group.format,
        matches: group.matches,
        truncated: group.truncated,
        sqlMode: "full_filter",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
      });
    });

    fullBtns.append(copyFullBtn, openFullBtn);
    fullSec.append(fullHeader, fullMeta, fullBtns);
    popout.appendChild(fullSec);
  }

  return popout;
}

function renderOrUpdateFileGroup(filePath: string): void {
  const group = state.files.get(filePath);
  if (!group || group.matches.length === 0) return;

  // Clear empty-hint placeholder if present
  if (resultsEl.firstElementChild?.classList.contains("empty-hint")) {
    resultsEl.replaceChildren();
  }

  let container = resultsEl.querySelector<HTMLElement>(
    `[data-file="${CSS.escape(filePath)}"]`
  );
  if (!container) {
    container = el("div", "file-group");
    container.dataset.file = filePath;
    resultsEl.appendChild(container);
  }

  container.replaceChildren();

  const caps = getFormatCapabilities(group.format);
  const hasQueryableMatches = group.matches.some((m) => m.kind !== "metadata");
  const hasValueMatches = group.matches.some((m) => m.kind === "value");

  const headerRow = el("div", "file-header-row");

  const header = document.createElement("button");
  header.type = "button";
  header.className = "file-header";
  header.title = filePath;

  const chevron = el("span", "chevron", group.collapsed ? "▸" : "▾");
  const nameEl = el("span", "file-name", basename(filePath));
  const dirEl = el("span", "file-dir", dirnameLabel(filePath));
  header.append(chevron, nameEl, dirEl);
  header.addEventListener("click", () => {
    group.collapsed = !group.collapsed;
    renderOrUpdateFileGroup(filePath);
  });

  const actions = el("div", "file-actions");
  if (state.openSqlPopoutFile === group.path) {
    actions.classList.add("pinned");
  }
  if (caps.duckdbQueryable && hasQueryableMatches) {
    const sqlPopBtn = document.createElement("button");
    sqlPopBtn.type = "button";
    sqlPopBtn.className =
      state.openSqlPopoutFile === group.path
        ? "action-pill sql-popout-trigger active"
        : "action-pill sql-popout-trigger";
    sqlPopBtn.textContent = "SQL ▾";
    sqlPopBtn.title = "SQL options (exact matched rows vs. full-file filter)";
    sqlPopBtn.addEventListener("click", () => {
      const prev = state.openSqlPopoutFile;
      state.openSqlPopoutFile = prev === group.path ? null : group.path;
      if (prev && prev !== group.path) {
        renderOrUpdateFileGroup(prev);
      }
      renderOrUpdateFileGroup(group.path);
    });
    actions.appendChild(sqlPopBtn);

    const openAllBtn = document.createElement("button");
    openAllBtn.type = "button";
    openAllBtn.className = "action-pill";
    openAllBtn.textContent = "↗";
    openAllBtn.title = "Open matched rows in data viewer";
    openAllBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openFileMatches",
        path: group.path,
        format: group.format,
        matches: group.matches,
        truncated: group.truncated,
        sqlMode: "exact",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
      });
    });
    actions.appendChild(openAllBtn);
  }

  const formatBadge = el("span", "format-badge", caps.label);
  const countBadge = el(
    "span",
    "count-badge",
    group.truncated ? `${group.matches.length}+` : String(group.matches.length)
  );

  headerRow.append(header, actions, formatBadge, countBadge);
  container.appendChild(headerRow);

  if (state.openSqlPopoutFile === group.path) {
    container.appendChild(renderSqlPopout(group, hasValueMatches));
  }

  if (group.collapsed) return;

  const list = el("div", "match-list");
  for (const match of group.matches) {
    list.appendChild(renderMatchRow(match, group.format));
  }
  container.appendChild(list);
}

function renderMatchRow(match: MatchEvent, groupFormat: DataFormat): HTMLElement {
  const item = el("div", "match-item");
  const rowBtn = document.createElement("button");
  rowBtn.type = "button";
  rowBtn.className = "match-row";

  const caps = getFormatCapabilities(groupFormat);

  if (match.kind === "schema") {
    const colLabel = formatColumnLabel(match.column, match.field_path);
    const badge = el("span", "kind-badge schema", "schema");
    const colEl = el("span", "col-name");
    appendHighlightedText(colEl, colLabel, match.spans, false);
    const typeEl = el("span", "col-type", `(${match.data_type})`);
    rowBtn.append(badge, colEl, typeEl);
    rowBtn.title = `Open schema column ${colLabel}`;
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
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
    const locEl = el("span", "row-loc", `${match.row}:`);
    const colBadge = el("span", "col-badge", colLabel);
    const valEl = el("span", "val-snippet");
    appendHighlightedText(valEl, match.value, match.spans, true);
    rowBtn.append(locEl, colBadge, valEl);
    rowBtn.title = `Row ${match.row}, Column ${colLabel}: ${match.value}`;
    rowBtn.addEventListener("click", () => {
      vscode.postMessage({
        type: "openResult",
        target: {
          path: match.path,
          format: groupFormat,
          kind: "value",
          table: match.table,
          row: match.row,
          column: match.column,
          fieldPath: match.field_path,
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        },
      });
    });
  }

  item.appendChild(rowBtn);

  if (caps.duckdbQueryable && match.kind !== "metadata") {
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
        : "Copy matched value";
    copyBtn.addEventListener("click", () => {
      const text =
        match.kind === "metadata"
          ? `${match.key}: ${match.value}`
          : match.kind === "schema"
          ? formatColumnLabel(match.column, match.field_path)
          : match.value;
      vscode.postMessage({
        type: "copyText",
        text,
        label: match.kind === "metadata" ? "metadata" : "value",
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

/**
 * Convert Rust UTF-8 byte spans into JS UTF-16 code-unit spans.
 */
function utf8SpansToUtf16(text: string, spans: MatchSpan[]): MatchSpan[] {
  if (spans.length === 0) return [];
  const totalBytes = utf8Encoder.encode(text).length;
  if (totalBytes === text.length) {
    // Fast path: pure ASCII
    return spans;
  }

  const byteToChar = new Map<number, number>();
  byteToChar.set(0, 0);
  let byteOffset = 0;
  let charOffset = 0;
  for (const ch of text) {
    byteOffset += utf8Encoder.encode(ch).length;
    charOffset += ch.length;
    byteToChar.set(byteOffset, charOffset);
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
